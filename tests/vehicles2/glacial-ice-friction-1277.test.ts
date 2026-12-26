/** Glacial land, the frozen sea and floating slabs must drive differently (#1277, #1403). */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { defaultForChannel, surfaceIceGrip, surfaceIceSlabGrip, surfaceIceSlabFriction, surfaceSeaIceFriction, surfaceSeaIceGrip } from '../../shared/params'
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
import { axis, ground, pos, resetParams, speed, spawn } from '../vehicles/miraScenarios'

beforeAll(initPhysics)
afterEach(() => {
  ground.surface = undefined
  ground.seaIce = undefined
  resetParams()
})

/** Metres to brake to < 0.5 m/s from v0 on the configured bed surface. */
async function brakeFrom(v0: number, slab = false): Promise<{ distance: number; seconds: number; allFinite: boolean; minUp: number }> {
  const { bed, b } = await spawn()
  if (slab) bed.terrain.slabGripAt = () => 1
  bed.run(1)
  b.input.y = 1
  for (let t = 0; speed(b) < v0 && t < 30; t += FIXED_DT) bed.run(FIXED_DT)
  expect(speed(b)).toBeGreaterThanOrEqual(v0)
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
  expect(speed(b)).toBeLessThanOrEqual(0.5)
  return { distance: pos(b).distanceTo(p0), seconds: t, allFinite, minUp }
}

describe('Glacial snow terrain and frozen sea-ice friction (#1277)', () => {
  it('keeps slabs grippier than snow and the frozen sea slicker on both channels', () => {
    expect(surfaceGrip.ice.value).toBeCloseTo(surfaceIceGrip.def.default, 6)
    expect(seaIceGrip.value).toBeLessThan(surfaceIceGrip.value)
    expect(surfaceIceGrip.value).toBeLessThan(surfaceIceSlabGrip.value)
    expect(SEA_ICE_FRICTION).toBeLessThan(surfaceIceSlabFriction.value)
    for (const p of [surfaceIceGrip, surfaceSeaIceGrip, surfaceSeaIceFriction, surfaceIceSlabGrip, surfaceIceSlabFriction]) {
      expect(defaultForChannel(p.def, 'beta')).toBe(p.def.default)
      expect(defaultForChannel(p.def, 'production')).toBe(p.def.default)
    }

    // Non-Glacial surfaces keep their untouched 1.0 default.
    for (const kind of SURFACE_KINDS) {
      if (kind === 'ice') continue
      expect(surfaceGrip[kind].def.default, `surface.grip.${kind}`).toBe(1)
    }
  })

  it('distinguishes Glacial snowy land terrain from fixed sea-ice sheets while preserving dry elevated structures and non-Glacial worlds', () => {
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
    expect(sheetGrip).toBeLessThan(landGrip)
    // Elevated arch/deck above the frozen sea does not inherit fixed sea-ice grip override.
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

  it('a Buggy braking from the same speed slides farther on the sheet than on snow or a slab', async () => {
    ground.surface = 'ice'
    const snow = await brakeFrom(20)
    const slab = await brakeFrom(20, true)
    ground.seaIce = true
    const sheet = await brakeFrom(20)
    for (const stop of [snow, slab, sheet]) {
      expect(stop.allFinite).toBe(true)
      expect(stop.minUp).toBeGreaterThan(0.85)
    }
    expect(sheet.distance).toBeGreaterThan(snow.distance)
    expect(snow.distance).toBeGreaterThan(slab.distance)
  })

  it('Buggy driving onto a floating slab from land brakes to a stop and carves a turn without sliding off', async () => {
    // 80 m floating slab (z in [-90, -10]) approached from Glacial snow land (z > -10).
    const bed = await makeBed()
    const slabStartZ = -10
    const slabEndZ = -90
    bed.terrain.surfaceAt = () => 'ice'
    bed.terrain.slabGripAt = (_x, _y, z) => z <= slabStartZ && z >= slabEndZ ? 1 : 0
    const b = bed.add(new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 10), 0))
    b.isLocal = false
    bed.run(1)

    // Accelerate onto the floating slab at ~22 m/s, then brake and turn sharply once on the slab.
    b.input.y = 1
    let enteredSlab = false
    for (let t = 0; t < 15; t += FIXED_DT) {
      bed.run(FIXED_DT)
      const p = b.body.translation()
      if (p.z <= slabStartZ - 4 && speed(b) >= 18) {
        enteredSlab = true
        break
      }
    }
    expect(enteredSlab).toBe(true)

    // Brake and steer hard on the floating slab: Buggy must stop cleanly well inside the slab.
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
    expect(Math.abs(stoppedAt.x)).toBeGreaterThan(0.1)
    expect(stoppedAt.z).toBeLessThan(slabStartZ)
    expect(stoppedAt.z).toBeGreaterThan(slabEndZ + 20)
    expect(axis(b, 0, 1, 0).y).toBeGreaterThan(0.85)
  })

  it('sea-ice collider uses surface.friction.seaIce and Omega/Cyber wheeled builds stay finite and responsive on the frozen sea', async () => {
    const iceRecipe = PLANETS.find((p) => p.id === 'ice')!
    const data = generateTerrain(526290, settingsForRecipe(iceRecipe), { resolution: 65 })
    const bed = await makeBed()
    const collider = createSeaIceCollider(bed.game.world, data, 0, 0, 0)
    expect(collider.friction()).toBeCloseTo(surfaceSeaIceFriction.def.default, 5)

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
      expect(peak).toBeGreaterThan(0)
      v.input.y = 0
      v.input.brakes = true
      bed.run(2.5)
      const p = v.body.translation()
      const lv = v.body.linvel()
      expect(Number.isFinite(p.x + p.y + p.z + lv.x + lv.y + lv.z)).toBe(true)
      expect(Math.hypot(lv.x, lv.z)).toBeLessThan(peak)
    }
  })
})
