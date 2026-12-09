/**
 * Far rock relief and specular anti-aliasing (issue 431), what must stay true:
 *
 *  - With the preview off the roughness is the number it was. A player on production sees no change.
 *  - The filter only ever widens a highlight, more for a normal that turns faster, never past
 *    fully rough, and never for a value that is not finite. The bug it answers: glossy ground
 *    glittering as the camera moves.
 *  - A smooth surface stays as glossy as it was, so close-up Obsidian and ice are not dulled.
 *  - The far relief is absent near the camera, where the close relief already is, and gone
 *    before the far plane; it never jumps. A jump would be a ring drawn on the mountains.
 */
import { describe, expect, it } from 'vitest'
import {
  MACRO_FADE, MACRO_FROM, MACRO_FULL, MACRO_TO, SPECULAR_AA_CAP,
  macroDistanceShare, macroHeight, resolvedShare, widenedRoughness,
} from '../../src/world/terrain/macroRelief'
import { terrainMacroNormalsAA } from '../../shared/previewParams'

const roughnesses = [0.045, 0.08, 0.1, 0.25, 0.42, 0.52, 0.8, 0.9, 0.97, 1]
const variances = [0, 1e-6, 1e-4, 0.001, 0.01, 0.05, 0.2, 0.6, 2, 50]

describe('the highlight\'s width', () => {
  it('ships on by default and is untouched when turned off', () => {
    expect(terrainMacroNormalsAA.def.default).toBe(1)
    expect(terrainMacroNormalsAA.def.betaDefault).toBeUndefined()
    for (const r of roughnesses) for (const v of variances) expect(widenedRoughness(r, v, 0, false)).toBe(r)
  })

  it('only widens, and more for a normal that turns faster', () => {
    for (const r of roughnesses) {
      let last = r
      for (const v of variances) {
        const now = widenedRoughness(r, v)
        expect(now, `roughness ${r}, variance ${v}`).toBeGreaterThanOrEqual(last - 1e-12)
        last = now
      }
    }
  })

  it('stays between the roughness it was given and fully rough, and finite', () => {
    for (const r of roughnesses) for (const v of [...variances, Number.NaN, Infinity, -Infinity, -4]) for (const spark of [0, 0.3, 1, Number.NaN]) {
      const now = widenedRoughness(r, v, Number.isNaN(spark) ? 0 : spark)
      expect(Number.isFinite(now)).toBe(true)
      expect(now).toBeGreaterThanOrEqual(r - 1e-12)
      expect(now).toBeLessThanOrEqual(1)
    }
  })

  it('leaves a smooth surface as glossy as it was', () => {
    // A normal that turns a thousandth of a radian a pixel: polished rock seen close.
    for (const r of [0.08, 0.1, 0.42]) expect(widenedRoughness(r, 2e-6) - r).toBeLessThan(0.02)
    expect(widenedRoughness(0.9, 0.01) - 0.9).toBeLessThan(0.002)
  })

  it('takes the sparkle off glossy ground whose normal turns a tenth of a radian a pixel', () => {
    expect(widenedRoughness(0.08, 0.02)).toBeGreaterThan(0.2)
  })

  it('is capped, so the roughest it makes a mirror is known', () => {
    expect(widenedRoughness(0, 1e9)).toBeCloseTo(Math.sqrt(Math.sqrt(SPECULAR_AA_CAP)), 12)
  })

  it('leaves a deliberate glint sharp', () => {
    expect(widenedRoughness(0.1, 0.5, 1)).toBeCloseTo(0.1, 12)
    expect(widenedRoughness(0.1, 0.5, 0.5)).toBeLessThan(widenedRoughness(0.1, 0.5, 0))
  })
})

describe('the far relief', () => {
  it('is absent where the close relief is, whole on a far flank, and gone at its limit', () => {
    for (const d of [0, 40, MACRO_FROM]) expect(macroDistanceShare(d)).toBe(0)
    for (const d of [MACRO_FULL, 500, MACRO_FADE]) expect(macroDistanceShare(d)).toBe(1)
    for (const d of [MACRO_TO, 5000, Infinity, Number.NaN]) expect(macroDistanceShare(d)).toBe(0)
  })

  it('never jumps with distance', () => {
    let last = macroDistanceShare(0)
    for (let d = 0; d <= MACRO_TO + 50; d += 1) {
      const now = macroDistanceShare(d)
      expect(Math.abs(now - last), `at ${d} m`).toBeLessThan(0.01)
      expect(now).toBeGreaterThanOrEqual(0); expect(now).toBeLessThanOrEqual(1)
      last = now
    }
  })

  it('leaves before it is finer than a pixel', () => {
    expect(resolvedShare(0.5, 0.1)).toBe(1)
    expect(resolvedShare(10, 0.1)).toBe(0)
    let last = 1
    for (let footprint = 0; footprint < 12; footprint += 0.1) {
      const now = resolvedShare(footprint, 0.1)
      expect(now).toBeLessThanOrEqual(last + 1e-12)
      last = now
    }
  })

  it('is finite and bounded for any height and noise', () => {
    for (const y of [-500, 0, 13.7, 2000]) for (const big of [-1, 0, 1]) for (const mid of [-1, 0.3, 1]) {
      const h = macroHeight(y, big, mid)
      expect(Number.isFinite(h)).toBe(true)
      expect(Math.abs(h)).toBeLessThan(8)
    }
  })
})
