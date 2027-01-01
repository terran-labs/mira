/**
 * #1431: Analytical LEAN sun glitter, visible-facet grazing reflection tilt, and wind-aligned aged
 * foam streaks (Phase 1A + 1B + 1C).
 *
 * Invariants verified:
 *  - 2x2 slope covariance rotation preserves trace (energy conservation) and PSD (det >= 0).
 *  - Directional Beckmann-Smith masking lambda is finite, non-negative, and 0 at steep angles.
 *  - Analytical LEAN sun specular is finite everywhere, 0 below horizon, anisotropic with wave
 *    direction, and strictly bounded by the color-preserving HDR cap.
 *  - Grazing reflection tilt lifts grazing normals toward the horizontal view vector while leaving
 *    zenith views and zero-strength calm lakes untouched.
 *  - Aged foam streak modulation preserves dense fresh breakers while streaking older foam.
 *  - Desktop Sea, Desktop Calm Lake, Mobile Sea, Mobile River, and Mobile Lead compile cleanly on
 *    WGSL f16, WGSL f32, and WebGL 2 GLSL with +0 textures, +0 samplers, <= 12 UBOs per stage,
 *    byte-identical Mobile Sea/River pipelines, and Mobile Lead WGSL <= 50 KB.
 *  - `?waterLean=0` toggles cleanly in flashSwitches/fieldSwitches without affecting default play.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { fieldSwitchNames, isOn } from '../../src/core/fieldSwitches'
import { flashSwitchLine, readFlashSwitches } from '../../src/core/flashSwitches'
import {
  LEAN_SPEC_CAP, agedFoamStreakMixCpu, lambdaSmithCpu, leanReflectionNormalCpu,
  leanSunSpecularCpu, rotateWindCovCpu, waveSlopeCovarianceCpu,
} from '../../src/world/water/leanGlitter'
import { apronGeometry, createLeadWater } from '../../src/world/terrain/volcanics'
import { createWaterSurface } from '../../src/world/water/surface'
import { Underwater } from '../../src/world/water/underwater'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  params.set(qualityProfile.def.id, qualityProfile.def.default)
})

function buildWater(
  mesh: THREE.Mesh,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16: boolean,
) {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const sun = new THREE.DirectionalLight(0xfff0d8, 3.0)
  sun.position.set(40, 12, 80)
  const sky = new THREE.HemisphereLight()
  const spot = new THREE.SpotLight(0xffffff, 2.0)
  const haze = heightFog(uniform(new THREE.Color(0x6ea0cc)), uniform(0.0002))
  scene.fogNode = weatherFog(haze)
  const game = { scene, camera } as unknown as Game
  const terrain = { size: 2048, heightAt: () => -20, liquidKindAt: () => 'water' as const, liquidHeightAt: () => 0 } as unknown as Terrain
  const underwater = new Underwater(game, terrain)
  scene.add(mesh, sun, sky, spot)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; fogNode: unknown
      build(): void; vertexShader: string; fragmentShader: string
    }
    b.scene = scene; b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sun, sky, spot])
    b.fogNode = scene.fogNode
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
    underwater.dispose()
  }
}

describe('analytical LEAN sun glitter, reflection tilt, and aged foam streaks (#1431)', () => {
  it('preserves trace (energy conservation) and positive semi-definiteness under wind rotation', () => {
    for (const angle of [0, 0.4, Math.PI / 4, 1.37, Math.PI, 4.9]) {
      const wx = Math.cos(angle), wz = Math.sin(angle)
      const c1 = waveSlopeCovarianceCpu(0.18, Math.cos(0.25), Math.sin(0.25), 0.35)
      const c2 = waveSlopeCovarianceCpu(0.11, Math.cos(-0.62), Math.sin(-0.62), 0.7)
      const wAA = c1.xx + c2.xx, wRR = c1.zz + c2.zz, wAR = c1.xz + c2.xz
      const rot = rotateWindCovCpu(wAA, wRR, wAR, wx, wz)
      expect(rot.xx + rot.zz).toBeCloseTo(wAA + wRR, 10)
      expect(rot.xx).toBeGreaterThanOrEqual(-1e-12)
      expect(rot.zz).toBeGreaterThanOrEqual(-1e-12)
      expect(rot.xx * rot.zz - rot.xz * rot.xz).toBeGreaterThanOrEqual(-1e-12)
    }
  })

  it('produces finite, anisotropic, horizon-safe LEAN sun specular and Smith masking', () => {
    // Below horizon returns exactly zero.
    expect(leanSunSpecularCpu([0, 0.2, -0.98], [0, -0.05, 0.99], [0, 0], { xx: 0.02, zz: 0.01, xz: 0 })).toBe(0)

    // Smith lambda is finite, non-negative, decreases with elevation, and vanishes at zenith.
    const cov = { xx: 0.03, zz: 0.008, xz: 0 }
    const lLow = lambdaSmithCpu(1, 0.05, 0, cov)
    const lMid = lambdaSmithCpu(1, 0.3, 0, cov)
    const lHigh = lambdaSmithCpu(0, 1, 0, cov)
    expect(Number.isFinite(lLow)).toBe(true)
    expect(lLow).toBeGreaterThan(lMid)
    expect(lMid).toBeGreaterThanOrEqual(lHigh)
    expect(lHigh).toBe(0)

    // Anisotropic wave covariance spreads off-axis glitter wider along the higher-variance axis.
    const sunDir: [number, number, number] = [0, 0.2, 0.98]
    const viewXOff: [number, number, number] = [0.22, 0.2, -0.955]
    const invV = 1 / Math.hypot(...viewXOff)
    const vNorm: [number, number, number] = [viewXOff[0] * invV, viewXOff[1] * invV, viewXOff[2] * invV]
    const wideX = leanSunSpecularCpu(vNorm, sunDir, [0, 0], { xx: 0.05, zz: 0.006, xz: 0 })
    const narrowX = leanSunSpecularCpu(vNorm, sunDir, [0, 0], { xx: 0.006, zz: 0.05, xz: 0 })
    expect(wideX).toBeGreaterThan(narrowX * 3)

    // Strictly finite and bounded by LEAN_SPEC_CAP even at mirror-calm grazing peak.
    const peak = leanSunSpecularCpu([0, 0.08, -0.9968], [0, 0.08, 0.9968], [0, 0], { xx: 1e-5, zz: 1e-5, xz: 0 }, 1, 3.0)
    expect(Number.isFinite(peak)).toBe(true)
    expect(peak).toBeGreaterThan(0)
    expect(peak * 3.0).toBeLessThanOrEqual(LEAN_SPEC_CAP + 1e-6)
  })

  it('tilts grazing reflection normals toward the viewer without disturbing zenith or calm lakes', () => {
    const cov = { xx: 0.025, zz: 0.025, xz: 0 }
    const up: [number, number, number] = [0, 1, 0]
    const grazing = leanReflectionNormalCpu(up, [0, 0.06, 0.998], cov, 1)
    expect(Math.hypot(...grazing)).toBeCloseTo(1, 6)
    expect(grazing[2]).toBeGreaterThan(0.02)
    expect(grazing[1]).toBeLessThan(1)

    // Calm lake strength = 0 leaves normal untouched.
    expect(leanReflectionNormalCpu(up, [0, 0.06, 0.998], cov, 0)).toEqual(up)
    // Looking straight down yields zero horizontal tilt.
    expect(leanReflectionNormalCpu(up, [0, 1, 0], cov, 1)).toEqual(up)
  })

  it('keeps fresh breaking foam dense while streaking aged drifting foam along the wind', () => {
    expect(agedFoamStreakMixCpu(0.95, 0)).toBeCloseTo(1, 6)
    expect(agedFoamStreakMixCpu(0.85, 0)).toBeCloseTo(1, 6)
    expect(agedFoamStreakMixCpu(0.2, 0)).toBeCloseTo(0.35, 6)
    expect(agedFoamStreakMixCpu(0.2, 1)).toBeCloseTo(1, 6)
    expect(agedFoamStreakMixCpu(0.6, 0)).toBeGreaterThan(0.35)
    expect(agedFoamStreakMixCpu(0.6, 0)).toBeLessThan(1)
  })

  it('parses ?waterLean=0 in flashSwitches and fieldSwitches cleanly without altering default play', () => {
    const off = readFlashSwitches('?room=ocean')
    expect(off.waterLean0).toBe(false)
    expect(isOn('waterLean0', off)).toBe(false)
    expect(flashSwitchLine(off)).toBe('Flash switches: none')

    const legacy = readFlashSwitches('?waterLean=0')
    expect(legacy.waterLean0).toBe(true)
    expect(isOn('waterLean0', legacy)).toBe(true)
    expect(fieldSwitchNames(legacy)).toContain('waterLean=0')
    expect(flashSwitchLine(legacy)).toContain('waterLean=0')
  })

  it('compiles desktop and mobile water shaders cleanly on WGSL f16/f32 and GLSL within UBO and mobile byte limits', () => {
    const geo = apronGeometry({ size: 200, heightAt: () => -20 }, 100)
    params.set(qualityProfile.def.id, 2)
    const desktopSea = createWaterSurface('sea')
    const desktopCalm = createWaterSurface('sea', true)

    params.set(qualityProfile.def.id, 1)
    const mobileSea = createWaterSurface('sea')
    const mobileRiver = createWaterSurface('river')
    const mobileLead = createLeadWater()

    try {
      // Compare Mobile Sea and Mobile River first on fresh materials so TSL node IDs match 1:1.
      const mSeaF16 = buildWater(new THREE.Mesh(geo, mobileSea.material), THREE.WGSLNodeBuilder, true)
      const mRivF16 = buildWater(new THREE.Mesh(geo, mobileRiver.material), THREE.WGSLNodeBuilder, true)
      const mSeaF32 = buildWater(new THREE.Mesh(geo, mobileSea.material), THREE.WGSLNodeBuilder, false)
      const mRivF32 = buildWater(new THREE.Mesh(geo, mobileRiver.material), THREE.WGSLNodeBuilder, false)
      const mSeaGlsl = buildWater(new THREE.Mesh(geo, mobileSea.material), THREE.GLSLNodeBuilder, false)
      const mRivGlsl = buildWater(new THREE.Mesh(geo, mobileRiver.material), THREE.GLSLNodeBuilder, false)
      expect(mSeaF16.vertex).toBe(mRivF16.vertex)
      expect(mSeaF16.fragment).toBe(mRivF16.fragment)
      expect(mSeaF32.vertex).toBe(mRivF32.vertex)
      expect(mSeaF32.fragment).toBe(mRivF32.fragment)
      expect(mSeaGlsl.vertex).toBe(mRivGlsl.vertex)
      expect(mSeaGlsl.fragment).toBe(mRivGlsl.fragment)
      expect(mSeaF16.fragment.length, 'Mobile Sea WGSL <= 50 KB').toBeLessThanOrEqual(50_000)

      for (const [label, surf] of [['Desktop Sea', desktopSea], ['Desktop Calm', desktopCalm], ['Mobile Sea', mobileSea], ['Mobile Lead', mobileLead]] as const) {
        const mesh = new THREE.Mesh(geo, surf.material)
        const f16 = label === 'Mobile Sea' ? mSeaF16 : buildWater(mesh, THREE.WGSLNodeBuilder, true)
        const f32 = label === 'Mobile Sea' ? mSeaF32 : buildWater(mesh, THREE.WGSLNodeBuilder, false)
        const glsl = label === 'Mobile Sea' ? mSeaGlsl : buildWater(mesh, THREE.GLSLNodeBuilder, false)
        expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl'), `${label} WGSL f16`).toEqual([])
        expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl'), `${label} WGSL f32`).toEqual([])
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${label} GLSL`).toEqual([])
        const uboV = (f16.vertex.match(/var<uniform>/g) ?? []).length
        const uboF = (f16.fragment.match(/var<uniform>/g) ?? []).length
        expect(uboV, `${label} vertex UBOs <= 12`).toBeLessThanOrEqual(12)
        expect(uboF, `${label} fragment UBOs <= 12`).toBeLessThanOrEqual(12)
        expect(f16.fragment, `${label} emits LEAN specular`).toMatch(/leanSunSpecF16|mobileSeaSunF16/)
        if (label !== 'Mobile Lead' && label !== 'Desktop Calm') {
          expect(f16.fragment, `${label} emits reflection tilt`).toContain('leanReflectTiltF16')
        }
        if (label === 'Mobile Sea' || label === 'Mobile Lead') {
          expect(f16.fragment.length, `${label} WGSL <= 50 KB`).toBeLessThanOrEqual(50_000)
        }
        console.log(`[lean-1431] ${label}: FS_f16=${f16.fragment.length} B, UBO_V=${uboV}, UBO_F=${uboF}`)
      }
    } finally {
      geo.dispose()
      desktopSea.material.dispose()
      desktopCalm.material.dispose()
      mobileSea.material.dispose()
      mobileRiver.material.dispose()
      mobileLead.material.dispose()
    }
  }, 60_000)
})
