import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform, vec3 } from 'three/tsl'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { params } from '../../shared/params'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { Grottos } from '../../src/world/terrain/Grottos'
import { LavaBankRocks } from '../../src/world/terrain/LavaBankRocks'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { tyreMarkAlpha } from '../../src/vehicles/effects/sprites'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { Underwater } from '../../src/world/water/underwater'
import { shaderScopeErrors } from '../lib/shaderScope'

function buildWithShadowFogEnv(
  mesh: THREE.Mesh,
  lang: 'wgsl' | 'glsl',
  f16: boolean,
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
  const terrain = {
    size: 2048,
    heightAt: () => -20,
    liquidKindAt: () => 'water',
    liquidHeightAt: () => 0,
  } as unknown as Terrain
  const banks = createFogBanks(terrain)
  const fogColor = uniform(new THREE.Color(0x6ea0cc))
  const sunDir = new THREE.Vector3(0.4, 0.6, 0.5).normalize()
  const sunCol = new THREE.Color(1, 0.96, 0.9)
  const haze = heightFog(
    fogColor,
    uniform(0.0002),
    { direction: () => sunDir, color: () => sunCol, sky: () => sky.color, fxColor: fogColor },
    banks.input,
  )
  scene.fogNode = weatherFog(haze)
  const uw = new Underwater({ scene, camera } as unknown as Game, terrain)
  const prev = mesh.parent
  scene.add(mesh, sky, sun)
  try {
    const Builder = lang === 'wgsl' ? THREE.WGSLNodeBuilder : THREE.GLSLNodeBuilder
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      fogNode: unknown
      environmentNode: unknown
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky, sun])
    b.fogNode = scene.fogNode
    b.environmentNode = vec3(0.4, 0.5, 0.6)
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
    if (prev) prev.add(mesh)
    uw.dispose()
  }
}

describe('Mobile cave and lava-bank shadows and vehicle trail fog', () => {
  const savedProfile = qualityProfile.value
  const savedLevel = qualityLevel.value

  beforeAll(async () => {
    await initPhysics()
  })

  afterEach(() => {
    params.set(qualityProfile.def.id, savedProfile)
    params.set(qualityLevel.def.id, savedLevel)
  })

  afterAll(() => {
    params.set(qualityProfile.def.id, savedProfile)
    params.set(qualityLevel.def.id, savedLevel)
  })

  it('sets receiveShadow=false on mobile (true on desktop) on Grottos with clean WGSL/GLSL', () => {
    applyPlanet('archipelago', 4)
    params.set(qualityLevel.def.id, 3)
    snapSeaLevel()
    const data = generateTerrain(4, { ...currentTerrainSettings(), spaceBases: 1, arrivalCourt: 1 })
    sealSeam(data)
    const sampler = new HeightSampler(data)
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 2000)

    const bytes: Record<'mobile' | 'desktop', number> = { mobile: 0, desktop: 0 }
    for (const [label, prof, expectedReceive] of [['mobile', 1, false], ['desktop', 2, true]] as const) {
      params.set(qualityProfile.def.id, prof)
      const scene = new THREE.Scene()
      const world = createWorld(9.81)
      const grottos = new Grottos(scene, world, sampler, cam, () => -Infinity, () => false, false)
      try {
        const meshes = [...grottos.precompileMeshes()]
        expect(meshes.length).toBeGreaterThan(0)
        for (const m of meshes) {
          expect(m.receiveShadow).toBe(expectedReceive)
          expect(m.castShadow).toBe(false)
        }
        const sample = meshes[0]
        for (const [lang, f16] of [['wgsl', true], ['wgsl', false], ['glsl', false]] as const) {
          const st = buildWithShadowFogEnv(sample, lang, f16)
          expect(shaderScopeErrors(st.vertex, st.fragment, lang)).toEqual([])
          if (lang === 'wgsl' && f16) bytes[label] = st.fragment.length
        }
      } finally {
        grottos.dispose()
        world.free()
      }
    }
    expect(bytes.mobile).toBeLessThan(bytes.desktop)
  })

  it('sets receiveShadow=false on mobile (true on desktop) on LavaBankRocks with clean WGSL/GLSL', () => {
    const sources = { strips: [], discs: [{ x: 0, z: 0, radius: 4, surface: 1 }], worldSize: 64 }
    const ground = { size: 64, heightAt: () => 0, roadDistanceAt: () => 1e6 }
    const bytes: Record<'mobile' | 'desktop', number> = { mobile: 0, desktop: 0 }

    for (const [label, prof, expectedReceive] of [['mobile', 1, false], ['desktop', 2, true]] as const) {
      params.set(qualityProfile.def.id, prof)
      const scene = new THREE.Scene()
      const rocks = new LavaBankRocks(scene)
      try {
        rocks.rebuild(sources, ground, 1)
        const meshes = [...rocks.precompileMeshes()]
        expect(meshes.length).toBe(2) // fine + coarse
        for (const m of meshes) {
          expect(m.receiveShadow).toBe(expectedReceive)
          expect(m.castShadow).toBe(false)
        }
        const sample = meshes[0]
        for (const [lang, f16] of [['wgsl', true], ['wgsl', false], ['glsl', false]] as const) {
          const st = buildWithShadowFogEnv(sample, lang, f16)
          expect(shaderScopeErrors(st.vertex, st.fragment, lang)).toEqual([])
          if (lang === 'wgsl' && f16) bytes[label] = st.fragment.length
        }
      } finally {
        rocks.dispose()
      }
    }
    expect(bytes.mobile).toBeLessThan(bytes.desktop)
  })

  it('applies shared air to additive and normal vehicle trails with valid WGSL and GLSL (#743)', () => {
    params.set(qualityProfile.def.id, 1)
    for (const additive of [true, false]) {
      const batch = new RibbonBatch(32, undefined, additive, 1, { facing: true })
      try {
        const matA = batch.mesh.material as THREE.MeshBasicNodeMaterial
        const matB = batch.beyond.material as THREE.MeshBasicNodeMaterial
        expect(matA.name).toBe('vehicle-trails')
        expect(matA.fog).toBe(true)
        expect(matB.fog).toBe(true)

        for (const [lang, f16] of [['wgsl', true], ['wgsl', false], ['glsl', false]] as const) {
          const withFog = buildWithShadowFogEnv(batch.mesh, lang, f16)
          expect(shaderScopeErrors(withFog.vertex, withFog.fragment, lang)).toEqual([])

          // Shared air must actually contribute shader code in both blend modes.
          matA.fog = false
          const withoutFog = buildWithShadowFogEnv(batch.mesh, lang, f16)
          matA.fog = true
          expect(withoutFog.fragment.length).toBeLessThan(withFog.fragment.length)
        }
      } finally {
        batch.dispose()
      }
    }
    // Tyre marks keep fog off: they multiply the ground beneath, which already carries the air (#743).
    const marks = new RibbonBatch(32, tyreMarkAlpha, false, 1)
    try {
      const mat = marks.mesh.material as THREE.MeshBasicNodeMaterial
      expect(mat.name).toBe('vehicle-skid-marks')
      expect(mat.fog).toBe(false)
      for (const [lang, f16] of [['wgsl', true], ['wgsl', false], ['glsl', false]] as const) {
        const st = buildWithShadowFogEnv(marks.mesh, lang, f16)
        expect(shaderScopeErrors(st.vertex, st.fragment, lang)).toEqual([])
      }
    } finally {
      marks.dispose()
    }
  })
})
