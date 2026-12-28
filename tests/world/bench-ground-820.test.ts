/**
 * Bench ground (#820, src/world/terrain/alpineGeo/benchGround.ts).
 *
 * What must stay true: a world with no shelves or ledges bakes nothing, so the ground shader keeps
 * its mask off and an old link draws exactly as before; and the mask sits on the carved bench,
 * with the riser on the uphill side, not shifted by a cell or mirrored; and a ledge knows its wall from
 * its open edge whichever way its path runs, so tufts never grow along the drop.
 */
import { describe, expect, it } from 'vitest'
import { BENCH_RANGE, bakeBenchGround, benchEdgeAt } from '../../src/world/terrain/alpineGeo/benchGround'
import type { GraniteShelf } from '../../src/world/terrain/alpineGeo/shelves'

const RES = 129, CELL = 4, SIZE = (RES - 1) * CELL, HALF = SIZE / 2
/** A slope rising toward +z (1 m per metre), with a level bench at z = 0 cut 6 m either side. */
function grid(withBench: boolean, turned = false) {
  const heights = new Float32Array(RES * RES)
  for (let j = 0; j < RES; j++) {
    for (let i = 0; i < RES; i++) {
      const z = j * CELL - HALF
      heights[j * RES + i] = withBench && Math.abs(z) <= 6 ? 50 : 50 + z
    }
  }
  const s = turned ? -1 : 1
  const path = new Float32Array([-40 * s, 0, 50, 6, 0, 0, 50, 6, 40 * s, 0, 50, 6])
  const ledge: GraniteShelf = { x: 0, z: 0, y: 50, length: 80, width: 12, approachWidth: 0, path, approachStart: 3 }
  return { size: SIZE, resolution: RES, cell: CELL, heights, goatLedges: withBench ? [ledge] : [], graniteShelves: [] }
}
const texel = (x: number, z: number) => Math.round(((z + HALF) / CELL)) * (RES - 1) + Math.round((x + HALF) / CELL)
const metres = (byte: number) => byte / 255 * 2 * BENCH_RANGE - BENCH_RANGE

describe('bench ground (#820)', () => {
  it('a world without shelves or ledges bakes no mask', () => {
    expect(bakeBenchGround(grid(false))).toBeNull()
  })
  it('keeps the strongest crest across both world seams and leaves the meadow beyond it alone', () => {
    const g = grid(true), n = RES - 1
    g.heights.fill(50)
    g.heights[(n - 1) * RES + n - 1] = 58
    g.heights[3] = 56
    const { data } = bakeBenchGround(g)!
    const crest = (i: number, j: number) => data[4 * (j * n + i) + 1]
    expect(crest(0, 0)).toBe(255) // Both slopes reach this corner.
    expect(crest(0, 1)).toBe(255) // Rock across the seam still reaches this cell.
    expect(crest(1, 1)).toBeGreaterThan(0)
    expect(crest(1, 1)).toBeLessThan(255) // Only the gentler slope is in reach.
    expect(crest(0, 2)).toBe(0)
    expect(crest(n - 1, 0)).toBe(0) // The rock itself is too steep for a meadow.
  })
  it('the mask sits on the bench, riser uphill and lip downhill', () => {
    const baked = bakeBenchGround(grid(true))!
    expect(baked.n).toBe(RES - 1)
    const on = texel(0, 0), uphill = texel(0, 12), downhill = texel(0, -12), far = texel(0, 60)
    // On the centreline: 6 m inside the tread's edge.
    expect(metres(baked.data[4 * on])).toBeCloseTo(-6, 0)
    // 12 m out: 6 m past the edge, on the riser side uphill and the lip side downhill.
    expect(metres(baked.data[4 * uphill])).toBeCloseTo(6, 0)
    expect(baked.data[4 * uphill + 2]).toBe(255)
    expect(metres(baked.data[4 * downhill])).toBeCloseTo(6, 0)
    expect(baked.data[4 * downhill + 2]).toBe(0)
    // Out of reach: the far end of the range.
    expect(baked.data[4 * far]).toBe(255)
  })
  it('a ledge runs from 0 at its open edge to 1 at its wall, whichever way its path runs; a shelf does not', () => {
    for (const turned of [false, true]) {
      const g = grid(true, turned), baked = bakeBenchGround(g)!
      const across = (z: number) => benchEdgeAt(baked, SIZE, 10, z).across
      expect(across(-4)).toBeLessThan(0.3)
      expect(across(0)).toBeCloseTo(0.5, 1)
      expect(across(4)).toBeGreaterThan(0.7)
      expect(across(60)).toBe(-1)
      const shelf = bakeBenchGround({ ...g, graniteShelves: g.goatLedges, goatLedges: [] })!
      expect(benchEdgeAt(shelf, SIZE, 10, 0).across).toBe(-1)
    }
  })
})
