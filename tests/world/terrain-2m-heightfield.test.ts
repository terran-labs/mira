/**
 * Physical 2 m heightfield, Rapier collider, atlas, and RTIN invariants (#1352 Phase 4).
 *
 * Bugs caught:
 *  - Saved/legacy worlds changing by even 1 ULP when `terrain.gridStep` is omitted (must stay 4 m bit-exact).
 *  - Toroidal wrap seams or Rapier heightfield raycast drift at `cell = 2` (1025x1025 on 2048 m).
 *  - Real-hole chunked colliders, cavity AO radii, clipmap atlas packing, or RTIN Uint16 indices breaking at `cell = 2`.
 *  - Vehicles falling through or producing non-finite poses when driving on `cell = 2` Rapier terrain.
 *  - Phones, tablets, low-RAM devices, or saved worlds accidentally auto-enabling 2 m (4x memory).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainGridStep } from '../../shared/previewParams'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { FIXED_DT, createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { applyStartWorld } from '../../src/core/startWorld'
import { emptyInput } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet, planetById } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, defaultTerrainSettings, recommendedGridStep, terrainCellStep, type TerrainSettings } from '../../src/world/terrain/settings'
import { COLLIDER_MARGIN, colliderMarginFor, createTerrainCollider, createTerrainColliders, recenterTerrainColliders } from '../../src/world/terrain/collider'
import { AO_LEAST, bakeCavity, cavityRadiiFor } from '../../src/world/terrain/cavity'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { buildRtinChunks, chunkCellsFor, maxFinestCellsFor } from '../../src/world/terrain/rtin/rtinMesh'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { insetHoleCells } from '../../src/world/terrain/terrainInsets'
import { createVehicle } from '../../src/vehicles'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

function settingsForRecipe(recipeId: 'ice' | 'alpine', gridStep?: number): TerrainSettings {
  applyPlanet(recipeId, recipeId === 'ice' ? 827566 : 373048, { resetWorld: true, source: 'preset' })
  if (recipeId === 'alpine') {
    for (const [id, val] of Object.entries(ALPINE_SIERRA_SETTINGS)) {
      if (params.get(id)?.def.scope === 'world') params.set(id, val, 'preset')
    }
  }
  const s = currentTerrainSettings()
  if (gridStep === undefined) {
    const legacy = { ...s }
    delete legacy.gridStep
    return legacy
  }
  return { ...s, gridStep }
}

function raycastGround(world: RAPIER.World, x: number, z: number): number | null {
  const hit = world.castRay(new RAPIER.Ray({ x, y: 1200, z }, { x: 0, y: -1, z: 0 }), 2400, true)
  return hit ? 1200 - hit.timeOfImpact : null
}

const bytes = (a: Float32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)

describe('terrain.gridStep saved-world bit-exactness and tiering (#1352)', () => {
  describe.each(['ice', 'alpine'] as const)('%s saved terrain', recipe => {
    const seed = recipe === 'ice' ? 827566 : 373048
    let explicit4: ReturnType<typeof sharedTerrain>

    // One full world per cold build. The settings key distinguishes omitted
    // gridStep from 4, and the summit check below reuses Alpine's 4 m world.
    beforeAll(() => {
      explicit4 = sharedTerrain(seed, settingsForRecipe(recipe, 4))
    })

    it('keeps legacy omitted gridStep bit-identical to explicit 4 m', () => {
      const legacy = sharedTerrain(seed, settingsForRecipe(recipe))
      expect(legacy.heights === explicit4.heights, 'independent heightfields').toBe(false)
      expect(legacy.resolution).toBe(513)
      expect(legacy.cell).toBe(4)
      expect(explicit4.resolution).toBe(513)
      expect(explicit4.cell).toBe(4)
      // Compare every bit without walking 513 x 513 properties per array in Vitest.
      for (const field of ['heights', 'volcanic', 'roadDist'] as const) {
        expect(bytes(legacy[field]).equals(bytes(explicit4[field])), field).toBe(true)
      }
    })
  })

  it('guards phones, tablets, low-RAM, low/medium quality, 4 km worlds, and Node from auto 2 m', () => {
    expect(terrainCellStep(undefined)).toBe(4)
    expect(terrainCellStep({ gridStep: 4 })).toBe(4)
    expect(terrainCellStep({ gridStep: 2 })).toBe(2)

    // Non-browser (Node / automated tests) stays 4 m unless overridden.
    expect(recommendedGridStep({ hasBrowser: false, deviceClass: 'desktop', qualityLevel: 5, deviceMemory: 16 })).toBe(4)
    // Phones and tablets stay 4 m even at Ultra with high RAM.
    expect(recommendedGridStep({ hasBrowser: true, deviceClass: 'phone', qualityLevel: 5, deviceMemory: 16 })).toBe(4)
    expect(recommendedGridStep({ hasBrowser: true, deviceClass: 'tablet', qualityLevel: 5, deviceMemory: 16 })).toBe(4)
    // Low-RAM desktop stays 4 m.
    expect(recommendedGridStep({ hasBrowser: true, deviceClass: 'desktop', qualityLevel: 5, deviceMemory: 4 })).toBe(4)
    // Low / Medium quality desktop stays 4 m.
    expect(recommendedGridStep({ hasBrowser: true, deviceClass: 'desktop', qualityLevel: 2, deviceMemory: 16 })).toBe(4)
    // 4 km worlds stay 4 m by default (64 MiB atlas protection).
    expect(recommendedGridStep({ hasBrowser: true, deviceClass: 'desktop', qualityLevel: 5, deviceMemory: 16, planetSize: 2 })).toBe(4)
    // High-RAM desktop at High/Cinematic/Ultra (<= 2 km) selects 2 m.
    expect(recommendedGridStep({ hasBrowser: true, deviceClass: 'desktop', qualityLevel: 3, deviceMemory: 8, planetSize: 1 })).toBe(2)
    expect(recommendedGridStep({ hasBrowser: true, deviceClass: 'desktop', qualityLevel: 5, hardwareConcurrency: 8, planetSize: 1 })).toBe(2)
    // Explicit URL overrides always win.
    expect(recommendedGridStep({ override: 2, hasBrowser: false, deviceClass: 'phone', qualityLevel: 0, deviceMemory: 2 })).toBe(2)
    expect(recommendedGridStep({ override: 4, hasBrowser: true, deviceClass: 'desktop', qualityLevel: 5, deviceMemory: 16 })).toBe(4)
  })

  it('honours ?gridStep=2 and ?gridStep=4 in applyStartWorld while never auto-tainting fresh rooms or legacy links', () => {
    // Fresh visits and fresh planet creations stay at 4 m by default even on a 16 GiB Desktop Ultra
    // browser so Desktop hosts never push world-scoped 2 m grids onto joining phones or low-RAM clients.
    const prevWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = {}
    try {
      applyStartWorld(new URLSearchParams(''), null)
      expect(terrainGridStep.value).toBe(4)

      applyPlanet('ice', 827566, { fresh: true, source: 'preset' })
      expect(terrainGridStep.value).toBe(4)
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWindow
    }

    applyStartWorld(new URLSearchParams('planet=ice&seed=827566'), null)
    expect(terrainGridStep.value).toBe(4)

    applyStartWorld(new URLSearchParams('planet=ice&seed=827566&gridStep=2'), null)
    expect(terrainGridStep.value).toBe(2)

    applyStartWorld(new URLSearchParams('world=ice.827566~terrain.gridStep=2&gridStep=4'), null)
    expect(terrainGridStep.value).toBe(4)

    // Switching to another planet without resetWorld never leaks gridStep=2.
    applyPlanet(planetById('alpine')!.id, 373048, { source: 'preset' })
    expect(terrainGridStep.value).toBe(4)
  })
})

describe('physical 2 m heightfield invariants (Glacial 827566 & Alpine 373048)', () => {
  it('generates a seamless 1025x1025 world with valid wrap, Rapier parity, cavity, atlas, and RTIN', () => {
    const data = generateTerrain(827566, settingsForRecipe('ice', 2))
    expect(data.size).toBe(2048)
    expect(data.resolution).toBe(1025)
    expect(data.cell).toBe(2)
    expect(data.heights.length).toBe(1025 * 1025)

    // Seam continuity and wrap parity.
    sealSeam(data)
    const sampler = new HeightSampler(data)
    const nA = new THREE.Vector3(), nB = new THREE.Vector3()
    for (const [x, z] of [[126.5, -529.1], [-1023.2, 412.7], [511.4, 1023.6], [0.3, -0.7]]) {
      const h0 = sampler.heightAt(x, z)
      const hWrap = sampler.heightAt(x + data.size, z - data.size)
      expect(Number.isFinite(h0)).toBe(true)
      expect(Math.abs(h0 - hWrap)).toBeLessThan(1e-4)
      sampler.normalAt(x, z, nA)
      sampler.normalAt(x + data.size, z - data.size, nB)
      expect(nA.distanceTo(nB)).toBeLessThan(1e-4)
    }

    // Physical scaling constants preserve world metres.
    expect(colliderMarginFor(4)).toBe(COLLIDER_MARGIN)
    expect(colliderMarginFor(2)).toBe(64)
    expect(cavityRadiiFor(2)).toEqual([[4, 0.3], [10, 0.4], [24, 0.3]])
    expect(chunkCellsFor(2)).toBe(128)
    expect(maxFinestCellsFor(2)).toBe(8)

    // Single Rapier heightfield collider matches HeightSampler across interior and wrapped margin.
    const world = createWorld(9.81)
    createTerrainCollider(world, data, 0, 0)
    world.step()
    const probes: [number, number][] = [
      [126.5, -529.1],
      [data.layout.spawns[0].x, data.layout.spawns[0].z],
      [-1050.25, 312.75], // inside 128 m wrapped margin beyond -1024
      [1088.5, -420.5],   // inside 128 m wrapped margin beyond +1024
      [215.3, 1060.8],    // inside 128 m wrapped margin beyond +1024 Z
    ]
    for (const [px, pz] of probes) {
      const hitY = raycastGround(world, px, pz)
      expect(hitY).not.toBeNull()
      expect(Math.abs(hitY! - sampler.heightAt(px, pz))).toBeLessThan(0.05)
    }

    // Real-hole chunked colliders + recenter preserve Rapier parity at 2 m.
    const holeWorld = createWorld(9.81)
    applyRealHoleOpenings(data)
    let colliders = createTerrainColliders(holeWorld, data, 0, 0)
    holeWorld.step()
    for (const [px, pz] of [[126.5, -529.1], [-1050.25, 312.75], [1088.5, -420.5]] as [number, number][]) {
      const hitY = raycastGround(holeWorld, px, pz)
      expect(hitY).not.toBeNull()
      expect(Math.abs(hitY! - sampler.heightAt(px, pz))).toBeLessThan(0.05)
    }
    colliders = recenterTerrainColliders(holeWorld, colliders, data, 1024, 0)
    holeWorld.step()
    const shiftedHit = raycastGround(holeWorld, 1100.5, -200.25)
    expect(shiftedHit).not.toBeNull()
    expect(Math.abs(shiftedHit! - sampler.heightAt(1100.5, -200.25))).toBeLessThan(0.05)

    // Cavity bake stays bounded and finite on 1024x1024.
    const cav = bakeCavity(data)
    expect(cav.n).toBe(1024)
    for (let i = 0; i < cav.ao.length; i += 257) {
      expect(cav.ao[i]).toBeGreaterThanOrEqual(AO_LEAST - 1e-5)
      expect(cav.ao[i]).toBeLessThanOrEqual(1 + 1e-5)
      expect(cav.cavity[i]).toBeGreaterThanOrEqual(-1 - 1e-5)
      expect(cav.cavity[i]).toBeLessThanOrEqual(1 + 1e-5)
    }

    // ClipmapField packs 1024x1024 RGBA32F (16 MiB) with exact uniforms.
    const field = new ClipmapField()
    field.update(data)
    expect(field.atlas.image.width).toBe(1024)
    expect(field.atlas.image.height).toBe(1024)
    expect(field.atlas.image.data!.byteLength).toBe(1024 * 1024 * 4 * 4)
    expect(field.invCell.value).toBeCloseTo(0.5, 6)
    expect(field.invPeriod.value).toBeCloseTo(1 / 1024, 8)
    field.dispose()

    // RTIN builds 64 chunks (256 m each) with valid Uint16Array indices.
    const rtin = buildRtinChunks(data, [8, 4, 2, 1], insetHoleCells(data))
    expect(rtin.chunks.length).toBe(64)
    for (const ch of rtin.chunks) {
      expect(ch.levels.length).toBe(4)
      for (const lv of ch.levels) {
        const vCount = lv.positions.length / 3
        expect(vCount).toBeLessThanOrEqual(65535)
        expect(lv.indices.every(index => index < vCount), 'RTIN indices fit the vertex buffer').toBe(true)
      }
    }
  }, 60_000)

  it('keeps Alpine rev 2 geomorphology macro-heights consistent and finite at 2 m', () => {
    const d4 = sharedTerrain(373048, settingsForRecipe('alpine', 4))
    const d2 = generateTerrain(373048, settingsForRecipe('alpine', 2))
    expect(d2.resolution).toBe(1025)
    expect(d2.cell).toBe(2)
    let finite = true
    for (let i = 0; i < d2.heights.length; i += 97) {
      if (!Number.isFinite(d2.heights[i])) { finite = false; break }
    }
    expect(finite).toBe(true)
    // Macro summit height should stay close to the 4 m Alpine rev 2 mountain range (no 4x pyramid distortion).
    let max4 = -Infinity, max2 = -Infinity
    for (let i = 0; i < d4.heights.length; i++) if (d4.heights[i] > max4) max4 = d4.heights[i]
    for (let i = 0; i < d2.heights.length; i++) if (d2.heights[i] > max2) max2 = d2.heights[i]
    expect(Math.abs(max2 - max4)).toBeLessThan(25)
  }, 60_000)

  it('drives a Buggy stably over 2 m Rapier terrain with zero fall-through or NaNs', () => {
    // 512 m tile at 2 m (257x257) with gentle rolling dunes for fast deterministic drive check.
    const settings: TerrainSettings = { ...defaultTerrainSettings(), kind: 1, look: 1, dry: 1, duneHeight: 6, cragDensity: 0.12, planetSize: 0, gridStep: 2 }
    const data = generateTerrain(4242, settings, { size: 512 })
    expect(data.resolution).toBe(257)
    expect(data.cell).toBe(2)
    sealSeam(data)
    const sampler = new HeightSampler(data)

    const world = createWorld(9.81)
    createTerrainCollider(world, data, 0, 0)
    world.step()

    const spawn = data.layout.spawns[0]
    const startY = sampler.heightAt(spawn.x, spawn.z)
    const inputState = emptyInput()
    const game = { world, scene: new THREE.Scene(), input: { state: inputState } } as unknown as Game
    const terrain = {
      size: data.size,
      heightAt: (x: number, z: number) => sampler.heightAt(x, z),
      normalAt: (x: number, z: number, out: THREE.Vector3) => sampler.normalAt(x, z, out),
      spawnPoint: () => ({ position: new THREE.Vector3(spawn.x, startY + 1.2, spawn.z), heading: 0 }),
      dispose() {},
    } as unknown as Terrain

    const buggy = createVehicle(game, terrain, 'buggy', new THREE.Vector3(spawn.x, startY + 1.2, spawn.z))
    // Settle for 0.6 s, then drive forward for 3 s.
    for (let i = 0; i < 36; i++) {
      buggy.fixedUpdate(FIXED_DT)
      world.step()
      buggy.postPhysics(FIXED_DT)
    }
    const afterSettle = buggy.body.translation()
    inputState.y = 1
    for (let i = 0; i < 180; i++) {
      buggy.fixedUpdate(FIXED_DT)
      world.step()
      buggy.postPhysics(FIXED_DT)
      const p = buggy.body.translation()
      expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true)
      const groundY = sampler.heightAt(p.x, p.z)
      expect(p.y).toBeGreaterThan(groundY - 0.5)
    }
    const end = buggy.body.translation()
    const travelled = Math.hypot(end.x - afterSettle.x, end.z - afterSettle.z)
    expect(travelled).toBeGreaterThan(8)
  }, 60_000)
})
