/**
 * Regression invariants for #1210 ("Moving the sea level in play builds the sea-bed stones' look on the spot"):
 *
 * 1. Stepping sea level across [-1, +0.5, -2.5, +1.5] m on Glacial (seed 526290) and a warm sea
 *    (Archipelago, seed 17) retires dropped benthic meshes through retire() instead of disposing
 *    them directly, so rebuilt benthic-rock patches share the already-compiled benthic-stone pipeline.
 * 2. Every benthic patch and warm stand-in stays within Three.js r187's 8-vertex-buffer sharing limit
 *    (geometry attributes + instanceMatrix + instanceColor + previousInstanceMatrix <= 8), so
 *    canReferenceInstanceData stays true and rebuilt meshes never allocate object-specific pipelines.
 * 3. Even when a water world has 0 planted patches at initial sea level (or after sea is lowered),
 *    precompileMeshes() and precompileQualityMeshes() still yield a benthic-rock stand-in (and coral
 *    on warm seas) so raising sea level later in play never compiles a stone shader on the spot.
 * 4. Switching quality profile (desktop <-> mobile) syncs receiveShadow on live patches and warm
 *    stand-ins so a subsequent sea-level rebuild never splits the pipeline key mid-play.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, worldLavaAltitude } from '../../shared/params'
import { createWorld, initPhysics } from '../../src/core/physics'
import { qualityProfile } from '../../src/core/quality'
import { RETIRE_FRAMES, clearRetired, freeRetired } from '../../src/core/retire'
import { applyPlanet } from '../../src/world/planets'
import { setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { BenthicReef } from '../../src/world/terrain/BenthicReef'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

const MAX_VERTEX_BUFFERS = 8
const SEA_STEPS = [-1, 0.5, -2.5, 1.5] as const

const savedSea = worldLavaAltitude.value
const savedProfile = qualityProfile.value

beforeAll(initPhysics)
afterAll(() => {
  setSeaClock()
  params.set(worldLavaAltitude.def.id, savedSea, 'local')
  snapSeaLevel()
  params.set(qualityProfile.def.id, savedProfile, 'local')
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  clearRetired()
})

function collectInstanced(root: THREE.Object3D): THREE.InstancedMesh[] {
  const out: THREE.InstancedMesh[] = []
  root.traverse(o => { if (o instanceof THREE.InstancedMesh) out.push(o) })
  return out
}

function assertShareableVertexBuffers(mesh: THREE.InstancedMesh): void {
  const geomAttrs = Object.keys(mesh.geometry.attributes).length
  // Match Three.js r187 Instance.js canReferenceInstanceData with motion vectors (needsPreviousData = true).
  const instanceBuffers = 1 + (mesh.instanceColor !== null ? 1 : 0) + 1
  expect(
    geomAttrs + instanceBuffers,
    `${mesh.name} (${Object.keys(mesh.geometry.attributes).join(', ')}) must fit within ${MAX_VERTEX_BUFFERS} vertex buffers to share pipelines`,
  ).toBeLessThanOrEqual(MAX_VERTEX_BUFFERS)
}

describe('#1210 sea-bed stones shader warmup across sea-level moves', () => {
  it.each([
    ['Glacial', 'ice', 526290],
    ['Archipelago', 'archipelago', 17],
  ] as const)('%s (%s, seed %d): stepping sea level retires old stone patches without direct dispose and keeps shareable buffers', (_label, planet, seed) => {
    applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
    params.set(worldLavaAltitude.def.id, 0, 'local')
    snapSeaLevel()
    params.set(qualityProfile.def.id, 2, 'local') // desktop
    clearRetired()

    const data = sharedTerrain(seed, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const world = createWorld(9.81)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 2000)
    const reef = new BenthicReef(scene, world, sampler, camera, true, true)
    try {
      // Deferred precompile yields eligible warm stand-ins with shareable vertex layouts.
      const deferredWarm = [...reef.precompileMeshes()] as THREE.InstancedMesh[]
      expect(deferredWarm.length).toBeGreaterThan(0)
      const deferredNames = deferredWarm.map(m => m.name)
      expect(deferredNames).toContain('benthic-rock')
      if (planet === 'ice') expect(deferredNames).toEqual(['benthic-rock'])
      else expect(deferredNames).toContain('benthic-coral')
      for (const mesh of deferredWarm) assertShareableVertexBuffers(mesh)

      // Initial build retires warm stand-ins instead of disposing them synchronously.
      const warmDisposed = new Set<THREE.Object3D>()
      for (const mesh of deferredWarm) mesh.addEventListener('dispose', () => { warmDisposed.add(mesh) })
      reef.rebuild()
      expect(warmDisposed.size, 'warm stand-ins must wait for retire() so rebuilt stones inherit their pipeline').toBe(0)
      for (let i = 0; i < RETIRE_FRAMES; i++) freeRetired({})

      // Step sea level through the four #1210 checkpoints.
      let t = 10
      setSeaClock(() => t)
      for (const step of SEA_STEPS) {
        const before = collectInstanced(scene)
        expect(before.some(m => m.name === 'benthic-rock')).toBe(true)
        const disposedEarly = new Set<THREE.Object3D>()
        for (const m of before) m.addEventListener('dispose', () => { disposedEarly.add(m) })

        params.set(worldLavaAltitude.def.id, step, 'local')
        t += 5 // past GLIDE_SECONDS so sea settles cleanly
        reef.update()

        expect(disposedEarly.size, `sea=${step}m must retire dropped stone patches, never dispose synchronously`).toBe(0)
        const after = collectInstanced(scene)
        expect(after.some(m => m.name === 'benthic-rock')).toBe(true)
        for (const m of after) assertShareableVertexBuffers(m)
        for (let i = 0; i < RETIRE_FRAMES; i++) freeRetired({})
      }
    } finally {
      setSeaClock()
      reef.dispose()
      world.free()
    }
  }, 60_000)

  it('yields benthic-rock warm stand-in even when built with 0 patches at shallow sea level and syncs receiveShadow on profile switch', () => {
    applyPlanet('ice', 526290, { nameSeed: 1, fresh: true })
    params.set(qualityProfile.def.id, 2, 'local') // desktop
    clearRetired()

    const base = sharedTerrain(526290, currentTerrainSettings())
    // Shallow terrain where initial sea=0 produces 0 benthic patches (depth < 9 m everywhere),
    // but raising sea level later crosses 9 m and plants benthic-rock for the first time.
    const shallow = { ...base, heights: new Float32Array(base.heights.length).fill(-2) }
    const sampler = new HeightSampler(shallow)
    const world = createWorld(9.81)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 2000)
    params.set(worldLavaAltitude.def.id, 0, 'local')
    snapSeaLevel()

    const reef = new BenthicReef(scene, world, sampler, camera, true, false)
    try {
      expect(reef.count).toBe(0)
      const entryMeshes = [...reef.precompileMeshes()] as THREE.InstancedMesh[]
      const qualityMeshes = [...reef.precompileQualityMeshes()] as THREE.InstancedMesh[]
      expect(entryMeshes.map(m => m.name)).toEqual(['benthic-rock'])
      expect(qualityMeshes.map(m => m.name)).toEqual(['benthic-rock'])
      expect(entryMeshes[0].receiveShadow).toBe(true)
      assertShareableVertexBuffers(entryMeshes[0])

      // Switching profile to mobile syncs receiveShadow on the warm stand-in so later sea-level
      // rebuilds match the warmed pipeline key.
      params.set(qualityProfile.def.id, 1, 'local') // mobile
      reef.update()
      const mobileWarm = [...reef.precompileQualityMeshes()] as THREE.InstancedMesh[]
      expect(mobileWarm[0].receiveShadow).toBe(false)
    } finally {
      reef.dispose()
      world.free()
    }
  }, 60_000)
})
