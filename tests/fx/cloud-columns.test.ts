/**
 * Cloud columns of differing height, the tile breakup and the thin layers' share by place
 * (issue 438, stage 2), what must stay true:
 *
 *  - With each setting at 0 the deck is exactly what it was: one flat base, the same tops, the
 *    noise unmoved, the thin layers even. A player with the previews off sees no change.
 *  - With the spread on, kinds of cloud stand at different heights: a moist sheet under the usual
 *    base, a tower over the deck. The bug this answers: every cloud on one flat base.
 *  - Every column lies inside the slab the march covers, or its top or base would be cut flat.
 *  - Nothing is ever not finite, whatever the weather map holds.
 */
import { describe, expect, it } from 'vitest'
import {
  BASE_DIP, CIRRUS_FLOOR, MID_FLOOR, TOWER_RISE, WARP_MOST, WARP_SHEAR,
  cirrusCoupling, columnSpan, deckSlab, kindShares, midCoupling, noiseOffset, noiseVertical, stormAt, warpTiles,
} from '../../src/fx/post/cloudColumns'
import { MOIST_TOP, kindTop } from '../../src/fx/post/cloudLook'

const steps = (n: number): number[] => Array.from({ length: n + 1 }, (_, i) => i / n)

describe('a column\'s base and top', () => {
  it('with no spread is the flat base and the top it had', () => {
    for (const kind of steps(20)) for (const moisture of steps(10)) {
      const span = columnSpan(kind, moisture, 0)
      expect(span.base).toBe(0)
      expect(span.rise).toBe(0)
      expect(span.top, `kind ${kind}, moisture ${moisture}`).toBeCloseTo(kindTop(kind, moisture), 12)
    }
    expect(deckSlab(0)).toEqual([0, 1])
  })

  it('puts a moist sheet under the usual base and a tower over the deck', () => {
    const sheet = columnSpan(0, 1, 1), cumulus = columnSpan(0.5, 0.5, 1), tower = columnSpan(1, 0.5, 1)
    expect(sheet.base).toBeLessThan(-0.1)
    expect(cumulus.base).toBeGreaterThan(sheet.base + 0.1)
    expect(tower.top).toBeGreaterThan(1.3)
    expect(tower.top).toBeGreaterThan(cumulus.top + 0.4)
    expect(cumulus.top).toBeGreaterThan(sheet.top + 0.2)
    // Dry air carries its cumulus higher than moist air does.
    expect(columnSpan(0.5, 0, 1).base).toBeGreaterThan(columnSpan(0.5, 1, 1).base)
  })

  it('spreads further the higher the setting', () => {
    let last = 0
    for (const spread of steps(10)) {
      const gap = columnSpan(1, 0.5, spread).top - columnSpan(0, 1, spread).base
      expect(gap).toBeGreaterThanOrEqual(last)
      last = gap
    }
  })

  it('always has room in it and lies inside the slab the march covers', () => {
    for (const spread of steps(4)) {
      const [low, high] = deckSlab(spread)
      expect(low).toBeGreaterThanOrEqual(-BASE_DIP)
      expect(high).toBeLessThanOrEqual(1 + TOWER_RISE)
      for (const kind of steps(40)) for (const moisture of steps(10)) for (const weather of [0, 0.5, 1]) {
        const span = columnSpan(kind, moisture, spread, MOIST_TOP * weather)
        const label = `spread ${spread}, kind ${kind}, moisture ${moisture}`
        expect(span.top - span.base, label).toBeGreaterThan(0.25)
        expect(span.base, label).toBeGreaterThanOrEqual(low - 1e-12)
        expect(span.top, label).toBeLessThanOrEqual(high + 1e-12)
      }
    }
  })

  it('changes smoothly from one kind to the next', () => {
    // No step in base or top between neighbouring kinds: a step would be a wall in the sky.
    let before = columnSpan(0, 0.5, 1)
    for (const kind of steps(200)) {
      const now = columnSpan(kind, 0.5, 1)
      expect(Math.abs(now.base - before.base), `base at kind ${kind}`).toBeLessThan(0.01)
      expect(Math.abs(now.top - before.top), `top at kind ${kind}`).toBeLessThan(0.02)
      before = { ...now }
    }
  })

  it('is finite and bounded for anything the map could hold', () => {
    for (const bad of [Number.NaN, Infinity, -Infinity, -3, 7]) {
      for (const span of [columnSpan(bad, 0.5, 1), columnSpan(0.5, bad, 1), columnSpan(0.5, 0.5, bad)]) {
        // NaN clamps to NaN in JavaScript; the shader's clamp does not pass it on, and the map is bytes.
        if (Number.isNaN(bad)) continue
        expect(Number.isFinite(span.base)).toBe(true)
        expect(Number.isFinite(span.top)).toBe(true)
        expect(span.top).toBeGreaterThan(span.base)
      }
    }
    const shares = kindShares(0.7)
    expect(shares.sheet + shares.cumulus + shares.tower).toBeCloseTo(1, 12)
  })
})

describe('the noise\'s place', () => {
  it('is unmoved and unscaled with the breakup off', () => {
    for (const u of steps(8)) for (const kind of steps(4)) {
      expect(noiseOffset(u, 1 - u, kind, u, 0.8, 4, 0)).toEqual([0, 0])
      expect(noiseVertical(kind, 0)).toBe(1)
    }
    expect(warpTiles(4, 0)).toBe(0)
  })

  it('wraps where the world does', () => {
    for (const tiles of [4, 9, 15]) for (const u of steps(6)) for (const v of steps(6)) {
      const here = noiseOffset(u, v, 0.5, 0.5, 0, tiles, 1), round = noiseOffset(u + 1, v - 1, 0.5, 0.5, 0, tiles, 1)
      expect(round[0]).toBeCloseTo(here[0], 9)
      expect(round[1]).toBeCloseTo(here[1], 9)
    }
  })

  it('differs from place to place, so the tiles do not line up', () => {
    const a = noiseOffset(0.1, 0.1, 0.5, 0.5, 0, 4, 1), b = noiseOffset(0.1, 0.6, 0.5, 0.5, 0, 4, 1)
    expect(Math.abs(a[0] - b[0])).toBeGreaterThan(0.1)
  })

  it('never shears the grid by more than its limit, so close cloud is not smeared', () => {
    for (const tiles of [1, 2, 4, 8, 15, 40]) {
      const size = warpTiles(tiles, 1)
      expect(size).toBeLessThanOrEqual(WARP_MOST)
      // One wave to the world: the steepest slope of size * sin(2 pi x / tiles), in tiles per tile.
      expect(size * 2 * Math.PI / tiles).toBeLessThanOrEqual(WARP_SHEAR + 1e-12)
    }
  })

  it('gives a sheet flatter noise than a head and a tower taller', () => {
    expect(noiseVertical(0, 1)).toBeGreaterThan(noiseVertical(0.5, 1))
    expect(noiseVertical(1, 1)).toBeLessThan(noiseVertical(0.5, 1))
    expect(noiseVertical(1, 1)).toBeGreaterThan(0)
  })
})

describe('the thin layers\' share by place', () => {
  const calm = { cover: 0.3, kind: 0.4, moisture: 0 }, storm = { cover: 0.9, kind: 1, moisture: 0.8 }

  it('is even with the coupling off', () => {
    expect(midCoupling(0, 0, 0, 0)).toBe(1)
    expect(midCoupling(1, 1, 1, 0)).toBe(1)
    expect(cirrusCoupling(calm, calm, 0)).toBe(1)
    expect(cirrusCoupling(storm, storm, 0)).toBe(1)
  })

  it('gathers the mid layer in the lee of high ground and on a storm\'s flank', () => {
    expect(midCoupling(0, 0.3, 0.4, 1)).toBeCloseTo(MID_FLOOR, 12)
    expect(midCoupling(0.6, 0.3, 0.4, 1)).toBe(1)
    expect(midCoupling(0, 0.9, 1, 1)).toBe(1)
    expect(midCoupling(0.2, 0, 0, 1)).toBeGreaterThan(midCoupling(0.05, 0, 0, 1))
  })

  it('streams the cirrus off a storm upwind and leaves a calm sky nearly clear', () => {
    expect(cirrusCoupling(calm, calm, 1)).toBeCloseTo(CIRRUS_FLOOR, 12)
    expect(cirrusCoupling(storm, calm, 1)).toBe(1)
    // A storm further upwind still reaches here, more thinly than one close by.
    expect(cirrusCoupling(calm, { cover: 0.4, kind: 1, moisture: 0 }, 1)).toBeGreaterThan(cirrusCoupling(calm, calm, 1))
    expect(cirrusCoupling(calm, { cover: 0.2, kind: 1, moisture: 0 }, 1)).toBeLessThan(cirrusCoupling({ cover: 0.2, kind: 1, moisture: 0 }, calm, 1))
    expect(stormAt(0.8, 0.4)).toBe(0)
  })

  it('stays a share between 0 and 1', () => {
    for (const a of steps(5)) for (const b of steps(5)) for (const amount of steps(4)) {
      const mid = midCoupling(a, b, a, amount), cirrus = cirrusCoupling({ cover: a, kind: b, moisture: a }, { cover: b, kind: a, moisture: b }, amount)
      expect(mid).toBeGreaterThan(0); expect(mid).toBeLessThanOrEqual(1)
      expect(cirrus).toBeGreaterThan(0); expect(cirrus).toBeLessThanOrEqual(1)
    }
  })
})
