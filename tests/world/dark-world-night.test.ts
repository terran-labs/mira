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
import { NIGHT_RELIEF_FACE_MAX, caveMinimum, caveMinimumShown, nightFaceShape, nightGroundMinimum, nightGroundRelief, nightKeptOnFace, nightGroundShown, nightLightOnFace, nightMinimumShare, nightReliefOnFace, openGroundTarget } from '../../src/world/terrain/caves/skyAccessParams'
import { BIOME_LOOKS, LOOKS, gradeFor, type Look } from '../../src/fx/post/looks'
import { DIM_GROUND_PART, dimGain, lightDimContrast } from '../../src/world/sky/dimLight'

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

  // The bug this catches (#1035): a minimum that follows the ground's colour letting the darkest ground,
  // black glass or wet humus, fall under the minimum the owner asked for on 15 December 2026 (#715).
  it('keeps the whole minimum on the darkest unlit ground however the relief is set, and never gives paler ground less', () => {
    for (const relief of [0, nightGroundRelief.def.default, nightGroundRelief.def.max as number]) {
      for (const dark of [0, 0.005, 0.02, 0.03]) expect(nightMinimumShare(dark, 0, relief)).toBe(1)
      let last = 0
      for (const reflectance of [0, 0.03, 0.06, 0.12, 0.25, 0.5, 0.9]) {
        const share = nightMinimumShare(reflectance, 0, relief)
        expect(share).toBeGreaterThanOrEqual(last)
        expect(share).toBeLessThanOrEqual(1 + relief + 1e-9)
        last = share
      }
    }
    // The bug this catches (#1035): the relief spent on pale rock, which left a meadow at night one flat green
    // with no grass to be seen in it. Turf there reflects from 0.035 in shade to 0.09 in the light.
    const relief = (reflectance: number) => nightMinimumShare(reflectance, 0, 1) - 1
    expect(relief(0.09) - relief(0.035)).toBeGreaterThan(0.5)
    // Ground the night already lights past the minimum takes nothing more from it.
    expect(nightMinimumShare(0.3, 5, nightGroundRelief.def.default)).toBe(0)
  })

  // The bug this catches (#1035): a relief that faded as starlight reached the ground, so pale soil, which
  // starlight shows best, came out darker than the turf beside it and wore a bright rim where the two met.
  it('never shows pale ground darker than darker ground at any night level', () => {
    for (const relief of [0, nightGroundRelief.def.default, nightGroundRelief.def.max as number]) {
      for (const starlight of [0, 0.5, 2.3, 6, 20]) {
        let last = 0
        for (let reflectance = 0; reflectance <= 0.9; reflectance += 0.01) {
          const lit = reflectance * starlight
          const shown = lit + nightMinimumShare(reflectance, lit, relief)
          expect(shown, `relief ${relief}, starlight ${starlight}, reflectance ${reflectance.toFixed(2)}`).toBeGreaterThanOrEqual(last - 1e-9)
          last = shown
        }
      }
    }
  })

  // The bug this catches (#1035 with #1156): the dusk rule takes light from pale ground, and a hill's shadow takes
  // more. Counting light that is not there, or giving back less than the ground's own minimum, left pale soil
  // darker than the turf beside it.
  it('keeps that order under the dusk rule and in the shadow of a hill', () => {
    const part = Number(lightDimContrast.def.default) * DIM_GROUND_PART
    for (const relief of [0, nightGroundRelief.def.default, nightGroundRelief.def.max as number]) {
      for (const starlight of [0, 2.3, 6, 20, 60]) for (const skyShare of [0, 0.3, 0.7, 1]) for (const face of [0, 0.4, 1, NIGHT_RELIEF_FACE_MAX]) for (const kept of [0, nightFaceShape.def.default, 1]) {
        let last = 0
        for (let reflectance = 0; reflectance <= 0.9; reflectance += 0.01) {
          const lit = reflectance * dimGain(reflectance, 0.1, part) * starlight
          const shown = nightGroundShown(reflectance, lit, skyShare, relief, face, kept)
          expect(shown, `relief ${relief}, starlight ${starlight}, sky ${skyShare}, face ${face}, kept ${kept}, reflectance ${reflectance.toFixed(2)}`).toBeGreaterThanOrEqual(last - 1e-9)
          last = shown
        }
      }
    }
  })

  // The bug this catches (#1035): the relief filling every face to one level, which turned the mountains and the
  // near boulders of a dark night into flat grey cut-outs.
  it('gives level ground the whole relief, a face turned from the starlight less and a cliff none', () => {
    const level = nightLightOnFace(1, 0.6, 0.02, 0.005, 0.03)
    expect(nightReliefOnFace(1, level, level)).toBe(1)
    expect(nightReliefOnFace(1, 0, 0), 'a sky with no light').toBe(1)
    const slope = (toKey: number) => nightReliefOnFace(0.8, nightLightOnFace(0.8, toKey, 0.02, 0.005, 0.03), level)
    expect(slope(0)).toBeLessThan(slope(0.5))
    expect(slope(0.5)).toBeLessThan(slope(1))
    for (const toKey of [-1, 0, 1]) for (const up of [-1, 0, 0.3]) expect(nightReliefOnFace(up, nightLightOnFace(up, toKey, 0.02, 0.005, 0.03), level)).toBe(0)
    // A face with none of the relief still keeps the whole minimum.
    expect(nightMinimumShare(0.4, 0, nightGroundRelief.def.default, 0)).toBe(1)
  })

  // The bug this catches (#1156): the minimum filling every steep face short of it to the same tone. A cliff beside
  // the arrival base lost its strata at midnight and stood as a flat cut-out.
  it('keeps light and shade on a cliff the night lights less than the minimum, and leaves level ground alone', () => {
    const relief = nightGroundRelief.def.default, shape = nightFaceShape.def.default
    const shown = (up: number, lit: number) => nightGroundShown(0.2, lit, 1, relief, nightReliefOnFace(up, lit, 1), nightKeptOnFace(up, shape))
    expect(shown(0, 0), 'a face with no light keeps the minimum').toBe(1)
    let last = shown(0, 0)
    for (let lit = 0.1; lit <= 3; lit += 0.1) { const now = shown(0, lit); expect(now, `cliff, light ${lit.toFixed(1)}`).toBeGreaterThan(last); last = now }
    expect(nightKeptOnFace(1, shape)).toBe(0)
    // From cliff to level the same light never falls under the minimum, so the handover shows no dark band.
    for (const lit of [0, 0.3, 0.8, 1]) for (let up = 0; up <= 1; up += 0.02) expect(shown(up, lit)).toBeGreaterThanOrEqual(1)
  })
})
