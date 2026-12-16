/**
 * Issue 715, the owner 15 December 2026 on dark-world nights: "Both" — headlights light dark ground, and
 * open ground at night never reads black, while caves stay darker than the night outside.
 *
 *  - The lamps return a visible pool on the darkest ground: they see every surface as reflecting at
 *    least light.headlightDarkGround, capped, and ordinary ground is untouched.
 *  - Caves stay darker than the open night: on every world's grade, the open ground's on-screen minimum
 *    is above the cave walls' one.
 */
import { describe, expect, it } from 'vitest'
import { LAMP_DARK_GAIN_MAX, headlightDarkGround, lampGroundGain } from '../../src/vehicles/effects/lampDarkGround'
import { caveMinimum, caveMinimumShown, nightGroundMinimum, openGroundTarget } from '../../src/world/terrain/caves/skyAccessParams'
import { BIOME_LOOKS, LOOKS, gradeFor, type Look } from '../../src/fx/post/looks'

describe('headlights light dark ground', () => {
  const least = headlightDarkGround.def.default
  it('leaves ordinary ground as it is and lifts dark rock to the least reflectance, capped', () => {
    expect(least).toBeGreaterThan(0)
    for (const albedo of [least, 0.2, 0.5, 0.9]) expect(lampGroundGain(albedo, least)).toBe(1)
    // Volcanic basalt and black glass, a few percent: the lamps see them as the least reflectance.
    for (const albedo of [0.02, 0.03, 0.05]) expect(albedo * lampGroundGain(albedo, least)).toBeCloseTo(least, 9)
    // A black decal does not glow: the lift is capped.
    expect(lampGroundGain(0.0001, least)).toBe(LAMP_DARK_GAIN_MAX)
    // Off is off.
    expect(lampGroundGain(0.02, 0)).toBe(1)
  })
})

describe('open ground at night never goes black, and stays above the caves', () => {
  it('shows the open-ground minimum above the cave minimum on every world grade', () => {
    const open = openGroundTarget(nightGroundMinimum.def.default, caveMinimum.def.default)
    expect(open).toBeGreaterThan(caveMinimum.def.default)
    const sliders = { contrast: 0, saturation: 1, warmth: 0 }
    const looks: [string, Look][] = [...Object.entries(BIOME_LOOKS), ...Object.entries(LOOKS)]
    const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
    for (const [name, look] of looks) {
      const g0 = gradeFor(look, 1, sliders)
      const g = { gain: lum(g0.gain), lift: lum(g0.lift), contrast: g0.contrast }
      expect(caveMinimumShown(open, g), name).toBeGreaterThan(caveMinimumShown(caveMinimum.def.default, g))
    }
    // However the two are set, the open ground never falls under the cave's.
    for (const cave of [0, 0.01, 0.05, 0.1]) for (const o of [0, 0.01, 0.05]) expect(openGroundTarget(o, cave)).toBeGreaterThanOrEqual(cave)
  })
})
