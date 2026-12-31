/**
 * Cliff geology (issue 448), what must stay true:
 *
 *  - With the preview off, or at a level that does not draw it, nothing is drawn: tier 0.
 *  - Beds are discrete: one tone through a bed, a different one in the next. The bug: one faint
 *    wave of colour over a whole cliff, like icing.
 *  - A parting darkens and never lightens, and a bed's nose stands proud of its partings.
 *  - Roughness stays in the range rock has, whatever the inputs.
 *  - Nothing finer than a pixel is drawn, and the geology is gone by the distance where the far
 *    relief (issue 431) has taken over, without a step on the way.
 *  - Level ground grows no ribs.
 */
import { describe, expect, it } from 'vitest'
import {
  GEOLOGY_FADE, GEOLOGY_REACH, GEOLOGY_STYLES, ROUGHNESS_MAX, ROUGHNESS_MIN,
  bedExposure, bedCast, bedCoord, bedHardness, bedNose, bedsSeen, geologyDistanceShare, geologyRoughness, geologyShade, geologyStyle, geologyTier, partingBand, ribExposure,
} from '../../src/world/terrain/cliffGeology'
import { ROCK_THRESHOLD } from '../../src/world/terrain/rockCover'
import { MACRO_FROM, MACRO_FULL, macroDistanceShare } from '../../src/world/terrain/macroRelief'
import { LOOK_NAMES } from '../../src/world/terrain/palettes'
import { presetFor, type QualityLevel } from '../../src/core/quality'
import { terrainCliffGeology } from '../../shared/previewParams'
import { terrainCliffGeologyDetail } from '../../src/world/terrain/material'

const steps = (n: number): number[] => Array.from({ length: n + 1 }, (_, i) => i / n)
const desert = geologyStyle(1)

describe('what a level draws', () => {
  it('draws nothing when turned off', () => {
    for (const detail of [0, 1, 2, 5, Number.NaN]) expect(geologyTier(0, detail)).toBe(0)
  })

  it.each([
    ['desktop', [0, 0, 1, 2, 2, 2]],
    ['mobile', [0, 0, 0, 1, 2, 2]],
  ] as const)('applies the %s detail tiers only when cliff geology is enabled', (profile, expected) => {
    for (const [i, tier] of expected.entries()) {
      const detail = presetFor(i as QualityLevel, profile)[terrainCliffGeologyDetail.def.id]
      expect(detail).toBe(tier)
      expect(geologyTier(1, Number(detail))).toBe(tier)
      expect(geologyTier(0, Number(detail))).toBe(0)
    }
    expect(geologyTier(1, 9)).toBe(2)
    expect(geologyTier(1, -3)).toBe(0)
    expect(geologyTier(1, Number.NaN)).toBe(0)
  })
})

describe('the beds', () => {
  it('are discrete: one hardness through a bed, and neighbours differ', () => {
    let differing = 0
    for (let bed = -20; bed < 20; bed++) {
      for (const through of [0.02, 0.4, 0.98]) expect(bedHardness(Math.floor(bed + through))).toBe(bedHardness(bed))
      if (Math.abs(bedHardness(bed) - bedHardness(bed + 1)) > 0.15) differing++
      expect(bedHardness(bed)).toBeGreaterThanOrEqual(0); expect(bedHardness(bed)).toBeLessThanOrEqual(1)
      expect(Math.abs(bedCast(bed))).toBeLessThanOrEqual(1)
    }
    // Most neighbouring pairs stand clearly apart in tone.
    expect(differing).toBeGreaterThan(24)
  })

  it('show a contrast a viewer can see between a hard bed and a soft one', () => {
    for (const style of GEOLOGY_STYLES) {
      const hard = geologyShade(1, 0.5, 0, style, 1), soft = geologyShade(0, 0.5, 0, style, 1)
      expect(hard / soft, `tone ${style.tone}`).toBeGreaterThan(1.15)
    }
    // Sandstone like the arches: about a fifth either side.
    expect(geologyShade(1, 0.5, 0, desert, 1) / geologyShade(0, 0.5, 0, desert, 1)).toBeGreaterThan(1.4)
  })

  it('climb with height, so they lie level across a cliff, and are uneven in thickness', () => {
    const thickness: number[] = []
    let last = bedCoord(10, 0, 20, 0.2, 0.1, 2.6), from = 0
    for (let y = 0.02; y < 60; y += 0.02) {
      const now = bedCoord(10, y, 20, 0.2, 0.1, 2.6)
      expect(now).toBeGreaterThan(last)
      if (Math.floor(now) !== Math.floor(last)) { thickness.push(y - from); from = y }
      last = now
    }
    const whole = thickness.slice(1)
    expect(whole.length).toBeGreaterThan(15)
    expect(Math.max(...whole) / Math.min(...whole)).toBeGreaterThan(1.3)
  })

  it('are finite for any position and noise', () => {
    for (const v of [-1e5, -3, 0, 7.7, 1e5]) for (const n of [-1, 0, 1]) expect(Number.isFinite(bedCoord(v, v, -v, n, -n, 2))).toBe(true)
    expect(Number.isFinite(bedCoord(0, 5, 0, 0, 0, 0))).toBe(true)
  })
})

describe('partings and noses', () => {
  it('a parting darkens the rock on it and leaves the middle of a bed alone', () => {
    expect(partingBand(0, 0.01)).toBe(1)
    expect(partingBand(0.5, 0.01)).toBe(0)
    for (const style of GEOLOGY_STYLES) {
      for (const p of steps(10)) expect(geologyShade(0.5, 0.2, p, style, 1)).toBeLessThanOrEqual(geologyShade(0.5, 0.2, 0, style, 1))
      expect(geologyShade(0.5, 0.2, 1, style, 1) / geologyShade(0.5, 0.2, 0, style, 1)).toBeCloseTo(1 - style.parting, 9)
    }
  })

  it('a parting widens as a bed gets thin on screen, so it never becomes a line of single pixels', () => {
    for (const edge of [0.03, 0.08, 0.15]) expect(partingBand(edge, 0.2)).toBeGreaterThanOrEqual(partingBand(edge, 0.01))
  })

  it('the foot of a bed is in shade', () => {
    expect(geologyShade(0.5, 0, 0, desert, 1)).toBeLessThan(geologyShade(0.5, 0.4, 0, desert, 1))
  })

  it('a bed\'s nose is proud through its middle, falls to nothing at its partings, and a hard bed\'s is taller', () => {
    expect(bedNose(0, 1)).toBe(0); expect(bedNose(1, 1)).toBe(0)
    expect(bedNose(0.5, 1)).toBe(1)
    expect(bedNose(0.5, 0)).toBeLessThan(bedNose(0.5, 1))
    // The bed keeps its broad crown, with no jump in slope at either edge.
    expect(bedNose(0.25, 1)).toBeGreaterThan(0.9)
    for (const t of steps(20)) { expect(bedNose(t, 0.5)).toBeGreaterThanOrEqual(0); expect(bedNose(t, 0.5)).toBeLessThanOrEqual(1) }
  })
})

describe('roughness', () => {
  it('stays in the range rock has, for any input', () => {
    for (const a of steps(4)) for (const b of steps(4)) for (const c of steps(4)) for (const grain of [-3, -1, 0, 1, 3]) {
      const r = geologyRoughness(a, b, c, 1 - a, grain)
      expect(r).toBeGreaterThanOrEqual(ROUGHNESS_MIN); expect(r).toBeLessThanOrEqual(ROUGHNESS_MAX)
    }
    expect(ROUGHNESS_MIN).toBeGreaterThanOrEqual(0.55); expect(ROUGHNESS_MAX).toBeLessThanOrEqual(0.95)
  })

  it('is broken up: a parting and dust are rougher, a hard bed and patina smoother', () => {
    const plain = geologyRoughness(0.5, 0, 0, 0, 0)
    expect(geologyRoughness(0.5, 1, 0, 0, 0)).toBeGreaterThan(plain)
    expect(geologyRoughness(0.5, 0, 1, 0, 0)).toBeGreaterThan(plain)
    expect(geologyRoughness(1, 0, 0, 0, 0)).toBeLessThan(plain)
    expect(geologyRoughness(0.5, 0, 0, 1, 0)).toBeLessThan(plain)
  })
})

describe('what is drawn at a distance', () => {
  it('nothing finer than a pixel: beds fade before they are two pixels thick', () => {
    expect(bedsSeen(0.1)).toBe(1)
    expect(bedsSeen(0.25)).toBe(1)
    expect(bedsSeen(0.6)).toBe(0)
    let last = 1
    for (let px = 0; px < 1; px += 0.01) { const now = bedsSeen(px); expect(now).toBeLessThanOrEqual(last + 1e-12); last = now }
    // Faded out, the shade is the plain rock's.
    for (const style of GEOLOGY_STYLES) expect(geologyShade(1, 0, 1, style, 0)).toBe(1)
  })

  it('is whole near, gone by its reach, and never steps', () => {
    expect(geologyDistanceShare(0)).toBe(1); expect(geologyDistanceShare(GEOLOGY_FADE)).toBe(1)
    expect(geologyDistanceShare(GEOLOGY_REACH)).toBe(0); expect(geologyDistanceShare(5000)).toBe(0)
    expect(geologyDistanceShare(Number.NaN)).toBe(0)
    let last = 1
    for (let d = 0; d <= GEOLOGY_REACH + 10; d++) { const now = geologyDistanceShare(d); expect(Math.abs(now - last)).toBeLessThan(0.03); last = now }
  })

  it('hands over to the far relief: where one is leaving the other has arrived', () => {
    expect(GEOLOGY_FADE).toBeGreaterThanOrEqual(MACRO_FROM)
    expect(GEOLOGY_REACH).toBeLessThanOrEqual(MACRO_FULL)
    // No distance at which a cliff has neither.
    for (let d = MACRO_FROM; d <= MACRO_FULL; d += 5) expect(geologyDistanceShare(d) + macroDistanceShare(d), `${d} m`).toBeGreaterThan(0.45)
  })
})

describe('ribs', () => {
  it('keeps even hard beds under the moss between Mire cliffs (#1684)', () => {
    const mire = geologyStyle(LOOK_NAMES.indexOf('swamp'))
    for (const t of steps(8)) expect(ribExposure(t, 1, mire)).toBe(0)
  })

  it('keeps the soil continuous and leaves bare cliffs exposed (#1709)', () => {
    for (const t of steps(8)) expect(bedExposure(t * ROCK_THRESHOLD)).toBe(0)
    expect(bedExposure(1)).toBe(1)
    expect(ribExposure(1, 1, desert)).toBe(desert.ribs)
    expect(ribExposure(1, 0.2, desert)).toBe(0)
    for (const style of GEOLOGY_STYLES) for (const hard of steps(4)) {
      expect(ribExposure(ROCK_THRESHOLD, hard, style)).toBe(0)
      for (const edge of [0, 1]) expect(ribExposure(1, hard, style, edge)).toBe(0)
    }
  })

  it('meets the next whole bed with a flat tangent even across different hardnesses', () => {
    const step = 1e-6
    for (const hard of steps(4)) for (const t of [step, 1 - step]) {
      expect(bedNose(t, hard) / step).toBeLessThan(0.001)
    }
  })
})

describe('each planet\'s rock', () => {
  it('has a style, within bounds, and an unknown look falls back to one', () => {
    expect(GEOLOGY_STYLES).toHaveLength(10)
    for (const s of GEOLOGY_STYLES) {
      expect(s.bed).toBeGreaterThanOrEqual(1); expect(s.bed).toBeLessThanOrEqual(5)
      for (const v of [s.tone, s.parting, s.silt, s.ribs]) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1) }
      expect(Math.abs(s.cast)).toBeLessThanOrEqual(0.15)
    }
    expect(geologyStyle(99)).toBe(GEOLOGY_STYLES[1])
    expect(geologyStyle(Number.NaN)).toBe(GEOLOGY_STYLES[1])
  })
})
