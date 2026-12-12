/**
 * Wingtip trail life is a live setting (issue 650), and the shared trail ring follows it.
 * Bugs each test catches:
 *   (a) a longer trail in a crowded room refused at the wingtip, so trails detach from the jets;
 *   (b) the shipped 0.8 s trail paying for the longer setting: a bigger allocation, or a draw range
 *       creeping up a grown ring on a long flight;
 *   (c) the ring rebuilt in view when the setting is raised, instead of behind the settings veil.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { attachVehicleEffects, trailLife, trailQuads } from '../../src/vehicles/effects'
import { params } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import type { Vehicle } from '../../src/vehicles/Vehicle'

afterEach(() => params.set(trailLife.def.id, trailLife.def.default))

const color = new T.Color(1, 1, 1)
/** `jets` jets, two tips each, laying a quad every 0.04 s for `seconds`, as the effects do. */
function fly(ring: RibbonBatch, jets: number, life: number, seconds: number) {
  const a = new T.Vector3(), b = new T.Vector3()
  let widest = 0
  for (let step = 0; step * 0.04 < seconds; step++) {
    ring.clock.value = step * 0.04
    ring.setSpan(trailQuads(life))
    ring.expire()
    for (let tip = 0; tip < jets * 2; tip++) {
      a.set(tip, 100, step * 0.4); b.set(tip, 100, step * 0.4 + 0.4)
      ring.trail(a, ring.clock.value, 1, b, 1, 0.1, life, color)
    }
    widest = Math.max(widest, ring.mesh.geometry.drawRange.count / 6)
  }
  return widest
}

describe('wingtip trail life (issue 650)', () => {
  it('a crowd of 50 jets keeps whole trails at the longest life', () => {
    const life = trailLife.def.max!
    const ring = new RibbonBatch(trailQuads(life), undefined, true, 1, { facing: true, keepLive: true })
    fly(ring, 50, life, 3 * life)
    expect(ring.refused).toBe(0)
  })

  it('a grown ring at the shipped life draws no more than the old 2,048 quads', () => {
    const ring = new RibbonBatch(trailQuads(trailLife.def.max!), undefined, true, 1, { facing: true, keepLive: true })
    // One jet trailing without a break, as on a long flight: the draw range must not creep up the ring.
    expect(fly(ring, 1, 0.8, 120)).toBeLessThanOrEqual(2048)
    expect(ring.refused).toBe(0)
  })

  it('keeps the shipped ring at the default and grows it behind the settings veil when raised', () => {
    const systems: System[] = []
    const queued: { label: string; apply: () => void }[] = []
    const scene = new T.Scene()
    const game = {
      scene, camera: new T.PerspectiveCamera(), frames: 0, renderer: { toneMappingExposure: 1 },
      quality: { preparePostChange: (label: string, apply: () => void) => queued.push({ label, apply }) },
      add(system: System) { systems.push(system) },
      remove(system: System) { system.dispose?.(); systems.splice(systems.indexOf(system), 1) },
    } as unknown as Game
    const terrain = { size: 1000, renderCellSize: 4, heightAt: () => 0, normalAt: (_x: number, _z: number, out: T.Vector3) => out.set(0, 1, 0), dispose() {} } as unknown as Terrain
    const object = new T.Object3D(); scene.add(object)
    const vehicle = {
      kind: 'jet', object, wheelsGrounded: 0, wingsOpen: false, zorbed: false, landedThisStep: false, landingImpact: 0,
      colors: { body: '#1768b4', accent: '#49e6ff' }, input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false, zorb: false },
      body: { linvel: () => ({ x: 0, y: 0, z: 0 }) }, getWingTip: () => false,
    } as unknown as Vehicle
    const detach = attachVehicleEffects(game, terrain, vehicle, { local: false })
    try {
      const world = () => systems.find(s => 'trails' in s) as unknown as { trails: RibbonBatch }
      const frame = () => { for (const s of [...systems]) s.update?.(1 / 60, 1) }
      frame()
      const shipped = world().trails
      expect(shipped.capacity).toBe(2048)

      params.set(trailLife.def.id, 4)
      frame(); frame()
      // Asked for once, and nothing rebuilt until the veil runs it.
      expect(queued.length).toBe(1)
      expect(world().trails).toBe(shipped)
      queued[0].apply()
      const grown = world().trails
      expect(grown.capacity).toBe(trailQuads(4))
      expect(grown.mesh.parent).toBe(scene)
      expect(shipped.mesh.parent).toBeNull()

      // Back to the shipped life: no shrink and no further rebuild; the span keeps the draw small.
      params.set(trailLife.def.id, 0.8)
      frame()
      expect(queued.length).toBe(1)
      expect(world().trails).toBe(grown)
    } finally { detach() }
  })
})
