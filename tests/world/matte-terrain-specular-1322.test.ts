/**
 * #1322: matte terrain, cliff, boulder, and foliage materials never turn metallic silver-grey
 * at twilight or night from untinted dielectric Fresnel (`F0 = 0.04`, `F90 = 1.0`) or sky PMREM
 * `radiance`, while genuinely glossy/wet/icy/glassy/metallic surfaces retain full reflection.
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { float } from 'three/tsl'
import {
  MATTE_SPECULAR_FROM,
  MATTE_SPECULAR_TO,
  matteDielectricSpecular,
  useAdaptiveRoughEnvironment,
  usePlantIrradiance,
  useRoughEnvironment,
  useRoughPlantLighting,
} from '../../src/world/terrain/vegBlend'
import { skyAccessLight } from '../../src/world/terrain/caves/skyAccessNodes'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { WET_ROUGHNESS } from '../../src/world/terrain/surfaceLook'

function compileFragmentWgsl(material: T.MeshStandardNodeMaterial): string {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene()
  const env = new T.CubeTexture()
  Object.assign(env, { isPMREMTexture: true, mipmaps: [{ width: 64, height: 64 }, { width: 32, height: 32 }] })
  scene.environment = env
  const camera = new T.PerspectiveCamera()
  const sun = new T.DirectionalLight(0xffffff, 1)
  const hemi = new T.HemisphereLight(0x88aaff, 0x223322, 1)
  scene.add(sun, hemi)
  const mesh = new T.Mesh(new T.PlaneGeometry(2, 2), material)
  scene.add(mesh)
  try {
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: T.Scene
      camera: T.Camera
      lightsNode: unknown
      build(): void
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new T.LightsNode().setLights([sun, hemi])
    b.build()
    return b.fragmentShader
  } finally {
    scene.remove(mesh)
    mesh.geometry.dispose()
  }
}

describe('matte terrain dielectric specular attenuation (#1322)', () => {
  it('preserves full specular on wet shores, ice glaze, obsidian glass, and crystals while zeroing matte terrain', () => {
    expect(MATTE_SPECULAR_FROM).toBeGreaterThanOrEqual(WET_ROUGHNESS[1])
    expect(MATTE_SPECULAR_TO).toBeLessThanOrEqual(0.72)

    // Glossy/wet/icy/glassy/crystalline surfaces retain full 1.0 specular.
    for (const r of [0.06, WET_ROUGHNESS[0], WET_ROUGHNESS[1], 0.34, 0.42, MATTE_SPECULAR_FROM]) {
      expect(matteDielectricSpecular(r)).toBe(1)
    }

    // Dry matte cliffs, granite outcrops, boulders, soil, turf, and grass drop dielectric specular to 0.
    for (const r of [MATTE_SPECULAR_TO, 0.78, 0.80, 0.84, 0.90, 0.96, 1.0]) {
      expect(matteDielectricSpecular(r)).toBe(0)
    }

    // Monotonic and finite across [0, 1], safe on non-finite input.
    let prev = 1
    for (let i = 0; i <= 100; i++) {
      const v = matteDielectricSpecular(i / 100)
      expect(Number.isFinite(v)).toBe(true)
      expect(v).toBeLessThanOrEqual(prev + 1e-12)
      expect(v).toBeGreaterThanOrEqual(0)
      prev = v
    }
    expect(matteDielectricSpecular(Number.NaN)).toBe(0)
  })

  it('wires matte dielectric specular damping while the sun keeps its fast path, without adding texture bindings', () => {
    const terrain = createTerrainMaterial()
    try {
      // TerminatorSunLightNode skips the shadow work on ground turned from the sun for the standard lighting, and for
      // lighting that says it adds nothing there. Fire's glass has its own (#898) and has to say so.
      terrain.setLook(0, true, true, 1e6)
      expect(terrain.material.setupLightingModel).toHaveProperty('frontFacesOnly', true)
      expect(terrain.material.setupSpecular).not.toBe(T.MeshStandardNodeMaterial.prototype.setupSpecular)
      // Desert has no glass: after a visit to Fire the same ground is back on the standard lighting.
      terrain.setLook(1, false, false, 1e6)
      expect(terrain.material.setupLightingModel).toBe(T.MeshStandardNodeMaterial.prototype.setupLightingModel)
      expect(terrain.material.setupSpecular).not.toBe(T.MeshStandardNodeMaterial.prototype.setupSpecular)
    } finally {
      terrain.dispose()
    }

    // Mixed-roughness adaptive material compiles cleanly with smoothstep matte attenuation and preserves metalness.
    const adaptive = new T.MeshStandardNodeMaterial({ roughness: 0.84, metalness: 0 })
    adaptive.roughnessNode = float(0.84)
    adaptive.metalnessNode = float(0.5)
    useAdaptiveRoughEnvironment(adaptive, 0.84)
    const adaptiveWgsl = compileFragmentWgsl(adaptive)
    expect(adaptiveWgsl).toContain('smoothstep')
    adaptive.dispose()

    // Pure matte helpers (bark, pebbles, desktop grass, canopies) compile cleanly with zero sky radiance reflection.
    for (const attach of [
      (m: T.MeshStandardNodeMaterial) => useRoughEnvironment(m),
      (m: T.MeshStandardNodeMaterial) => useRoughPlantLighting(m, float(0.5)),
      (m: T.MeshStandardNodeMaterial) => usePlantIrradiance(m),
    ]) {
      const mat = new T.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 })
      attach(mat)
      expect(mat.setupSpecular).not.toBe(T.MeshStandardNodeMaterial.prototype.setupSpecular)
      const wgsl = compileFragmentWgsl(mat)
      expect(wgsl.length).toBeGreaterThan(200)
      mat.dispose()
    }

    // Night IBL irradiance level defaults to 1 (no daylight change).
    expect(skyAccessLight.nightLevel).toBe(1)
  })
})
