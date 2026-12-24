import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, step, texture, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { params, type ParamValue } from '../../shared/params'
import { presetCell, presetFor, qualityProfile } from '../../src/core/quality'
import { PostChain } from '../../src/fx/post/PostChain'
import { evalBloomSoftKnee, evalKaris5Tap, fastBloom } from '../../src/fx/post/FastBloomNode'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

function buildWgslF16(mesh: THREE.Mesh): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  scene.add(mesh, sky)
  try {
    const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
  }
}

describe('Mobile High lite post diet (Wave 38A, #445 / #151)', () => {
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

  it('disables post.underwaterFocus on Mobile High while keeping Desktop High and Mobile Cinematic enabled', () => {
    expect(presetCell('post.underwaterFocus', 3, 'mobile')).toBe(0)
    expect(presetCell('post.underwaterFocus', 3, 'desktop')).toBeUndefined()
    expect(presetCell('post.underwaterFocus', 4, 'mobile')).toBeUndefined()
    expect(presetCell('post.underwaterFocus', 5, 'mobile')).toBeUndefined()

    const mobileHigh = presetFor(3, 'mobile')
    const desktopHigh = presetFor(3, 'desktop')
    const mobileCinematic = presetFor(4, 'mobile')
    expect(mobileHigh['post.underwaterFocus']).toBe(0)
    expect(Number(desktopHigh['post.underwaterFocus'])).toBeGreaterThan(0)
    expect(Number(mobileCinematic['post.underwaterFocus'])).toBeGreaterThan(0)
  })

  it('omits focus passes on Mobile High lite PostChain and gates RCAS behind depth < 0.99995 in WGSL (f32/f16) and GLSL', () => {
    setParam(qualityProfile.def.id, 1)
    for (const [id, value] of Object.entries(presetFor(3, 'mobile'))) setParam(id, value)
    setParam('post.sharpen', 0.45)

    const renderer = new THREE.WebGPURenderer({ canvas: { width: 551, height: 1144 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null, backend: { device: {} } })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 551 / 1144, 0.1, 2000)
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const chain = new PostChain(
      { quality: { postTier: 'lite', getQualityState: () => ({ level: 3 }) } },
      { sunDirection: new THREE.Vector3(0.4, 0.5, 0.7) },
    )
    const geom = new THREE.PlaneGeometry(2, 2)
    const matF32 = new THREE.NodeMaterial()
    const matF16 = new THREE.NodeMaterial()
    const matGlsl = new THREE.NodeMaterial()
    try {
      chain.render(renderer, scene, camera)
      const built = (chain as unknown as {
        built: {
          pipeline: THREE.RenderPipeline
          focusTex: unknown
          focusHorizontal: unknown
          mantaFocus: unknown
        }
      }).built
      expect(built.focusTex).toBeNull()
      expect(built.focusHorizontal).toBeNull()
      expect(built.mantaFocus).toBeUndefined()

      const outputNode = (built.pipeline as unknown as { outputNode: THREE.Node }).outputNode
      matF32.fragmentNode = outputNode
      matF16.fragmentNode = outputNode
      matGlsl.fragmentNode = outputNode

      const wgslF32 = buildStages(new THREE.Mesh(geom, matF32), THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(wgslF32.vertex, wgslF32.fragment, 'wgsl')).toEqual([])
      expect(wgslF32.fragment).toContain('< 0.99995')
      expect(wgslF32.fragment).toContain('-0.22')

      const wgslF16 = buildWgslF16(new THREE.Mesh(geom, matF16))
      expect(shaderScopeErrors(wgslF16.vertex, wgslF16.fragment, 'wgsl')).toEqual([])
      const rcasCall = wgslF16.fragment.lastIndexOf('rcasCombineF16(')
      expect(rcasCall).toBeGreaterThan(0)
      const rcasWindow = wgslF16.fragment.slice(Math.max(0, rcasCall - 800), rcasCall)
      expect(rcasWindow).toContain('< 0.99995')

      const glsl = buildStages(new THREE.Mesh(geom, matGlsl), THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
      expect(glsl.fragment).toContain('< 0.99995')
      expect(glsl.fragment).toContain('-0.22')
    } finally {
      matF32.dispose()
      matF16.dispose()
      matGlsl.dispose()
      geom.dispose()
      chain.dispose()
      renderSpy.mockRestore()
    }
  })

  it('compiles FastBloomNode leanPrefilter (5-tap) cleanly in WGSL (f32/f16) and GLSL, cutting 13 taps to 5 while preserving uniform energy and Karis firefly suppression', () => {
    const threshold = 3.0
    const knee = 1.35
    const chroma = 0.72

    // Uniform 5-tap field preserves exact soft-knee energy (weights 0.5 + 4 * 0.125 === 1.0).
    const expected = evalBloomSoftKnee(5.2, 5.2, 5.2, threshold, knee, chroma)
    const uniform5 = evalKaris5Tap(
      [[5.2, 5.2, 5.2], [5.2, 5.2, 5.2], [5.2, 5.2, 5.2], [5.2, 5.2, 5.2], [5.2, 5.2, 5.2]],
      threshold,
      knee,
      chroma,
    )
    expect(uniform5[0]).toBeCloseTo(expected[0], 4)
    expect(uniform5[1]).toBeCloseTo(expected[1], 4)
    expect(uniform5[2]).toBeCloseTo(expected[2], 4)

    // Single diagonal subpixel firefly spike is heavily suppressed by Karis 1/(1+peak) weighting.
    const firefly5 = evalKaris5Tap(
      [[0, 0, 0], [40, 40, 40], [0, 0, 0], [0, 0, 0], [0, 0, 0]],
      threshold,
      knee,
      chroma,
    )
    expect(firefly5[0]).toBeLessThan(0.18)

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

    const fullBloom = fastBloom(vec4(0, 0, 0, 1), uniform(1), uniform(0.4), uniform(3), {
      sampleAt,
      chromaWeight: uniform(chroma),
      knee: uniform(knee),
      anamorphic: uniform(0),
      leanPrefilter: false,
    })
    const leanBloom = fastBloom(vec4(0, 0, 0, 1), uniform(1), uniform(0.4), uniform(3), {
      sampleAt,
      chromaWeight: uniform(chroma),
      knee: uniform(knee),
      anamorphic: uniform(0),
      leanPrefilter: true,
    })
    fullBloom.setup(null)
    leanBloom.setup(null)

    const geom = new THREE.PlaneGeometry(2, 2)
    try {
      const fullWgsl = buildStages(new THREE.Mesh(geom, fullBloom._highPassFilterMaterial!), THREE.WGSLNodeBuilder)
      const leanWgsl = buildStages(new THREE.Mesh(geom, leanBloom._highPassFilterMaterial!), THREE.WGSLNodeBuilder)
      const leanWgslF16 = buildWgslF16(new THREE.Mesh(geom, leanBloom._highPassFilterMaterial!))
      const fullGlsl = buildStages(new THREE.Mesh(geom, fullBloom._highPassFilterMaterial!), THREE.GLSLNodeBuilder)
      const leanGlsl = buildStages(new THREE.Mesh(geom, leanBloom._highPassFilterMaterial!), THREE.GLSLNodeBuilder)

      expect(shaderScopeErrors(leanWgsl.vertex, leanWgsl.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(leanWgslF16.vertex, leanWgslF16.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(leanGlsl.vertex, leanGlsl.fragment, 'glsl')).toEqual([])

      // 13-tap prefilter reads depth+color 13x (26 fetches); lean 5-tap reads depth+color 5x (10 fetches).
      expect((fullGlsl.fragment.match(/textureLod\(/g) ?? []).length).toBe(26)
      expect((leanGlsl.fragment.match(/textureLod\(/g) ?? []).length).toBe(10)
      expect((fullWgsl.fragment.match(/textureSampleLevel\(/g) ?? []).length).toBe(13)
      expect((leanWgsl.fragment.match(/textureSampleLevel\(/g) ?? []).length).toBe(5)
      expect(leanWgsl.fragment.length).toBeLessThan(fullWgsl.fragment.length)
      expect(leanWgslF16.fragment).toContain('bloomKaris5F16')
    } finally {
      geom.dispose()
      fullBloom.dispose()
      leanBloom.dispose()
      colorTex.dispose()
      depthTex.dispose()
    }
  })
})
