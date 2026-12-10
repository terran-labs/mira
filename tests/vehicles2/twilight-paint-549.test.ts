/**
 * Issues #549 and #551 (owner-selected Option B):
 *  - Earlier twilight headlight activation (`daylightToHeadlights` begins ramping across golden hour
 *    and reaches full intensity before sun drops below 4 degrees).
 *  - Desktop Medium (`level 2`) enables clearcoat vehicle shading (`gfx.vehicleShading = 2`) and
 *    real-time headlight SpotLights (`light.headlights = true`), while keeping mobile budgets intact.
 *  - `showroomLights` updates cleanly without allocations, and `SkyEnvironmentMap.setGroundBounce`
 *    updates lower-hemisphere terrain bounce cleanly.
 */
import * as T from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { LEVELS, MOBILE_LEVELS, presetCell } from '../../src/core/quality'
import { daylightToHeadlights } from '../../src/world/headlightDaylight'
import { showroomLights, updateShowroomLightUniforms } from '../../src/vehicles/skins/showroomLights'

describe('twilight vehicle readability, headlights & metallic flake Option B (#549, #551)', () => {
  it('activates headlights cleanly during late golden hour / twilight while staying off at bright noon', () => {
    const duskSun = new T.Color(0.65, 0.35, 0.16)
    const duskAmb = new T.Color(0.18, 0.14, 0.22)
    // Bright midday sun stays off.
    expect(daylightToHeadlights(0.75, new T.Color(1, 1, 1), new T.Color(0.5, 0.5, 0.5), 1.0)).toBe(0)
    // Late afternoon / golden hour (sunY = 0.14, ~8 deg) is already partially active.
    const golden = daylightToHeadlights(0.14, duskSun, duskAmb, 1.0)
    expect(golden).toBeGreaterThan(0.2)
    expect(golden).toBeLessThan(1)
    // Low dusk (sunY = 0.05, ~2.9 deg) reaches full headlight output.
    expect(daylightToHeadlights(0.05, duskSun, duskAmb, 1.0)).toBe(1)
  })

  it('enables vehicleShading=2 and real-time headlights on Desktop Medium while keeping Mobile headlights off through High', () => {
    expect(LEVELS[2].shading).toBe(2)
    expect(presetCell('gfx.vehicleShading', 2, 'desktop')).toBe(2)
    expect(presetCell('light.headlights', 2, 'desktop')).toBe(true)
    // Mobile stays untouched (shading=2 at Medium, headlights off through High).
    expect(MOBILE_LEVELS[2].shading).toBe(2)
    expect(presetCell('light.headlights', 2, 'mobile')).toBe(false)
    expect(presetCell('light.headlights', 3, 'mobile')).toBe(false)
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
    // twilightWeight = 0.8 -> w = 0.25 + 0.75 * 0.8 = 0.85
    expect(rimColVal.z).toBeCloseTo(0.62 * 0.85, 5)
  })
})
