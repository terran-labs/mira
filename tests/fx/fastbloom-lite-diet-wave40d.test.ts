/** Phone High keeps three levels and omits the horizontal streak shader. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, step, texture, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { params, type ParamValue } from '../../shared/params'
import { PostChain } from '../../src/fx/post/PostChain'
import { BLOOM_MIPS, FastBloomNode, fastBloom } from '../../src/fx/post/FastBloomNode'
import { shaderScopeErrors } from '../lib/shaderScope'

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

  it.each([
    { profile: 2, level: 3, tier: 'lite', mips: 5 },
    { profile: 1, level: 3, tier: 'lite', mips: 3 },
    { profile: 1, level: 5, tier: 'full', mips: 5 },
  ] as const)('picks the bloom pyramid for profile $profile at level $level', ({ profile, level, tier, mips }) => {
    setParam('gfx.profile', profile)
    setParam('post.on', true)
    setParam('post.bloom', 0.5)
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 4080, height: 2374 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null })
    const pipeline = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const chain = new PostChain({ quality: { postTier: tier, getQualityState: () => ({ level }) } }, { sunDirection: new THREE.Vector3(0, 1, 0) })
    try {
      chain.render(renderer, new THREE.Scene(), new THREE.PerspectiveCamera())
      const node = chain['built']!.disposables.find((d): d is FastBloomNode => d instanceof FastBloomNode)!
      node.setSize(4080, 2374)
      expect(node.activeMips).toBe(mips)
      if (profile === 2) expect(node._downTargets[0].width).toBeGreaterThan(512)
      else expect(node._downTargets[0].width).toBeLessThanOrEqual(512)
    } finally {
      chain.dispose()
      pipeline.mockRestore()
    }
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

      // Both tents sum to one before we blend them.
      const priv = node as unknown as {
        _finalWeights: { value: THREE.Vector2 }
        _anamorphicGain: { value: number }
      }
      const sum = priv._finalWeights.value.x + priv._finalWeights.value.y
      expect(sum).toBeCloseTo(0.85, 6)
    } finally {
      node.dispose()
    }
  })

  it('compiles every lite bloom pass in WGSL (f16/f32) and GLSL, and every desktop pass', () => {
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
      // Compile both pyramids. Scope mistakes in nested loops can affect just one backend.
      const liteMats = [liteBloom._highPassFilterMaterial!, ...liteBloom._separableBlurMaterials]
      for (const mat of [...liteMats, fullBloom._highPassFilterMaterial!, ...fullBloom._separableBlurMaterials]) {
        const f16 = buildWithF16(mat, THREE.WGSLNodeBuilder, true)
        const f32 = buildWithF16(mat, THREE.WGSLNodeBuilder, false)
        const glsl = buildWithF16(mat, THREE.GLSLNodeBuilder, false)
        expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl'), `${mat.name} WGSL f16`).toEqual([])
        expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl'), `${mat.name} WGSL f32`).toEqual([])
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${mat.name} GLSL`).toEqual([])
      }

    } finally {
      liteBloom.dispose()
      fullBloom.dispose()
      colorTex.dispose()
      depthTex.dispose()
    }
  })
})
