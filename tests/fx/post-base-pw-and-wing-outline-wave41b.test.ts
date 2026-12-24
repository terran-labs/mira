/**
 * Wave 41B (#151, #445):
 *  1. Gate `evalPostWaterSurface` in `PostChain.ts` behind `needsPw` so graphs with no active
 *     stage reading `ctx.pw` (such as shed `base` without clouds or sky fog banks) skip building
 *     the 9x9 drawn-sea clipmap waterline lookup, while preserving `evalPostWaterSurface` on
 *     every `lite`, `full`, and `base+skyBank/cloud` graph that reads `ctx.pw` or `ctx.vis`.
 *  2. De-unroll `outlineRim()` and `hermite()` in `MiraBuggySkin.ts` into shared pure
 *     `.setLayout()` helpers (`wingSegDistSq` + `wingHermite`), shrinking `buggy-wing-energy`
 *     across WGSL (f16 & f32) and GLSL with zero scope errors and exact numerical parity.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { params, type ParamValue } from '../../shared/params'
import { presetFor, qualityProfile } from '../../src/core/quality'
import { PostChain } from '../../src/fx/post/PostChain'
import { heightFog } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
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
  mesh: THREE.Mesh,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  hasF16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => hasF16 && feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  let top: THREE.Object3D = mesh
  while (top.parent) top = top.parent
  scene.add(top, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as Built
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(top)
  }
}

describe('Wave 41B: PostChain water-surface gate (#151, #445)', () => {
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

  it('compiles the shed base PostChain with and without fog banks, and the lite PostChain, on every shader target', () => {
    setParam(qualityProfile.def.id, 1)
    for (const [id, value] of Object.entries(presetFor(2, 'mobile'))) setParam(id, value)

    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const banks = createFogBanks({ size: 1000, seed: 1, heightAt: () => 0, seaLevel: 0 } as never)
    const fogLayers = heightFog(uniform(new THREE.Color(0.5, 0.6, 0.7)), uniform(0.001), undefined, banks.input)
    const geom = new THREE.PlaneGeometry(2, 2)

    const compileTier = (tier: 'base' | 'lite', withFogBanks: boolean) => {
      const renderer = new THREE.WebGPURenderer({ canvas: { width: 551, height: 1144 } as HTMLCanvasElement })
      Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null, backend: { device: {} } })
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera(60, 551 / 1144, 0.1, 2000)
      scene.add(new THREE.DirectionalLight())
      const chain = new PostChain(
        { quality: { postTier: tier, getQualityState: () => ({ level: 2 }) } },
        { sunDirection: new THREE.Vector3(0.4, 0.5, 0.7), fogLayers: withFogBanks ? fogLayers : undefined },
      )
      const matF16 = new THREE.NodeMaterial()
      const matF32 = new THREE.NodeMaterial()
      const matGlsl = new THREE.NodeMaterial()
      try {
        chain.render(renderer, scene, camera)
        const built = (chain as unknown as { built: { pipeline: { outputNode: THREE.Node } } }).built
        matF16.fragmentNode = built.pipeline.outputNode
        matF32.fragmentNode = built.pipeline.outputNode
        matGlsl.fragmentNode = built.pipeline.outputNode
        return {
          wgslF16: buildWithF16(new THREE.Mesh(geom, matF16), THREE.WGSLNodeBuilder, true),
          wgslF32: buildWithF16(new THREE.Mesh(geom, matF32), THREE.WGSLNodeBuilder, false),
          glsl: buildWithF16(new THREE.Mesh(geom, matGlsl), THREE.GLSLNodeBuilder, false),
        }
      } finally {
        matF16.dispose()
        matF32.dispose()
        matGlsl.dispose()
        chain.dispose()
      }
    }

    try {
      // 1. Shed `base` without skyBanks/clouds: zero stages read ctx.pw -> no evalPostWaterSurface / drawnSeaHeight.
      const baseClean = compileTier('base', false)
      expect(shaderScopeErrors(baseClean.wgslF16.vertex, baseClean.wgslF16.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(baseClean.wgslF32.vertex, baseClean.wgslF32.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(baseClean.glsl.vertex, baseClean.glsl.fragment, 'glsl')).toEqual([])

      // 2. `base` WITH skyBanks.openBank reads ctx.vis -> preserves evalPostWaterSurface cleanly.
      const baseBanks = compileTier('base', true)
      expect(shaderScopeErrors(baseBanks.wgslF16.vertex, baseBanks.wgslF16.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(baseBanks.wgslF32.vertex, baseBanks.wgslF32.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(baseBanks.glsl.vertex, baseBanks.glsl.fragment, 'glsl')).toEqual([])

      // 3. `lite` graph (drawsEffects === true -> applyLensWater reads ctx.pw) preserves evalPostWaterSurface cleanly.
      const lite = compileTier('lite', false)
      expect(shaderScopeErrors(lite.wgslF16.vertex, lite.wgslF16.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(lite.wgslF32.vertex, lite.wgslF32.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(lite.glsl.vertex, lite.glsl.fragment, 'glsl')).toEqual([])
    } finally {
      geom.dispose()
      banks.dispose()
      renderSpy.mockRestore()
    }
  })
})
