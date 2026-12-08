/**
 * Breaking up the sea's repeating pattern (issue 439, src/world/water/surface.ts), what must stay
 * true: the near sea is untouched and the setting at 0 is off; fading a wave never adds or loses
 * light (what leaves the slope is all in the roughness); no two waves are pushed alike, or they
 * would shift together and the lattice would survive; the far bands share no simple ratio; and
 * none of it reaches the water's height, which buoyancy reads.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SEA_COMPONENTS } from '../../src/world/water/seaWaves'
import {
  BAND_STRETCH, BREAK_DISTANCE, BREAK_HEIGHT, CHOP, CHOP_KEEP_LEAST, CHOP_WARP, OCEAN_BANDS, RIPPLE_LENGTH, SLICK_ROUGHNESS, SWELL_KEEP_LEAST, SWELL_WARP,
  breakupAt, chopKeepAt, swellKeepAt,
} from '../../src/world/water/surface'
import { waterAltitudeBreakup } from '../../src/world/water/params'

describe('ocean pattern breakup', () => {
  it('leaves the near sea alone, grows with height and distance, and is off at 0', () => {
    expect(waterAltitudeBreakup.def.default).toBe(1)
    // A driver at the shore: nothing changes.
    for (const height of [0, 1, 10, BREAK_HEIGHT[0]]) for (const distance of [0, 5, 40, BREAK_DISTANCE[0]]) {
      expect(breakupAt(height, distance)).toBe(0)
      expect(swellKeepAt(breakupAt(height, distance))).toBe(1)
      expect(chopKeepAt(breakupAt(height, distance))).toBe(1)
    }
    // The owner's view from 148 m: nearly all of it, where the shipped sea kept 71% of its swell.
    expect(breakupAt(148, 0)).toBeGreaterThan(0.95)
    expect(swellKeepAt(breakupAt(148, 0))).toBeLessThan(0.25)
    // Never less with more height or more distance.
    let last = -1
    for (let h = 0; h <= 1200; h += 7) { const b = breakupAt(h, 0); expect(b).toBeGreaterThanOrEqual(last); last = b }
    last = -1
    for (let d = 0; d <= 3000; d += 11) { const b = breakupAt(0, d); expect(b).toBeGreaterThanOrEqual(last); last = b }
    // Off is off, at any height; and nothing it is asked is non-finite.
    for (const h of [0, 148, 1000]) for (const d of [0, 400, 5000]) expect(breakupAt(h, d, 0)).toBe(0)
    for (const v of [NaN, Infinity, -Infinity, -5]) {
      for (const b of [breakupAt(v, 100), breakupAt(100, v), breakupAt(100, 100, v)]) { expect(Number.isFinite(b)).toBe(true); expect(b).toBeGreaterThanOrEqual(0); expect(b).toBeLessThanOrEqual(2) }
    }
  })

  it('never adds or loses light when a wave fades', () => {
    // A wave of peak slope s resolved by w and kept by k leaves a slope of s w k and hands
    // 0.5 s^2 (1 - (w k)^2) to the roughness: with the slope's own 0.5 (s w k)^2 that is 0.5 s^2, always.
    for (const breakup of [0, 0.3, 1, 1.25, 2]) for (const keepAt of [swellKeepAt, chopKeepAt]) {
      const k = keepAt(breakup)
      expect(k).toBeGreaterThan(0)
      expect(k).toBeLessThanOrEqual(1)
      for (const s of [0.02, 0.12, 0.4]) for (const w of [0, 0.37, 1]) {
        const kept = s * w * k
        expect(0.5 * kept * kept + 0.5 * s * s * (1 - (w * k) ** 2)).toBeCloseTo(0.5 * s * s, 12)
      }
    }
    // Something of each is always left: the sea never goes to glass.
    expect(swellKeepAt(2)).toBe(SWELL_KEEP_LEAST)
    expect(chopKeepAt(2)).toBe(CHOP_KEEP_LEAST)
    expect(SWELL_KEEP_LEAST).toBeGreaterThan(0)
    expect(CHOP_KEEP_LEAST).toBeGreaterThan(0)
  })

  it('pushes no two waves alike', () => {
    expect(SWELL_WARP.length).toBeGreaterThanOrEqual(SEA_COMPONENTS)
    const longChop = CHOP.filter(([length]) => length >= RIPPLE_LENGTH).length
    expect(CHOP_WARP.length).toBeGreaterThanOrEqual(longChop)
    for (const table of [SWELL_WARP, CHOP_WARP]) {
      for (const [a, b] of table) for (const v of [a, b]) { expect(Math.abs(v)).toBeGreaterThanOrEqual(1.6); expect(Math.abs(v)).toBeLessThanOrEqual(3.2) }
      // Two waves with nearly the same pair of weights would move as one. (Opposite pairs are fine:
      // they move the two waves apart by twice the push.)
      for (let i = 0; i < table.length; i++) for (let j = i + 1; j < table.length; j++) {
        const [a, b] = table[i], [c, d] = table[j]
        expect(Math.hypot(a - c, b - d), `${i} and ${j}`).toBeGreaterThan(0.5)
      }
    }
  })

  it('gives the far sea three bands that share no simple ratio', () => {
    expect(OCEAN_BANDS.length).toBe(3)
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
      const ratio = OCEAN_BANDS[j][0] / OCEAN_BANDS[i][0]
      for (let n = 1; n <= 12; n++) for (let m = 1; m <= 3; m++) expect(Math.abs(ratio - n / m), `${OCEAN_BANDS[j][0]} over ${OCEAN_BANDS[i][0]}`).toBeGreaterThan(0.05)
      // Nor the same turn from the wind.
      expect(Math.abs(OCEAN_BANDS[i][1] - OCEAN_BANDS[j][1])).toBeGreaterThan(0.3)
    }
    // Gentle: the three together are far below the swell's own slope, and wider bands are gentler.
    for (const [length, , slope] of OCEAN_BANDS) { expect(length).toBeGreaterThan(CHOP[0][0]); expect(slope).toBeGreaterThan(0); expect(slope).toBeLessThan(0.08) }
    expect(OCEAN_BANDS[0][2]).toBeGreaterThan(OCEAN_BANDS[1][2])
    expect(OCEAN_BANDS[1][2]).toBeGreaterThan(OCEAN_BANDS[2][2])
    expect(BAND_STRETCH).toBeGreaterThan(1)
    expect(SLICK_ROUGHNESS).toBeLessThan(0.05)
  })

  it('never reaches the height of the water: only its lighting and colour', () => {
    // Buoyancy and the drawn surface read the vertex height. Everything here is in the fragment
    // half of surface.ts, after the two places the height is set.
    const src = readFileSync(resolve(import.meta.dirname, '../../src/world/water/surface.ts'), 'utf8')
    const firstHeight = src.indexOf('material.positionNode ='), lastHeight = src.lastIndexOf('material.positionNode =')
    expect(firstHeight).toBeGreaterThan(0)
    expect(lastHeight).toBeGreaterThan(firstHeight)
    const vertexHalf = src.slice(firstHeight, lastHeight + 200)
    for (const name of ['farBreak', 'swellKeep', 'chopKeep', 'farNoise', 'pushLo', 'pushMid', 'OCEAN_BANDS', 'SWELL_WARP', 'CHOP_WARP', 'altBreakup']) {
      expect(vertexHalf.includes(name), `${name} in the vertex half`).toBe(false)
      expect(src.indexOf(`${name}`, lastHeight), `${name} is used after the height is set`).toBeGreaterThan(lastHeight)
    }
  })
})
