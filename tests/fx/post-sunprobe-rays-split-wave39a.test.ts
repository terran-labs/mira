import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, type ParamValue } from '../../shared/params'
import { presetFor, qualityProfile } from '../../src/core/quality'
import { PostChain } from '../../src/fx/post/PostChain'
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

interface BuiltView {
  pipeline: THREE.RenderPipeline
  maskTex: unknown
  sunSeenTex: unknown
  raysFirstTex: unknown
  raysTex: unknown
  disposables: unknown[]
}

function buildChain(level: 2 | 3) {
  const renderer = new THREE.WebGPURenderer({ canvas: { width: 551, height: 1144 } as HTMLCanvasElement })
  Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null, backend: { device: {} } })
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(60, 551 / 1144, 0.1, 2000)
  const sun = new THREE.DirectionalLight()
  sun.castShadow = true
  scene.add(sun)
  const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
  const chain = new PostChain(
    { quality: { postTier: 'lite', getQualityState: () => ({ level }) } },
    { sunDirection: new THREE.Vector3(0.4, 0.5, 0.7) },
  )
  chain.render(renderer, scene, camera)
  const built = (chain as unknown as { built: BuiltView }).built
  const outputNode = (built.pipeline as unknown as { outputNode: THREE.Node }).outputNode
  const geom = new THREE.PlaneGeometry(2, 2)
  const mF32 = new THREE.NodeMaterial()
  const mF16 = new THREE.NodeMaterial()
  const mGlsl = new THREE.NodeMaterial()
  mF32.fragmentNode = outputNode
  mF16.fragmentNode = outputNode
  mGlsl.fragmentNode = outputNode
  try {
    const wgslF32 = buildStages(new THREE.Mesh(geom, mF32), THREE.WGSLNodeBuilder)
    const wgslF16 = buildWgslF16(new THREE.Mesh(geom, mF16))
    const glsl = buildStages(new THREE.Mesh(geom, mGlsl), THREE.GLSLNodeBuilder)
    return {
      built: {
        hasMask: Boolean(built.maskTex),
        hasSunSeen: Boolean(built.sunSeenTex),
        hasRaysFirst: Boolean(built.raysFirstTex),
        hasRays: Boolean(built.raysTex),
        disposables: built.disposables.length,
        rideLayers: built.disposables.filter(node =>
          (node as { name?: string }).name === 'Ride hull, atmosphere and contour',
        ).length,
      },
      wgslF32,
      wgslF16,
      glsl,
    }
  } finally {
    mF32.dispose()
    mF16.dispose()
    mGlsl.dispose()
    geom.dispose()
    chain.dispose()
    renderSpy.mockRestore()
  }
}

describe('PostChain sunProbeOn vs shaftsOn split (Wave 39A, #151 / #445)', () => {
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

  it('omits all 3 god-ray RTT passes and reworkShafts on Mobile Medium while keeping 1x1 sunSeenTex and sun glare', () => {
    setParam(qualityProfile.def.id, 1) // mobile
    for (const [id, value] of Object.entries(presetFor(2, 'mobile'))) setParam(id, value)
    setParam('post.shafts', 0)
    setParam('post.flare', 0)
    setParam('post.sunGlare', 0.75)

    const medium = buildChain(2)
    expect(medium.built.hasSunSeen).toBe(true)
    expect(medium.built.hasMask).toBe(false)
    expect(medium.built.hasRaysFirst).toBe(false)
    expect(medium.built.hasRays).toBe(false)
    expect(medium.built.rideLayers).toBe(1)
    expect(medium.built.disposables - medium.built.rideLayers).toBe(3)

    expect(shaderScopeErrors(medium.wgslF32.vertex, medium.wgslF32.fragment, 'wgsl')).toEqual([])
    expect(shaderScopeErrors(medium.wgslF16.vertex, medium.wgslF16.fragment, 'wgsl')).toEqual([])
    expect(shaderScopeErrors(medium.glsl.vertex, medium.glsl.fragment, 'glsl')).toEqual([])

    // Glare clamp (0.9) remains in composite; reworkShafts haze depth (-1 / 700) is pruned.
    expect(medium.wgslF16.fragment).toContain('0.9')
    expect(medium.wgslF16.fragment).not.toContain('0.001428')

    // Compare against the exact same Medium graph with post.shafts > 0 enabled.
    setParam('post.shafts', 0.55)
    const mediumWithShafts = buildChain(2)
    expect(mediumWithShafts.built.hasSunSeen).toBe(true)
    expect(mediumWithShafts.built.hasMask).toBe(true)
    expect(mediumWithShafts.built.hasRaysFirst).toBe(true)
    expect(mediumWithShafts.built.hasRays).toBe(true)
    // The mask, both blurs, and the 2x1 copy of the probe the ridge shade eases from (#823).
    expect(mediumWithShafts.built.disposables).toBe(medium.built.disposables + 4)

    expect(medium.wgslF32.fragment.length).toBeLessThan(mediumWithShafts.wgslF32.fragment.length - 3500)
    expect(medium.wgslF16.fragment.length).toBeLessThan(mediumWithShafts.wgslF16.fragment.length - 3500)
    expect(medium.glsl.fragment.length).toBeLessThan(mediumWithShafts.glsl.fragment.length - 3500)
  })

  it('keeps maskTex, raysFirstTex, raysTex, sunSeenTex, and reworkShafts intact on Mobile High (post.shafts > 0)', () => {
    setParam(qualityProfile.def.id, 1) // mobile
    for (const [id, value] of Object.entries(presetFor(3, 'mobile'))) setParam(id, value)

    const high = buildChain(3)
    expect(high.built.hasSunSeen).toBe(true)
    expect(high.built.hasMask).toBe(true)
    expect(high.built.hasRaysFirst).toBe(true)
    expect(high.built.hasRays).toBe(true)
    expect(shaderScopeErrors(high.wgslF32.vertex, high.wgslF32.fragment, 'wgsl')).toEqual([])
    expect(shaderScopeErrors(high.wgslF16.vertex, high.wgslF16.fragment, 'wgsl')).toEqual([])
    expect(shaderScopeErrors(high.glsl.vertex, high.glsl.fragment, 'glsl')).toEqual([])
    expect(high.wgslF16.fragment).toContain('0.001428')
  })

  it('omits sunSeenTex as well when shafts, flare, and sunGlare are all zero, and handles debug=3 safely without rays', () => {
    setParam(qualityProfile.def.id, 1)
    for (const [id, value] of Object.entries(presetFor(2, 'mobile'))) setParam(id, value)
    setParam('post.shafts', 0)
    setParam('post.flare', 0)
    setParam('post.sunGlare', 0)

    const none = buildChain(2)
    expect(none.built.hasSunSeen).toBe(false)
    expect(none.built.hasMask).toBe(false)
    expect(none.built.hasRaysFirst).toBe(false)
    expect(none.built.hasRays).toBe(false)
    expect(shaderScopeErrors(none.wgslF32.vertex, none.wgslF32.fragment, 'wgsl')).toEqual([])
    expect(shaderScopeErrors(none.wgslF16.vertex, none.wgslF16.fragment, 'wgsl')).toEqual([])
    expect(shaderScopeErrors(none.glsl.vertex, none.glsl.fragment, 'glsl')).toEqual([])

    // debug = 3 with sunGlare > 0 and shafts = 0 must not dereference null maskTex/raysTex.
    setParam('post.sunGlare', 0.75)
    setParam('post.debug', 3)
    const debugProbe = buildChain(2)
    expect(debugProbe.built.hasSunSeen).toBe(true)
    expect(debugProbe.built.hasMask).toBe(false)
    expect(shaderScopeErrors(debugProbe.wgslF16.vertex, debugProbe.wgslF16.fragment, 'wgsl')).toEqual([])
  })
})
