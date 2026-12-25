/**
 * Track C invariants: Single-Pass Temporal Reprojected SSGI + Multi-Bounce Bent-Normal GTAO.
 *
 * Verifies:
 *  - Normals-only prePass strictly keeps `lighting.enabled = false` even on Ultra with `post.gi > 0`
 *    (zero duplicate full-lit opaque scene pass).
 *  - Ping-pong HDR radiance latch + history targets swap across disjoint RenderTargets with zero
 *    read/write hazards, restore after `PostChain.park()` 1x1 shrink, and defer GPU disposal cleanly.
 *  - Jimenez SIGGRAPH 2016 Eq. 11 multi-bounce AO, bent-normal directional sky grounding, Karis
 *    firefly compression, and relative-depth disocclusion rejection stay finite, bounded, and physical.
 *  - All 4 `TemporalSSGINode` shader passes (trace, resolve, radiance latch, velocity latch) compile
 *    cleanly in WGSL and GLSL with 0 `shaderScopeErrors` and strict `textureSampleLevel` uniformity
 *    (zero bare `textureSample(` calls in WGSL).
 *  - Quality presets enable 0.5x Temporal SSGI on Desktop High/Cinematic/Ultra and 0.25x quarter-res
 *    on Mobile High, with identical beta & production defaults (#680) and clean `post.temporalGI` toggle.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, texture, uniform } from 'three/tsl'
import { defaultForChannel, params, postGiScale, postTemporalGI, type ParamValue } from '../../shared/params'
import { presetFor, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { PostChain } from '../../src/fx/post/PostChain'
import { bentNormalSkyFactorCpu, jimenezMultiBounceAoCpu } from '../../src/fx/post/aoFilter'
import {
  MAX_GI_LUMINANCE,
  RADIANCE_KNEE_MAX,
  RADIANCE_KNEE_START,
  TemporalSSGINode,
  compressRadianceCpu,
  disocclusionWeightCpu,
  giStepConfigForScale,
  temporalBlendWeightCpu,
} from '../../src/fx/post/temporalSSGI'
import { shaderScopeErrors } from '../lib/shaderScope'

function makeRenderer(width = 1280, height = 720): THREE.WebGPURenderer {
  const renderer = new THREE.WebGPURenderer({ canvas: { width, height } as HTMLCanvasElement })
  Object.assign(renderer, {
    _bindings: undefined,
    _nodes: { nodeFrame: new THREE.NodeFrame() },
    getContext: () => null,
    getDrawingBufferSize: (size: THREE.Vector2) => size.set(width, height),
  })
  Object.assign(renderer.backend, { renderer, device: {} })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility?: () => boolean }).hasCompatibility = () => false
  return renderer
}

describe('TemporalSSGINode pure math invariants (Track C)', () => {
  it('computes monotonic Jimenez multi-bounce colored AO >= single-bounce AO', () => {
    // Black albedo stays near single-bounce; bright snow/sand albedos recover colored bounce in crevices.
    const snow = jimenezMultiBounceAoCpu(0.4, [0.85, 0.88, 0.92])
    const sand = jimenezMultiBounceAoCpu(0.4, [0.82, 0.58, 0.30])
    const dark = jimenezMultiBounceAoCpu(0.4, [0.05, 0.05, 0.05])
    expect(snow[0]).toBeGreaterThan(0.55)
    expect(sand[0]).toBeGreaterThan(sand[2])
    expect(snow[0]).toBeGreaterThan(dark[0])

    // Endpoints and monotonicity.
    expect(jimenezMultiBounceAoCpu(0, [0.8, 0.8, 0.8])).toEqual([0, 0, 0])
    expect(jimenezMultiBounceAoCpu(1, [0.8, 0.8, 0.8])).toEqual([1, 1, 1])
    let prev = 0
    for (let i = 0; i <= 10; i++) {
      const ao = i / 10
      const mb = jimenezMultiBounceAoCpu(ao, [0.75, 0.5, 0.3])
      for (const ch of mb) {
        expect(ch).toBeGreaterThanOrEqual(ao - 1e-6)
        expect(ch).toBeLessThanOrEqual(1)
      }
      expect(mb[0]).toBeGreaterThanOrEqual(prev - 1e-6)
      prev = mb[0]
    }
    // Non-finite inputs remain finite and bounded.
    for (const ch of jimenezMultiBounceAoCpu(Number.NaN, [Number.POSITIVE_INFINITY, -1, Number.NaN])) {
      expect(Number.isFinite(ch)).toBe(true)
      expect(ch).toBeGreaterThanOrEqual(0)
      expect(ch).toBeLessThanOrEqual(1)
    }
  })

  it('grounds near-field 3D downward overhangs without double-darkening open upward terrain (Track A orthogonal)', () => {
    expect(bentNormalSkyFactorCpu(0.5, 0.5, 4)).toBe(1)
    // Open upward-facing terrain/valleys (bentDotUp >= 0) NEVER get extra sky darkening (Track A owns terrain horizon AO).
    expect(bentNormalSkyFactorCpu(0.1, 0.8, 4)).toBeGreaterThanOrEqual(1)
    expect(bentNormalSkyFactorCpu(0.0, 0.9, 4)).toBeGreaterThanOrEqual(1)
    // Near-field 3D downward overhang (under vehicle chassis / space-base overhang / cave roof) grounds cleanly.
    expect(bentNormalSkyFactorCpu(-0.3, 0.2, 3)).toBeLessThan(1)
    // Distant terrain fades overhang modulation back to 1.0 (zero distant valley double-darkening).
    expect(bentNormalSkyFactorCpu(-0.3, 0.2, 24)).toBe(1)
    expect(bentNormalSkyFactorCpu(0.9, 0.4, 4)).toBeGreaterThan(1)
    expect(bentNormalSkyFactorCpu(Number.NaN, 0.5, 4)).toBe(1)
  })

  it('soft-clamps extreme HDR radiance fireflies while leaving normal illumination untouched', () => {
    expect(compressRadianceCpu([1.2, 0.6, 0.2])).toEqual([1.2, 0.6, 0.2])
    const sun = compressRadianceCpu([60000, 50000, 40000])
    const sunLum = 0.2126 * sun[0] + 0.7152 * sun[1] + 0.0722 * sun[2]
    expect(sunLum).toBeGreaterThan(RADIANCE_KNEE_START)
    expect(sunLum).toBeLessThanOrEqual(RADIANCE_KNEE_MAX + 1e-4)
    // Hue ratio preserved under compression.
    expect(sun[0] / sun[2]).toBeCloseTo(60000 / 40000, 3)
    expect(MAX_GI_LUMINANCE).toBeGreaterThan(0)
  })

  it('rejects depth disocclusions and tightens temporal clamp under supersonic motion', () => {
    expect(disocclusionWeightCpu(10, 10.1)).toBe(1)
    expect(disocclusionWeightCpu(10, 15)).toBe(0)
    expect(disocclusionWeightCpu(Number.NaN, 10)).toBe(0)

    const still = temporalBlendWeightCpu(0, 1)
    const fast = temporalBlendWeightCpu(20, 1)
    const disoccluded = temporalBlendWeightCpu(0, 0)
    expect(still.histWeight).toBeGreaterThan(0.8)
    expect(fast.histWeight).toBeLessThan(still.histWeight)
    expect(fast.gamma).toBeLessThan(still.gamma)
    expect(disoccluded.histWeight).toBe(0)

    expect(giStepConfigForScale(0.5)).toEqual({ slices: 2, steps: 4 })
    expect(giStepConfigForScale(0.25)).toEqual({ slices: 2, steps: 3 })
  })
})

describe('TemporalSSGINode WGSL/GLSL compilation, ping-pong latch, and disposal (Track C)', () => {
  it('compiles trace, resolve, radiance latch, and velocity latch cleanly in WGSL and GLSL with strict uniformity', () => {
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 2000)
    const depthTex = new THREE.DepthTexture(16, 16)
    const normalTex = new THREE.Texture()
    const colorTex = new THREE.Texture()
    const velTex = new THREE.Texture()
    const node = new TemporalSSGINode(
      texture(depthTex),
      texture(normalTex),
      camera,
      {
        projInv: uniform(new THREE.Matrix4()),
        prevClipFromView: uniform(new THREE.Matrix4()),
        camWorld: uniform(new THREE.Matrix4()),
        ditherOffset: uniform(new THREE.Vector2()),
      },
      colorTex,
      velTex,
      0.5,
    )
    try {
      const priv = node as unknown as {
        _material: THREE.NodeMaterial
        _resolveMaterial: THREE.NodeMaterial
        _compositeMaterial: THREE.NodeMaterial
        _velLatchMaterial: THREE.NodeMaterial
        _traceTarget: THREE.RenderTarget
        _historyTargets: [THREE.RenderTarget, THREE.RenderTarget]
        _radianceTargets: [THREE.RenderTarget, THREE.RenderTarget]
        _velocityTargets: [THREE.RenderTarget, THREE.RenderTarget]
      }
      // Every RenderTarget uses universal HalfFloatType with mipmaps disabled.
      for (const rt of [
        priv._traceTarget,
        ...priv._historyTargets,
        ...priv._radianceTargets,
        ...priv._velocityTargets,
      ]) {
        expect(rt.texture.type).toBe(THREE.HalfFloatType)
        expect(rt.texture.generateMipmaps).toBe(false)
      }

      for (const [Builder, lang] of [
        [THREE.WGSLNodeBuilder, 'wgsl'],
        [THREE.GLSLNodeBuilder, 'glsl'],
      ] as const) {
        const renderer = makeRenderer(1280, 720)
        const setupBuilder = new Builder(new THREE.QuadMesh(new THREE.NodeMaterial()), renderer) as unknown as THREE.NodeBuilder & {
          camera: THREE.PerspectiveCamera
          scene: THREE.Scene
        }
        setupBuilder.camera = camera
        setupBuilder.scene = new THREE.Scene()
        node.setup(setupBuilder)

        for (const [label, mat] of [
          ['trace', priv._material],
          ['resolve', priv._resolveMaterial],
          ['radiance', priv._compositeMaterial],
          ['velLatch', priv._velLatchMaterial],
        ] as const) {
          const qb = new Builder(new THREE.QuadMesh(mat), renderer) as unknown as {
            camera: THREE.PerspectiveCamera
            scene: THREE.Scene
            build(): void
            vertexShader: string
            fragmentShader: string
          }
          qb.camera = camera
          qb.scene = new THREE.Scene()
          qb.build()
          expect(qb.fragmentShader.length, `${label} ${lang}`).toBeGreaterThan(100)
          expect(shaderScopeErrors(qb.vertexShader, qb.fragmentShader, lang), `${label} ${lang}`).toEqual([])
          if (lang === 'wgsl') {
            expect(qb.fragmentShader, `${label} wgsl uses textureSampleLevel`).toMatch(/textureSampleLevel\s*\(/)
            expect(qb.fragmentShader, `${label} wgsl avoids non-uniform textureSample`).not.toMatch(/textureSample\s*\(/)
          }
        }
      }
    } finally {
      node.dispose()
      depthTex.dispose()
      normalTex.dispose()
      colorTex.dispose()
      velTex.dispose()
    }
  })

  it('swaps ping-pong targets with zero read/write hazards, restores after 1x1 park, and defers GPU disposal', () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const flushFrame = () => {
      const batch = rafQueue.splice(0, rafQueue.length)
      for (const cb of batch) cb(16)
    }

    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 2000)
    const renderer = makeRenderer(1280, 720)
    const depthTex = new THREE.DepthTexture(16, 16)
    const normalTex = new THREE.Texture()
    const colorTex = new THREE.Texture()
    const node = new TemporalSSGINode(
      texture(depthTex),
      texture(normalTex),
      camera,
      {
        projInv: uniform(new THREE.Matrix4()),
        prevClipFromView: uniform(new THREE.Matrix4()),
        camWorld: uniform(new THREE.Matrix4()),
        ditherOffset: uniform(new THREE.Vector2()),
      },
      colorTex,
      null,
      0.25,
    )
    const renderSpy = vi.spyOn(renderer, 'render').mockImplementation(() => {})
    const setRtSpy = vi.spyOn(renderer, 'setRenderTarget').mockImplementation(() => {})
    try {
      const priv = node as unknown as {
        _traceTarget: THREE.RenderTarget
        _historyTargets: [THREE.RenderTarget, THREE.RenderTarget]
        _radianceTargets: [THREE.RenderTarget, THREE.RenderTarget]
        _historyTexNode: { value: THREE.Texture }
        _prevRadianceTexNode: { value: THREE.Texture }
        _built?: object
      }
      // Build once so captureSceneRadiance is active.
      const setupBuilder = new THREE.WGSLNodeBuilder(new THREE.QuadMesh(new THREE.NodeMaterial()), renderer) as unknown as THREE.NodeBuilder & {
        camera: THREE.PerspectiveCamera
        scene: THREE.Scene
      }
      setupBuilder.camera = camera
      setupBuilder.scene = new THREE.Scene()
      node.setup(setupBuilder)

      // Frame 1: trace + resolve writes historyB while reading historyA; capture writes radianceB while reading radianceA.
      node.updateBefore({ renderer })
      expect(node.getTextureNode().value).toBe(priv._historyTargets[1].texture)
      expect(priv._historyTexNode.value).toBe(priv._historyTargets[0].texture)
      expect(priv._traceTarget.width).toBe(320)
      expect(priv._traceTarget.height).toBe(180)
      node.captureSceneRadiance({ renderer })

      // Frame 2: reads newly latched radianceB and historyB, writes historyA (strictly disjoint!).
      node.updateBefore({ renderer })
      expect(node.getTextureNode().value).toBe(priv._historyTargets[0].texture)
      expect(priv._historyTexNode.value).toBe(priv._historyTargets[1].texture)
      expect(priv._prevRadianceTexNode.value).toBe(priv._radianceTargets[1].texture)

      // Simulate PostChain.park shrinking every RenderTarget to 1x1, then reactivating at the same viewport.
      for (const rt of [priv._traceTarget, ...priv._historyTargets, ...priv._radianceTargets]) rt.setSize(1, 1)
      node.setSize(1280, 720)
      expect(priv._traceTarget.width).toBe(320)
      expect(priv._historyTargets[0].width).toBe(320)
      expect(priv._radianceTargets[1].width).toBe(320)

      // Sleeps with 0 draws once intensities drop to 0.
      node.giIntensity.value = 0
      node.aoIntensity.value = 0
      expect(node.shouldDraw()).toBe(false)
      renderSpy.mockClear()
      node.updateBefore({ renderer })
      node.captureSceneRadiance({ renderer })
      expect(renderSpy).not.toHaveBeenCalled()

      // Deferred 2-frame disposal of all GPU targets.
      const spies = [
        vi.spyOn(priv._traceTarget, 'dispose'),
        vi.spyOn(priv._historyTargets[0], 'dispose'),
        vi.spyOn(priv._historyTargets[1], 'dispose'),
        vi.spyOn(priv._radianceTargets[0], 'dispose'),
        vi.spyOn(priv._radianceTargets[1], 'dispose'),
      ]
      node.dispose()
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(0)
      flushFrame()
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(0)
      flushFrame()
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      renderSpy.mockRestore()
      setRtSpy.mockRestore()
      vi.unstubAllGlobals()
      depthTex.dispose()
      normalTex.dispose()
      colorTex.dispose()
    }
  })
})

describe('PostChain Track C integration: zero duplicate lit prePass and tier scales', () => {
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
    vi.restoreAllMocks()
  })

  it('defaults strictly OFF on beta and production (#680) and preserves 100% identical shipped paths when OFF', () => {
    expect(defaultForChannel(postTemporalGI.def, 'beta')).toBe(false)
    expect(defaultForChannel(postTemporalGI.def, 'production')).toBe(false)
    expect(defaultForChannel(postGiScale.def, 'beta')).toBe(0)
    expect(defaultForChannel(postGiScale.def, 'production')).toBe(0)

    setParam(postTemporalGI.def.id, false)
    setParam(postGiScale.def.id, 0)
    // Shipped presets unchanged while post.temporalGI is OFF.
    expect(presetFor(3, 'desktop')['post.ao']).toBe(0)
    expect(presetFor(4, 'desktop')['post.gi']).toBe(0)
    expect(presetFor(5, 'desktop')['post.gi']).toBeGreaterThan(0)
    expect(presetFor(3, 'mobile')['post.gi']).toBe(0)

    // With post.temporalGI OFF, Desktop Ultra uses today's exact shipped SSGINode path (zero TemporalSSGINode).
    setParam(qualityProfile.def.id, 2)
    for (const [id, value] of Object.entries(presetFor(5, 'desktop'))) setParam(id, value)
    const renderer = makeRenderer(1280, 720)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 2000)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const chain = new PostChain(
      { quality: { postTier: 'full', getQualityState: () => ({ level: 5 }) } },
      { sunDirection: new THREE.Vector3(0, 1, 0) },
    )
    try {
      chain.render(renderer, scene, camera)
      const built = (chain as unknown as {
        built: {
          key: string
          giNode: unknown
          disposables: Array<{ name?: string; lighting?: { enabled?: boolean } }>
        }
      }).built
      expect(built.giNode).not.toBeInstanceOf(TemporalSSGINode)
      expect(built.key.split('|')[8]).toBe('true')
      const prePass = built.disposables.find(d => d.name === 'Indirect light source')
      expect(prePass?.lighting?.enabled).toBe(true)
    } finally {
      chain.dispose()
      renderSpy.mockRestore()
    }
  })

  it('keeps prePass normals-only with lighting.enabled = false on Ultra, Desktop High, and Mobile High quarter-res when post.temporalGI is ON', () => {
    setParam(postTemporalGI.def.id, true)
    setParam(postGiScale.def.id, 0)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    for (const [profile, level, expectedScale] of [
      ['desktop', 3, 0.5],
      ['desktop', 4, 0.5],
      ['desktop', 5, 0.5],
      ['mobile', 3, 0.25],
    ] as const) {
      setParam(qualityProfile.def.id, profile === 'mobile' ? 1 : 2)
      for (const [id, value] of Object.entries(presetFor(level as QualityLevel, profile))) setParam(id, value)
      const renderer = makeRenderer(1280, 720)
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 2000)
      const chain = new PostChain(
        { quality: { postTier: level >= 4 && profile === 'desktop' ? 'full' : 'lite', getQualityState: () => ({ level }) } },
        { sunDirection: new THREE.Vector3(0, 1, 0) },
      )
      try {
        chain.render(renderer, scene, camera)
        const built = (chain as unknown as {
          built: {
            key: string
            giNode: TemporalSSGINode | null
            disposables: Array<{ name?: string; lighting?: { enabled?: boolean }; contextNode?: { value?: { normalsOnly?: boolean } } }>
          }
        }).built
        expect(built.giNode, `${profile} L${level} has TemporalSSGINode`).toBeInstanceOf(TemporalSSGINode)
        expect(built.giNode!.resolutionScale, `${profile} L${level} scale`).toBe(expectedScale)
        expect(built.key.split('|')[8]).toBe('truet')
        const prePass = built.disposables.find(d => d.name === 'Occlusion normals and depth')
        expect(prePass, `${profile} L${level} uses normals-only prePass`).toBeTruthy()
        expect(prePass!.lighting?.enabled, `${profile} L${level} prePass lighting disabled`).toBe(false)
        expect(prePass!.contextNode?.value?.normalsOnly, `${profile} L${level} prePass normalsOnly`).toBe(true)
      } finally {
        chain.dispose()
      }
    }
    renderSpy.mockRestore()
  })

  it('sleeps TemporalSSGINode cleanly on downward Auto drops with zero rebuilds when post.temporalGI is ON', () => {
    setParam(postTemporalGI.def.id, true)
    setParam(postGiScale.def.id, 0)
    setParam(qualityProfile.def.id, 2)
    const renderer = makeRenderer(1280, 720)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 2000)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    let level: QualityLevel = 4
    const chain = new PostChain(
      { quality: { get postTier() { return level >= 4 ? 'full' : 'lite' }, getQualityState: () => ({ level }) } },
      { sunDirection: new THREE.Vector3(0, 1, 0) },
    )
    try {
      for (const [id, value] of Object.entries(presetFor(4, 'desktop'))) setParam(id, value)
      chain.render(renderer, scene, camera)
      const built4 = (chain as unknown as { built: { giNode: TemporalSSGINode } }).built
      expect(built4.giNode).toBeInstanceOf(TemporalSSGINode)
      expect(chain.builds).toBe(1)

      // Drop 4 -> 3 -> 2: 0 rebuilds, TemporalSSGINode sleeps at Medium.
      level = 3
      for (const [id, value] of Object.entries(presetFor(3, 'desktop'))) setParam(id, value)
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(1)

      level = 2
      for (const [id, value] of Object.entries(presetFor(2, 'desktop'))) setParam(id, value)
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(1)
      expect(built4.giNode.giIntensity.value).toBe(0)
      expect(built4.giNode.aoIntensity.value).toBe(0)
    } finally {
      chain.dispose()
      renderSpy.mockRestore()
    }
  })
})
