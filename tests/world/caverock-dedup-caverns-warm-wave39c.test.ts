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

describe('cave-rock mobile receiveShadow dedup + Caverns warmCpuDuringBatch (Wave 39C, #151 / #445)', () => {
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

  it('compiles cave rock for caverns and arches on the phone profile in WGSL and GLSL', () => {
    applyPlanet('volcanic', 4)
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(4, currentTerrainSettings())
    sealSeam(data)
    expect((data.caves ?? []).length).toBeGreaterThanOrEqual(1)
    expect((data.caverns ?? []).length).toBeGreaterThanOrEqual(2)

    const sampler = new HeightSampler(data)

    for (const profileVal of [1, 2] as const) {
      params.set(qualityProfile.def.id, profileVal)
      const scene = new THREE.Scene()
      const world = createWorld(9.81)
      const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 2000)
      const look = createTerrainMaterial()
      const caveRock = createCaveRock(look)
      const arches = new NaturalArches(scene, world, sampler, cam, look)
      const caverns = new Caverns(scene, world, sampler, cam, look, caveRock, true, true)
      try {
        const cavernMeshes = [...caverns.precompileMeshes()]
        const cavernRock = cavernMeshes.find(m => m.name === 'cavern-rock-2m')!
        expect(cavernRock).toBeDefined()


        if (profileVal === 1) {
          const cavF16 = buildWithShadowLight(cavernRock, 'wgsl', true)
          expect(shaderScopeErrors(cavF16.vertex, cavF16.fragment, 'wgsl')).toEqual([])

          const cavF32 = buildWithShadowLight(cavernRock, 'wgsl', false)
          expect(shaderScopeErrors(cavF32.vertex, cavF32.fragment, 'wgsl')).toEqual([])

          const cavGlsl = buildWithShadowLight(cavernRock, 'glsl', false)
          expect(shaderScopeErrors(cavGlsl.vertex, cavGlsl.fragment, 'glsl')).toEqual([])

          for (const archMesh of arches.precompileMeshes()) {
            const aF16 = buildWithShadowLight(archMesh, 'wgsl', true)
            const aGlsl = buildWithShadowLight(archMesh, 'glsl', false)
            expect(shaderScopeErrors(aF16.vertex, aF16.fragment, 'wgsl')).toEqual([])
            expect(shaderScopeErrors(aGlsl.vertex, aGlsl.fragment, 'glsl')).toEqual([])
            break
          }
        }
      } finally {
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

    let leaves = false
    const caverns = new Caverns(scene, world, sampler, cam, look, caveRock, true, true)
    caverns.holdFarFlush = () => leaves
    try {
      // Only spawn-nearest cavern is built synchronously at boot.
      expect(caverns.stats.count).toBe(1)
      const preMeshes = [...caverns.precompileMeshes()]
      expect(preMeshes.map(m => m.name)).toContain('cavern-ground-2m')
      expect(preMeshes.map(m => m.name)).toContain('cavern-rock-2m')

      const labels: string[] = []
      await caverns.warmCpuDuringBatch(async (label) => { labels.push(label) })
      expect(labels.length).toBeGreaterThan(0)
      expect(labels.every(l => l === 'Building caverns')).toBe(true)
      expect(caverns.stats.count).toBe(eagerCount)
      expect(caverns.stats.far).toBe(eagerFarTris)

      // Rebuild resets to 1 synchronous cavern, and update() safety fallback flushes the rest if warmCpuDuringBatch was skipped.
      caverns.rebuild()
      expect(caverns.stats.count).toBe(1)
      caverns.update()
      expect(caverns.stats.count).toBe(eagerCount)
      expect(caverns.stats.far).toBe(eagerFarTris)

      // While the world's rebuild does it a slice at a time, update() leaves it alone. A cover that goes
      // early finds a cavern half made: that one must not be missing from the world for good.
      leaves = true
      caverns.rebuild()
      const slices = caverns.slowSteps(0)
      for (let i = 0; i < 3; i++) slices.next()
      caverns.update()
      expect(caverns.stats.count).toBe(1)
      leaves = false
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
})
