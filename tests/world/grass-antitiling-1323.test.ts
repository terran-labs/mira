/**
 * #1323: Stochastic hex anti-tiling for Alpine PBR meadow grass and shared ground textures.
 *
 * Invariants guarded:
 *  - Equilateral simplex/hex lattice weights sum to 1, transition continuously across shared
 *    triangle edges (no seams), preserve contrast via invStd, and average < 2.0 active taps.
 *  - Per-vertex trig-free hash produces non-periodic offsets and rotations along both axes.
 *  - Alpine PBR ground compiles cleanly on WebGPU (f32 and f16) and WebGL 2 (GLSL) with zero
 *    scope errors, strictly 1 texture_2d_array binding (+0 samplers, +0 textures), explicit
 *    gradient sampling (textureSampleGrad / textureGrad) for mip-seam safety, and within #772
 *    budgets across Desktop Ultra and Mobile High.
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
import { HEX_TILING, hexHash32Cpu, stochasticHexLattice, terrainPbrRocks } from '../../src/world/terrain/pbrTerrainPacks'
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
      const sum = weights[0] + weights[1] + weights[2]
      expect(sum).toBeCloseTo(1, 5)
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

  it('compiles clean WGSL (f32 and f16) and WebGL 2 GLSL with +0 samplers/textures and explicit mip gradients', () => {
    const tiers: [string, 1 | 2, QualityLevel][] = [
      ['Desktop Ultra (gfx=5)', 2, 5],
      ['Mobile High (gfx=3)', 1, 3],
    ]
    for (const [label, prof, level] of tiers) {
      for (const hasF16 of [false, true]) {
        const { vertex, fragment } = compileAlpineTerrain(prof, level, T.WGSLNodeBuilder, hasF16)
        expect(shaderScopeErrors(vertex, fragment, 'wgsl'), `${label} f16=${hasF16} scope`).toEqual([])
        const texs = [...fragment.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1])
        const samplers = [...fragment.matchAll(/var\s+\w+\s*:\s*(sampler(?:_comparison)?)\b/g)].map(m => m[1])
        const arrays = texs.filter(t => t.includes('texture_2d_array')).length
        const beside = texs.filter(x => !x.startsWith('texture_depth')).length + LIVE_ONLY_TEXTURES
        const depth = texs.filter(x => x.startsWith('texture_depth')).length
        const lines = fragment.split('\n').length
        console.log(
          `[wgsl-1323] ${label} ${hasF16 ? 'f16' : 'f32'}: samplers=${samplers.length} textures=${texs.length} (beside=${beside}, depth=${depth}, arrays=${arrays}) lines=${lines} bytes=${Buffer.byteLength(fragment, 'utf8')}`,
        )
        expect(arrays, `${label} ${hasF16 ? 'f16' : 'f32'}: strictly 1 texture_2d_array`).toBe(1)
        expect(beside, `${label} ${hasF16 ? 'f16' : 'f32'}: beside cascades`).toBeLessThanOrEqual(GROUND_TEXTURES_BESIDE_CASCADES)
        expect(beside + depth, `${label} ${hasF16 ? 'f16' : 'f32'}: total textures`).toBeLessThanOrEqual(GROUND_SAMPLED_TEXTURES)
        expect(fragment, `${label} ${hasF16 ? 'f16' : 'f32'}: explicit mip gradients`).toContain('textureSampleGrad(')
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
    }
  }, 60_000)
})
