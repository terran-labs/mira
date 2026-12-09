/**
 * Issue 501, the owner on 9 December 2026: diving in, "the vehicle's canopy and other
 * transparent effects glow very brilliantly, but the vehicle itself takes a few moments ...
 * before I can even see its body."
 *
 * Bugs these catch:
 * - The crossing thickens the water: the player's own vehicle at chase distance vanishes into
 *   murk for half a second after a dive and fades back in (the wash added 0.3 per metre).
 * - A see-through glow keeps more (or less) of its light through the water than the hull
 *   beside it keeps of its colour: a bright canopy over a body that is gone.
 * - A glow is dimmed in air, where nothing should change.
 * - A vehicle's see-through material is drawn unfogged and not faded with the water.
 */
import { describe, expect, it, afterEach } from 'vitest'
import * as T from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { Underwater, waterUnderwater, underwaterAmountForCamera } from '../../src/world/water/underwater'
import { groundSeenThroughWater, sightNumbers, waterSight } from '../../src/world/water/sight'
import { glowsFadedWithWater, lightSeenThroughWater } from '../../src/world/water/glowSight'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import { applyShowroom, setRole } from '../../src/vehicles/skins/showroom'
import { JetPlume } from '../../src/vehicles/jetgen/JetPlume'
import { MK2_FITTINGS } from '../../src/vehicles/jetgen/shipped'
import { ZorbShield } from '../../src/vehicles/zorb'
import { HeadlampBatch } from '../../src/vehicles/effects/headlampOptics'
import { createConeBatch, createConeHaze } from '../../src/vehicles/effects/cones'
import { makeMats } from '../../src/vehicles/tankDesigns/kit'

afterEach(() => { params.set(vehicleShading.def.id, 3) })

describe('a dive never fogs out the player\'s own vehicle', () => {
  it('is no murkier at any point of the crossing than settled at the same depth', () => {
    const scene = new T.Scene(), camera = new T.PerspectiveCamera()
    const effect = new Underwater({ scene, camera } as Game, { liquidKindAt: () => 'water', liquidHeightAt: () => 0 } as unknown as Terrain)
    const previous = waterUnderwater.value
    waterUnderwater.value = true
    try {
      for (const y of [-0.3, -1, -2.5]) {
        camera.position.y = y
        for (let i = 0; i < 30; i++) effect.update(1 / 60, 0)
        const settled = waterSight.extinction, amount = underwaterAmountForCamera(camera)
        for (const wash of [0.25, 0.5, 1]) {
          effect.update(1 / 60, wash)
          expect(waterSight.extinction).toBe(settled)
          expect(underwaterAmountForCamera(camera)).toBe(amount)
        }
      }
      // With the lens still above the surface, the crossing does not pull the underwater look over it.
      camera.position.y = 0.3
      for (let i = 0; i < 30; i++) effect.update(1 / 60, 0)
      effect.update(1 / 60, 1)
      expect(underwaterAmountForCamera(camera)).toBe(0)
    } finally { effect.dispose(); waterUnderwater.value = previous }
  })
})

describe('glows lose to the water what the hull loses', () => {
  it('keeps the same share of a glow as of the opaque body at the same distance', () => {
    for (const extinction of [2.3 / 120, 2.3 / 38, 2.3 / 8]) {
      for (let d = 0; d <= 200; d += 2.5) {
        const body = groundSeenThroughWater(sightNumbers, 1, d, extinction, 0, 0.23)
        expect(lightSeenThroughWater(1, d, extinction)).toBeCloseTo(body, 12)
      }
    }
  })
  it('leaves a glow untouched in air', () => {
    for (let d = 0; d <= 200; d += 10) expect(lightSeenThroughWater(0, d, 2.3 / 38)).toBe(1)
  })
})

describe('every unfogged see-through vehicle material fades with the water', () => {
  /** Transparent materials that skip the scene fog and so must carry the fade themselves. */
  const unfogged = (root: T.Object3D): T.Material[] => {
    const out = new Set<T.Material>()
    root.traverse(o => {
      const m = (o as T.Mesh).material
      for (const one of Array.isArray(m) ? m : m ? [m] : []) if (one.transparent && (one as T.Material & { fog?: boolean }).fog === false) out.add(one)
    })
    return [...out]
  }
  const expectFaded = (root: T.Object3D, least = 1) => {
    const found = unfogged(root)
    expect(found.length).toBeGreaterThanOrEqual(least)
    for (const m of found) expect(glowsFadedWithWater.has(m), m.name || m.type).toBe(true)
  }
  const std = (name: string) => { const m = new T.MeshStandardMaterial({ color: 0x336699 }); m.name = name; return m }

  it('the shared canopy and nozzle glow, at every shading tier', () => {
    for (const tier of [0, 1, 2, 3]) {
      params.set(vehicleShading.def.id, tier)
      const root = new T.Group()
      root.add(new T.Mesh(new T.BoxGeometry(), setRole(std('Canopy'), 'canopy')), new T.Mesh(new T.BoxGeometry(), setRole(std('Nozzle'), 'glow')))
      const dispose = applyShowroom(root, () => {})
      try { expectFaded(root) } finally { dispose() }
    }
  })
  it('the thruster plume, zorb shell, headlamp glare and beams, and tank field', () => {
    const plume = new JetPlume(MK2_FITTINGS)
    expectFaded(plume.mesh)
    const scene = new T.Scene(), shield = new ZorbShield(scene)
    try { expectFaded(shield.mesh) } finally { shield.dispose() }
    const lamps = new HeadlampBatch()
    expectFaded(lamps.glare)
    expectFaded(createConeBatch(createConeHaze()))
    const field = makeMats(0x336699).field
    expect(glowsFadedWithWater.get(field)).toBe('additive')
  })
})
