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

  it('allocates 3 down + 2 up targets/passes with maxMips: 3 and executes all 5 passes with exact energy conservation', () => {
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
      expect(node.maxMips).toBe(3)
      expect(node._downTargets).toHaveLength(3)
      expect(node._upTargets).toHaveLength(2)
      expect(node._downTargets.map(t => t.texture.name)).toEqual([
        'FastBloom.bright',
        'FastBloom.d1',
        'FastBloom.d2',
      ])
      expect(node._upTargets.map(t => t.texture.name)).toEqual([
        'FastBloom.u0',
        'FastBloom.u1',
      ])
      expect(node._highPassFilterMaterial?.name).toBe('Bloom.bright')
      expect(node._separableBlurMaterials.map(m => m.name)).toEqual([
        'Bloom.down1',
        'Bloom.down2',
        'Bloom.up0',
        'Bloom.up1',
      ])

      // Stays strictly capped at 3 active mips at both mobile and desktop viewports.
      node.setSize(1920, 1080)
      expect(node.activeMips).toBe(3)
      expect(node._downTargets[0].width).toBe(440)
      node.setSize(1384, 624)
      expect(node.activeMips).toBe(3)
      expect(node._downTargets.map(t => [t.width, t.height])).toEqual([
        [346, 156],
        [173, 78],
        [86, 39],
      ])
      expect(node._upTargets.map(t => [t.width, t.height])).toEqual([
        [346, 156],
        [173, 78],
      ])

      // Dispatch updateBefore with a WebGPURenderer instance and verify exact 5-pass target routing.
      const dispatched: Array<{ target: string; material: string }> = []
      const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
      let currentTarget: THREE.RenderTarget | null = null
      const sizeSpy = vi.spyOn(renderer, 'getDrawingBufferSize').mockImplementation(out => out.set(1384, 624))
      const rtSpy = vi.spyOn(renderer, 'setRenderTarget').mockImplementation(rt => { currentTarget = rt })
      const getRtSpy = vi.spyOn(renderer, 'getRenderTarget').mockImplementation(() => currentTarget)
      const quadSpy = vi.spyOn(THREE.QuadMesh.prototype, 'render').mockImplementation(function (this: THREE.QuadMesh) {
        dispatched.push({
          target: currentTarget?.texture.name ?? 'null',
          material: (this.material as THREE.Material).name,
        })
      })
      try {
        node.updateBefore({ renderer })
      } finally {
        quadSpy.mockRestore()
        getRtSpy.mockRestore()
        rtSpy.mockRestore()
        sizeSpy.mockRestore()
      }

      expect(dispatched).toEqual([
        { target: 'FastBloom.bright', material: 'Bloom.bright' },
        { target: 'FastBloom.d1', material: 'Bloom.down1' },
        { target: 'FastBloom.d2', material: 'Bloom.down2' },
        { target: 'FastBloom.u1', material: 'Bloom.up1' },
        { target: 'FastBloom.u0', material: 'Bloom.up0' },
      ])

      // Exact uniform-field energy conservation for 1-tap baseTex + 4-tap lowerTex:
      //   1 * finalWeights.x + 4 * finalWeights.y === strength
      const priv = node as unknown as {
        _finalWeights: { value: THREE.Vector2 }
        _anamorphicGain: { value: number }
      }
      const sum = priv._finalWeights.value.x + 4 * priv._finalWeights.value.y
      expect(sum).toBeCloseTo(0.85, 6)
      expect(priv._anamorphicGain.value).toBe(0)
    } finally {
      node.dispose()
    }
  })

  it('prunes 7-tap anamorphic loop and cuts Bloom.up0 to 1-tap baseTex (5 taps total) in WGSL (f16/f32) and GLSL while keeping full intact', () => {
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
      expect(liteMats).toHaveLength(5)
      for (const mat of liteMats) {
        const f16 = buildWithF16(mat, THREE.WGSLNodeBuilder, true)
        const f32 = buildWithF16(mat, THREE.WGSLNodeBuilder, false)
        const glsl = buildWithF16(mat, THREE.GLSLNodeBuilder, false)
        expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl'), `${mat.name} WGSL f16`).toEqual([])
        expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl'), `${mat.name} WGSL f32`).toEqual([])
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${mat.name} GLSL`).toEqual([])
      }

      const liteUp0 = liteBloom._separableBlurMaterials.find(m => m.name === 'Bloom.up0')!
      const fullUp0 = fullBloom._separableBlurMaterials.find(m => m.name === 'Bloom.up0')!

      const liteF16 = buildWithF16(liteUp0, THREE.WGSLNodeBuilder, true)
      const liteF32 = buildWithF16(liteUp0, THREE.WGSLNodeBuilder, false)
      const liteGlsl = buildWithF16(liteUp0, THREE.GLSLNodeBuilder, false)
      const fullF16 = buildWithF16(fullUp0, THREE.WGSLNodeBuilder, true)
      const fullF32 = buildWithF16(fullUp0, THREE.WGSLNodeBuilder, false)
      const fullGlsl = buildWithF16(fullUp0, THREE.GLSLNodeBuilder, false)

      // Lite Bloom.up0: 1 baseTex tap + 4 lowerTex taps = 5 total (vs 15 in full = 4 base + 4 lower + 7 anamorphic).
      expect((liteF16.fragment.match(/textureSampleLevel\(/g) ?? []).length).toBe(5)
      expect((liteF32.fragment.match(/textureSampleLevel\(/g) ?? []).length).toBe(5)
      expect((liteGlsl.fragment.match(/textureLod\(/g) ?? []).length).toBe(5)
      expect((fullF16.fragment.match(/textureSampleLevel\(/g) ?? []).length).toBe(15)
      expect((fullF32.fragment.match(/textureSampleLevel\(/g) ?? []).length).toBe(15)
      expect((fullGlsl.fragment.match(/textureLod\(/g) ?? []).length).toBe(15)

      // Dead 7-tap anamorphic loop, bloomUpFinalF16, and vBloomAna/vBloomUB0 are pruned at compile time on lite.
      expect(liteF16.fragment).toContain('bloomUpF16')
      expect(liteF16.fragment).not.toContain('bloomUpFinalF16')
      expect(liteF16.vertex).not.toContain('vBloomAna')
      expect(liteF16.vertex).not.toContain('vBloomUB0')
      expect(liteF16.fragment).not.toContain('0.85')

      // Full tier retains bloomUpFinalF16 and the 7-tap anamorphic streak path untouched.
      expect(fullF16.fragment).toContain('bloomUpFinalF16')
      expect(fullF16.vertex).toContain('vBloomAna')
      expect(fullF16.vertex).toContain('vBloomUB0')
      expect(fullF16.fragment).toContain('0.85')
      expect(fullBloom._downTargets).toHaveLength(BLOOM_MIPS)
      expect(fullBloom._upTargets).toHaveLength(BLOOM_MIPS - 1)
      expect(1 + fullBloom._separableBlurMaterials.length).toBe(9)

      // Byte savings: >50% smaller Bloom.up0 across WGSL f16, WGSL f32, and GLSL.
      expect(liteF16.vertex.length + liteF16.fragment.length).toBeLessThan((fullF16.vertex.length + fullF16.fragment.length) * 0.5)
      expect(liteF32.vertex.length + liteF32.fragment.length).toBeLessThan((fullF32.vertex.length + fullF32.fragment.length) * 0.5)
      expect(liteGlsl.vertex.length + liteGlsl.fragment.length).toBeLessThan((fullGlsl.vertex.length + fullGlsl.fragment.length) * 0.5)

      // Sanity check buildStages helper parity on full Bloom.up0.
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

  it('wires maxMips: 3 on lite PostChain (Mobile High gfx=3) and maxMips: 5 on full PostChain', () => {
    setParam(qualityProfile.def.id, 1)
    for (const [id, value] of Object.entries(presetFor(3, 'mobile'))) setParam(id, value)
    setParam('post.bloom', 0.6)

    const renderer = new THREE.WebGPURenderer({ canvas: { width: 551, height: 1144 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null, backend: { device: {} } })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 551 / 1144, 0.1, 2000)
    const sun = new THREE.DirectionalLight()
    scene.add(sun)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})

    let postTier: 'lite' | 'full' = 'lite'
    let level: 3 | 4 = 3
    const chain = new PostChain(
      { quality: { get postTier() { return postTier }, getQualityState: () => ({ level }) } },
      { sunDirection: new THREE.Vector3(0.4, 0.5, 0.7) },
    )
    try {
      // 1. Mobile High (gfx=3, lite): FastBloomNode uses maxMips=3 (5 targets, 5 materials, 0 unused d3/d4/u2/u3).
      chain.render(renderer, scene, camera)
      const builtLite = (chain as unknown as { built: { disposables: unknown[] } }).built
      const liteNode = builtLite.disposables.find((d): d is FastBloomNode => d instanceof FastBloomNode)
      expect(liteNode).toBeDefined()
      expect(liteNode!.maxMips).toBe(3)
      expect(liteNode!._downTargets).toHaveLength(3)
      expect(liteNode!._upTargets).toHaveLength(2)

      // 2. Switch to Cinematic (gfx=4, full): FastBloomNode uses maxMips=5 (9 targets, 9 materials).
      postTier = 'full'
      level = 4
      chain.render(renderer, scene, camera)
      const builtFull = (chain as unknown as { built: { disposables: unknown[] } }).built
      const fullNode = builtFull.disposables.find((d): d is FastBloomNode => d instanceof FastBloomNode)
      expect(fullNode).toBeDefined()
      expect(fullNode!.maxMips).toBe(BLOOM_MIPS)
      expect(fullNode!._downTargets).toHaveLength(BLOOM_MIPS)
      expect(fullNode!._upTargets).toHaveLength(BLOOM_MIPS - 1)
    } finally {
      chain.dispose()
      renderSpy.mockRestore()
    }
  })
})
