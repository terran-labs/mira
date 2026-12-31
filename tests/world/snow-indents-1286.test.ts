/**
 * Compact WebGPU snow-indentation normal mapping (#1286).
 *
 * Invariants held:
 *  - Analytic C1 bowl + pushed-up snow rim derivative matches finite differences and vanishes
 *    outside compact support (zero bleed onto undisturbed snow).
 *  - Consecutive tire-rut segments join seamlessly at shared endpoints without double depth or
 *    transverse rim bumps.
 *  - Bounded storage buffer packs at most SNOW_INDENT_MAX nearby prints/ruts around the
 *    camera, wraps cleanly across +-worldSize/2 seams, fades expired dynamic ruts, and rejects NaNs.
 *  - WebGPU (WGSL f16 & f32, desktop & mobile) binds var<storage, read> on Glacial/Alpine snow
 *    with ZERO extra fragment texture samplers (and zero snow-indent binding on Volcanic/Fire Ultra).
 *  - WebGL 2 (GLSL) compiles cleanly with zero storage buffers and zero extra samplers.
 *  - Camp hearth snow pool raking compiles with zero texture samplers on WGSL and GLSL.
 */
import * as T from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { BASELINE_SAMPLED_TEXTURES, noteGrantedSampledTextures } from '../../src/core/textureBudget'
import { HeadlightSpot } from '../../src/vehicles/effects/headlightSpot'
import { createEnvironment } from '../../src/world/Environment'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import {
  SNOW_INDENT_BUFFER_VEC4S,
  SNOW_INDENT_KIND_PRINT,
  SNOW_INDENT_KIND_RUT,
  SNOW_INDENT_MAX,
  SNOW_INDENT_SUPPORT,
  SNOW_REFILL_RIM_END,
  SNOW_REFILL_RIM_START,
  SNOW_REFILL_TROUGH_END,
  SNOW_REFILL_TROUGH_START,
  clearDynamicSnowIndents,
  recordSnowIndent,
  registerSnowFootprints,
  resetSnowIndents,
  sampleSnowIndentAt,
  setSnowIndentClock,
  setSnowIndentWorldSize,
  shiftDynamicSnowIndents,
  snowIndentDebugState,
  snowIndentProfile,
  snowTrackRefillRate,
  snowTrackRimKeep,
  snowTrackTroughKeep,
  syncSnowIndents,
  unregisterSnowFootprints,
} from '../../src/world/terrain/snowIndents'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { tyreMarkAlpha } from '../../src/vehicles/effects/sprites'
import { createCampFire } from '../../src/world/yetiCamp/fire'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const saved = params.snapshot('all')

afterEach(() => {
  resetSnowIndents()
  params.applySnapshot(saved)
})

function buildTerrainWithLights(
  mesh: T.Mesh,
  Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder,
  f16: boolean,
  scene: T.Scene,
  camera: T.Camera,
  extraLights: T.Light[] = [],
) {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  mesh.receiveShadow = true
  scene.add(mesh)
  try {
    type Binding = {
      isSampler?: boolean
      isSampledTexture?: boolean
      isStorageBuffer?: boolean
      attribute?: T.StorageBufferAttribute
      visibility?: number
    }
    const lights = [
      ...(scene.children.filter((o) => (o as T.Light).isLight) as T.Light[]),
      ...extraLights,
    ]
    const b = new Builder(mesh, renderer) as unknown as {
      getBindings(): Array<{ bindings: Binding[] }>
      scene: T.Scene
      camera: T.Camera
      lightsNode: T.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new T.LightsNode().setLights(lights)
    b.build()
    const all = b.getBindings().flatMap((g) => g.bindings)
    const FRAGMENT = 2
    const inFragment = (x: Binding) => x.visibility === undefined || (x.visibility & FRAGMENT) !== 0
    const wgslTextures = [...b.fragmentShader.matchAll(/\bvar\s+\w+\s*:\s*texture_[\w<>, ]+/g)].length
    const wgslSamplers = [...b.fragmentShader.matchAll(/\bvar\s+\w+\s*:\s*sampler(?:_comparison)?\b/g)].length
    const wgslStorage = [...b.fragmentShader.matchAll(/\bvar<storage\b/g)].length
    // Fire also binds DDGI on desktop. Only the shared snow buffer identifies an indent binding.
    const snowBuffer = snowIndentDebugState().buffer
    const snowStorage = all.filter((x) => x.isStorageBuffer && inFragment(x) && x.attribute === snowBuffer).length
    return {
      vs: b.vertexShader,
      fs: b.fragmentShader,
      fragmentTextures: all.filter((x) => x.isSampledTexture && inFragment(x)).length,
      fragmentSamplers: all.filter((x) => x.isSampler && inFragment(x)).length,
      wgslTextures,
      wgslSamplers,
      wgslStorage,
      snowStorage,
      wgslLoops: [...b.fragmentShader.matchAll(/\b(?:for|while|loop)\s*(?:\(|\{)/g)].length,
      fsLines: b.fragmentShader.split('\n').length,
    }
  } finally {
    scene.remove(mesh)
  }
}

describe('snow-indentation normal mapping (#1286)', () => {
  it('matches analytic slope to finite differences with a raised rim and compact support', () => {
    expect(snowIndentProfile(0).bowl).toBeCloseTo(1, 6)
    expect(snowIndentProfile(0).slope).toBeCloseTo(0, 6)
    expect(snowIndentProfile(0.55).slope).toBeGreaterThan(1.0) // inner wall slopes up toward rim
    expect(snowIndentProfile(1.08).height).toBeGreaterThan(0.1) // raised snow lip
    expect(snowIndentProfile(1.24).slope).toBeLessThan(-0.4) // outer rim skirt slopes back down
    expect(snowIndentProfile(SNOW_INDENT_SUPPORT)).toEqual({ slope: 0, bowl: 0, height: 0 })
    expect(snowIndentProfile(5)).toEqual({ slope: 0, bowl: 0, height: 0 })
    expect(snowIndentProfile(Number.NaN)).toEqual({ slope: 0, bowl: 0, height: 0 })

    const eps = 1e-4
    for (let i = 1; i < 136; i++) {
      const s = i * 0.01
      const num = (snowIndentProfile(s + eps).height - snowIndentProfile(s - eps).height) / (2 * eps)
      expect(snowIndentProfile(s).slope).toBeCloseTo(num, 3)
    }
  })

  it('packs bounded nearby indents, joins consecutive tire ruts seamlessly, and wraps across world seams', () => {
    setSnowIndentWorldSize(2048)
    const owner = {}
    const many = Array.from({ length: SNOW_INDENT_MAX + 1 }, (_, i) => ({
      ax: (i % 36) - 18,
      az: Math.floor(i / 36) - 15,
      bx: (i % 36) - 18,
      bz: Math.floor(i / 36) - 15 + 0.35,
      halfWidth: 0.17,
      depth: 0.9,
      kind: SNOW_INDENT_KIND_PRINT,
    }))
    registerSnowFootprints(owner, many)
    const packed = syncSnowIndents(0, 0, 2048)
    expect(packed).toBe(SNOW_INDENT_MAX)
    expect(snowIndentDebugState().buffer.count).toBe(SNOW_INDENT_BUFFER_VEC4S)
    unregisterSnowFootprints(owner)
    expect(syncSnowIndents(0, 0, 2048)).toBe(0)

    // Consecutive tire-rut segments along +Z: (-1 -> 0) and (0 -> +1) at x = 0, halfWidth = 0.22.
    const h1 = recordSnowIndent(0, -1, 0, 0, 0.22, 0.9, 60, 10, SNOW_INDENT_KIND_RUT)
    const h2 = recordSnowIndent(0, 0, 0, 1, 0.22, 0.9, 60, 10, SNOW_INDENT_KIND_RUT)
    expect(h1).toBeGreaterThan(0)
    expect(h2).toBeGreaterThan(h1)
    // Stretch h2 in place without allocating a new ring slot.
    expect(recordSnowIndent(0, 0, 0, 2, 0.22, 0.9, 60, 10.5, SNOW_INDENT_KIND_RUT, h2)).toBe(h2)
    expect(syncSnowIndents(0, 0, 2048)).toBe(2)

    // Along the rut centreline across the joint z = 0: zero transverse bump (dhdz == 0) and no double depth.
    const atJoint = sampleSnowIndentAt(0, 0)
    const midSeg = sampleSnowIndentAt(0, 1.0)
    expect(Math.abs(atJoint.dhdz)).toBeLessThan(1e-3)
    expect(Math.abs(atJoint.dhdx)).toBeLessThan(1e-3)
    expect(atJoint.bowl).toBeCloseTo(midSeg.bowl, 3)

    // On the east inner wall (+x) dhdx > 0 (normal tilts west); on the east outer rim skirt dhdx < 0 (normal tilts east).
    expect(sampleSnowIndentAt(0.12, 0.5).dhdx).toBeGreaterThan(0.12)
    expect(sampleSnowIndentAt(0.27, 0.5).dhdx).toBeLessThan(-0.08)
    expect(sampleSnowIndentAt(1.5, 0.5)).toEqual({ dhdx: 0, dhdz: 0, bowl: 0 })

    // World wrap seam crossing: segment from x = +1023.8 to x = -1023.8 around camera at x = 1024.
    clearDynamicSnowIndents()
    recordSnowIndent(1023.8, 0, -1023.8, 0, 0.22, 1.0, 30, 20, SNOW_INDENT_KIND_RUT)
    expect(syncSnowIndents(1024, 0, 2048)).toBe(1)
    const seamLx = 1024 - snowIndentDebugState().originX
    expect(sampleSnowIndentAt(seamLx, 0).bowl).toBeGreaterThan(0.95)
    // Shifting by tile preserves active rut cleanly.
    shiftDynamicSnowIndents(-2048, 0)
    expect(syncSnowIndents(-1024, 0, 2048)).toBe(1)
    const shiftedLx = -1024 - snowIndentDebugState().originX
    expect(sampleSnowIndentAt(shiftedLx, 0).bowl).toBeGreaterThan(0.95)

    // Expired dynamic ruts disappear cleanly and NaN inputs are rejected.
    expect(recordSnowIndent(Number.NaN, 0, 1, 0, 0.2, 1, 10, 20)).toBe(-1)
    setSnowIndentClock(60)
    expect(syncSnowIndents(-1024, 0, 2048)).toBe(0)
  })

  it('slumps raised snow rims faster than troughs and couples weather refill across snowIndents and RibbonBatch (#1473)', () => {
    // Rate stays 1 when calm or disabled, accelerates with wind/storminess, and stays bounded.
    expect(snowTrackRefillRate(0, 0, 1)).toBe(1)
    expect(snowTrackRefillRate(1, 1, 0)).toBe(1)
    expect(snowTrackRefillRate(0.6, 0.5, 1)).toBeGreaterThan(2.5)
    expect(snowTrackRefillRate(1, 1, 1)).toBeLessThanOrEqual(6)

    // Raised rims slump (0.12..0.58) before troughs finish filling (0.30..1.0), and both hit 0 together.
    expect(SNOW_REFILL_RIM_START).toBeLessThan(SNOW_REFILL_TROUGH_START)
    expect(SNOW_REFILL_RIM_END).toBeLessThan(SNOW_REFILL_TROUGH_END)
    expect(snowTrackRimKeep(0.45, true)).toBeLessThan(snowTrackTroughKeep(0.45))
    expect(snowTrackRimKeep(0.60, true)).toBe(0)
    expect(snowTrackTroughKeep(0.60)).toBeGreaterThan(0.5)
    expect(snowTrackTroughKeep(1.0)).toBe(0)
    expect(snowTrackRimKeep(0.45, false)).toBeCloseTo(snowTrackTroughKeep(0.45), 6)

    // Live snowIndents buffer: at age 0.60, outer rim skirt slope drops to 0 while concave bowl stays visible.
    clearDynamicSnowIndents()
    recordSnowIndent(0, -1, 0, 1, 0.22, 1.0, 100, 0, SNOW_INDENT_KIND_RUT, -1, 1)
    setSnowIndentClock(0, true)
    expect(syncSnowIndents(0, 0, 2048)).toBe(1)
    const freshRim = sampleSnowIndentAt(0.27, 0).dhdx
    expect(freshRim).toBeLessThan(-0.08)

    setSnowIndentClock(60, true)
    expect(syncSnowIndents(0, 0, 2048)).toBe(1)
    const agedBowl = sampleSnowIndentAt(0, 0).bowl
    const agedRim = sampleSnowIndentAt(0.27, 0).dhdx
    expect(agedBowl).toBeGreaterThan(0.45)
    expect(Math.abs(agedRim)).toBeLessThan(1e-4)

    // At age 1.0, indent vanishes completely so headlights never reveal a vanished tire track.
    setSnowIndentClock(100, true)
    expect(syncSnowIndents(0, 0, 2048)).toBe(0)

    // RibbonBatch expires snow quads (tint=1) by snowClock while keeping rock quads (tint=0) on wall clock.
    const batch = new RibbonBatch(16, tyreMarkAlpha, false, 1.2)
    try {
      const a = new T.Vector3(0, 0, 0), b = new T.Vector3(0, 0, 2), side = new T.Vector3(1, 0, 0), col = new T.Color(0.8, 0.85, 0.95)
      batch.clock.value = 0
      batch.snowClock.value = 0
      batch.mark(a, b, side, 0.4, 20, 0.7, 0.7, col, col, 0.55, 0, 2, 0, -1, 1) // snow
      batch.mark(a, b, side, 0.4, 20, 0.4, 0.4, col, col, 0.2, 0, 2, 0, -1, 0)  // rock
      expect(batch.used).toBe(2)
      // Simulate storm: wall clock +8 s, snowClock +24 s -> snow mark expires, rock mark survives.
      batch.clock.value = 8
      batch.snowClock.value = 24
      batch.expire()
      expect(batch.used).toBe(1)
      batch.clock.value = 21
      batch.expire()
      expect(batch.used).toBe(0)
    } finally {
      batch.dispose()
    }
  })

  it('compiles snowy terrain on desktop & mobile (WGSL f16/f32 & GLSL) with zero extra samplers and untouched Fire Ultra', () => {
    noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: BASELINE_SAMPLED_TEXTURES } } } })
    const spots = [-0.6, 0.6].map((x) => {
      const s = new HeadlightSpot(0xfffde0, 100, 50, Math.PI / 6, 1, 1)
      s.position.set(x, 1.1, -1.8)
      s.target.position.set(x, 0, -16)
      return s
    })

    const summary: Record<string, unknown> = {}
    for (const [profLabel, prof, level] of [
      ['desktop-ultra', 2, 5],
      ['mobile-high', 1, 3],
    ] as [string, 1 | 2, QualityLevel][]) {
      params.set(qualityProfile.def.id, prof)
      params.set(qualityLevel.def.id, level)
      for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)

      const scene = new T.Scene()
      const camera = new T.PerspectiveCamera()
      const env = createEnvironment(
        { scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game,
        { size: 2048, heightAt: () => 0 } as unknown as Terrain,
      )
      const field = new ClipmapField()
      field.setMicroGain(level >= 4 ? 1 : 0)
      const tm = createTerrainMaterial(field.nodes())
      const geo = new T.PlaneGeometry(8, 8, 2, 2)
      const n = geo.getAttribute('position').count
      geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
      geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n).fill(100), 1))
      geo.setAttribute('cavity', new T.BufferAttribute(new Float32Array(n), 1))
      const mesh = new T.Mesh(geo, tm.material)

      try {
        for (const [biomeLabel, look, lava, snow] of [
          ['glacial', 4, false, 1e6],
          ['alpine', 2, false, 50],
          ['fire', 0, true, 1e6],
        ] as const) {
          tm.setLook(look, lava, lava, snow)
          if (lava) tm.setLavaBanks()

          for (const [variant, Builder, f16, lang] of [
            ['wgsl-f16', T.WGSLNodeBuilder, true, 'wgsl'],
            ['wgsl-f32', T.WGSLNodeBuilder, false, 'wgsl'],
            ['glsl', T.GLSLNodeBuilder, false, 'glsl'],
          ] as const) {
            const r = buildTerrainWithLights(mesh, Builder, f16, scene, camera, spots)
            expect(shaderScopeErrors(r.vs, r.fs, lang), `${profLabel} ${biomeLabel} ${variant}`).toEqual([])
            if (lang === 'wgsl') {
              expect(r.wgslTextures, `${profLabel} ${biomeLabel} ${variant} wgsl textures`).toBeLessThanOrEqual(16)
              expect(r.wgslSamplers, `${profLabel} ${biomeLabel} ${variant} wgsl samplers`).toBeLessThanOrEqual(16)
              const leanMobile = prof === 1 && level <= 3
              const snowy = biomeLabel === 'glacial' || biomeLabel === 'alpine'
              expect(r.snowStorage, `${profLabel} ${biomeLabel} ${variant} snow-indent storage`).toBe(snowy && !leanMobile ? 1 : 0)
            } else {
              // WebGL 2 must never emit storage buffers.
              expect(r.fs, `${profLabel} ${biomeLabel} glsl`).not.toMatch(/var<storage|buffer\s+\w+/)
            }
            summary[`${profLabel}:${biomeLabel}:${variant}`] = {
              fragTex: r.fragmentTextures,
              fragSamp: r.fragmentSamplers,
              wgslTex: r.wgslTextures,
              wgslSamp: r.wgslSamplers,
              wgslStorage: r.wgslStorage,
              snowStorage: r.snowStorage,
              wgslLoops: r.wgslLoops,
              fsLines: r.fsLines,
            }
          }
        }
      } finally {
        geo.dispose()
        tm.dispose()
        env.dispose?.()
      }
    }
    console.log('[snow-indents-1286-shaders]', JSON.stringify(summary))
  })

  it('compiles camp hearth snow pool fire-raking with zero texture samplers on WGSL and GLSL', () => {
    const fire = createCampFire({ seed: 526290, mobile: false, ground: () => 0, worldSize: 2048 })
    try {
      const pool = fire.root.getObjectByName('Hearth light on snow') as T.Mesh
      expect(pool).toBeDefined()
      for (const [Builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
        const { vertex, fragment } = buildStages(pool, Builder)
        expect(shaderScopeErrors(vertex, fragment, lang), `snowPool ${lang}`).toEqual([])
        const samplerPat = lang === 'wgsl'
          ? /\bvar\s+\w+\s*:\s*(?:texture_|sampler)/
          : /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?[iu]?sampler/
        expect(fragment, `snowPool ${lang} zero samplers`).not.toMatch(samplerPat)
        if (lang === 'wgsl') expect(fragment).toContain('var<storage')
      }
    } finally {
      fire.dispose()
    }
  })
})
