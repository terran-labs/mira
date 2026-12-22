import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { createWorld, initPhysics } from '../../src/core/physics'
import { bicubicElevation } from '../../src/world/terrain/bicubic'
import { createTerrainCollider, createTerrainColliders, recenterTerrainColliders } from '../../src/world/terrain/collider'
import { generateTerrain } from '../../src/world/terrain/generate'
import { magmaGeyserForce, sampleMagmaGeyser } from '../../src/world/terrain/geysers'
import { lavaSurfaceAt, liquidFlowAt, riverSpeed, riverStripAt, type LavaFeatures } from '../../src/world/terrain/lava'
import { bankAt, LavaBankField, type BankHit, type BankSources } from '../../src/world/terrain/lavaBanks'
import { createTerrainMeshes } from '../../src/world/terrain/mesh'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { createSeaIceCollider } from '../../src/world/terrain/seaIce'
import { defaultTerrainSettings, KIND_ALPINE, KIND_VOLCANIC } from '../../src/world/terrain/settings'
import { materializationPointOf, spawnPointAt } from '../../src/world/terrain/spawn'
import { sampleGrid } from '../../src/world/terrain/surface'
import { requestTerrain, type TerrainWorkerLike } from '../../src/world/terrain/terrainWorkerClient'
import { Chimneys } from '../../src/world/terrain/thermalVents'

describe('Terrain worker, collider, mesh, hydrology, lava, banks, geysers, vents, and spawn edge guards', () => {
  it('requestTerrain ignores mismatched keys, sanitizes invalid timeoutMs, and settles at most once', async () => {
    const target = new EventTarget()
    let posted: unknown[] = []
    const worker: TerrainWorkerLike = {
      postMessage(msg) { posted.push(msg) },
      addEventListener(type, fn) { target.addEventListener(type, fn) },
      removeEventListener(type, fn) { target.removeEventListener(type, fn) },
    }
    const settings = defaultTerrainSettings()
    const promise = requestTerrain(worker, 'world-b', 42, settings, Number.NaN)
    expect(posted).toHaveLength(1)

    // Stale reply for an earlier world switch must be ignored.
    target.dispatchEvent(Object.assign(new Event('message'), { data: { key: 'world-a', failed: 'stale' } }))
    // Matching reply settles cleanly; subsequent error events are ignored.
    const fakeData = { seed: 42 } as never
    target.dispatchEvent(Object.assign(new Event('message'), { data: { key: 'world-b', data: fakeData, seam: 0, ms: 12 } }))
    target.dispatchEvent(Object.assign(new Event('error'), { message: 'late error' }))

    const res = await promise
    expect('data' in res && res.data === fakeData).toBe(true)
  })

  it('guards non-finite coordinates in collider creation/recenter, seaIce collider, mesh heightAt/updateLod, sampleGrid, and bicubicElevation', async () => {
    await initPhysics()
    const settings = { ...defaultTerrainSettings(), kind: KIND_VOLCANIC, planetSize: 1024 }
    const data = generateTerrain(7, settings, { size: 512, resolution: 129 })
    sealSeam(data)
    const world = createWorld(9.81)

    try {
      const col = createTerrainCollider(world, data, Number.NaN, Number.POSITIVE_INFINITY)
      expect(col.isValid()).toBe(true)
      expect(Number.isFinite(col.translation().x) && Number.isFinite(col.translation().z)).toBe(true)

      const cols = createTerrainColliders(world, data, Number.NaN, Number.NaN)
      expect(cols.length).toBeGreaterThan(0)
      const recentered = recenterTerrainColliders(world, cols, data, Number.NaN, Number.NaN)
      expect(recentered.length).toBe(cols.length)
      expect(recentered.every(c => c.isValid())).toBe(true)

      const ice = createSeaIceCollider(world, data, Number.NaN, Number.NEGATIVE_INFINITY, Number.NaN)
      expect(ice.isValid()).toBe(true)
      expect(Number.isFinite(ice.translation().x) && Number.isFinite(ice.translation().y) && Number.isFinite(ice.translation().z)).toBe(true)
    } finally {
      world.free()
    }

    const mat = new THREE.MeshBasicMaterial()
    const meshes = createTerrainMeshes(data, mat)
    try {
      expect(Number.isFinite(meshes.heightAt(Number.NaN, Number.NaN))).toBe(true)
      expect(Number.isFinite(meshes.heightAt(-1e12, 1e12))).toBe(true)
      const half = data.size * 0.5
      expect(meshes.heightAt(-half, 0)).toBeCloseTo(meshes.heightAt(half, 0), 4)
      expect(meshes.heightAt(0, -half)).toBeCloseTo(meshes.heightAt(0, half), 4)

      meshes.setLodDistances(Number.NaN, Number.NaN)
      meshes.updateLod(new THREE.Vector3(Number.NaN, 10, Number.POSITIVE_INFINITY))
      for (const child of meshes.group.children) {
        expect(Number.isFinite(child.position.x) && Number.isFinite(child.position.z)).toBe(true)
      }
    } finally {
      meshes.dispose()
      mat.dispose()
    }

    expect(sampleGrid(data, data.volcanic, Number.NaN, 0)).toBe(0)
    expect(sampleGrid(data, data.roadDist, 0, Number.POSITIVE_INFINITY)).toBe(0)
    expect(bicubicElevation(data, Number.NaN, 10)).toBe(0)
    expect(bicubicElevation(data, 10, Number.NEGATIVE_INFINITY)).toBe(0)
  })

  it('guards non-finite inputs in magma geysers, lava rivers/flow, lavaBanks, thermal vents, and spawn headings', () => {
    const settings = { ...defaultTerrainSettings(), kind: KIND_VOLCANIC, dry: 0 }
    const data = generateTerrain(1, settings, { size: 512, resolution: 129 })
    sealSeam(data)
    const sampler = new HeightSampler(data)

    // Geysers: reject Infinity cadence/strength, and never write NaN scatter into out when x/z is NaN at lakeSurface.
    expect(sampleMagmaGeyser(data, 10, Number.POSITIVE_INFINITY, 1)).toBeNull()
    expect(sampleMagmaGeyser(data, 10, 18, Number.POSITIVE_INFINITY)).toBeNull()
    const lake = data.lava.lake
    if (lake) {
      // Find an active eruption timestamp for this seed.
      let activeT = 0
      for (let t = 0; t < 60; t += 0.25) {
        const g = sampleMagmaGeyser(data, t, 18, 1)
        if (g && g.intensity > 0.2) { activeT = t; break }
      }
      const out = { x: 0, y: 0, z: 0 }
      expect(magmaGeyserForce(data, activeT, Number.NaN, lake.surface, Number.NaN, out, 18, 1)).toBe(false)
      expect(out).toEqual({ x: 0, y: 0, z: 0 })
    }

    // Lava strips, surface, flow, and speed: never return bogus finite elevation or NaN flow on NaN inputs.
    const pts = [
      { x: 0, y: 20, z: 0 },
      { x: 10, y: 18, z: 0 },
      { x: 20, y: 15, z: 0 },
    ]
    const lava: LavaFeatures = {
      lake: { x: 0, z: 0, radius: 10, surface: 25, floor: 20 },
      pools: [],
      rivers: [{
        points: pts,
        width: 8,
        pool: { x: 20, z: 0, radius: 8, surface: 15 },
        drops: [],
        bounds: { minX: 0, maxX: 20, minZ: -4, maxZ: 4 },
      }],
    }
    expect(riverStripAt(pts, 4, Number.NaN, Number.NaN)).toBe(-Infinity)
    expect(riverStripAt(pts, 0, 5, 0)).toBe(-Infinity)
    expect(lavaSurfaceAt(lava, Number.NaN, Number.NaN, -100, [pts])).toBe(-100)
    expect(riverSpeed(Number.NaN, 12)).toBeGreaterThanOrEqual(0)
    expect(Number.isFinite(riverSpeed(0.2, Number.NaN))).toBe(true)
    const flow = { x: 9, z: 9 }
    liquidFlowAt(lava, Number.NaN, 0, 12, flow)
    expect(flow).toEqual({ x: 0, z: 0 })

    // Lava banks: bankAt returns false on NaN, and LavaBankField.update ignores non-finite camera coords.
    const sources: BankSources = {
      discs: [{ x: 0, z: 0, radius: 10, surface: 5 }],
      strips: [{ points: pts, half: 4 }],
      worldSize: 512,
    }
    const hit: BankHit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
    expect(bankAt(sources, Number.NaN, Number.NaN, 12, hit)).toBe(false)
    expect(bankAt(sources, 0, 0, Number.NaN, hit)).toBe(false)
    const bankField = new LavaBankField()
    bankField.setSources(sources)
    expect(bankField.update(Number.NaN, Number.POSITIVE_INFINITY, 1)).toBe(0)
    bankField.dispose()

    // Thermal vents: Chimneys.update ignores non-finite eye without uploading NaN matrices.
    const scene = new THREE.Scene()
    const stone = new THREE.MeshStandardNodeMaterial()
    const chimneys = new Chimneys(scene, stone)
    chimneys.update([{ x: 0, y: -15, z: 0, height: 3 }], { x: Number.NaN, z: 0 }, sampler, true)
    expect(chimneys.uploadCount).toBe(0)
    chimneys.dispose()
    stone.dispose()

    // Spawn: NaN slot index never crashes, and volcano heading wraps across +-half seam.
    const nanSpot = spawnPointAt(sampler, Number.NaN)
    expect(Number.isFinite(nanSpot.x) && Number.isFinite(nanSpot.y) && Number.isFinite(nanSpot.z) && Number.isFinite(nanSpot.heading)).toBe(true)
    const matSpot = materializationPointOf(sampler)
    expect(Number.isFinite(matSpot.heading)).toBe(true)

    // Verify wrap-seam heading when pad and volcano sit on opposite sides of the +-half seam.
    const seamSampler = {
      data: {
        ...data,
        size: 1024,
        alpineAscent: undefined,
        spaceBases: [],
        inlandLakes: [],
        settings: { ...data.settings, kind: KIND_VOLCANIC, look: 4, alpineRevision: 0 },
        layout: {
          ...data.layout,
          volcano: { ...data.layout.volcano, x: 490, z: 0 },
          spawns: [{ ...data.layout.spawns[0], x: -490, z: 0 }],
        },
      },
      heightAt: () => 14,
    } as unknown as HeightSampler
    // Shortest wrapped vector from pad (-490, 0) to volcano (+490, 0) on size 1024 is dx = -44 (West, -X),
    // so heading (-sin h, -cos h) pointing -X has sin h = +1 -> heading = +PI/2.
    expect(materializationPointOf(seamSampler).heading).toBeCloseTo(Math.PI / 2, 5)
    expect(spawnPointAt(seamSampler, 0).heading).toBeCloseTo(Math.PI / 2, 5)
  })

  it('preserves deterministic finite terrain generation across volcanic, ice, and alpine worlds', () => {
    for (const [kind, look, seed] of [
      [KIND_VOLCANIC, 0, 1],
      [KIND_ALPINE, 4, 1],
      [KIND_ALPINE, 2, 4],
    ] as const) {
      const settings = { ...defaultTerrainSettings(), kind, look, planetSize: 1024 }
      const a = generateTerrain(seed, settings, { size: 512, resolution: 129 })
      const b = generateTerrain(seed, settings, { size: 512, resolution: 129 })
      expect(a.heights.every(Number.isFinite)).toBe(true)
      expect(a.heights).toEqual(b.heights)
    }
  })
})
