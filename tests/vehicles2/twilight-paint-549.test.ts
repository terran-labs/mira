/**
 * Issues #549 and #551 (owner-selected Option B, calibrated for #659 uniform starlight night):
 *  - Production defaults stay untouched (`light.twilightReadability = 0`, `paint.metallicClearcoat = 0`,
 *    Desktop Medium keeps `light.headlights = false` so ~65 lit shaders pay zero extra SpotLight cost).
 *  - Beta Option B activates headlights smoothly across desert golden hour / dusk, calibrated to
 *    #659's monotonic twilight floor, with exposure-tapered beam lift that never clips at night.
 *  - SkyEnvironmentMap ground-bounce refresh triggers cleanly when night bounce or preview changes.
 *  - Headlight cones preserve their clear-air uniform early-out skip (never unconditionally true).
 */
import * as T from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { lightTwilightReadability } from '../../shared/previewParams'
import { LEVELS, MOBILE_LEVELS, presetCell, vehicleShading } from '../../src/core/quality'
import { createConeBatch, createConeHaze } from '../../src/vehicles/effects/cones'
import { twilightBeamBoost } from '../../src/vehicles/effects/index'
import { createLiquidState } from '../../src/vehicles/lava'
import { mergeStatic, type VehicleDetail } from '../../src/vehicles/skins/mergeStatic'
import { applySharedPlainShowroom } from '../../src/vehicles/skins/sharedPlain'
import { paintMetallic, setRole } from '../../src/vehicles/skins/showroom'
import { showroomLights, updateShowroomLightUniforms } from '../../src/vehicles/skins/showroomLights'
import { daylightToHeadlights } from '../../src/world/headlightDaylight'
import { IBL_GROUND_BOUNCE_GAIN, groundBounceRefreshDue } from '../../src/world/sky/SkyEnvironmentMap'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

describe('twilight vehicle readability, headlights and metallic flake Option B (#549, #551)', () => {
  afterEach(() => {
    params.set(paintMetallic.def.id, paintMetallic.def.default)
    params.set(lightTwilightReadability.def.id, lightTwilightReadability.def.default)
    params.set(vehicleShading.def.id, vehicleShading.def.default)
  })

  it('enables twilight readability and metallic clearcoat by default while keeping Desktop Medium SpotLight budget untouched', () => {
    expect(lightTwilightReadability.def.default).toBe(1)
    expect(lightTwilightReadability.def.scope).toBe('client')

    expect(paintMetallic.def.default).toBe(1)
    expect(paintMetallic.def.scope).toBe('client')

    // Production Desktop Medium and Mobile Low..High keep real-time SpotLights off.
    expect(LEVELS[2].shading).toBe(1)
    expect(presetCell('light.headlights', 2, 'desktop')).toBe(false)
    expect(MOBILE_LEVELS[2].shading).toBe(2)
    expect(presetCell('light.headlights', 2, 'mobile')).toBe(false)
    expect(presetCell('light.headlights', 3, 'mobile')).toBe(false)

    // Production twilightReadability = 0 preserves baseline headlight curve and 1.0x beam intensity.
    const duskSun = new T.Color(0.65, 0.35, 0.16)
    const duskAmb = new T.Color(0.28, 0.24, 0.22)
    expect(daylightToHeadlights(0.14, duskSun, duskAmb, 1.0, 0)).toBe(0)
    expect(daylightToHeadlights(0.06, duskSun, duskAmb, 1.0, 0)).toBeLessThan(1)
    expect(twilightBeamBoost(0, 1.2)).toBe(1)
    expect(twilightBeamBoost(0, 8.0)).toBe(1)
  })

  it('activates headlights smoothly across desert dusk under #659 starlight night while staying off at noon', () => {
    // Under #659, exposed ground stays >= 0.45 across dusk and night, so sun elevation drives the ramp.
    const duskSun = new T.Color(0.65, 0.35, 0.16)
    const starlightAmb = new T.Color(0.22, 0.20, 0.24)
    expect(daylightToHeadlights(0.75, new T.Color(1, 1, 1), new T.Color(0.5, 0.5, 0.5), 1.0, 1)).toBe(0)
    const golden = daylightToHeadlights(0.13, duskSun, starlightAmb, 2.2, 1)
    expect(golden).toBeGreaterThan(0.25)
    expect(golden).toBeLessThan(0.85)
    // Full headlight output by +3.4 deg (sunY = 0.06), matching #659's twilight handover onset.
    expect(daylightToHeadlights(0.06, duskSun, starlightAmb, 2.5, 1)).toBe(1)
    // Strictly monotonic non-increasing from night through midday.
    let prev = 1
    for (let sy = -0.2; sy <= 0.3; sy += 0.01) {
      const level = daylightToHeadlights(sy, duskSun, starlightAmb, 2.2, 1)
      expect(level).toBeLessThanOrEqual(prev + 1e-12)
      expect(level).toBeGreaterThanOrEqual(0)
      prev = level
    }
  })

  it('raises the lamps deep in a cave by day only, and never lowers them on the way in (#1028)', () => {
    for (const exposure of [0.1, 0.35, 0.6, 1, 1.19, 1.2, 1.4, 3.5, 8]) {
      const open = twilightBeamBoost(1, exposure)
      let last = open
      for (let inCave = 0; inCave <= 1; inCave += 0.05) {
        const boost = twilightBeamBoost(1, exposure, inCave)
        expect(boost).toBeGreaterThanOrEqual(last)
        if (exposure >= 1.2) expect(boost).toBe(open)
        last = boost
      }
      expect(twilightBeamBoost(0, exposure, 1)).toBe(1)
    }
    expect(twilightBeamBoost(1, 0.35, 1)).toBeGreaterThan(twilightBeamBoost(1, 0.35))
  })

  it('calibrates dusk beam lift without clipping under #659 high night exposure', () => {
    const dusk = twilightBeamBoost(1, 1.4)
    const mid = twilightBeamBoost(1, 3.5)
    const night = twilightBeamBoost(1, 8.0)
    expect(dusk).toBeCloseTo(1.45, 5)
    expect(mid).toBeGreaterThan(night)
    expect(mid).toBeLessThan(dusk)
    expect(night).toBeCloseTo(1.15, 5)
    expect(night).toBeLessThan(1.25)
  })

  it('refreshes SkyEnvironmentMap when lower-hemisphere ground bounce shifts or toggles', () => {
    // Gain toggled on or off triggers an immediate refresh.
    expect(groundBounceRefreshDue(0.05, 0.04, 0.03, IBL_GROUND_BOUNCE_GAIN, 0.05, 0.04, 0.03, 0, 0)).toBe(true)
    expect(groundBounceRefreshDue(0.05, 0.04, 0.03, 0, 0.05, 0.04, 0.03, IBL_GROUND_BOUNCE_GAIN, 0)).toBe(true)
    // Production (gain = 0 -> 0) never forces refreshes.
    expect(groundBounceRefreshDue(0.2, 0.15, 0.1, 0, 0.01, 0.01, 0.01, 0, 10)).toBe(false)
    // Significant night bounce change refreshes once throttle elapses, not every frame.
    expect(groundBounceRefreshDue(0.04, 0.035, 0.03, IBL_GROUND_BOUNCE_GAIN, 0.01, 0.01, 0.01, IBL_GROUND_BOUNCE_GAIN, 0.1)).toBe(false)
    expect(groundBounceRefreshDue(0.04, 0.035, 0.03, IBL_GROUND_BOUNCE_GAIN, 0.01, 0.01, 0.01, IBL_GROUND_BOUNCE_GAIN, 0.6)).toBe(true)
    // Identical bounce stays clean.
    expect(groundBounceRefreshDue(0.04, 0.035, 0.03, IBL_GROUND_BOUNCE_GAIN, 0.04, 0.035, 0.03, IBL_GROUND_BOUNCE_GAIN, 5.0)).toBe(false)
  })

  it('updates shared showroom light uniforms in place for metallic micro-flake and twilight rim shading', () => {
    const dir = new T.Vector3(0.3, 0.6, -0.74).normalize()
    const sun = new T.Color(1.0, 0.85, 0.6)
    const sky = new T.Color(0.24, 0.36, 0.62)
    updateShowroomLightUniforms(dir, sun, sky, 0.8)
    const sunDirVal = showroomLights.sunDir.value as T.Vector3
    const sunColVal = showroomLights.sunColor.value as T.Vector3
    const rimColVal = showroomLights.skyRimColor.value as T.Vector3
    expect(sunDirVal.x).toBeCloseTo(dir.x, 5)
    expect(sunColVal.y).toBeCloseTo(0.85, 5)
    expect(rimColVal.z).toBeCloseTo(0.62 * 0.85, 5)
  })

  it('compiles headlight cones cleanly in WGSL and GLSL while preserving the clear-air early-out', () => {
    const haze = createConeHaze()
    const cones = createConeBatch(haze, 'near')
    try {
      for (const [lang, Builder] of [['wgsl', T.WGSLNodeBuilder], ['glsl', T.GLSLNodeBuilder]] as const) {
        const { vertex, fragment } = buildStages(cones, Builder)
        expect(shaderScopeErrors(vertex, fragment, lang), `cones (${lang})`).toEqual([])
        // Clear-air skip must stay gated on uniforms (0.0001 / 0.00001), never replaced with constant true (1.0 > 0.0).
        expect(fragment).not.toMatch(/1\.0\s*>\s*0\.0/)
        expect(fragment).toContain('0.00001')
      }
    } finally {
      cones.geometry.dispose()
      ;(cones.material as T.Material).dispose()
    }
  })

  it('compiles metallicPaint=true showroom materials cleanly in WGSL and GLSL without boosting merged matte trim (#551)', () => {
    params.set(paintMetallic.def.id, 1)
    params.set(lightTwilightReadability.def.id, 1)
    params.set(vehicleShading.def.id, 2)

    const owner = new T.Group()
    owner.userData.vehicleHeat = createLiquidState()
    const callbacks = new Set<VehicleDetail>()
    owner.userData.registerVehicleDetail = (fn: VehicleDetail) => { callbacks.add(fn); return () => callbacks.delete(fn) }

    const root = new T.Group()
    const body = new T.Group()
    const paintMat = setRole(new T.MeshStandardMaterial({ color: 0x1b4f8c, roughness: 0.4 }), 'paint')
    const trimMat = setRole(new T.MeshStandardMaterial({ color: 0x1e1e1e, roughness: 0.85 }), 'trim')
    body.add(new T.Mesh(new T.BoxGeometry(), paintMat), new T.Mesh(new T.BoxGeometry(), trimMat))
    mergeStatic(body)

    const standaloneMat = setRole(
      new T.MeshStandardMaterial({ color: 0x1b4f8c, roughness: 0.4, flatShading: true }),
      'paint',
    )
    const standaloneGeo = new T.BoxGeometry()
    const standalone = new T.Mesh(standaloneGeo, standaloneMat)

    root.add(body, standalone)
    owner.add(root)
    const dispose = applySharedPlainShowroom(root, { metallicPaint: true })
    const merged = body.getObjectByName('Merged static surfaces') as T.Mesh
    try {
      // Mixed merged-palette mesh (paint + matte trim) must NOT boost material-wide envMapIntensity.
      expect((merged.material as T.Material).userData.hasMetallicPaint).toBeFalsy()
      // Pure metallic paint mesh DOES mark hasMetallicPaint for envMapIntensity boost.
      expect((standalone.material as T.Material).userData.hasMetallicPaint).toBe(true)

      for (const [label, mesh] of [['merged metallic', merged], ['standalone metallic', standalone]] as const) {
        for (const [lang, Builder] of [['wgsl', T.WGSLNodeBuilder], ['glsl', T.GLSLNodeBuilder]] as const) {
          const { vertex, fragment } = buildStages(mesh, Builder)
          expect(shaderScopeErrors(vertex, fragment, lang), `${label} (${lang})`).toEqual([])
          // NaN guards: safe pow base floor (1e-5) and safe normalization floor (1e-8).
          expect(fragment).toContain('0.00001')
        }
      }
    } finally {
      dispose()
      standaloneGeo.dispose()
      merged.geometry.dispose()
    }
  }, 60_000)
})
