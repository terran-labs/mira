/**
 * Wave 42B (#151, #445): De-unroll 13-tap Gaussian blur (+ 13x inline ACES) in
 * `src/liquid-glass/gaussian.ts`.
 *
 * Verifies:
 *  - Both `Glass horizontal blur` (with `acesToSrgbF16` / `renderOutput` tone-mapped
 *    scene source and `{ bounds, boxes, surfaceCount }` culling matching `GlassPost.ts`)
 *    and `Glass vertical blur` compile cleanly across WGSL f16, WGSL f32, and GLSL
 *    with `0` `shaderScopeErrors`.
 *  - The 13-tap Gaussian kernel runs in a single TSL `Loop(13)` instead of 13x JS
 *    unrolling: horizontal emits 1 `acesToSrgbF16` call (not 13) and 1 blur texture
 *    sample inside the loop (+ 1 alpha carry sample outside); vertical emits 1 blur
 *    texture sample inside the loop (+ 1 alpha memory sample outside).
 *  - Unculled (`!bounds`) callers (such as `src/liquid-glass/demo/main.ts`) also
 *    compile cleanly across WGSL f16, WGSL f32, and GLSL with `0` `shaderScopeErrors`.
 *  - `glassBlurTaps` invariants remain untouched (13 paired bilinear taps, weights sum
 *    to 1, symmetric offsets and weights around 0).
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { Fn, renderOutput, texture, toneMappingExposure, uniform, uniformArray, vec4 } from 'three/tsl'
import { acesToSrgbF16, enableF16, useShaderF16 } from '../../src/core/shaderF16'
import { createGlassGaussian } from '../../src/liquid-glass/gaussian'
import { glassBlurTaps } from '../../src/liquid-glass/gaussianKernel'
import { shaderScopeErrors } from '../lib/shaderScope'

type N = any

type Built = {
  scene: THREE.Scene
  camera: THREE.Camera
  lightsNode: THREE.LightsNode
  build(): void
  vertexShader: string
  fragmentShader: string
}

function buildPass(
  rttPass: N,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  hasF16: boolean,
): { vertex: string; fragment: string } {
  const mat = new THREE.NodeMaterial()
  mat.name = rttPass.name
  mat.fragmentNode = rttPass.node
  const geom = new THREE.PlaneGeometry(2, 2)
  const mesh = new THREE.Mesh(geom, mat)
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => hasF16 && feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.outputColorSpace = THREE.SRGBColorSpace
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
    mat.dispose()
  }
}

function makeSceneTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1)
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  return tex
}

function makeToneMappedSource(source: N) {
  const toneMapRgb = (raw: N) => Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return acesToSrgbF16({ rawIn: raw, exposure: toneMappingExposure }) as N
    }
    return renderOutput(vec4(raw, 1), THREE.ACESFilmicToneMapping, THREE.SRGBColorSpace).rgb
  })()
  return (coord: N) => toneMapRgb(source.sample(coord).level(0).rgb)
}

describe('Wave 42B: liquid-glass Gaussian blur loop (#151, #445)', () => {
  it('preserves 13-tap bilinear kernel weight sum and symmetry', () => {
    expect(glassBlurTaps).toHaveLength(13)
    const weightSum = glassBlurTaps.reduce((acc, t) => acc + t.weight, 0)
    expect(weightSum).toBeCloseTo(1, 10)
    // First 12 taps pair symmetrically across the 25-sample [-12..12] discrete kernel;
    // the 13th tap is the unpaired right tail (+12 * 4 = +48 pt).
    expect(glassBlurTaps[0].offset).toBeLessThan(0)
    expect(glassBlurTaps[glassBlurTaps.length - 1].offset).toBeCloseTo(48, 10)
    // Verify monotonic increasing offsets and positive weights.
    for (let i = 0; i < glassBlurTaps.length; i++) {
      expect(glassBlurTaps[i].weight).toBeGreaterThan(0)
      if (i > 0) expect(glassBlurTaps[i].offset).toBeGreaterThan(glassBlurTaps[i - 1].offset)
    }
    // Mean offset of the underlying symmetric 25-tap Gaussian is 0.
    const meanOffset = glassBlurTaps.reduce((acc, t) => acc + t.offset * t.weight, 0)
    expect(meanOffset).toBeCloseTo(0, 10)
  })

  it('compiles culled horizontal and vertical passes as single 13-tap loops with 0 scope errors', () => {
    const sceneTex = makeSceneTexture()
    const source = texture(sceneTex)
    const viewport = uniform(new THREE.Vector4(1280, 720, 2, 0))
    const frost = uniform(1)
    const bounds = uniform(new THREE.Vector4(0, 0, 1280, 720))
    const boxes = uniformArray(Array.from({ length: 32 }, () => new THREE.Vector4()), 'vec4')
    const surfaceCount = uniform(4, 'int')

    const blur = createGlassGaussian(makeToneMappedSource(source), viewport, frost, { bounds, boxes, surfaceCount })

    try {
      const [horizontal, vertical] = blur.passes
      expect(horizontal.name).toBe('Glass horizontal blur')
      expect(vertical.name).toBe('Glass vertical blur')

      const configs: Array<{
        label: string
        Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder
        hasF16: boolean
        lang: 'wgsl' | 'glsl'
      }> = [
        { label: 'WGSL f16', Builder: THREE.WGSLNodeBuilder, hasF16: true, lang: 'wgsl' },
        { label: 'WGSL f32', Builder: THREE.WGSLNodeBuilder, hasF16: false, lang: 'wgsl' },
        { label: 'GLSL', Builder: THREE.GLSLNodeBuilder, hasF16: false, lang: 'glsl' },
      ]

      for (const cfg of configs) {
        const h = buildPass(horizontal, cfg.Builder, cfg.hasF16)
        const v = buildPass(vertical, cfg.Builder, cfg.hasF16)

        expect(shaderScopeErrors(h.vertex, h.fragment, cfg.lang), `${horizontal.name} ${cfg.label}`).toEqual([])
        expect(shaderScopeErrors(v.vertex, v.fragment, cfg.lang), `${vertical.name} ${cfg.label}`).toEqual([])

        // Culling loop (boxes) + blur tap loop (13) = 2 `for` loops in each pass.
        expect((h.fragment.match(/\bfor\s*\(/g) ?? []).length, `${horizontal.name} ${cfg.label} loops`).toBe(2)
        expect((v.fragment.match(/\bfor\s*\(/g) ?? []).length, `${vertical.name} ${cfg.label} loops`).toBe(2)

        // Exactly 1 blur texture fetch inside the loop + 1 alpha carry/memory fetch outside = 2 fetches total.
        const sampleRe = cfg.lang === 'wgsl' ? /textureSample(?:Level)?\(/g : /texture(?:Lod)?\(/g
        expect((h.fragment.match(sampleRe) ?? []).length, `${horizontal.name} ${cfg.label} texture fetches`).toBe(2)
        expect((v.fragment.match(sampleRe) ?? []).length, `${vertical.name} ${cfg.label} texture fetches`).toBe(2)

        // Horizontal f16 invokes acesToSrgbF16 once inside the loop (not 13x unrolled).
        if (cfg.hasF16) {
          const acesCalls = (h.fragment.match(/acesToSrgbF16\(/g) ?? []).length
          expect(acesCalls, 'horizontal f16 acesToSrgbF16 call count').toBe(1)
        }

        // Byte budgets locking in the de-unroll win (baseline WGSL f16 FS was ~9.3 KB horiz + ~5.7 KB vert).
        const hFsBytes = Buffer.byteLength(h.fragment, 'utf8')
        const vFsBytes = Buffer.byteLength(v.fragment, 'utf8')
        if (cfg.lang === 'wgsl') {
          expect(hFsBytes, `${horizontal.name} ${cfg.label} FS bytes`).toBeLessThan(5500)
          expect(vFsBytes, `${vertical.name} ${cfg.label} FS bytes`).toBeLessThan(3500)
        } else {
          expect(hFsBytes, `${horizontal.name} ${cfg.label} FS bytes`).toBeLessThan(5500)
          expect(vFsBytes, `${vertical.name} ${cfg.label} FS bytes`).toBeLessThan(3800)
        }
      }
    } finally {
      blur.dispose()
      sceneTex.dispose()
    }
  })

  it('compiles unculled (no bounds) blur passes cleanly across WGSL f16, WGSL f32, and GLSL', () => {
    const sceneTex = makeSceneTexture()
    const source = texture(sceneTex)
    const viewport = uniform(new THREE.Vector4(1280, 720, 2, 0))
    const blur = createGlassGaussian(makeToneMappedSource(source), viewport)

    try {
      const configs: Array<{
        label: string
        Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder
        hasF16: boolean
        lang: 'wgsl' | 'glsl'
      }> = [
        { label: 'WGSL f16', Builder: THREE.WGSLNodeBuilder, hasF16: true, lang: 'wgsl' },
        { label: 'WGSL f32', Builder: THREE.WGSLNodeBuilder, hasF16: false, lang: 'wgsl' },
        { label: 'GLSL', Builder: THREE.GLSLNodeBuilder, hasF16: false, lang: 'glsl' },
      ]

      for (const pass of blur.passes) {
        for (const cfg of configs) {
          const out = buildPass(pass, cfg.Builder, cfg.hasF16)
          expect(shaderScopeErrors(out.vertex, out.fragment, cfg.lang), `unculled ${pass.name} ${cfg.label}`).toEqual([])
          expect((out.fragment.match(/\bfor\s*\(/g) ?? []).length, `unculled ${pass.name} ${cfg.label} loops`).toBe(1)
        }
      }
    } finally {
      blur.dispose()
      sceneTex.dispose()
    }
  })
})
