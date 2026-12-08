/**
 * Water's optics (issue 442, src/world/water/opticalLook.ts), what must stay true: a crest glows
 * only looking toward a low sun, never at night, down-sun or in shade, and never past the sun's
 * own light; the bed loses red first in a blue sea and is never brighter than it shipped; the
 * water's own colour runs between the planet's two, red going first; the Mire keeps its green; off is off; and neither a frozen sea nor lava takes any
 * of it.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { waterOpticalLook } from '../../shared/previewParams'
import { ABSORB_SPREAD, SSS_GAIN, SSS_SUN_LOW, absorbExtra, absorbRates, bodyColour, bodyKeep, crestGlow, sssLobe, sssSunShare } from '../../src/world/water/opticalLook'

const WILD = [NaN, Infinity, -Infinity, 1e9, -1e9]
/** Deep water colours, linear: a blue sea, and the Mire's green. */
const BLUE: [number, number, number] = [0.01, 0.12, 0.3], GREEN: [number, number, number] = [0.06, 0.2, 0.09]

describe('light through a crest', () => {
  it('is a preview: off as shipped, on for the beta, each player\'s own', () => {
    expect(waterOpticalLook.def.default).toBe(0)
    expect((waterOpticalLook.def as { betaDefault?: number }).betaDefault).toBe(1)
    expect(waterOpticalLook.def.scope).toBe('client')
  })

  it('glows looking toward a low sun across a crest, and nowhere else', () => {
    const lowSun = 0.12
    const toward = crestGlow(1, 0.8, lowSun, 1)
    expect(toward).toBeGreaterThan(0.5)
    // From the side, and with the sun behind the camera: nothing.
    expect(crestGlow(0, 0.8, lowSun, 1)).toBe(0)
    expect(crestGlow(-1, 0.8, lowSun, 1)).toBe(0)
    // Less the further the view turns from the sun.
    let last = toward
    for (let c = 0.95; c >= 0; c -= 0.05) { const g = crestGlow(c, 0.8, lowSun, 1); expect(g).toBeLessThanOrEqual(last); last = g }
    expect(sssLobe(0.5)).toBeCloseTo(0.0625, 12)
    // A trough and flat water do not glow: only a crest is thin.
    expect(crestGlow(1, 0, lowSun, 1)).toBe(0)
    expect(crestGlow(1, -0.6, lowSun, 1)).toBe(0)
    expect(crestGlow(1, 0.3, lowSun, 1)).toBeLessThan(toward)
  })

  it('is nothing at night, under a high sun or in shade, and never more than the sun gives', () => {
    for (const sunY of [0, -0.02, -0.5, -1]) { expect(sssSunShare(sunY)).toBe(0); expect(crestGlow(1, 1, sunY, 1)).toBe(0) }
    // Noon: the light comes down through the water, not along it.
    expect(sssSunShare(SSS_SUN_LOW[1])).toBe(0)
    expect(sssSunShare(1)).toBe(0)
    expect(sssSunShare(0.15)).toBe(1)
    // The land's shadow, a cloud's, the planet's night: no sun, no glow.
    expect(crestGlow(1, 1, 0.15, 0)).toBe(0)
    expect(crestGlow(1, 1, 0.15, 0.5)).toBeCloseTo(crestGlow(1, 1, 0.15, 1) * 0.5, 12)
    // Not neon: at its most, under the sun's own light in the water's colour.
    let most = 0
    for (const c of [0.6, 0.9, 1]) for (const crest of [0.3, 0.7, 1, 5]) for (const sunY of [0.03, 0.1, 0.3, 0.5]) most = Math.max(most, crestGlow(c, crest, sunY, 1))
    expect(most).toBeLessThanOrEqual(SSS_GAIN)
    expect(SSS_GAIN).toBeLessThan(1)
    // Off is off.
    expect(crestGlow(1, 1, 0.15, 1, 0)).toBe(0)
    for (const v of WILD) for (const out of [crestGlow(v, 1, 0.15, 1), crestGlow(1, v, 0.15, 1), crestGlow(1, 1, v, 1), crestGlow(1, 1, 0.15, v)]) { expect(Number.isFinite(out)).toBe(true); expect(out).toBeGreaterThanOrEqual(0); expect(out).toBeLessThanOrEqual(SSS_GAIN) }
  })
})

describe('colour lost with depth', () => {
  it('takes red first in a blue sea, then green, and blue last', () => {
    const rates = absorbRates(BLUE)
    expect(rates[0]).toBeGreaterThan(rates[1])
    expect(rates[1]).toBeGreaterThan(rates[2])
    // The sea's own strongest colour dies exactly as it shipped.
    expect(rates[2]).toBe(1)
    expect(rates[0]).toBeLessThanOrEqual(1 + ABSORB_SPREAD)
    for (const path of [0.5, 2, 6, 12, 30]) {
      const [r, g, b] = absorbExtra(path, 12, rates)
      expect(r).toBeLessThan(g)
      expect(g).toBeLessThan(b)
      expect(b).toBe(1)
      // Never brighter than the shipped water, in any channel, at any depth.
      for (const v of [r, g, b]) { expect(v).toBeGreaterThan(0); expect(v).toBeLessThanOrEqual(1) }
    }
    // At the surface the bed keeps its own colour; a shallow shelf has lost little, a deep one nearly all its red.
    expect(absorbExtra(0, 12, rates)).toEqual([1, 1, 1])
    expect(absorbExtra(1, 12, rates)[0]).toBeGreaterThan(0.7)
    expect(absorbExtra(12, 12, rates)[0]).toBeLessThan(0.05)
    // Deeper is never redder.
    let last = 1
    for (let path = 0; path <= 40; path += 0.5) { const r = absorbExtra(path, 12, rates)[0]; expect(r).toBeLessThanOrEqual(last); last = r }
    // Clearer water carries its colours further.
    expect(absorbExtra(6, 30, rates)[0]).toBeGreaterThan(absorbExtra(6, 12, rates)[0])
  })

  it('follows the planet\'s own water: the Mire keeps its green', () => {
    const rates = absorbRates(GREEN)
    expect(rates[1]).toBe(1)
    expect(rates[0]).toBeGreaterThan(1)
    expect(rates[2]).toBeGreaterThan(1)
    const [r, g, b] = absorbExtra(8, 12, rates)
    expect(g).toBe(1)
    expect(r).toBeLessThan(1)
    expect(b).toBeLessThan(1)
    // Grey or black water has no colour to favour: every channel as shipped.
    expect(absorbRates([0.2, 0.2, 0.2])).toEqual([1, 1, 1])
    expect(absorbRates([0, 0, 0])).toEqual([1, 1, 1])
  })

  it('is off when off, and holds nothing non-finite', () => {
    expect(absorbExtra(10, 12, absorbRates(BLUE), 0)).toEqual([1, 1, 1])
    for (const v of WILD) {
      for (const out of [absorbExtra(v, 12, absorbRates(BLUE)), absorbExtra(6, v, absorbRates(BLUE)), absorbExtra(6, 12, absorbRates([v, 0.1, 0.3]))]) {
        for (const c of out) { expect(Number.isFinite(c)).toBe(true); expect(c).toBeGreaterThanOrEqual(0); expect(c).toBeLessThanOrEqual(1) }
      }
    }
    // Negative depth (a bed above the surface) is no depth.
    expect(absorbExtra(-5, 12, absorbRates(BLUE))).toEqual([1, 1, 1])
  })
})

describe('the water\'s own colour with depth', () => {
  /** A blue sea's shallow colour, linear. */
  const SHALLOW: [number, number, number] = [0.15, 0.55, 0.5], MIRE_SHALLOW: [number, number, number] = [0.25, 0.4, 0.15]
  it('runs from the shallow colour to the deep one, red going first in a blue sea', () => {
    const rates = absorbRates(BLUE)
    // At the surface the shallow colour, deep down the deep colour: the planet's own two.
    expect(bodyColour(SHALLOW, BLUE, 0, rates)).toEqual(SHALLOW)
    expect(bodyColour(SHALLOW, BLUE, 1, rates)).toEqual(BLUE)
    for (const grade of [0.1, 0.3, 0.5, 0.8]) {
      const shipped = bodyColour(SHALLOW, BLUE, grade, rates, 0), now = bodyColour(SHALLOW, BLUE, grade, rates)
      // The sea's strongest channel is exactly as shipped; red has gone further toward the deep colour than green has.
      expect(now[2]).toBeCloseTo(shipped[2], 12)
      const gone = (i: number) => (SHALLOW[i] - now[i]) / (SHALLOW[i] - BLUE[i])
      expect(gone(0)).toBeGreaterThan(gone(1))
      expect(gone(1)).toBeGreaterThan(grade - 1e-9)
      // Every channel stays between the planet's two colours: nothing new is invented.
      for (let i = 0; i < 3; i++) { expect(now[i]).toBeGreaterThanOrEqual(Math.min(SHALLOW[i], BLUE[i]) - 1e-12); expect(now[i]).toBeLessThanOrEqual(Math.max(SHALLOW[i], BLUE[i]) + 1e-12) }
    }
    // Deeper is never redder.
    let last = SHALLOW[0]
    for (let g = 0; g <= 1.0001; g += 0.05) { const r = bodyColour(SHALLOW, BLUE, g, rates)[0]; expect(r).toBeLessThanOrEqual(last + 1e-12); last = r }
  })

  it('keeps the Mire green, is the shipped mix when off, and holds nothing non-finite', () => {
    const rates = absorbRates(GREEN)
    const mid = bodyColour(MIRE_SHALLOW, GREEN, 0.5, rates), shipped = bodyColour(MIRE_SHALLOW, GREEN, 0.5, rates, 0)
    expect(mid[1]).toBeCloseTo(shipped[1], 12)
    expect(mid[0]).toBeLessThan(shipped[0])
    // Off: the shipped mix of the two colours, exactly.
    for (const g of [0, 0.25, 0.6, 1]) for (let i = 0; i < 3; i++) expect(bodyColour(SHALLOW, BLUE, g, absorbRates(BLUE), 0)[i]).toBeCloseTo(SHALLOW[i] + (BLUE[i] - SHALLOW[i]) * g, 12)
    expect(bodyKeep(0.3, 1)).toBeCloseTo(0.7, 12)
    for (const v of WILD) { for (const out of [bodyKeep(v, 2), bodyKeep(0.3, v)]) { expect(Number.isFinite(out)).toBe(true); expect(out).toBeGreaterThanOrEqual(0); expect(out).toBeLessThanOrEqual(1) } }
  })
})

describe('where it does not reach', () => {
  it('leaves a frozen sea and lava alone: their materials take none of it', () => {
    const root = resolve(import.meta.dirname, '../..')
    for (const rel of ['src/world/terrain/seaIce.ts', 'src/world/terrain/lava.ts']) {
      const src = readFileSync(resolve(root, rel), 'utf8')
      expect(src.includes('opticalLook'), rel).toBe(false)
      expect(src.includes('waterOpticalLook'), rel).toBe(false)
    }
    // And in the water's own shader both parts sit behind the one switch.
    const surface = readFileSync(resolve(root, 'src/world/water/surface.ts'), 'utf8')
    expect(surface.match(/opticalOn\.greaterThan\(0\.5\)/g)?.length).toBe(3)
  })
})
