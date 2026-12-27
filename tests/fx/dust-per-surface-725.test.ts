/**
 * Issue 725: dust comes from the ground it rises from, in amount and colour, the same way for
 * every vehicle. What must stay true:
 *  - the dust's colour stays close to the ground's own drawn colour under the emitter, on every
 *    planet and every surface (the bug: a yellow-green meadow haze over a grey cave floor);
 *  - surfaces marked dust-free (cave floors, decks, bare rock, ice) give none at all;
 *  - every registered vehicle's dust goes through that one lookup: each emits over dry sand and
 *    none in a cave.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { params } from '../../shared/params'
import { terrainMarsRealism } from '../../shared/previewParams'
import { SURFACE_KINDS, type SurfaceKind } from '../../src/world/terrain/surface'
import { LOOK_COUNT, dustGroundColour, luminance, type RGB } from '../../src/vehicles/effects/groundTone'
import { DUST_AMOUNTS, DUST_SURFACES, dustAmountParams, dustSourceAt, type DustTerrain } from '../../src/vehicles/effects/dustSource'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import type { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { VEHICLE_KINDS } from '../../src/vehicles'

afterEach(() => {
  for (const s of DUST_SURFACES) params.set(`fx.dustAmount.${s}`, DUST_AMOUNTS[s])
  params.set(terrainMarsRealism.def.id, terrainMarsRealism.def.default)
})

const SIZE = 4000

/** A flat stand-in terrain whose ground is `kind` on planet look `look`, optionally inside a cave. */
function ground(look: number, kind: SurfaceKind, cave = false): DustTerrain & Terrain {
  return {
    size: SIZE,
    heightAt: () => 0,
    normalAt: (_x: number, _z: number, o: T.Vector3) => o.set(0, 1, 0),
    surfaceAt: () => kind,
    lookIndex: () => look,
    isInsideCavernAt: () => cave,
    liquidHeightAt: () => -Infinity,
    liquidKindAt: () => null,
  } as unknown as DustTerrain & Terrain
}

/** Chromaticity (share of red and green) and luminance, to compare a colour's hue and brightness. */
function chroma(c: readonly number[]): [number, number] {
  const s = Math.max(1e-6, c[0] + c[1] + c[2])
  return [c[0] / s, c[1] / s]
}

describe('dust takes its colour from the ground it rises from (#725)', () => {
  it('stays close to the drawn ground colour for every planet and surface', () => {
    const faults: string[] = []
    for (const mars of [0, 1]) {
      params.set(terrainMarsRealism.def.id, mars)
      for (let look = 0; look < LOOK_COUNT; look++) {
        for (const kind of SURFACE_KINDS) {
          // A surface that gives no dust has no colour to hold (ice, bare rock).
          if (!(DUST_AMOUNTS[kind] > 0)) continue
          const src = dustSourceAt(ground(look, kind), 10, 0, 20)
          if (src.surface !== kind) { faults.push(`look ${look} ${kind}: decided ${src.surface}`); continue }
          const ref = dustGroundColour(look, kind, 10, 20, SIZE, [0, 0, 0] as RGB)
          const [r0, g0] = chroma(ref), [r1, g1] = chroma(src.rgb)
          const hue = Math.hypot(r1 - r0, g1 - g0)
          const bright = luminance(src.rgb) / Math.max(1e-4, luminance(ref))
          if (hue > 0.06 || bright < 0.7 || bright > 1.45) {
            faults.push(`look ${look} ${kind}${mars ? ' (Mars realism)' : ''}: hue off by ${hue.toFixed(3)}, brightness x${bright.toFixed(2)}`)
          }
        }
      }
    }
    expect(faults, faults.join('\n')).toEqual([])
  })
})

describe('dust-free surfaces give none (#725)', () => {
  it('cave floors, decks, bare rock and ice emit nothing by default', () => {
    for (let look = 0; look < LOOK_COUNT; look++) {
      expect(dustSourceAt(ground(look, 'sand', true), 0, 0, 0).amount, `cave on look ${look}`).toBe(0)
      expect(dustSourceAt(ground(look, 'sand'), 0, 1.2, 0).amount, `deck on look ${look}`).toBe(0)
      expect(dustSourceAt(ground(look, 'rock'), 0, 0, 0).amount, `rock on look ${look}`).toBe(0)
      expect(dustSourceAt(ground(look, 'ice'), 0, 0, 0).amount, `ice on look ${look}`).toBe(0)
      expect(dustSourceAt(ground(look, 'sand'), 0, 0, 0).amount, `sand on look ${look}`).toBeGreaterThan(0.5)
    }
  })
  it('any surface the owner sets to 0 on the registry gives none', () => {
    for (const s of DUST_SURFACES) {
      expect(dustAmountParams[s], s).toBeDefined()
      params.set(`fx.dustAmount.${s}`, 0)
    }
    for (let look = 0; look < LOOK_COUNT; look++) {
      for (const kind of SURFACE_KINDS) expect(dustSourceAt(ground(look, kind), 0, 0, 0).amount, `${kind} on look ${look}`).toBe(0)
    }
  })
})

/** A stand-in of a registered vehicle: wheeled kinds report four grounded wheels, others hover low. */
function standIn(kind: string) {
  const object = new T.Group(), speed = 10
  let x = 0, z = 0
  const hovers = kind === 'hovercraft' || kind === 'jet'
  const y = hovers ? 1.2 : 0.5
  const offsets = [[-1.1, -1.3], [1.1, -1.3], [-1.1, 1.3], [1.1, 1.3]]
  const contacts = offsets.map(() => ({ grounded: true, point: new T.Vector3(), normal: new T.Vector3(0, 1, 0), slip: 3 }))
  const v = {
    kind, object,
    body: { translation: () => ({ x, y, z }), linvel: () => ({ x: speed, y: 0, z: 0 }) },
    prevPos: new T.Vector3(), currPos: new T.Vector3(),
    input: { x: 0, y: 1, z: 1, brakes: false, special: false }, colors: { accent: '#40c0ff' },
    wheelsGrounded: hovers ? 0 : 4, wingsOpen: false, landedThisStep: false, landingImpact: 0,
    liquidAir: () => (kind === 'hovercraft' ? 'cushion' : kind === 'jet' ? 'downwash' : null),
    ...(hovers ? {} : { getWheelEffects() { contacts.forEach((c, i) => c.point.set(object.position.x + offsets[i][0], 0, object.position.z + offsets[i][1])); return contacts } }),
    drive(dt: number) { x += speed * dt; object.position.set(x, y, z) },
  }
  object.position.set(x, y, z)
  return v
}

/** Drive a stand-in for two seconds over `terrain` and count the dust it raised. */
function dustRaised(kind: string, terrain: Terrain): number {
  const systems: System[] = [], camera = new T.PerspectiveCamera()
  const game = { scene: new T.Scene(), camera, frames: 0, renderer: { toneMappingExposure: 1 }, add(s: System) { systems.push(s); return s }, remove(s: System) { systems.splice(systems.indexOf(s), 1); s.dispose?.() } } as unknown as Game
  const v = standIn(kind)
  const detach = attachVehicleEffects(game, terrain, v as unknown as Vehicle, { local: true })
  try {
    const world = systems[0] as unknown as { dust: ParticleBatch; update(dt: number): void }
    for (let i = 0; i < 40; i++) { v.drive(0.05); world.update(0.05) }
    return world.dust.emitted
  } finally {
    detach()
  }
}

describe('every registered vehicle goes through the same lookup (#725)', () => {
  it('raises dust over dry sand and none on a cave floor or bare rock', () => {
    const DESERT = 1
    for (const { kind } of VEHICLE_KINDS) {
      expect(dustRaised(kind, ground(DESERT, 'sand')), `${kind} over sand`).toBeGreaterThan(0)
      expect(dustRaised(kind, ground(DESERT, 'sand', true)), `${kind} in a cave`).toBe(0)
      expect(dustRaised(kind, ground(DESERT, 'rock')), `${kind} on bare rock`).toBe(0)
    }
  })
})
