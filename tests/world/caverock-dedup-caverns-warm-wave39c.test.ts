import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { qualityProfile } from '../../src/core/quality'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { SpringCaves } from '../../src/world/terrain/SpringCaves'
import { NaturalArches } from '../../src/world/terrain/NaturalArches'
import { shaderScopeErrors } from '../lib/shaderScope'

function buildWithShadowLight(
  mesh: THREE.Mesh,
  lang: 'wgsl' | 'glsl',
  f16 = false,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => f16 && feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const sky = new THREE.HemisphereLight()
  const sun = new THREE.DirectionalLight()
  sun.castShadow = true
  const prevParent = mesh.parent
  scene.add(mesh, sky, sun)
  try {
    const Builder = lang === 'wgsl' ? THREE.WGSLNodeBuilder : THREE.GLSLNodeBuilder
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky, sun])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
    if (prevParent) prevParent.add(mesh)
  }
}

describe('cave-rock mobile receiveShadow dedup + Caverns/SpringCaves warmCpuDuringBatch (Wave 39C, #151 / #445)', () => {
  const savedProfile = qualityProfile.value
  const savedCaves = terrainCaves.value

  beforeAll(async () => {
    await initPhysics()
  })

  afterEach(() => {
    params.set(qualityProfile.def.id, savedProfile)
    params.set(terrainCaves.def.id, savedCaves)
  })

  afterAll(() => {
    params.set(qualityProfile.def.id, savedProfile)
    params.set(terrainCaves.def.id, savedCaves)
  })

  it('matches receiveShadow=false on mobile (true on desktop) across SpringCaves, NaturalArches, and Caverns and produces raw byte-identical cave-rock WGSL', () => {
    applyPlanet('volcanic', 4)
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(4, currentTerrainSettings())
    sealSeam(data)
    expect((data.caves ?? []).length).toBeGreaterThanOrEqual(1)
    expect((data.caverns ?? []).length).toBeGreaterThanOrEqual(2)

    const sampler = new HeightSampler(data)

    for (const [profileVal, expectedReceive] of [[1, false], [2, true]] as const) {
      params.set(qualityProfile.def.id, profileVal)
      const scene = new THREE.Scene()
      const world = createWorld(9.81)
      const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 2000)
      const look = createTerrainMaterial()
      const caveRock = createCaveRock(look)
      const caves = new SpringCaves(scene, world, sampler, cam, look, caveRock, true, true)
      const arches = new NaturalArches(scene, world, sampler, cam, look)
      const caverns = new Caverns(scene, world, sampler, cam, look, caveRock, true, true)
      try {
        const warmCave = [...caves.precompileMeshes()][0]
        expect(warmCave).toBeDefined()
        expect(warmCave.name).toBe('spring-cave-warm')
        expect(warmCave.receiveShadow).toBe(expectedReceive)

        const cavernMeshes = [...caverns.precompileMeshes()]
        const cavernRock = cavernMeshes.find(m => m.name === 'cavern-rock-2m')!
        expect(cavernRock).toBeDefined()
        expect(cavernRock.receiveShadow).toBe(expectedReceive)

        for (const archMesh of arches.precompileMeshes()) {
          expect(archMesh.receiveShadow).toBe(expectedReceive)
        }

        // Trigger real welded spring cave build and verify receiveShadow + byte-identical WGSL.
        caves.update(1 / 60)
        const realCave = [...caves.precompileMeshes()].find(m => m.name === 'spring-cave')!
        expect(realCave).toBeDefined()
        expect(realCave.receiveShadow).toBe(expectedReceive)

        if (profileVal === 1) {
          const cavF16 = buildWithShadowLight(cavernRock, 'wgsl', true)
          const caveF16 = buildWithShadowLight(realCave, 'wgsl', true)
          const warmF16 = buildWithShadowLight(warmCave, 'wgsl', true)
          expect(shaderScopeErrors(cavF16.vertex, cavF16.fragment, 'wgsl')).toEqual([])
          expect(shaderScopeErrors(caveF16.vertex, caveF16.fragment, 'wgsl')).toEqual([])
          expect(shaderScopeErrors(warmF16.vertex, warmF16.fragment, 'wgsl')).toEqual([])
          expect(caveF16.vertex).toBe(cavF16.vertex)
          expect(caveF16.fragment).toBe(cavF16.fragment)
          expect(warmF16.vertex).toBe(cavF16.vertex)
          expect(warmF16.fragment).toBe(cavF16.fragment)

          const cavF32 = buildWithShadowLight(cavernRock, 'wgsl', false)
          const caveF32 = buildWithShadowLight(realCave, 'wgsl', false)
          expect(shaderScopeErrors(cavF32.vertex, cavF32.fragment, 'wgsl')).toEqual([])
          expect(caveF32.fragment).toBe(cavF32.fragment)

          const cavGlsl = buildWithShadowLight(cavernRock, 'glsl', false)
          const caveGlsl = buildWithShadowLight(realCave, 'glsl', false)
          expect(shaderScopeErrors(cavGlsl.vertex, cavGlsl.fragment, 'glsl')).toEqual([])
          expect(caveGlsl.fragment).toBe(cavGlsl.fragment)

          for (const archMesh of arches.precompileMeshes()) {
            const aF16 = buildWithShadowLight(archMesh, 'wgsl', true)
            const aGlsl = buildWithShadowLight(archMesh, 'glsl', false)
            expect(shaderScopeErrors(aF16.vertex, aF16.fragment, 'wgsl')).toEqual([])
            expect(shaderScopeErrors(aGlsl.vertex, aGlsl.fragment, 'glsl')).toEqual([])
            break
          }
        }
      } finally {
        caves.dispose()
        arches.dispose()
        caverns.dispose()
        caveRock.dispose()
        look.dispose()
        world.free()
      }
    }
  })

  it('defers non-nearest Caverns far volumes into warmCpuDuringBatch() with precompileMeshes parity and update() safety fallback', async () => {
    applyPlanet('volcanic', 4)
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(4, currentTerrainSettings())
    sealSeam(data)
    const totalCaverns = (data.caverns ?? []).length
    expect(totalCaverns).toBeGreaterThanOrEqual(2)

    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const world = createWorld(9.81)
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 2000)
    const look = createTerrainMaterial()
    const caveRock = createCaveRock(look)

    // Reference eager far build for parity check.
    const eager = new Caverns(new THREE.Scene(), createWorld(9.81), sampler, cam, look, caveRock, true, false)
    const eagerFarTris = eager.stats.far
    const eagerCount = eager.stats.count
    eager.dispose()

    const caverns = new Caverns(scene, world, sampler, cam, look, caveRock, true, true)
    try {
      // Only spawn-nearest cavern is built synchronously at boot.
      expect(caverns.stats.count).toBe(1)
      const preMeshes = [...caverns.precompileMeshes()]
      expect(preMeshes.map(m => m.name)).toContain('cavern-ground-2m')
      expect(preMeshes.map(m => m.name)).toContain('cavern-rock-2m')

      const labels: string[] = []
      await caverns.warmCpuDuringBatch(async (label) => { labels.push(label) })
      expect(labels).toHaveLength(totalCaverns - 1)
      expect(labels.every(l => l === 'Building caverns')).toBe(true)
      expect(caverns.stats.count).toBe(eagerCount)
      expect(caverns.stats.far).toBe(eagerFarTris)

      // Rebuild resets to 1 synchronous cavern, and update() safety fallback flushes the rest if warmCpuDuringBatch was skipped.
      caverns.rebuild()
      expect(caverns.stats.count).toBe(1)
      caverns.update()
      expect(caverns.stats.count).toBe(eagerCount)
      expect(caverns.stats.far).toBe(eagerFarTris)
    } finally {
      caverns.dispose()
      caveRock.dispose()
      look.dispose()
      world.free()
    }
  })

  it('defers spawn-nearest SpringCaves welded hood into warmCpuDuringBatch() with cave-rock warmup mesh and syncColliders fallback', async () => {
    applyPlanet('archipelago', 4)
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(4, currentTerrainSettings())
    sealSeam(data)
    expect((data.caves ?? []).length).toBeGreaterThanOrEqual(2)

    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const world = createWorld(9.81)
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 2000)
    const look = createTerrainMaterial()
    const caveRock = createCaveRock(look)

    const caves = new SpringCaves(scene, world, sampler, cam, look, caveRock, true, true)
    try {
      expect(caves.siteCount).toBe(data.caves!.length)
      expect(caves.builtCount).toBe(0)
      expect(world.colliders.len()).toBe(0)

      // precompileMeshes() yields a valid 1-triangle cave-rock warmup mesh with exact vertex attributes.
      const warmMeshes = [...caves.precompileMeshes()]
      expect(warmMeshes).toHaveLength(1)
      expect(warmMeshes[0].name).toBe('spring-cave-warm')
      expect(warmMeshes[0].material).toBe(caveRock.material)
      expect(warmMeshes[0].geometry.getAttribute('position')).toBeDefined()
      expect(warmMeshes[0].geometry.getAttribute('normal')).toBeDefined()
      expect(warmMeshes[0].geometry.getAttribute('cavernData')).toBeDefined()
      expect(warmMeshes[0].geometry.getAttribute('caveFill')).toBeDefined()
      expect(warmMeshes[0].geometry.getAttribute('caveMouth')).toBeDefined()

      // warmCpuDuringBatch() materializes the spawn-nearest cave + Rapier trimesh and retires the warmup mesh.
      const labels: string[] = []
      await caves.warmCpuDuringBatch(async (label) => { labels.push(label) })
      expect(labels).toEqual(['Building spring caves'])
      expect(caves.builtCount).toBe(1)
      expect(world.colliders.len()).toBe(1)
      const builtMeshes = [...caves.precompileMeshes()]
      expect(builtMeshes).toHaveLength(1)
      expect(builtMeshes[0].name).toBe('spring-cave')

      // Rebuild resets to 0 synchronous caves; syncColliders() safety fallback builds the nearest cave cleanly.
      caves.rebuild()
      expect(caves.builtCount).toBe(0)
      expect(world.colliders.len()).toBe(0)
      const spawn = data.layout.spawns?.[0] ?? { x: 0, z: 0 }
      caves.syncColliders(spawn.x, spawn.z)
      expect(caves.builtCount).toBeGreaterThanOrEqual(1)
      expect(world.colliders.len()).toBeGreaterThanOrEqual(1)
    } finally {
      caves.dispose()
      caveRock.dispose()
      look.dispose()
      world.free()
    }
  })
})
