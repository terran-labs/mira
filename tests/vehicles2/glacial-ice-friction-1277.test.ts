/**
 * Glacial snowy terrain and floating ice-sheet friction invariants (#1277).
 *
 * Bugs caught:
 * 1. Glacial snowy/opaline land terrain (`surface.grip.ice`) and floating sea-ice sheets both
 *    defaulted to 0.35 tyre grip (and 0.06 Rapier collider friction), making snowy Glacial hills
 *    too slippery and making it impossible to brake, turn, and stay planted on floating ice sheets.
 * 2. Floating sea-ice sheets must be cleanly distinguishable from Glacial land terrain via
 *    `Terrain.isSeaIceAt` / `surface.grip.seaIce` without altering non-Glacial worlds or elevated
 *    bridges/arches above the ice.
 * 3. A Buggy driving onto a floating ice sheet and braking/turning must stop within a compact
 *    floe footprint and stay finite and upright.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { defaultForChannel, params, surfaceIceGrip, surfaceSeaIceFriction, surfaceSeaIceGrip } from '../../shared/params'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { gripAt, seaIceGrip, surfaceGrip, wetGrip } from '../../src/vehicles/surfaceGrip'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Omega } from '../../src/vehicles/omega/Omega'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { createSeaIceCollider, SEA_ICE_FRICTION } from '../../src/world/terrain/seaIce'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { glacialFieldPhases, LOOK_GLACIAL, sampleGlacialField } from '../../src/world/terrain/glacialFields'
import { classifySurface, SURFACE_KINDS, type SurfaceKind } from '../../src/world/terrain/surface'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import type { Terrain } from '../../src/world/Terrain'
import { makeBed } from '../vehicles/harness'
import { axis, courseChange, ground, pos, resetParams, speed, spawn } from '../vehicles/miraScenarios'

const PREVIOUS_ICE_GRIP = 0.35
const PREVIOUS_SEA_ICE_FRICTION = 0.06

beforeAll(initPhysics)
afterEach(() => {
  ground.surface = undefined
  ground.seaIce = undefined
  resetParams()
})

/** Metres to brake to < 0.5 m/s from v0 on the configured bed surface. */
async function brakeFrom(v0: number): Promise<{ distance: number; seconds: number; allFinite: boolean; minUp: number }> {
  const { bed, b } = await spawn()
  bed.run(1)
  b.input.y = 1
  for (let t = 0; speed(b) < v0 && t < 30; t += FIXED_DT) bed.run(FIXED_DT)
  const p0 = pos(b)
  b.input.y = 0
  b.input.brakes = true
  let t = 0
  let allFinite = true
  let minUp = 1
  while (speed(b) > 0.5 && t < 20) {
    bed.run(FIXED_DT)
    t += FIXED_DT
    const p = b.body.translation()
    const v = b.body.linvel()
    if (!Number.isFinite(p.x + p.y + p.z) || !Number.isFinite(v.x + v.y + v.z)) allFinite = false
    minUp = Math.min(minUp, axis(b, 0, 1, 0).y)
  }
  return { distance: pos(b).distanceTo(p0), seconds: t, allFinite, minUp }
}

describe('Glacial snow terrain and floating ice-sheet friction (#1277)', () => {
  it('registers moderate Glacial snow/ice grip and substantially higher floating ice-sheet grip with #680 parity', () => {
    expect(surfaceIceGrip.def.default).toBeGreaterThan(PREVIOUS_ICE_GRIP)
    expect(surfaceIceGrip.def.default).toBeLessThan(1)
    expect(surfaceGrip.ice.value).toBeCloseTo(surfaceIceGrip.def.default, 6)

    expect(surfaceSeaIceGrip.def.default).toBeGreaterThan(surfaceIceGrip.def.default)
    expect(surfaceSeaIceGrip.def.default).toBeGreaterThanOrEqual(0.8)
    expect(seaIceGrip.value).toBeCloseTo(surfaceSeaIceGrip.def.default, 6)

    expect(surfaceSeaIceFriction.def.default).toBeGreaterThan(PREVIOUS_SEA_ICE_FRICTION * 4)
    expect(surfaceSeaIceFriction.def.default).toBeLessThan(1)
    expect(SEA_ICE_FRICTION).toBeCloseTo(surfaceSeaIceFriction.def.default, 6)

    // Channel parity (#680): beta and production share identical defaults.
    for (const p of [surfaceIceGrip, surfaceSeaIceGrip, surfaceSeaIceFriction]) {
      expect(defaultForChannel(p.def, 'beta')).toBe(p.def.default)
      expect(defaultForChannel(p.def, 'production')).toBe(p.def.default)
    }

    // Non-Glacial surfaces keep their untouched 1.0 default.
    for (const kind of SURFACE_KINDS) {
      if (kind === 'ice') continue
      expect(surfaceGrip[kind].def.default, `surface.grip.${kind}`).toBe(1)
    }
  })

  it('distinguishes Glacial snowy land terrain from floating sea-ice sheets while preserving dry elevated structures and non-Glacial worlds', () => {
    const iceRecipe = PLANETS.find((p) => p.id === 'ice')!
    const data = generateTerrain(526290, settingsForRecipe(iceRecipe), { resolution: 129 })
    const sampler = new HeightSampler(data)
    const phases = glacialFieldPhases(526290)
    const sea = 0

    let landIcePt: { x: number; y: number; z: number } | null = null
    let seaIcePt: { x: number; z: number } | null = null
    const normal = new THREE.Vector3()
    for (let z = -data.size * 0.45; z <= data.size * 0.45 && (!landIcePt || !seaIcePt); z += 24) {
      for (let x = -data.size * 0.45; x <= data.size * 0.45 && (!landIcePt || !seaIcePt); x += 24) {
        const h = sampler.heightAndNormalAt(x, z, normal)
        if (!landIcePt && h > sea + 5 && sampleGlacialField(x, z, data.size, phases) >= 0.75) {
          landIcePt = { x, y: h, z }
        }
        if (!seaIcePt && h < sea - 5) {
          seaIcePt = { x, z }
        }
      }
    }
    expect(landIcePt).not.toBeNull()
    expect(seaIcePt).not.toBeNull()

    const mockGlacial: Terrain = {
      size: data.size,
      heightAt: (x, z) => Math.max(sampler.heightAt(x, z), sea),
      normalAt: (x, z, out) => sampler.normalAt(x, z, out),
      spawnPoint: () => ({ position: new THREE.Vector3(), heading: 0 }),
      surfaceAt: (x, z) => {
        const h = sampler.heightAndNormalAt(x, z, normal)
        if (h < sea) return 'ice'
        return classifySurface({
          look: LOOK_GLACIAL, slope: 1 - normal.y, height: h, sea, lavaSea: false,
          snowHeight: 1e6, volcanic: 0, roadDist: 100, madeRoad: false,
          glacialIce: sampleGlacialField(x, z, data.size, phases),
        })
      },
      groundAt: (x, _y, z) => mockGlacial.surfaceAt!(x, z),
      isSeaIceAt: (x, z, y) => {
        if (y !== undefined && Math.abs(y - sea) > 1.5) return false
        return sampler.heightAt(x, z) < sea
      },
      liquidKindAt: () => null,
      dispose: () => {},
    }

    const landGrip = gripAt(mockGlacial, landIcePt!.x, landIcePt!.z, landIcePt!.y)
    const sheetGrip = gripAt(mockGlacial, seaIcePt!.x, seaIcePt!.z, sea)
    const elevatedOverSheet = gripAt(mockGlacial, seaIcePt!.x, seaIcePt!.z, sea + 8)

    expect(landGrip).toBeCloseTo(surfaceIceGrip.def.default, 6)
    expect(sheetGrip).toBeCloseTo(surfaceSeaIceGrip.def.default, 6)
    expect(sheetGrip).toBeGreaterThan(landGrip)
    // Elevated arch/deck above the frozen sea does not inherit floating sea-ice grip override.
    expect(elevatedOverSheet).toBeCloseTo(surfaceIceGrip.def.default, 6)

    // Wet shelf contact still scales by wetGrip cleanly.
    const wetSheet: Terrain = {
      ...mockGlacial,
      liquidKindAt: () => 'water',
      liquidHeightAt: () => sea,
    }
    expect(gripAt(wetSheet, seaIcePt!.x, seaIcePt!.z, sea - 0.4)).toBeCloseTo(surfaceSeaIceGrip.def.default * wetGrip.value, 6)

    // Non-Glacial terrain (e.g. Alpine grass/snow) stays untouched.
    const alpineTerrain: Terrain = {
      size: 2048,
      heightAt: () => 50,
      normalAt: (_x, _z, out) => out.set(0, 1, 0),
      spawnPoint: () => ({ position: new THREE.Vector3(), heading: 0 }),
      surfaceAt: (): SurfaceKind => 'snow',
      isSeaIceAt: () => false,
      liquidKindAt: () => null,
      dispose: () => {},
    }
    expect(gripAt(alpineTerrain, 0, 0, 50)).toBeCloseTo(1, 6)
  })

  it('Buggy stops measurably shorter on Glacial snow than before and stops/turns sharply on floating ice sheets', async () => {
    // Compare old 0.35 grip vs new Glacial snow (surface.grip.ice) vs new floating ice sheet (surface.grip.seaIce).
    ground.surface = 'ice'
    params.set(surfaceIceGrip.def.id, PREVIOUS_ICE_GRIP)
    const oldIceBrake = await brakeFrom(25)
    const oldIceTurn = await courseChange(25)

    resetParams()
    ground.surface = 'ice'
    const newSnowBrake = await brakeFrom(25)
    const newSnowTurn = await courseChange(25)

    ground.surface = 'ice'
    ground.seaIce = true
    const floeBrake = await brakeFrom(25)
    const floeTurn = await courseChange(25)

    expect(newSnowBrake.allFinite).toBe(true)
    expect(floeBrake.allFinite).toBe(true)
    expect(newSnowBrake.minUp).toBeGreaterThan(0.85)
    expect(floeBrake.minUp).toBeGreaterThan(0.85)

    // Glacial snow terrain: moderately better than old 0.35.
    expect(newSnowBrake.distance).toBeLessThan(oldIceBrake.distance * 0.8)
    expect(newSnowTurn.after1).toBeGreaterThan(oldIceTurn.after1 * 1.15)

    // Floating ice sheet: substantially higher grip than both old 0.35 and Glacial snow land.
    expect(floeBrake.distance).toBeLessThan(oldIceBrake.distance * 0.55)
    expect(floeBrake.distance).toBeLessThan(newSnowBrake.distance * 0.8)
    expect(floeTurn.after1).toBeGreaterThan(oldIceTurn.after1 * 1.4)
    expect(floeTurn.upright).toBeGreaterThan(0.7)
  })

  it('Buggy driving onto a floating ice sheet from land brakes to a stop and carves a turn without sliding off', async () => {
    // 80 m floating ice sheet (z in [-90, -10]) approached from Glacial snow land (z > -10).
    const bed = await makeBed()
    const sheetStartZ = -10
    const sheetEndZ = -90
    bed.terrain.surfaceAt = () => 'ice'
    bed.terrain.isSeaIceAt = (_x, z) => z <= sheetStartZ && z >= sheetEndZ
    const b = bed.add(new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 10), 0))
    b.isLocal = false
    bed.run(1)

    // Accelerate onto the floating ice sheet at ~22 m/s, then brake and turn sharply once on the sheet.
    b.input.y = 1
    let enteredSheet = false
    for (let t = 0; t < 15; t += FIXED_DT) {
      bed.run(FIXED_DT)
      const p = b.body.translation()
      if (p.z <= sheetStartZ - 4 && speed(b) >= 18) {
        enteredSheet = true
        break
      }
    }
    expect(enteredSheet).toBe(true)

    // Brake and steer hard on the floating ice sheet: Buggy must stop cleanly well inside the sheet.
    b.input.y = 0
    b.input.brakes = true
    b.input.x = 1
    let allFinite = true
    for (let t = 0; t < 6 && speed(b) > 0.4; t += FIXED_DT) {
      bed.run(FIXED_DT)
      const p = b.body.translation()
      const v = b.body.linvel()
      if (!Number.isFinite(p.x + p.y + p.z) || !Number.isFinite(v.x + v.y + v.z)) allFinite = false
    }
    const stoppedAt = b.body.translation()
    expect(allFinite).toBe(true)
    expect(speed(b)).toBeLessThan(0.6)
    expect(stoppedAt.z).toBeLessThan(sheetStartZ)
    expect(stoppedAt.z).toBeGreaterThan(sheetEndZ + 20)
    expect(axis(b, 0, 1, 0).y).toBeGreaterThan(0.85)
  })

  it('sea-ice collider uses surface.friction.seaIce and Omega/Cyber wheeled builds stay finite and responsive on floating ice sheets', async () => {
    const iceRecipe = PLANETS.find((p) => p.id === 'ice')!
    const data = generateTerrain(526290, settingsForRecipe(iceRecipe), { resolution: 65 })
    const bed = await makeBed()
    const collider = createSeaIceCollider(bed.game.world, data, 0, 0, 0)
    expect(collider.friction()).toBeCloseTo(surfaceSeaIceFriction.def.default, 5)
    expect(collider.friction()).toBeGreaterThan(PREVIOUS_SEA_ICE_FRICTION * 4)

    bed.terrain.surfaceAt = () => 'ice'
    bed.terrain.isSeaIceAt = () => true
    for (const make of [
      () => new Omega(bed.game, bed.terrain, new THREE.Vector3(-12, 2, 0), 0),
      () => new Cyber(bed.game, bed.terrain, new THREE.Vector3(12, 2, 0), 0),
    ]) {
      const v = bed.add(make())
      v.isLocal = false
      bed.run(1)
      v.input.y = 1
      bed.run(2)
      const peak = Math.hypot(v.body.linvel().x, v.body.linvel().z)
      expect(peak).toBeGreaterThan(8)
      v.input.y = 0
      v.input.brakes = true
      bed.run(2.5)
      const p = v.body.translation()
      const lv = v.body.linvel()
      expect(Number.isFinite(p.x + p.y + p.z + lv.x + lv.y + lv.z)).toBe(true)
      expect(Math.hypot(lv.x, lv.z)).toBeLessThan(peak * 0.35)
    }
  })
})
