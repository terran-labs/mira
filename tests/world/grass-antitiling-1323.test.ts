/**
 * #1323: Stochastic anti-tiling for Alpine PBR meadow grass and shared ground textures.
 *
 * Invariants guarded:
 *  - Desktop: equilateral simplex/hex lattice weights sum to 1, transition continuously across
 *    shared triangle edges (no seams), preserve contrast via invStd, and average < 2.0 active taps.
 *  - Desktop: per-vertex trig-free hash produces non-periodic offsets and rotations along both axes.
 *  - Mobile: lean banded stochastic anti-tiling uses exact trig-free unit-circle rotations, stays
 *    C0/C1 continuous across band and dominant-swap boundaries, averages < 1.65 albedo taps, and
 *    breaks periodic grid autocorrelation on a wide meadow.
 *  - Alpine PBR ground compiles cleanly on WebGPU (f32 and f16) and WebGL 2 (GLSL) with zero
 *    scope errors, strictly 1 texture_2d_array binding (+0 samplers, +0 textures), explicit
 *    gradient sampling (textureSampleGrad / textureGrad) for mip-seam safety, and within #772
 *    budgets across Desktop High/Ultra and Mobile Medium/High.
 *  - Mobile Medium/High emit zero turf `for` loops and zero hex-lattice helpers (at most 2 static
 *    layer-3 albedo + 1 layer-7 normal `textureSampleGrad` sites, zero `cos`/`sin`/`pow`/`inverseSqrt`
 *    in turf), while Desktop High/Ultra preserve the full 3-tap stochastic hex anti-tiling shader.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { texture } from 'three/tsl'
import { params } from '../../shared/params'
import '../../src/world/terrain/settings'
import { flashSwitches } from '../../src/core/flashSwitches'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { GROUND_SAMPLED_TEXTURES, GROUND_TEXTURES_BESIDE_CASCADES, LIVE_ONLY_TEXTURES, noteGrantedSampledTextures } from '../../src/core/textureBudget'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial, type GroundNode } from '../../src/world/terrain/material'
import {
  HEX_TILING, MOBILE_TILING, hexHash32Cpu, mobileBandFieldCpu, mobileBandTransformCpu,
  mobileBandWeightsCpu, stochasticHexLattice, terrainPbrRocks,
} from '../../src/world/terrain/pbrTerrainPacks'
import { createEnvironment } from '../../src/world/Environment'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { shaderScopeErrors } from '../lib/shaderScope'

const saved = params.snapshot('all')
const savedPbrSwitch = flashSwitches.pbrRocks0
afterAll(() => {
  params.applySnapshot(saved)
  flashSwitches.pbrRocks0 = savedPbrSwitch
  noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: 16 } } } })
})

const coverage = new T.DataTexture(new Uint8Array(4), 1, 1)
const coverShade = (at: GroundNode, col: GroundNode): GroundNode => col.mul(texture(coverage, at.xz).r)

function compileAlpineTerrain(
  prof: 1 | 2,
  level: QualityLevel,
  Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder,
  hasF16: boolean,
) {
  noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: GROUND_SAMPLED_TEXTURES } } } })
  params.set(qualityProfile.def.id, prof)
  params.set(qualityLevel.def.id, level)
  for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)
  params.set(terrainPbrRocks.def.id, 1)
  flashSwitches.pbrRocks0 = false

  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const env = createEnvironment({ scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
  try {
    const field = new ClipmapField()
    field.setMicroGain(level >= 4 ? 1 : 0)
    const ground = createTerrainMaterial(field.nodes())
    ground.setLook(2, false, false, 95, false, true, 4)
    ground.setZoneTop(550)
    ground.setRoads([], 2048, [{ x: 0, z: 0 }])
    ground.setCoverShade(coverShade)
    const geo = new T.PlaneGeometry(4, 4, 2, 2)
    const n = geo.getAttribute('position').count
    geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
    geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
    const mesh = new T.Mesh(geo, ground.material)
    const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    Object.assign(renderer.backend, { renderer })
    renderer.hasFeature = (f: string) => hasF16 && f === 'shader-f16'
    ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
    renderer.shadowMap.enabled = true
    mesh.receiveShadow = true
    scene.add(mesh)
    const lights = scene.children.filter(o => (o as T.Light).isLight) as T.Light[]
    const b = new Builder(mesh, renderer) as unknown as {
      scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; vertexShader: string; fragmentShader: string
    }
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights(lights)
    b.build()
    const vertex = b.vertexShader
    const fragment = b.fragmentShader
    scene.remove(mesh)
    ground.dispose(); geo.dispose()
    return { vertex, fragment }
  } finally {
    env.dispose?.()
  }
}

describe('stochastic grass anti-tiling (#1323)', () => {
  it('maintains C0 continuity, unit weight sum, variance preservation, and lean tap count', () => {
    let activeTapSum = 0
    const N = 2500
    for (let k = 0; k < N; k++) {
      const px = ((k % 50) - 25) * 0.173
      const py = (Math.floor(k / 50) - 25) * 0.191
      const { weights, invStd } = stochasticHexLattice(px, py)
      const sum = weights[0] + weights[1]
      expect(sum + weights[2]).toBeCloseTo(1, 5)
      expect(invStd).toBeGreaterThanOrEqual(0.999)
      expect(invStd).toBeLessThanOrEqual(HEX_TILING.invStdCap + 0.01)
      activeTapSum += weights.filter(w => w > 0).length
    }
    // Zero-thresholded quartic weights skip inactive vertices, staying below 2.0 taps/pixel.
    expect(activeTapSum / N).toBeLessThan(1.8)

    // Continuity across shared triangle diagonal (sx == sy).
    for (let i = 1; i < 40; i++) {
      const t = i / 40
      const eps = 1e-5
      const a = stochasticHexLattice(HEX_TILING.unskewX * (t + eps), t - 0.5 * (t + eps))
      const b = stochasticHexLattice(HEX_TILING.unskewX * (t - eps), t - 0.5 * (t - eps))
      const mapA = new Map(a.vertices.map((v, idx) => [`${v[0]},${v[1]}`, a.weights[idx]]))
      const mapB = new Map(b.vertices.map((v, idx) => [`${v[0]},${v[1]}`, b.weights[idx]]))
      for (const key of new Set([...mapA.keys(), ...mapB.keys()])) {
        expect(Math.abs((mapA.get(key) ?? 0) - (mapB.get(key) ?? 0))).toBeLessThan(1e-3)
      }
    }
  })

  it('produces non-periodic per-vertex offsets and rotations across a wide meadow', () => {
    const seen = new Set<string>()
    let diffX = 0, diffY = 0
    for (let x = -20; x < 20; x++) {
      for (let y = -20; y < 20; y++) {
        const [ox, oy, ang] = hexHash32Cpu(x, y)
        expect(ox).toBeGreaterThanOrEqual(0)
        expect(ox).toBeLessThan(1)
        expect(oy).toBeGreaterThanOrEqual(0)
        expect(oy).toBeLessThan(1)
        expect(ang).toBeGreaterThanOrEqual(0)
        expect(ang).toBeLessThan(1)
        seen.add(`${Math.round(ox * 1000)},${Math.round(oy * 1000)},${Math.round(ang * 1000)}`)
      }
    }
    for (let k = -50; k < 50; k++) {
      diffX += Math.abs(hexHash32Cpu(k, 3)[2] - hexHash32Cpu(k + 1, 3)[2])
      diffY += Math.abs(hexHash32Cpu(3, k)[2] - hexHash32Cpu(3, k + 1)[2])
    }
    expect(seen.size).toBeGreaterThan(1550)
    expect(diffX / 100).toBeGreaterThan(0.22)
    expect(diffY / 100).toBeGreaterThan(0.22)
  })

  it('breaks grass grid tiling on mobile with trig-free unit rotations, C0/C1 continuity, and < 1.65 avg albedo taps', () => {
    // 1. Rational unit-circle rotation precision + non-periodic spread across 400 bands.
    const seen = new Set<string>()
    let angDiffSum = 0
    for (let k = -200; k < 200; k++) {
      const [ox, oy, c, s] = mobileBandTransformCpu(k)
      expect(ox).toBeGreaterThanOrEqual(0)
      expect(ox).toBeLessThan(1)
      expect(oy).toBeGreaterThanOrEqual(0)
      expect(oy).toBeLessThan(1)
      expect(Math.abs(c * c + s * s - 1)).toBeLessThan(1e-12)
      seen.add(`${Math.round(ox * 1000)},${Math.round(oy * 1000)},${Math.round(c * 100)}`)
      const [, , c2, s2] = mobileBandTransformCpu(k + 1)
      angDiffSum += Math.acos(Math.max(-1, Math.min(1, c * c2 + s * s2)))
    }
    expect(seen.size).toBeGreaterThan(390)
    expect((angDiffSum / 400) * (180 / Math.PI)).toBeGreaterThan(45)

    // 2. Continuity across integer band boundaries and half-band dominant-swap line (bf = 0.5).
    const eps = 1e-5
    for (let k = -8; k <= 8; k++) {
      const lo = mobileBandWeightsCpu(k - eps)
      const hi = mobileBandWeightsCpu(k + eps)
      expect(lo.kDom).toBe(k)
      expect(hi.kDom).toBe(k)
      expect(lo.wSec).toBe(0)
      expect(hi.wSec).toBe(0)
      expect(lo.seamMask).toBeCloseTo(1, 5)
      expect(hi.seamMask).toBeCloseTo(1, 5)

      const swapL = mobileBandWeightsCpu(k + 0.5 - eps)
      const swapR = mobileBandWeightsCpu(k + 0.5 + eps)
      expect(swapL.kDom).toBe(k)
      expect(swapL.kSec).toBe(k + 1)
      expect(swapR.kDom).toBe(k + 1)
      expect(swapR.kSec).toBe(k)
      expect(Math.abs(swapL.wSec - 0.5)).toBeLessThan(1e-3)
      expect(Math.abs(swapR.wSec - 0.5)).toBeLessThan(1e-3)
      // Normal/roughness attenuation hits zero right at the dominant-band swap line (zero seam).
      expect(swapL.seamMask).toBeLessThan(1e-3)
      expect(swapR.seamMask).toBeLessThan(1e-3)
    }

    // 3. Polynomial invStd closely tracks exact 1/sqrt(w^2 + (1-w)^2) without inverseSqrt.
    for (let i = 0; i <= 50; i++) {
      const w = (i / 50) * 0.5
      const u = w * (1 - w)
      const exact = 1 / Math.sqrt(w * w + (1 - w) * (1 - w))
      const poly = 1 + u * (1 + u * MOBILE_TILING.invStdQuad)
      expect(Math.abs(poly - exact)).toBeLessThan(0.02)
    }

    // 4. Spatial autocorrelation on a 32 m x 32 m meadow with a high-contrast periodic tile:
    //    lean mobile breaks the repeating grid cleanly while averaging < 1.65 albedo taps/pixel.
    const fract = (x: number) => x - Math.floor(x)
    const tile = (u: number, v: number) => {
      const uu = fract(u), vv = fract(v)
      const spot = Math.exp(-((uu - 0.32) ** 2 + (vv - 0.61) ** 2) * 38)
      return 0.5 + 0.35 * (0.5 * Math.sin(2 * Math.PI * uu) * Math.cos(2 * Math.PI * vv)) - 0.45 * spot
    }
    const N = 128, step = 0.25
    const baseGrid = new Float64Array(N * N)
    const mobGrid = new Float64Array(N * N)
    let mobTapSum = 0
    for (let iy = 0; iy < N; iy++) {
      for (let ix = 0; ix < N; ix++) {
        const x = ix * step + 13.7, z = iy * step - 21.3
        baseGrid[iy * N + ix] = tile(x * HEX_TILING.turfUvScale, z * HEX_TILING.turfUvScale)
        const mid = Math.sin(x * 0.09 + 1.3) * Math.cos(z * 0.09 - 0.7)
        const broad = Math.sin(x * 0.012 - 0.4) * Math.cos(z * 0.012 + 0.9)
        const band = mobileBandFieldCpu(x, z, mid, broad)
        const { kDom, kSec, wSec, invStd } = mobileBandWeightsCpu(band)
        const bu = x * HEX_TILING.turfUvScale, bv = z * HEX_TILING.turfUvScale
        const sampleK = (k: number) => {
          const [ox, oy, c, s] = mobileBandTransformCpu(k)
          return tile(bu * c - bv * s + ox, bu * s + bv * c + oy)
        }
        let v = sampleK(kDom)
        mobTapSum += 1
        if (wSec > 0.001) {
          v = 0.46 + (v * (1 - wSec) + sampleK(kSec) * wSec - 0.46) * invStd
          mobTapSum += 1
        }
        mobGrid[iy * N + ix] = v
      }
    }
    expect(mobTapSum / (N * N)).toBeLessThan(1.65)
    const peakAutocorr = (grid: Float64Array) => {
      let mean = 0
      for (let i = 0; i < grid.length; i++) mean += grid[i]
      mean /= grid.length
      let vr = 0
      for (let i = 0; i < grid.length; i++) vr += (grid[i] - mean) ** 2
      vr /= grid.length
      let peak = 0
      for (let dy = -28; dy <= 28; dy += 2) {
        for (let dx = -28; dx <= 28; dx += 2) {
          const d = Math.hypot(dx * step, dy * step)
          if (d < 1.8 || d > 7.5) continue
          let sum = 0, cnt = 0
          const x0 = Math.max(0, -dx), x1 = Math.min(N, N - dx)
          const y0 = Math.max(0, -dy), y1 = Math.min(N, N - dy)
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              sum += (grid[y * N + x] - mean) * (grid[(y + dy) * N + (x + dx)] - mean)
              cnt++
            }
          }
          peak = Math.max(peak, Math.abs(sum / (cnt * vr)))
        }
      }
      return peak
    }
    expect(peakAutocorr(baseGrid)).toBeGreaterThan(0.85)
    expect(peakAutocorr(mobGrid)).toBeLessThan(0.22)
  })

  it('compiles lean zero-loop mobile WGSL/GLSL while preserving full desktop hex anti-tiling and #772 budgets', () => {
    const tiers: [string, 1 | 2, QualityLevel][] = [
      ['Desktop High (gfx=3)', 2, 3],
      ['Desktop Ultra (gfx=5)', 2, 5],
      ['Mobile Medium (gfx=2)', 1, 2],
      ['Mobile High (gfx=3)', 1, 3],
    ]
    const loopCountByKey = new Map<string, number>()
    for (const [label, prof, level] of tiers) {
      const isMobile = prof === 1
      for (const hasF16 of [false, true]) {
        const { vertex, fragment } = compileAlpineTerrain(prof, level, T.WGSLNodeBuilder, hasF16)
        expect(shaderScopeErrors(vertex, fragment, 'wgsl'), `${label} f16=${hasF16} scope`).toEqual([])
        const texs = [...fragment.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1])
        const samplers = [...fragment.matchAll(/var\s+\w+\s*:\s*(sampler(?:_comparison)?)\b/g)].map(m => m[1])
        const arrays = texs.filter(t => t.includes('texture_2d_array')).length
        const beside = texs.filter(x => !x.startsWith('texture_depth')).length + LIVE_ONLY_TEXTURES
        const depth = texs.filter(x => x.startsWith('texture_depth')).length
        const lines = fragment.split('\n').length
        const texGrads = [...fragment.matchAll(/textureSampleGrad\(/g)].length
        const forLoops = [...fragment.matchAll(/\bfor\s*\(/g)].length
        const trigCalls = [...fragment.matchAll(/\b(?:cos|sin)\(/g)].length
        const invSqrts = [...fragment.matchAll(/\binverseSqrt\(/g)].length
        const powCalls = [...fragment.matchAll(/\bpow\(/g)].length
        const turfAlbGrads = [...fragment.matchAll(/textureSampleGrad\([^;]*,\s*3\s*,/g)].length
        const turfNrmGrads = [...fragment.matchAll(/textureSampleGrad\([^;]*,\s*7\s*,/g)].length
        loopCountByKey.set(`${label}:${hasF16}`, forLoops)
        console.log(
          `[wgsl-1323] ${label} ${hasF16 ? 'f16' : 'f32'}: samplers=${samplers.length} textures=${texs.length} (beside=${beside}, depth=${depth}, arrays=${arrays}) lines=${lines} bytes=${Buffer.byteLength(fragment, 'utf8')} texGrad=${texGrads} (turfAlb=${turfAlbGrads}, turfNrm=${turfNrmGrads}) loops=${forLoops} cosSin=${trigCalls} invSqrt=${invSqrts} pow=${powCalls}`,
        )
        expect(arrays, `${label} ${hasF16 ? 'f16' : 'f32'}: strictly 1 texture_2d_array`).toBe(1)
        expect(beside, `${label} ${hasF16 ? 'f16' : 'f32'}: beside cascades`).toBeLessThanOrEqual(GROUND_TEXTURES_BESIDE_CASCADES)
        expect(beside + depth, `${label} ${hasF16 ? 'f16' : 'f32'}: total textures`).toBeLessThanOrEqual(GROUND_SAMPLED_TEXTURES)
        expect(fragment, `${label} ${hasF16 ? 'f16' : 'f32'}: explicit mip gradients`).toContain('textureSampleGrad(')
        if (isMobile) {
          // Mobile must never compile the 3-tap hex lattice or turf loops; strictly <=2 albedo + 1 normal grad sites.
          expect(fragment, `${label} ${hasF16 ? 'f16' : 'f32'}: no hex skew in mobile WGSL`).not.toContain('1.1547005383792517')
          expect(fragment, `${label} ${hasF16 ? 'f16' : 'f32'}: no hexAlb loop on mobile`).not.toContain('hexAlb')
          expect(fragment, `${label} ${hasF16 ? 'f16' : 'f32'}: no hexNrm loop on mobile`).not.toContain('hexNrm')
          if (level > 3) expect(fragment, `${label} ${hasF16 ? 'f16' : 'f32'}: mobile normal distance early-out`).toContain('smoothstep( 55.0, 145.0')
          expect(turfAlbGrads, `${label} ${hasF16 ? 'f16' : 'f32'}: <=2 static turf albedo reads`).toBeLessThanOrEqual(2)
          expect(turfNrmGrads, `${label} ${hasF16 ? 'f16' : 'f32'}: exactly 1 static turf normal read`).toBe(1)
          expect(forLoops, `${label} ${hasF16 ? 'f16' : 'f32'}: zero turf loops`).toBeLessThanOrEqual(hasF16 ? 2 : 3)
        } else {
          // Desktop High & Ultra keep full 3-tap stochastic hex anti-tiling unchanged.
          expect(fragment, `${label} ${hasF16 ? 'f16' : 'f32'}: desktop keeps hex skew`).toContain('1.1547005383792517')
          expect(fragment, `${label} ${hasF16 ? 'f16' : 'f32'}: desktop keeps hexAlb loop`).toContain('hexAlb')
          expect(fragment, `${label} ${hasF16 ? 'f16' : 'f32'}: desktop keeps hexNrm loop`).toContain('hexNrm')
        }
        // Guard against Three.js r187 omitting renderGroup uniforms or texture bindings inside typed Fn helpers.
        const renderStructMatch = fragment.match(/var<uniform>\s+render\s*:\s*(\w+)/)
        if (renderStructMatch) {
          const structDef = fragment.match(new RegExp(`struct\\s+${renderStructMatch[1]}\\s*\\{([\\s\\S]*?)\\}`))?.[1] ?? ''
          for (const m of fragment.matchAll(/\brender\.(\w+)/g)) {
            expect(structDef, `${label} ${hasF16 ? 'f16' : 'f32'}: render.${m[1]} declared`).toContain(m[1])
          }
        }
        const declaredTex = new Set([...fragment.matchAll(/var\s+(\w+)\s*:\s*texture_/g)].map(m => m[1]))
        for (const m of fragment.matchAll(/textureSampleGrad\(\s*(\w+)/g)) {
          expect(declaredTex.has(m[1]), `${label} ${hasF16 ? 'f16' : 'f32'}: texture ${m[1]} declared`).toBe(true)
        }
      }
      const glsl = compileAlpineTerrain(prof, level, T.GLSLNodeBuilder, false)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${label} GLSL scope`).toEqual([])
      expect(glsl.fragment, `${label} GLSL explicit mip gradients`).toContain('textureGrad(')
      if (isMobile) {
        expect(glsl.fragment, `${label} GLSL: no hexAlb loop on mobile`).not.toContain('hexAlb')
        expect(glsl.fragment, `${label} GLSL: no hexNrm loop on mobile`).not.toContain('hexNrm')
      }
    }
    // Mobile High compiles strictly fewer loops than Desktop High (at least 2 fewer: both turf loops gone).
    for (const hasF16 of [false, true]) {
      expect(loopCountByKey.get(`Mobile High (gfx=3):${hasF16}`)!)
        .toBeLessThanOrEqual(loopCountByKey.get(`Desktop High (gfx=3):${hasF16}`)! - 2)
    }
  }, 60_000)
})
