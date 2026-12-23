/**
 * #809: Sky limb-shaft stand-in textures must use LinearFilter + RepeatWrapping so Three.js WebGPU
 * compiles hardware-filtered textureSampleLevel() instead of unfiltered integer textureLoad().
 *
 * Bug caught: blankHalf and blankByte in src/world/sky/atmoNodes.ts omitted magFilter/minFilter
 * and wrapS/wrapT, inheriting DataTexture's default NearestFilter + ClampToEdgeWrapping. When
 * AlienSkyMesh compiled its WGSL shader before setAtmoShadeMaps() attached the live terrainShade
 * and weatherMap textures, WGSLNodeBuilder.isUnfilterable() returned true and permanently baked
 * unfiltered textureLoad() into the sky-dome pipeline, projecting giant 8 m square texels and
 * concentric unjittered arcs across the alpine sky.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { getAtmoShadeMaps, setAtmoShadeMaps } from '../../src/world/sky/atmoNodes'
import { skyLimbShafts } from '../../shared/previewParams'
import { skyViewLut } from '../../src/world/sky/skyParams'

const saved = params.snapshot('all')
afterAll(() => {
  setAtmoShadeMaps(null, null)
  params.applySnapshot(saved)
})

function buildSkyFragmentWgsl(): string {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const sky = new AlienSkyMesh()
  scene.add(sky)
  try {
    const b = new T.WGSLNodeBuilder(sky, renderer) as unknown as {
      scene: T.Scene
      camera: T.Camera
      lightsNode: unknown
      build(): void
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new T.LightsNode().setLights([])
    b.build()
    return b.fragmentShader
  } finally {
    scene.remove(sky)
    ;(sky.material as T.Material).dispose()
    sky.geometry.dispose()
  }
}

describe('sky limb-shaft stand-in filtering (#809)', () => {
  it('initializes both limb-shaft stand-in DataTextures with LinearFilter and RepeatWrapping', () => {
    setAtmoShadeMaps(null, null)
    const { shade, weather } = getAtmoShadeMaps()
    for (const tex of [shade, weather]) {
      expect(tex.magFilter).toBe(T.LinearFilter)
      expect(tex.minFilter).toBe(T.LinearFilter)
      expect(tex.wrapS).toBe(T.RepeatWrapping)
      expect(tex.wrapT).toBe(T.RepeatWrapping)
      expect(tex.generateMipmaps).toBe(false)
    }
  })

  it('compiles sky-dome WGSL with filtered textureSampleLevel instead of textureLoad before live maps bind', () => {
    setAtmoShadeMaps(null, null)
    params.set(skyViewLut.def.id, 0)
    params.set(skyLimbShafts.def.id, 1)
    const wgsl = buildSkyFragmentWgsl()
    expect(wgsl).not.toContain('textureLoad(')
    const sampleLevels = wgsl.match(/textureSampleLevel\(/g) ?? []
    expect(sampleLevels.length).toBeGreaterThanOrEqual(4)
    const sampledTextures = [...wgsl.matchAll(/var\s+\w+\s*:\s*texture_/g)]
    const samplers = [...wgsl.matchAll(/var\s+\w+\s*:\s*sampler\b/g)]
    expect(sampledTextures.length).toBeLessThanOrEqual(16)
    expect(samplers.length).toBeLessThanOrEqual(16)
  })
})
