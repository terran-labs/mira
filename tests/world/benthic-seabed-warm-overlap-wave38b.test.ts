/**
 * Wave 38B (#151): Overlap BenthicReef and SeabedLife patch population with async
 * shader compilation via deferInitialRebuild + warmCpuDuringBatch(), keeping default
 * constructors 100% synchronous and precompileMeshes() material/layout sets identical.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { params } from '../../shared/params'
import { crystalTranslucency } from '../../shared/previewParams'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { PLANETS } from '../../src/world/planetRecipes'
import { BenthicReef } from '../../src/world/terrain/BenthicReef'
import { SeabedLife } from '../../src/world/terrain/SeabedLife'
import { validateShaderMesh } from '../lib/shaderScope'

beforeAll(async () => {
  await initPhysics()
})

const prevSeaKind = worldSeaKind.value
const prevCrystal = crystalTranslucency.value

afterEach(() => {
  params.set(worldSeaKind.def.id, prevSeaKind)
  params.set(crystalTranslucency.def.id, prevCrystal)
})

function presetData(presetId: 'archipelago' | 'volcanic', seed = 4) {
  const preset = PLANETS.find(p => p.id === presetId)!
  const base = defaultTerrainSettings()
  const v = preset.values as Record<string, number>
  const data = generateTerrain(seed, {
    ...base,
    kind: v['terrain.kind'] ?? base.kind,
    look: v['terrain.look'] ?? base.look,
    dry: v['terrain.dry'] ?? base.dry,
    landShare: v['terrain.landShare'] ?? base.landShare,
    volcanoHeight: v['terrain.volcanoHeight'] ?? base.volcanoHeight,
    massifStyle: v['terrain.massifStyle'] ?? base.massifStyle,
  })
  return { data, seaKind: v['world.seaKind'] ?? 1 }
}

function materialSignature(meshes: readonly THREE.Mesh[]): string[] {
  const names = new Set<string>()
  for (const m of meshes) {
    const mat = m.material as THREE.Material
    const attrs = Object.keys(m.geometry.attributes).sort().join(',')
    names.add(`${mat.name}|${attrs}`)
  }
  return [...names].sort()
}

describe('Wave 38B: BenthicReef + SeabedLife warmCpuDuringBatch overlap (#151)', () => {
  it('keeps default constructors synchronous while deferInitialRebuild skips ctor work and matches precompileMeshes() exactly', async () => {
    const { data, seaKind } = presetData('archipelago', 4)
    params.set(worldSeaKind.def.id, seaKind)
    params.set(crystalTranslucency.def.id, 0)

    const worldA = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const worldB = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const sceneA = new THREE.Scene()
    const sceneB = new THREE.Scene()
    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.5, 500)
    cam.position.set(0, 12, 0)
    const sampler = new HeightSampler(data)

    const eagerReef = new BenthicReef(sceneA, worldA, sampler, cam, true)
    const eagerSeabed = new SeabedLife(sceneA, sampler, cam, worldA, null)
    const deferredReef = new BenthicReef(sceneB, worldB, sampler, cam, true, true)
    const deferredSeabed = new SeabedLife(sceneB, sampler, cam, worldB, null, true)

    try {
      // Default constructors populate immediately.
      expect(eagerReef.count).toBeGreaterThan(0)
      expect(eagerSeabed.cobbleCount + eagerSeabed.grassCount + eagerSeabed.kelpCount + eagerSeabed.fishCount).toBeGreaterThan(0)
      expect(eagerSeabed.sites.length).toBeGreaterThan(0)

      // Deferred constructors skip all layout & patch population at boot.
      expect(deferredReef.count).toBe(0)
      expect(deferredSeabed.cobbleCount).toBe(0)
      expect(deferredSeabed.grassCount).toBe(0)
      expect(deferredSeabed.kelpCount).toBe(0)
      expect(deferredSeabed.fishCount).toBe(0)
      expect(deferredSeabed.sites.length).toBe(0)

      // precompileMeshes() before warmCpuDuringBatch yields the exact same material + vertex-layout set!
      const eagerReefPre = [...eagerReef.precompileMeshes()]
      const deferredReefPre = [...deferredReef.precompileMeshes()]
      expect(materialSignature(deferredReefPre)).toEqual(materialSignature(eagerReefPre))

      const eagerSeabedPre = [...eagerSeabed.precompileMeshes()]
      const deferredSeabedPre = [...deferredSeabed.precompileMeshes()]
      expect(materialSignature(deferredSeabedPre)).toEqual(materialSignature(eagerSeabedPre))

      // Every deferred warmup placeholder compiles cleanly in WebGPU WGSL and WebGL2 GLSL.
      for (const m of [...deferredReefPre, ...deferredSeabedPre]) {
        expect(validateShaderMesh(m), m.name).toEqual([])
      }

      // Calling syncColliders before warmCpuDuringBatch records position without forcing eager build.
      deferredReef.syncColliders(0, 0)
      deferredSeabed.syncColliders(0, 0)
      expect(deferredReef.count).toBe(0)
      expect(deferredSeabed.sites.length).toBe(0)

      // warmCpuDuringBatch() populates identically to eager construction and yields cleanly.
      const yields: string[] = []
      await deferredReef.warmCpuDuringBatch(async label => { yields.push(label) })
      await deferredSeabed.warmCpuDuringBatch(async label => { yields.push(label) })
      expect(yields).toEqual(['Benthic reef', 'Seabed life'])

      expect(deferredReef.count).toBe(eagerReef.count)
      expect(deferredSeabed.cobbleCount).toBe(eagerSeabed.cobbleCount)
      expect(deferredSeabed.grassCount).toBe(eagerSeabed.grassCount)
      expect(deferredSeabed.kelpCount).toBe(eagerSeabed.kelpCount)
      expect(deferredSeabed.seaweedCount).toBe(eagerSeabed.seaweedCount)
      expect(deferredSeabed.lanternCount).toBe(eagerSeabed.lanternCount)
      expect(deferredSeabed.fishCount).toBe(eagerSeabed.fishCount)
      expect(deferredSeabed.sites).toEqual(eagerSeabed.sites)
    } finally {
      eagerReef.dispose()
      eagerSeabed.dispose()
      deferredReef.dispose()
      deferredSeabed.dispose()
      worldA.free()
      worldB.free()
    }
  })

  it('includes crystal warmup mesh when crystalTranslucency is enabled and auto-completes on update() if warmCpuDuringBatch is skipped', () => {
    const { data, seaKind } = presetData('archipelago', 4)
    params.set(worldSeaKind.def.id, seaKind)
    params.set(crystalTranslucency.def.id, 1)

    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const scene = new THREE.Scene()
    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.5, 500)
    cam.position.set(0, 12, 0)
    const sampler = new HeightSampler(data)

    const reef = new BenthicReef(scene, world, sampler, cam, true, true)
    const seabed = new SeabedLife(scene, sampler, cam, world, null, true)
    try {
      const preNames = [...reef.precompileMeshes()].map(m => (m.material as THREE.Material).name)
      expect(preNames).toContain('benthic-crystal')
      for (const m of reef.precompileMeshes()) expect(validateShaderMesh(m), m.name).toEqual([])

      // Without warmCpuDuringBatch(), update() falls back cleanly and populates both systems.
      reef.update()
      seabed.update(0.016)
      expect(reef.count).toBeGreaterThan(0)
      expect(seabed.sites.length).toBeGreaterThan(0)
      expect(seabed.kelpCount + seabed.fishCount).toBeGreaterThan(0)
    } finally {
      reef.dispose()
      seabed.dispose()
      world.free()
    }
  })

  it('yields zero precompile warmup meshes on dry/lava worlds', () => {
    const { data, seaKind } = presetData('volcanic', 4)
    params.set(worldSeaKind.def.id, seaKind)

    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const scene = new THREE.Scene()
    const sampler = new HeightSampler(data)

    const reef = new BenthicReef(scene, world, sampler, undefined, true, true)
    const seabed = new SeabedLife(scene, sampler, undefined, world, null, true)
    try {
      expect([...reef.precompileMeshes()]).toEqual([])
      expect([...seabed.precompileMeshes()]).toEqual([])
    } finally {
      reef.dispose()
      seabed.dispose()
      world.free()
    }
  })
})
