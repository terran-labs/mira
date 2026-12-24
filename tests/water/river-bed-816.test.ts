import { describe, expect, it } from 'vitest'
import { buildRiverSurface, buildStillSurface } from '../../src/world/water/surface'
import { BANK_REACH, RiverBed, bankAt, bankGrass, gravelPixels } from '../../src/world/water/riverBed'
import { cascadeSpraySources } from '../../src/world/water/mist'

describe('river sediment', () => {
  const points = [{ x: -60, y: 24, z: 0 }, { x: 60, y: 12, z: 0 }]

  it('keeps the same bed as the eye crosses a cell or wraps around the world', () => {
    const bed = new RiverBed([{ width: 10, points }], 2048, 12)
    const sample = (eye: number, x: number) => {
      bed.update(eye, 0)
      const n = Math.sqrt(bed.rows.length - 1)
      const origin = bed.rows[0]
      const spacing = -origin.y / ((n - 1) / 2)
      return bed.rows[1 + ((n - 1) / 2) * n + Math.round((x - origin.x) / spacing)].clone()
    }
    const centre = sample(0, 0)
    expect(centre.x).toBe(5)
    expect(centre.y).toBe(18)
    expect(sample(12, 0)).toEqual(centre)
    expect(sample(2048, 2048)).toEqual(centre)
    bed.update(0, 300)
    expect(bed.rows[0].z).toBe(0)
  })
})

describe('the bank between the stones and the turf', () => {
  it('goes from bare stones to full grass a little at a time, narrower where it is steep', () => {
    const grass = (out: number, slope: number) => bankGrass(bankAt(out, out * slope))
    // Metres over which the grass comes in, on a bank of this slope.
    const width = (slope: number) => {
      const some = [...Array(400).keys()].map(i => i / 40).filter(d => grass(d, slope) > 0.05 && grass(d, slope) < 0.95)
      return some[some.length - 1] - some[0]
    }
    for (const slope of [0, 0.1, 0.4, 1]) {
      expect(grass(0, slope)).toBe(0)
      expect(grass(BANK_REACH, slope)).toBeGreaterThan(0.95)
      for (let d = 0; d < BANK_REACH; d += 0.1) {
        const step = grass(d + 0.1, slope) - grass(d, slope)
        expect(step).toBeGreaterThanOrEqual(0)
        expect(step).toBeLessThan(0.25)
      }
    }
    expect(width(0)).toBeGreaterThan(width(0.4))
    expect(width(0.4)).toBeGreaterThan(width(1))
  })

  it('knows the water beside every spot on the bank, of a river or a pool', () => {
    const bed = new RiverBed([{ width: 10, points: [{ x: -80, y: 20, z: 0 }, { x: 80, y: 20, z: 0 }] }], 2048, 12, 3,
      [{ x: 0, z: 34, radius: 6, surface: 23 }])
    bed.update(0, 0)
    const n = Math.sqrt(bed.rows.length - 1), origin = bed.rows[0], cell = -origin.x / ((n - 1) / 2)
    const corners = (x: number, z: number) => {
      const i = Math.floor((x - origin.x) / cell), j = Math.floor((z - origin.y) / cell)
      return [[0, 0], [1, 0], [0, 1], [1, 1]].map(([a, b]) => bed.rows[1 + (j + b) * n + i + a])
    }
    for (let x = -20; x <= 20; x += 1.7) for (const row of corners(x, -5 - BANK_REACH + 0.1)) expect(row.y).toBe(20)
    for (const row of corners(0.5, 34 + 6 + BANK_REACH - 0.1)) { expect(row.y).toBe(23); expect(row.w).toBeLessThan(0) }
  })
})

describe('the gravel phones read', () => {
  it('is stones on sand and meets itself at every edge', () => {
    const n = 512, px = gravelPixels(n)
    const at = (x: number, y: number) => px[((y % n) * n + x % n) * 4 + 3]
    let stone = 0, seam = 0, inside = 0
    for (let i = 0; i < n * n; i++) if (px[i * 4 + 3] > 0) stone++
    for (let i = 0; i < n; i++) {
      seam += Math.abs(at(n - 1, i) - at(n, i)) + Math.abs(at(i, n - 1) - at(i, n))
      inside += Math.abs(at(200, i) - at(201, i)) + Math.abs(at(i, 200) - at(i, 201))
    }
    expect(stone / (n * n)).toBeGreaterThan(0.2)
    expect(stone / (n * n)).toBeLessThan(0.95)
    expect(seam).toBeLessThan(inside * 1.6)
  })
})

describe('spring and cascade edges', () => {
  it('fades a sheltered pool to its rim even over a lower bed', () => {
    const g = buildStillSurface({ heightAt: () => 0 }, 18, 3, -15, 10, 2, undefined, true)
    const p = g.getAttribute('position'), edge = g.getAttribute('edge')
    for (let i = 0; i < p.count; i++) {
      expect(edge.getX(i) + Math.hypot(p.getX(i) - 18, p.getZ(i) + 15)).toBeCloseTo(10, 4)
    }
    g.dispose()
  })

  it('aerates the foot of a chute even without a detached sheet', () => {
    const y = (x: number) => Math.max(0, Math.min(24, 36 - x))
    const points = Array.from({ length: 51 }, (_, x) => ({ x, y: y(x), z: 0 }))
    const g = buildRiverSurface({ heightAt: x => y(x) - 1 }, points, 8, () => 6, 1,
      { bankTucked: true, waterBanks: { cell: 4, carvedHead: false }, alongSurface: true })
    const churn = g.getAttribute('churn'), stride = churn.count / points.length
    expect(churn.getX(stride * 36)).toBeGreaterThan(churn.getX(stride * 12))
    const spray = cascadeSpraySources([{ points, width: 8 }], Infinity)
    expect(spray.some(site => site.impact && site.y < 6)).toBe(true)
    expect(spray[0].impact).toBeFalsy()
    g.dispose()
  })
})
