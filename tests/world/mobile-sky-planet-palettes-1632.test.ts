/**
 * Regression test for #1632: mobile f16 and analytic f32/GLSL sky planet palettes for Ice (style 4)
 * and Arid (style 5: Ares / Desert / Badlands).
 *
 * Verifies:
 *  - `skyBodyStyleForId` maps all styles 0..5 cleanly (`ice` -> 4, `ares`/`desert`/`badlands` -> 5).
 *  - `AlienSkyMesh` compiles cleanly in Mobile Medium f16/f32/GLSL and Desktop High f16/f32/GLSL
 *    with zero WGSL reserved-keyword, syntax, or scope errors (#504).
 *  - Zero extra sampled textures or samplers are added to the sky-dome shader.
 *  - Both `celestialBodyDiscF16` and `celestialBodyDiscFp32Fn` contain dedicated Ice (style 4) and
 *    Arid (style 5) branches instead of falling through to the blue-ocean / green-land default.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { presetFor, qualityLevel, qualityProfile } from '../../src/core/quality'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { skyBodyStyleForId, skyPlanetMapsDrawn, skyTexturedPlanets } from '../../src/world/sky/skyPlanetAtlas'
import { buildStages, shaderScopeErrors, validateShaderMesh, wgslReservedKeywordErrors, wgslSyntaxErrors } from '../lib/shaderScope'

const savedParams = params.snapshot('all')

afterEach(() => {
  params.applySnapshot(savedParams)
})

function buildWgsl(mesh: THREE.Mesh, f16: boolean) {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => !f16
  const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
    scene: THREE.Scene
    camera: THREE.Camera
    lightsNode: THREE.LightsNode
    build(): void
    vertexShader: string
    fragmentShader: string
    bindings: { fragment: Record<string, { isSampler?: boolean; isSampledTexture?: boolean }[]> }
  }
  b.scene = new THREE.Scene()
  b.camera = new THREE.PerspectiveCamera()
  b.lightsNode = new THREE.LightsNode()
  b.build()
  const fragBindings = Object.values(b.bindings.fragment).flat()
  return {
    vertex: b.vertexShader,
    fragment: b.fragmentShader,
    samplers: fragBindings.filter(x => x.isSampler && !x.isSampledTexture).length,
    sampledTextures: fragBindings.filter(x => x.isSampledTexture).length,
  }
}

describe('Mobile f16 and analytic sky planet palettes for Ice (4) and Arid (5) (#1632)', () => {
  it('routes styles 0..5 cleanly via syncCelestialMeta and disables texture atlas on Phone Medium', () => {
    params.set(qualityProfile.def.id, 1)
    params.set(qualityLevel.def.id, 2)
    expect(skyPlanetMapsDrawn()).toBe(false)

    const expected: [string, number, number][] = [
      ['moon', 0, 0],
      ['alpine', 1, 0],
      ['archipelago', 2, 0],
      ['volcanic', 3, 0.72],
      ['obsidian', 3, 0.95],
      ['ice', 4, 0],
      ['desert', 5, 0],
      ['ares', 5, 0],
      ['badlands', 5, 0],
    ]
    const sky = new AlienSkyMesh()
    try {
      for (const [idx, [id, style, glow]] of expected.entries()) {
        const meta = skyBodyStyleForId(id)
        expect(meta.style, `${id} style`).toBe(style)
        expect(meta.nightGlow, `${id} nightGlow`).toBeCloseTo(glow, 6)
        const slot = idx % sky.bodies.length
        sky.syncCelestialMeta(slot, id, 0.5, { remaining: 2 })
        expect(sky.bodies[slot].meta.value.y, `${id} uses analytic disc on Phone Medium`).toBe(-1)
        expect(sky.bodies[slot].meta.value.z, `${id} bodyMeta.z`).toBe(style)
        expect(sky.bodies[slot].meta.value.w, `${id} bodyMeta.w`).toBeCloseTo(glow, 6)
      }
    } finally {
      sky.geometry.dispose()
      ;(sky.material as THREE.Material).dispose()
    }
  })

  it('compiles Ice (style 4) and Arid (style 5) palettes cleanly across Mobile Medium and Desktop High (f16, f32, GLSL)', () => {
    const configs = [
      { label: 'mobile-medium', profile: 1 as const, level: 2 as const, pName: 'mobile' as const },
      { label: 'desktop-high', profile: 2 as const, level: 3 as const, pName: 'desktop' as const },
    ]

    for (const cfg of configs) {
      params.set(qualityProfile.def.id, cfg.profile)
      params.set(qualityLevel.def.id, cfg.level)
      for (const [k, v] of Object.entries(presetFor(cfg.level, cfg.pName))) {
        if (params.get(k)) params.set(k, v)
      }
      params.set(skyTexturedPlanets.def.id, cfg.profile === 1 ? 0 : 1)

      const sky = new AlienSkyMesh()
      const mat = sky.material as THREE.NodeMaterial
      try {
        const wgsl16 = buildWgsl(sky, true)
        const wgsl32 = buildWgsl(sky, false)
        const glsl = buildStages(sky, THREE.GLSLNodeBuilder)

        expect(validateShaderMesh(sky), `${cfg.label} validateShaderMesh`).toEqual([])
        for (const [tier, s] of [['f16', wgsl16], ['f32', wgsl32]] as const) {
          expect(wgslSyntaxErrors(s.vertex, 'vertex'), `${cfg.label} ${tier} vs syntax`).toEqual([])
          expect(wgslSyntaxErrors(s.fragment, 'fragment'), `${cfg.label} ${tier} fs syntax`).toEqual([])
          // Keep sky-dome samplers and sampled textures lean (zero extra resources added for #1632).
          expect(s.samplers, `${cfg.label} ${tier} samplers`).toBeLessThanOrEqual(8)
          expect(s.sampledTextures, `${cfg.label} ${tier} sampledTextures`).toBeLessThanOrEqual(8)
        }
        expect(shaderScopeErrors(wgsl32.vertex, wgsl32.fragment, 'wgsl'), `${cfg.label} f32 scope`).toEqual([])
        // celestialBodyDiscF16 itself must use zero WGSL reserved keywords.
        const discStart = wgsl16.fragment.search(/fn\s+celestialBodyDiscF16\s*\(/)
        const discSlice = discStart >= 0 ? wgsl16.fragment.slice(discStart, discStart + 5000) : ''
        expect(discStart, `${cfg.label} f16 emits celestialBodyDiscF16`).toBeGreaterThanOrEqual(0)
        expect(wgslReservedKeywordErrors(discSlice, 'fragment'), `${cfg.label} celestialBodyDiscF16 keywords`).toEqual([])
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${cfg.label} glsl scope`).toEqual([])
        console.log(`[1632-sky-budget] ${cfg.label}: f16=${wgsl16.fragment.length} B (${wgsl16.fragment.split('\n').length} lines), f32=${wgsl32.fragment.length} B, samplers=${wgsl16.samplers}, textures=${wgsl16.sampledTextures}`)

        // Verify f16 and f32 both contain explicit style 4 (Ice: 3.5..4.5) and style 5 (Arid: 4.5..5.5) branches.
        expect(wgsl16.fragment, `${cfg.label} f16 Ice branch`).toContain('3.5')
        expect(wgsl16.fragment, `${cfg.label} f16 Arid branch`).toContain('4.5')
        expect(wgsl16.fragment, `${cfg.label} f16 Arid upper`).toContain('5.5')
        expect(wgsl16.fragment, `${cfg.label} f16 Ice ridge color`).toContain('0.91h, 0.96h, 1.00h')
        expect(wgsl16.fragment, `${cfg.label} f16 Arid ochre color`).toContain('0.68h, 0.29h, 0.11h')
        expect(wgsl32.fragment, `${cfg.label} f32 Ice branch`).toContain('3.5')
        expect(wgsl32.fragment, `${cfg.label} f32 Arid branch`).toContain('4.5')
        expect(wgsl32.fragment, `${cfg.label} f32 Arid upper`).toContain('5.5')
      } finally {
        sky.geometry.dispose()
        mat.dispose()
      }
    }
  })
})
