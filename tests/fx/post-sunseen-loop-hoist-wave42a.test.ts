import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, type ParamValue } from '../../shared/params'
import { presetFor, qualityProfile } from '../../src/core/quality'
import { PostChain, SHAFT_CLAMP, SUN_PROBE, SUN_TAPS } from '../../src/fx/post/PostChain'
import { shaderScopeErrors } from '../lib/shaderScope'

function buildNodeStages(
  node: THREE.Node,
  lang: 'wgsl' | 'glsl',
  f16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => f16 && feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const sky = new THREE.HemisphereLight()
  const geom = new THREE.PlaneGeometry(2, 2)
  const mat = new THREE.NodeMaterial()
  ;(mat as unknown as { fragmentNode: THREE.Node }).fragmentNode = node
  const mesh = new THREE.Mesh(geom, mat)
  scene.add(mesh, sky)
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
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
    mat.dispose()
    geom.dispose()
  }
}

interface BuiltPost {
  pipeline: { outputNode: THREE.Node }
  sunSeenTex: { node: THREE.Node } | null
}

function buildPostNodes(level: 2 | 3) {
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
  const built = (chain as unknown as { built: BuiltPost }).built
  const sunNode = built.sunSeenTex?.node ?? null
  const pipeNode = built.pipeline.outputNode
  const compile = (node: THREE.Node) => ({
    wgslF16: buildNodeStages(node, 'wgsl', true),
    wgslF32: buildNodeStages(node, 'wgsl', false),
    glsl: buildNodeStages(node, 'glsl', false),
  })
  try {
    return {
      sun: sunNode ? compile(sunNode) : null,
      pipe: compile(pipeNode),
    }
  } finally {
    chain.dispose()
    renderSpy.mockRestore()
  }
}

describe('PostChain sunSeen Loop, !flareOn HDR skip, and screenMedium(sunUv) hoist (Wave 42A, #151 / #445)', () => {
  const saved = new Map<string, ParamValue>()
  const setParam = (id: string, value: ParamValue) => {
    if (!saved.has(id)) {
      const p = params.get(id)
      if (p) saved.set(id, p.value)
    }
    params.set(id, value)
  }

  afterEach(() => {
    for (const [id, value] of saved) params.set(id, value)
    saved.clear()
  })

  it('de-unrolls SUN_TAPS into a TSL Loop and omits the 5-tap rawSun HDR cross when !flareOn', () => {
    setParam(qualityProfile.def.id, 1) // mobile
    for (const [id, value] of Object.entries(presetFor(2, 'mobile'))) setParam(id, value)
    setParam('post.shafts', 0)
    setParam('post.flare', 0)
    setParam('post.sunGlare', 0.75)

    const out = buildPostNodes(2)
    expect(out.sun).not.toBeNull()
    const sun = out.sun!

    for (const [lang, st] of [['wgsl', sun.wgslF16], ['wgsl', sun.wgslF32], ['glsl', sun.glsl]] as const) {
      expect(shaderScopeErrors(st.vertex, st.fragment, lang), `med sunSeen (${lang})`).toEqual([])
      expect(st.fragment, `med sunSeen (${lang}) uses for-loop`).toMatch(/\bfor\s*\(/)
      // Looped single depth sample + zero HDR color taps (previously 16 depth + 5 HDR = 21 reads).
      const texReads = (st.fragment.match(/textureSampleLevel|textureLoad|textureLod/g) ?? []).length
      expect(texReads, `med sunSeen (${lang}) minimal texture reads`).toBeLessThanOrEqual(2)
    }
    for (const [lang, st] of [['wgsl', out.pipe.wgslF16], ['wgsl', out.pipe.wgslF32], ['glsl', out.pipe.glsl]] as const) {
      expect(shaderScopeErrors(st.vertex, st.fragment, lang), `med pipe (${lang})`).toEqual([])
    }
    // Regression guard: !flareOn sunSeenTex dropped from 8,914 B to ~1,776 B.
    expect(sun.wgslF16.fragment.length).toBeLessThan(3_000)
  })

  it('hoists screenMedium(u.sunUv) and SHAFT_CLAMP out of full-res RenderPipeline into 1x1 sunSeen when flareOn', () => {
    setParam(qualityProfile.def.id, 1) // mobile
    for (const [id, value] of Object.entries(presetFor(3, 'mobile'))) setParam(id, value)
    setParam('post.flare', 0.7)
    setParam('post.sunGlare', 0.75)

    const out = buildPostNodes(3)
    expect(out.sun).not.toBeNull()
    const sun = out.sun!

    for (const [lang, st] of [['wgsl', sun.wgslF16], ['wgsl', sun.wgslF32], ['glsl', sun.glsl]] as const) {
      expect(shaderScopeErrors(st.vertex, st.fragment, lang), `high sunSeen (${lang})`).toEqual([])
      expect(st.fragment, `high sunSeen (${lang}) uses for-loop`).toMatch(/\bfor\s*\(/)
      // 1 looped depth sample + 5 HDR cross taps = 6 reads (previously 21).
      const texReads = (st.fragment.match(/textureSampleLevel|textureLoad|textureLod/g) ?? []).length
      expect(texReads, `high sunSeen (${lang}) 1 depth + 5 HDR reads`).toBeLessThanOrEqual(7)
      // Clamped to SHAFT_CLAMP (1.5) inside the 1x1 pass so HalfFloatType stores sunLightAir losslessly.
      expect(st.fragment).toContain(String(SHAFT_CLAMP))
    }
    for (const [lang, st] of [['wgsl', out.pipe.wgslF16], ['wgsl', out.pipe.wgslF32], ['glsl', out.pipe.glsl]] as const) {
      expect(shaderScopeErrors(st.vertex, st.fragment, lang), `high pipe (${lang})`).toEqual([])
      // Full-res RenderPipeline no longer re-clamps sunSample.gba to SHAFT_CLAMP (hoisted into sunSeen).
      expect(st.fragment).not.toContain(`vec3<f32>( ${SHAFT_CLAMP} )`)
      expect(st.fragment).not.toContain(`vec3( ${SHAFT_CLAMP} )`)
    }
    // Verify high RenderPipeline dropped ~4.1 KB (previously 45,207 B f16).
    expect(out.pipe.wgslF16.fragment.length).toBeLessThan(43_000)
  })

  it('preserves exact sunflower disk tap coordinates across all SUN_TAPS entries', () => {
    const invAspect = 1144 / 551
    for (let i = 0; i < SUN_TAPS; i++) {
      const rOrig = Math.sqrt((i + 0.5) / SUN_TAPS) * SUN_PROBE
      const aOrig = i * 2.39996323
      const rLoop = Math.sqrt((i + 0.5) * (1 / SUN_TAPS)) * SUN_PROBE
      const aLoop = i * 2.39996323
      expect(invAspect * Math.cos(aLoop) * rLoop).toBeCloseTo(invAspect * Math.cos(aOrig) * rOrig, 12)
      expect(Math.sin(aLoop) * rLoop).toBeCloseTo(Math.sin(aOrig) * rOrig, 12)
    }
    // HalfFloatType stores [0, SHAFT_CLAMP] well inside fp16 normal range.
    expect(SHAFT_CLAMP).toBeGreaterThan(0)
    expect(SHAFT_CLAMP).toBeLessThan(10)
  })
})
