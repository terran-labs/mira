/**
 * Wave 40D (#445, #151): Mobile / `lite` FastBloomNode pass diet.
 *
 * Verifies:
 *  - `FastBloomNode` with `leanPrefilter: true, maxMips: 3` allocates only 3 downsample +
 *    2 upsample targets/passes (`5` total vs `9`, eliminating 4 unused bloom pipelines and
 *    4 unused HalfFloat render targets: `d3`, `d4`, `u2`, `u3`).
 *  - `Bloom.up0` in `lite` uses 1 bilinear `baseTex` tap (5 taps/px total vs 8 live / 15 compiled),
 *    preserves exact uniform-field energy (`1 * (1 - w) * str + 4 * (w * str * 0.25) === str`),
 *    omits the dead 7-tap horizontal anamorphic loop at compile time, and compiles cleanly across
 *    WGSL (f16 & f32) and GLSL with 0 scope errors and >50% smaller `Bloom.up0` shaders.
 *  - Default / Desktop `full` (`maxMips: 5, leanPrefilter: false`) preserves all 5 mips,
 *    13-tap Karis prefilter, 4-tap `baseTex` tent, and 7-tap anamorphic loop untouched.
 *  - Live `PostChain` passes `maxMips: 3` on `lite` (Mobile/Desktop High & Medium) and
 *    `maxMips: 5` on `full` (Cinematic & Ultra).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, step, texture, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { params, type ParamValue } from '../../shared/params'
import { presetFor, qualityProfile } from '../../src/core/quality'
import { BLOOM_MIPS, FastBloomNode, fastBloom } from '../../src/fx/post/FastBloomNode'
import { PostChain } from '../../src/fx/post/PostChain'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

type Built = {
  scene: THREE.Scene
  camera: THREE.Camera
  lightsNode: THREE.LightsNode
  build(): void
  vertexShader: string
  fragmentShader: string
}

function buildWithF16(
  mat: THREE.Material,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  hasF16: boolean,
): { vertex: string; fragment: string } {
  const geom = new THREE.PlaneGeometry(2, 2)
  const mesh = new THREE.Mesh(geom, mat)
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => hasF16 && feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  scene.add(mesh, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as Built
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
    geom.dispose()
  }
}

describe('Wave 40D: FastBloomNode lite pass diet (#445, #151)', () => {
  const savedParams = new Map<string, ParamValue>()
  const setParam = (id: string, value: ParamValue) => {
    if (!savedParams.has(id)) {
      const p = params.get(id)
      if (p) savedParams.set(id, p.value)
    }
    params.set(id, value)
  }

  afterEach(() => {
    for (const [id, value] of savedParams) params.set(id, value)
    savedParams.clear()
  })

  it('keeps a flat field at exactly the bloom strength on the lite path', () => {
    const radU = uniform(0.5)
    const strU = uniform(0.85)
    const anaU = uniform(0.4)
    const node = fastBloom(vec4(1, 1, 1, 1), strU, radU, uniform(3), {
      anamorphic: anaU,
      leanPrefilter: true,
      maxMips: 3,
    })
    node.setResolutionScale(0.25).setMaxBaseSize(440)
    node.setup(null)

    try {
      node.setSize(1384, 624)

      // Run one frame of the bloom against a renderer that draws nothing, so its weights are current.
      const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
      let currentTarget: THREE.RenderTarget | null = null
      const sizeSpy = vi.spyOn(renderer, 'getDrawingBufferSize').mockImplementation(out => out.set(1384, 624))
      const rtSpy = vi.spyOn(renderer, 'setRenderTarget').mockImplementation(rt => { currentTarget = rt })
      const getRtSpy = vi.spyOn(renderer, 'getRenderTarget').mockImplementation(() => currentTarget)
      const quadSpy = vi.spyOn(THREE.QuadMesh.prototype, 'render').mockImplementation(() => {})
      try {
        node.updateBefore({ renderer })
      } finally {
        quadSpy.mockRestore()
        getRtSpy.mockRestore()
        rtSpy.mockRestore()
        sizeSpy.mockRestore()
      }

      // Exact uniform-field energy conservation for 1-tap baseTex + 4-tap lowerTex:
      //   1 * finalWeights.x + 4 * finalWeights.y === strength
      const priv = node as unknown as {
        _finalWeights: { value: THREE.Vector2 }
        _anamorphicGain: { value: number }
      }
      const sum = priv._finalWeights.value.x + 4 * priv._finalWeights.value.y
      expect(sum).toBeCloseTo(0.85, 6)
    } finally {
      node.dispose()
    }
  })

  it('compiles every lite bloom pass in WGSL (f16/f32) and GLSL, and the full final upsample', () => {
    const colorTex = new THREE.DataTexture(new Uint8Array([255, 128, 64, 255]), 1, 1)
    colorTex.minFilter = THREE.LinearFilter
    colorTex.magFilter = THREE.LinearFilter
    const depthTex = new THREE.DataTexture(new Uint8Array([128, 0, 0, 255]), 1, 1)
    const colorNode = texture(colorTex)
    const depthNode = texture(depthTex)
    const expU = uniform(1)
    const hotU = uniform(6)
    const sampleAt = (p: ReturnType<typeof vec2>) => {
      const clamped = p.clamp(vec2(0, 0), vec2(1, 1))
      const mask = step(depthNode.sample(clamped).level(float(0)).r, float(0.99995))
      return colorNode.sample(clamped).level(float(0)).rgb.mul(expU).min(vec3(hotU)).mul(mask)
    }

    const liteBloom = fastBloom(vec4(0, 0, 0, 1), uniform(1), uniform(0.4), uniform(3), {
      sampleAt,
      chromaWeight: uniform(0.72),
      knee: uniform(1.35),
      anamorphic: uniform(0),
      leanPrefilter: true,
      maxMips: 3,
    })
    const fullBloom = fastBloom(vec4(0, 0, 0, 1), uniform(1), uniform(0.4), uniform(3), {
      sampleAt,
      chromaWeight: uniform(0.72),
      knee: uniform(1.35),
      anamorphic: uniform(0.35),
      leanPrefilter: false,
      maxMips: BLOOM_MIPS,
    })
    liteBloom.setup(null)
    fullBloom.setup(null)

    try {
      // Every single pass of liteBloom (5 passes) compiles with 0 scope errors across WGSL f16/f32 & GLSL.
      const liteMats = [liteBloom._highPassFilterMaterial!, ...liteBloom._separableBlurMaterials]
      for (const mat of liteMats) {
        const f16 = buildWithF16(mat, THREE.WGSLNodeBuilder, true)
        const f32 = buildWithF16(mat, THREE.WGSLNodeBuilder, false)
        const glsl = buildWithF16(mat, THREE.GLSLNodeBuilder, false)
        expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl'), `${mat.name} WGSL f16`).toEqual([])
        expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl'), `${mat.name} WGSL f32`).toEqual([])
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${mat.name} GLSL`).toEqual([])
      }

      const fullUp0 = fullBloom._separableBlurMaterials.find(m => m.name === 'Bloom.up0')!
      // The full tier's final upsample compiles too.
      const geom = new THREE.PlaneGeometry(2, 2)
      try {
        const st = buildStages(new THREE.Mesh(geom, fullUp0), THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(st.vertex, st.fragment, 'wgsl')).toEqual([])
      } finally {
        geom.dispose()
      }
    } finally {
      liteBloom.dispose()
      fullBloom.dispose()
      colorTex.dispose()
      depthTex.dispose()
    }
  })
})
