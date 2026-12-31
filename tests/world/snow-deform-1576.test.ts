/**
 * Regression tests for field-switched (?snowDeform=1) 512x512 toroidal snow deformation (#1576).
 *
 * Verifies:
 *  - Toroidal wrap mapping, newly-exposed edge auto-zero detection, and smooth edge falloff (0.80..0.96).
 *  - Half-float refill banking: dt = 0 is an exact no-op and small frames bank cleanly past f16 quantum.
 *  - 0 B VRAM allocated when ?snowDeform=1 is off, on Mobile, on WebGL 2, or on non-snow biomes.
 *  - Zero VRAM leak across world switches (Glacial/Alpine -> non-snow) and dispose().
 *  - Alpine PBR Ultra & Glacial Ultra add ZERO sampled textures and ZERO samplers on both f32 and f16
 *    when ?snowDeform=1 is ON, staying <= 16 samplers and passing CPU WGSL shader validation (#504).
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import '../../src/world/terrain/settings'
import { flashSwitches } from '../../src/core/flashSwitches'
import { presetFor, qualityLevel, qualityProfile } from '../../src/core/quality'
import {
  GROUND_SAMPLED_TEXTURES,
  LIVE_ONLY_SAMPLERS,
  LIVE_ONLY_TEXTURES,
  SAMPLERS_PER_SHADER,
} from '../../src/core/textureBudget'
import { createEnvironment } from '../../src/world/Environment'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { LOOK_ALPINE } from '../../src/world/terrain/settings'
import {
  NYQUIST_3X3_WEIGHTS,
  SNOW_DEFORM_EDGE_END,
  SNOW_DEFORM_EDGE_START,
  SNOW_DEFORM_HALF,
  SNOW_DEFORM_MAX_BRUSHES,
  SNOW_DEFORM_MIN_REFILL_QUANTUM,
  SNOW_DEFORM_RES,
  SNOW_DEFORM_TEXEL,
  SNOW_DEFORM_WORDS,
  SnowDeformSystem,
  bankRefillStep,
  isTexelNewlyExposed,
  snowDeformAllocatedBytes,
  snowDeformCompiled,
  snowDeformEligible,
  snowDeformFalloff,
  snowDeformSharedBuffer,
  snowDeformStats,
  toroidalTexelOf,
  worldTexelOfSlot,
} from '../../src/world/terrain/snowDeform'
import { shaderScopeErrors, wgslReservedKeywordErrors, wgslSyntaxErrors } from '../lib/shaderScope'

const savedParams = params.snapshot('all')
const savedSwitch = flashSwitches.snowDeform1

afterEach(() => {
  flashSwitches.snowDeform1 = savedSwitch
  params.applySnapshot(savedParams)
})

function mockWebGpuRenderer(): { renderer: T.WebGPURenderer; computeCalls: () => number } {
  let calls = 0
  const renderer = {
    backend: { isWebGPUBackend: true },
    compute: () => { calls++ },
  } as unknown as T.WebGPURenderer
  return { renderer, computeCalls: () => calls }
}

describe('toroidal snow deformation math & refill banking (#1576)', () => {
  it('maps world coordinates toroidally, preserves slots across world-wrap shifts, and detects newly exposed edge texels', () => {
    for (const x of [-1024, -12.34, 0, 0.05, 27.99, 512.7]) {
      const slot = toroidalTexelOf(x, 0)
      expect(slot).toBeGreaterThanOrEqual(0)
      expect(slot).toBeLessThan(SNOW_DEFORM_RES)
      const origin = Math.floor(x / SNOW_DEFORM_TEXEL) - 100
      const recovered = worldTexelOfSlot(slot, origin, 0)
      expect(recovered).toBe(Math.floor(x / SNOW_DEFORM_TEXEL))
    }

    // Shifting world coords by +dx and wrapOffset by -dx/texel maps the same point to the exact same slot.
    const shiftTex = 64
    const shiftM = shiftTex * SNOW_DEFORM_TEXEL
    const wx = 13.7
    expect(toroidalTexelOf(wx + shiftM, -shiftTex)).toBe(toroidalTexelOf(wx, 0))

    // Scrolling the window +10 texels exposes [prevOrigin + 512 .. prevOrigin + 521] and keeps interior intact.
    const prevOrigin = -256
    expect(isTexelNewlyExposed(prevOrigin + 10, prevOrigin + 10, prevOrigin, prevOrigin)).toBe(false)
    expect(isTexelNewlyExposed(prevOrigin + SNOW_DEFORM_RES, prevOrigin + 10, prevOrigin, prevOrigin)).toBe(true)
    expect(isTexelNewlyExposed(prevOrigin - 1, prevOrigin + 10, prevOrigin, prevOrigin)).toBe(true)

    // Smooth edge falloff: 1 inside 0.80 half-width, 0 at >= 0.96 half-width, strictly decreasing between.
    expect(snowDeformFalloff(0, 0)).toBe(1)
    expect(snowDeformFalloff(SNOW_DEFORM_HALF * SNOW_DEFORM_EDGE_START, 0)).toBe(1)
    const mid = snowDeformFalloff(SNOW_DEFORM_HALF * 0.88, 0)
    expect(mid).toBeGreaterThan(0.2)
    expect(mid).toBeLessThan(0.8)
    expect(snowDeformFalloff(SNOW_DEFORM_HALF * SNOW_DEFORM_EDGE_END, 0)).toBe(0)
    expect(snowDeformFalloff(SNOW_DEFORM_HALF * 1.2, 0)).toBe(0)

    // Separable 3x3 binomial weights sum to exactly 1.0 and have exact zero Nyquist response (alternating +1/-1).
    const sum = NYQUIST_3X3_WEIGHTS.reduce((a, b) => a + b, 0)
    expect(sum).toBeCloseTo(1, 8)
    let nyquistX = 0
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) nyquistX += NYQUIST_3X3_WEIGHTS[j * 3 + i] * (i % 2 === 0 ? 1 : -1)
    expect(nyquistX).toBeCloseTo(0, 8)
  })

  it('banks half-float refill decay with dt = 0 exact no-op and spends only above quantization floor', () => {
    const bank = { accum: 0 }
    // dt = 0 or negative or non-finite must be an exact no-op.
    expect(bankRefillStep(bank, 0, 0.05)).toBe(0)
    expect(bankRefillStep(bank, -1, 0.05)).toBe(0)
    expect(bankRefillStep(bank, Number.NaN, 0.05)).toBe(0)
    expect(bank.accum).toBe(0)

    // Small 60 fps ticks bank silently until crossing SNOW_DEFORM_MIN_REFILL_QUANTUM.
    let spent = 0
    let spendCount = 0
    for (let f = 0; f < 60; f++) {
      const s = bankRefillStep(bank, 1 / 60, 0.012)
      if (s > 0) {
        expect(s).toBeGreaterThanOrEqual(SNOW_DEFORM_MIN_REFILL_QUANTUM)
        spent += s
        spendCount++
      }
    }
    expect(spendCount).toBeGreaterThanOrEqual(2)
    expect(spent + bank.accum).toBeCloseTo(0.012, 5)
  })
})

describe('toroidal snow deformation VRAM gating and lifecycle (#1576)', () => {
  it('allocates strictly 0 B when ?snowDeform=1 is off, on Mobile, on WebGL 2, or on non-snow biomes, and leaks 0 B on switch/dispose', () => {
    const sys = new SnowDeformSystem()
    const { renderer, computeCalls } = mockWebGpuRenderer()
    const webglRenderer = { backend: { isWebGPUBackend: false } } as unknown as T.WebGPURenderer
    const groundAt = () => 10
    const isSnowAt = () => true

    try {
      // Default OFF: 0 B VRAM even on Desktop Ultra Glacial WebGPU.
      flashSwitches.snowDeform1 = false
      params.set(qualityProfile.def.id, 2)
      params.set(qualityLevel.def.id, 5)
      expect(snowDeformCompiled()).toBe(false)
      expect(snowDeformEligible(LOOK_GLACIAL, true)).toBe(false)
      sys.update(renderer, 1 / 60, 0, 0, LOOK_GLACIAL, [], groundAt, isSnowAt)
      expect(sys.vramBytes).toBe(0)
      expect(snowDeformAllocatedBytes()).toBe(0)
      expect(computeCalls()).toBe(0)

      // ON on Mobile Medium/Ultra: still 0 B VRAM.
      flashSwitches.snowDeform1 = true
      params.set(qualityProfile.def.id, 1)
      params.set(qualityLevel.def.id, 5)
      expect(snowDeformEligible(LOOK_GLACIAL, true)).toBe(false)
      sys.update(renderer, 1 / 60, 0, 0, LOOK_GLACIAL, [], groundAt, isSnowAt)
      expect(sys.vramBytes).toBe(0)

      // ON on Desktop Ultra WebGL 2: still 0 B VRAM.
      params.set(qualityProfile.def.id, 2)
      expect(snowDeformEligible(LOOK_GLACIAL, false)).toBe(false)
      sys.update(webglRenderer, 1 / 60, 0, 0, LOOK_GLACIAL, [], groundAt, isSnowAt)
      expect(sys.vramBytes).toBe(0)

      // ON on Desktop Medium (level 2): still 0 B VRAM.
      params.set(qualityLevel.def.id, 2)
      expect(snowDeformEligible(LOOK_GLACIAL, true)).toBe(false)
      sys.update(renderer, 1 / 60, 0, 0, LOOK_GLACIAL, [], groundAt, isSnowAt)
      expect(sys.vramBytes).toBe(0)

      // ON on Desktop High (level 3) Glacial WebGPU: allocates 512x512 packed f16 storage + 3 KiB brushes (~2.00 MiB).
      params.set(qualityLevel.def.id, 3)
      expect(snowDeformEligible(LOOK_GLACIAL, true)).toBe(true)
      expect(snowDeformEligible(LOOK_ALPINE, true)).toBe(true)
      sys.update(renderer, 0, 0, 0, LOOK_GLACIAL, [], groundAt, isSnowAt)
      expect(sys.vramBytes).toBe(SNOW_DEFORM_WORDS * 4 + SNOW_DEFORM_MAX_BRUSHES * 3 * 4 * 4)
      expect(snowDeformStats().active).toBe(true)
      expect(snowDeformStats().format).toBe('RGBA16F-storage')
      expect(snowDeformStats().passes).toBe(1)
      expect(computeCalls()).toBe(1)

      // Stationary parked frame with dt = 0 and no brushes skips GPU compute pass completely.
      sys.update(renderer, 0, 0, 0, LOOK_GLACIAL, [], groundAt, isSnowAt)
      expect(snowDeformStats().passes).toBe(1)
      expect(snowDeformStats().skippedPasses).toBe(1)
      expect(computeCalls()).toBe(1)

      // Toroidal seam shift preserves window without resetting active state.
      expect(sys.shiftTile(2048, -2048)).toBe(true)
      sys.update(renderer, 0, 2048, -2048, LOOK_GLACIAL, [], groundAt, isSnowAt)
      expect(computeCalls()).toBe(1)
      expect(sys.shiftTile(-2048, 2048)).toBe(true)
      sys.update(renderer, 0, 0, 0, LOOK_GLACIAL, [], groundAt, isSnowAt)
      expect(computeCalls()).toBe(1)

      // Switching to a non-snow biome (Volcanic look = 0) immediately releases all GPU buffers (0 B leaked).
      sys.update(renderer, 1 / 60, 0, 0, 0, [], groundAt, isSnowAt)
      expect(sys.vramBytes).toBe(0)
      expect(snowDeformAllocatedBytes()).toBe(0)
      expect(snowDeformStats().active).toBe(false)

      // Re-entering Alpine High re-allocates cleanly, and dispose() returns strictly to 0 B.
      sys.update(renderer, 1 / 60, 10, -10, LOOK_ALPINE, [], groundAt, isSnowAt)
      expect(sys.vramBytes).toBe(SNOW_DEFORM_WORDS * 4 + SNOW_DEFORM_MAX_BRUSHES * 3 * 4 * 4)
      sys.dispose()
      expect(sys.vramBytes).toBe(0)
      expect(snowDeformAllocatedBytes()).toBe(0)
    } finally {
      sys.dispose()
    }
  })

  it('preserves sharedFieldBuffer across same-size Glacial -> Desert -> Glacial switches while shader-bound, and releases to 0 B on dispose()', () => {
    const sys = new SnowDeformSystem()
    const { renderer, computeCalls } = mockWebGpuRenderer()
    const groundAt = () => 10
    const isSnowAt = () => true
    const LOOK_DESERT = 1

    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera()
    const env = createEnvironment(
      { scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game,
      { size: 2048, heightAt: () => 0 } as unknown as Terrain,
    )

    try {
      // ?snowDeform=1 OFF across Desert, Glacial, and Alpine allocates strictly 0 B.
      flashSwitches.snowDeform1 = false
      params.set(qualityProfile.def.id, 2)
      params.set(qualityLevel.def.id, 3)
      for (const look of [LOOK_DESERT, LOOK_GLACIAL, LOOK_ALPINE]) {
        sys.update(renderer, 1 / 60, 0, 0, look, [], groundAt, isSnowAt)
        expect(sys.vramBytes).toBe(0)
        expect(snowDeformAllocatedBytes()).toBe(0)
        expect(snowDeformSharedBuffer()).toBeNull()
      }

      // ?snowDeform=1 ON: compile a live ClipmapField material so sharedBoundByShader becomes true
      // (matching same-size world switches where ProceduralTerrain reuses `this.clip`).
      flashSwitches.snowDeform1 = true
      const field = new ClipmapField()
      const ground = createTerrainMaterial(field.nodes(snowDeformCompiled()))
      ground.setLook(LOOK_GLACIAL, false, false, 50, false, false, 0)
      const geo = new T.PlaneGeometry(4, 4, 2, 2)
      const mesh = new T.Mesh(geo, ground.material)
      scene.add(mesh)
      try {
        const fakeBuildRenderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
        Object.assign(fakeBuildRenderer, { _bindings: undefined })
        Object.assign(fakeBuildRenderer.backend, { renderer: fakeBuildRenderer })
        fakeBuildRenderer.hasFeature = () => false
        ;(fakeBuildRenderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => true
        const b = new T.WGSLNodeBuilder(mesh, fakeBuildRenderer) as unknown as {
          scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void
        }
        b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights([])
        b.build()

        // 1. Active on Glacial: compute runs and uses the shader-bound sharedFieldBuffer.
        sys.update(renderer, 1 / 60, 0, 0, LOOK_GLACIAL, [], groundAt, isSnowAt)
        const boundBuf = snowDeformSharedBuffer()
        expect(boundBuf).not.toBeNull()
        expect(snowDeformStats().active).toBe(true)
        expect(computeCalls()).toBe(1)

        // 2. Switch to same-size Desert: releaseTargets() drops active/compute/brush WITHOUT
        // disposing or orphaning the shader-bound sharedFieldBuffer.
        sys.releaseTargets()
        sys.update(renderer, 1 / 60, 0, 0, LOOK_DESERT, [], groundAt, isSnowAt)
        expect(snowDeformStats().active).toBe(false)
        expect(snowDeformSharedBuffer()).toBe(boundBuf)
        expect(computeCalls()).toBe(1)

        // 3. Switch back to same-size Glacial: resumes cleanly on the exact same buffer handle!
        sys.update(renderer, 1 / 60, 5, -5, LOOK_GLACIAL, [], groundAt, isSnowAt)
        expect(snowDeformStats().active).toBe(true)
        expect(snowDeformSharedBuffer()).toBe(boundBuf)
        expect(computeCalls()).toBe(2)
      } finally {
        scene.remove(mesh)
        ground.dispose()
        geo.dispose()
      }

      // 4. Full terrain teardown (dispose) unconditionally releases down to 0 B.
      sys.dispose()
      expect(sys.vramBytes).toBe(0)
      expect(snowDeformAllocatedBytes()).toBe(0)
      expect(snowDeformSharedBuffer()).toBeNull()
    } finally {
      sys.dispose()
      env.dispose?.()
    }
  }, 60_000)
})

describe('Alpine and Glacial Ultra texture & sampler budgets + WGSL validity with ?snowDeform=1 (#1576)', () => {
  it('adds ZERO sampled textures and ZERO samplers on Alpine PBR and Glacial Ultra (f32 & f16) and passes WGSL validation', () => {
    params.set(qualityProfile.def.id, 2)
    params.set(qualityLevel.def.id, 5)
    for (const [id, v] of Object.entries(presetFor(5))) params.set(id, v)

    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera()
    const env = createEnvironment(
      { scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game,
      { size: 2048, heightAt: () => 0 } as unknown as Terrain,
    )
    const WGSL_SAMPLER_RE = /\bvar\s+\w+\s*:\s*(sampler(?:_comparison)?)\b/g

    const buildCounts = (spec: { look: number; ascent: boolean; relief: number }, f16: boolean, snowDeformOn: boolean) => {
      flashSwitches.snowDeform1 = snowDeformOn
      const field = new ClipmapField()
      field.setMicroGain(1)
      const ground = createTerrainMaterial(field.nodes(true))
      ground.setLook(spec.look, false, false, 50, false, spec.ascent, spec.relief)
      ground.setRoads([], 2048, [{ x: 0, z: 0 }])
      const geo = new T.PlaneGeometry(4, 4, 2, 2)
      const mesh = new T.Mesh(geo, ground.material)
      mesh.receiveShadow = true
      scene.add(mesh)
      try {
        const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
        Object.assign(renderer, { _bindings: undefined })
        Object.assign(renderer.backend, { renderer })
        renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
        ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => true
        renderer.shadowMap.enabled = true
        const lights = scene.children.filter(o => (o as T.Light).isLight) as T.Light[]
        const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
          scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void
          vertexShader: string; fragmentShader: string
          bindings: { fragment: Record<string, { isSampler?: boolean; isSampledTexture?: boolean }[]> }
        }
        b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights(lights)
        b.build()
        const fragBindings = Object.values(b.bindings.fragment).flat()
        const samplers = fragBindings.filter(x => x.isSampler && !x.isSampledTexture).length
        const sampledTextures = fragBindings.filter(x => x.isSampledTexture).length
        const wgslSamplers = [...b.fragmentShader.matchAll(WGSL_SAMPLER_RE)].length
        return { samplers, sampledTextures, wgslSamplers, vertexShader: b.vertexShader, fragmentShader: b.fragmentShader }
      } finally {
        scene.remove(mesh)
        ground.dispose()
        geo.dispose()
      }
    }

    try {
      const specs = [
        { look: 0, ascent: false, relief: 0, label: 'look-0-ultra' },
        { look: 1, ascent: false, relief: 0, label: 'look-1-desert-ultra' },
        { look: LOOK_ALPINE, ascent: false, relief: 0, label: 'look-2-alpine-ultra' },
        { look: LOOK_ALPINE, ascent: true, relief: 4, label: 'look-2-alpine-pbr-ultra' },
        { look: 3, ascent: false, relief: 0, label: 'look-3-ultra' },
        { look: LOOK_GLACIAL, ascent: false, relief: 0, label: 'look-4-glacial-ultra' },
        { look: 5, ascent: false, relief: 0, label: 'look-5-ultra' },
        { look: 6, ascent: false, relief: 0, label: 'look-6-ultra' },
        { look: 7, ascent: false, relief: 0, label: 'look-7-ultra' },
        { look: 8, ascent: false, relief: 0, label: 'look-8-ultra' },
        { look: 9, ascent: false, relief: 0, label: 'look-9-ultra' },
      ] as const

      for (const f16 of [false, true]) {
        for (const spec of specs) {
          const off = buildCounts(spec, f16, false)
          const on = buildCounts(spec, f16, true)

          expect(on.samplers, `${spec.label} ${f16 ? 'f16' : 'f32'} adds 0 samplers`).toBe(off.samplers)
          expect(on.sampledTextures, `${spec.label} ${f16 ? 'f16' : 'f32'} adds 0 sampled textures`).toBe(off.sampledTextures)
          expect(on.samplers, `${spec.label} ${f16 ? 'f16' : 'f32'} sampler binding parity`).toBe(on.wgslSamplers)
          expect(on.samplers + LIVE_ONLY_SAMPLERS, `${spec.label} ${f16 ? 'f16' : 'f32'} <= 16 samplers`).toBeLessThanOrEqual(SAMPLERS_PER_SHADER)
          expect(on.sampledTextures + LIVE_ONLY_TEXTURES, `${spec.label} ${f16 ? 'f16' : 'f32'} <= ${GROUND_SAMPLED_TEXTURES} textures`).toBeLessThanOrEqual(GROUND_SAMPLED_TEXTURES)

          expect(wgslReservedKeywordErrors(on.vertexShader, 'vertex')).toEqual([])
          expect(wgslReservedKeywordErrors(on.fragmentShader, 'fragment')).toEqual([])
          expect(wgslSyntaxErrors(on.vertexShader, 'vertex')).toEqual([])
          expect(wgslSyntaxErrors(on.fragmentShader, 'fragment')).toEqual([])
          expect(shaderScopeErrors(on.vertexShader, on.fragmentShader, 'wgsl')).toEqual([])
        }
      }
    } finally {
      env.dispose?.()
      const cleanup = new SnowDeformSystem()
      cleanup.dispose()
    }
  }, 60_000)
})
