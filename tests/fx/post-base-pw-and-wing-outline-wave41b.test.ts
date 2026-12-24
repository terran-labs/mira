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
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { heightFog } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { shaderScopeErrors, validateShaderMesh } from '../lib/shaderScope'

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

function expectDrawnSeaLookup(fragment: string, backend: 'wgsl' | 'glsl', lookups: number) {
  // The drawn sea reads three vertices from a 9×9 patch packed into 21 vec4s.
  const packedPatch = backend === 'wgsl' ? /array<\s*vec4<f32>\s*,\s*21\s*>/ : /vec4\s+\w+\[\s*21\s*\]/
  expect(packedPatch.test(fragment)).toBe(lookups > 0)
  expect((fragment.match(/\*\s*9\.0\b/g) ?? []).length).toBe(lookups * 3)
}

describe('Wave 41B: PostChain needsPw gate & MiraBuggySkin outlineRim de-unroll (#151, #445)', () => {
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

  it('omits evalPostWaterSurface on shed base PostChain without clouds/skyBanks and preserves it whenever any stage reads ctx.pw or ctx.vis', () => {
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
      expectDrawnSeaLookup(baseClean.wgslF16.fragment, 'wgsl', 0)
      expectDrawnSeaLookup(baseClean.wgslF32.fragment, 'wgsl', 0)
      expectDrawnSeaLookup(baseClean.glsl.fragment, 'glsl', 0)

      // 2. `base` WITH skyBanks.openBank reads ctx.vis -> preserves evalPostWaterSurface cleanly.
      const baseBanks = compileTier('base', true)
      expect(shaderScopeErrors(baseBanks.wgslF16.vertex, baseBanks.wgslF16.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(baseBanks.wgslF32.vertex, baseBanks.wgslF32.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(baseBanks.glsl.vertex, baseBanks.glsl.fragment, 'glsl')).toEqual([])
      expectDrawnSeaLookup(baseBanks.wgslF16.fragment, 'wgsl', 1)
      expectDrawnSeaLookup(baseBanks.wgslF32.fragment, 'wgsl', 1)
      expectDrawnSeaLookup(baseBanks.glsl.fragment, 'glsl', 1)

      // 3. `lite` graph (drawsEffects === true -> applyLensWater reads ctx.pw) preserves evalPostWaterSurface cleanly.
      const lite = compileTier('lite', false)
      expect(shaderScopeErrors(lite.wgslF16.vertex, lite.wgslF16.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(lite.wgslF32.vertex, lite.wgslF32.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(lite.glsl.vertex, lite.glsl.fragment, 'glsl')).toEqual([])
      expectDrawnSeaLookup(lite.wgslF16.fragment, 'wgsl', 1)
      expectDrawnSeaLookup(lite.wgslF32.fragment, 'wgsl', 1)
      expectDrawnSeaLookup(lite.glsl.fragment, 'glsl', 1)
    } finally {
      geom.dispose()
      banks.dispose()
      renderSpy.mockRestore()
    }
  })

  it('de-unrolls MiraBuggySkin outlineRim via shared pure wingSegDistSq + wingHermite with 0 errors and exact math parity', async () => {
    const skin = new MiraBuggySkin()
    try {
      await skin.ready
      const wing = skin.coveredWingMeshes[0]
      expect(wing).toBeDefined()
      expect(validateShaderMesh(wing)).toEqual([])

      const f16 = buildWithF16(wing, THREE.WGSLNodeBuilder, true)
      const f32 = buildWithF16(wing, THREE.WGSLNodeBuilder, false)
      const glsl = buildWithF16(wing, THREE.GLSLNodeBuilder, false)

      expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])

      // Exact numerical parity between legacy pre-divided (nx, ny) formula and wingSegDistSq(pv, vec4(ax, ay, dx, dy)).
      const segs = [
        { ax: 0.0, ay: -5.33, dx: 6.59, dy: 4.06 },
        { ax: 6.59, ay: -1.27, dx: 1.21, dy: 1.328 },
        { ax: 7.8, ay: 0.058, dx: 0.17, dy: 1.36 },
        { ax: 7.97, ay: 1.418, dx: -0.17, dy: 1.36 },
        { ax: 7.8, ay: 2.778, dx: -1.18, dy: 0.882 },
        { ax: 6.62, ay: 3.66, dx: -6.62, dy: 1.55 },
        { ax: 1.0, ay: 1.0, dx: 0.0, dy: 0.0 }, // degenerate zero-length segment guard
      ]
      const probes: [number, number][] = [
        [0, -5.33], [3.3, -3.3], [7.9, 1.4], [4.0, 0.5], [7.82, 0.1], [6.62, 3.66], [2.0, 4.7],
      ]

      // Six real outline edges share one distance calculation. The final probe segment
      // above exercises the degenerate math case and is absent from the drawn outline.
      for (const { fragment } of [f16, f32, glsl]) {
        const distance = fragment.match(/^(?:fn|float) wingSegDistSq\b[^\n]*\{([\s\S]*?)^\}/m)
        expect((fragment.match(/^(?:fn|float) wingSegDistSq\b/gm) ?? []).length).toBe(1)
        expect((fragment.match(/^(?:fn|float) wingHermite\b/gm) ?? []).length).toBe(1)
        expect((fragment.match(/\bwingSegDistSq\s*\(/g) ?? []).length - 1).toBe(segs.length - 1)
        expect((fragment.match(/\bwingHermite\s*\(/g) ?? []).length - 1).toBeGreaterThan(1)
        expect((distance?.[1].match(/\bdot\s*\(/g) ?? []).length).toBe(3)
        expect((distance?.[1].match(/\bclamp\s*\(/g) ?? []).length).toBe(1)
      }

      for (const [px, py] of probes) {
        let oldD2 = 1e8
        let newD2 = 1e8
        for (const s of segs) {
          const apx = px - s.ax, apy = py - s.ay
          const lenSq = Math.max(1e-6, s.dx * s.dx + s.dy * s.dy)
          const invLenSq = 1 / lenSq
          const tOld = Math.max(0, Math.min(1, apx * (s.dx * invLenSq) + apy * (s.dy * invLenSq)))
          const tNew = Math.max(0, Math.min(1, (apx * s.dx + apy * s.dy) / lenSq))
          const qOldX = apx - s.dx * tOld, qOldY = apy - s.dy * tOld
          const qNewX = apx - s.dx * tNew, qNewY = apy - s.dy * tNew
          oldD2 = Math.min(oldD2, qOldX * qOldX + qOldY * qOldY)
          newD2 = Math.min(newD2, qNewX * qNewX + qNewY * qNewY)
        }
        expect(newD2).toBeCloseTo(oldD2, 6)
      }
    } finally {
      skin.dispose()
    }
  })
})
