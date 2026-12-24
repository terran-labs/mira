/**
 * Climbing traverses (#820 on #1009). What must stay true, each a fault a player would hit:
 *  - A traverse climbs from reachable ground onto a high alp a Buggy can then drive to: the pad's own flood
 *    reaches its landing on the carved ground (a ledge you cannot get onto, or a dead end), and the alp the
 *    face hides is reached (the owner's missing ground: nothing above the wall).
 *  - It never lowers ground a vehicle could already reach (a ramp out of a valley cut away from under it).
 *  - The same ground and seed give the same traverses (two players on different ground).
 */
import { describe, expect, it } from 'vitest'
import { BENCH_TRAVERSES, carveTraverses, type TraverseGrid } from '../../src/world/terrain/alpineGeo/traverses'

const RES = 129, CELL = 4, SIZE = (RES - 1) * CELL
const xOf = (i: number) => -SIZE / 2 + i * CELL

/** Pad on flat ground, a drivable ramp up to an alp 32 m higher, a 0.8 face to a high alp at 128 m; wraps by a cliff. */
function massif(): TraverseGrid {
  const y = (i: number) => {
    if (i < 20) return 0
    if (i < 60) return (i - 20) * CELL * 0.2
    if (i < 70) return 32
    if (i < 100) return 32 + (i - 70) * CELL * 0.8
    if (i < 116) return 32 + 30 * CELL * 0.8
    return 0
  }
  const heights = new Float32Array(RES * RES)
  for (let j = 0; j < RES; j++) for (let i = 0; i < RES; i++) heights[j * RES + i] = y(i % (RES - 1))
  return { resolution: RES, cell: CELL, size: SIZE, heights }
}

const pads = [{ x: xOf(10), z: 0 }]
const options = { seed: 7, pads, keep: [], bedPhase: (_x: number, _z: number, y: number) => (y / 20) % 1 }

/** The pad's flood within the Buggy's climb, as the traverse module and the shelf test hold it. */
function reached(g: TraverseGrid): Uint8Array {
  const n = g.resolution, m = n - 1, h = g.heights, c = g.cell, lim = BENCH_TRAVERSES.climb
  const at = (i: number, j: number) => h[((j % m) + m) % m * n + ((i % m) + m) % m]
  const seen = new Uint8Array(n * n), q: number[] = []
  const s = Math.round((pads[0].x + SIZE / 2) / c)
  seen[s] = 1; q.push(s)
  while (q.length) {
    const k = q.pop()!, i = k % n, j = (k - i) / n
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const ii = ((i + di) % m + m) % m, jj = ((j + dj) % m + m) % m, r = jj * n + ii
      if ((!di && !dj) || seen[r]) continue
      if (Math.abs(at(ii, jj) - at(i, j)) > lim * c * Math.hypot(di, dj)) continue
      if (Math.hypot(at(ii + 1, jj) - at(ii - 1, jj), at(ii, jj + 1) - at(ii, jj - 1)) / (2 * c) > lim) continue
      seen[r] = 1; q.push(r)
    }
  }
  return seen
}

describe('climbing traverses (#820)', () => {
  it('climbs from the alp to landings the pad can reach, without lowering reachable ground', () => {
    const g = massif()
    const before = g.heights.slice(), wasReached = reached(g)
    const { traverses } = carveTraverses(g, options)
    expect(traverses.length).toBeGreaterThan(0)
    const now = reached(g)
    for (const t of traverses) {
      expect(t.y - 32, 'climbed above the alp').toBeGreaterThanOrEqual(BENCH_TRAVERSES.minRise * 0.25)
      const k = Math.round((t.z + SIZE / 2) / CELL) * RES + Math.round((t.x + SIZE / 2) / CELL)
      expect(now[k], `landing at (${t.x.toFixed(0)}, ${t.z.toFixed(0)}) reached`).toBe(1)
    }
    const alp = Math.round((SIZE / 2 + xOf(108)) / CELL)
    expect(now[alp], 'the high alp is reached').toBe(1)
    for (let k = 0; k < before.length; k++) if (wasReached[k]) expect(g.heights[k]).toBeGreaterThanOrEqual(before[k] - 0.05)
  })

  it('cuts the same traverses from the same ground and seed', () => {
    const a = massif(), b = massif()
    carveTraverses(a, options); carveTraverses(b, options)
    expect(Array.from(a.heights)).toEqual(Array.from(b.heights))
  })
})
