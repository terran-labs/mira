import { describe, expect, it } from 'vitest'
import { buildRiverSurface, buildStillSurface } from '../../src/world/water/surface'
import { RiverBed, gravelPixels } from '../../src/world/water/riverBed'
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

  it("ends a spring's pool where its stream begins, not in a round edge across it", () => {
    const g = buildStillSurface({ heightAt: () => 0 }, 0, 3, 0, 9, 2, undefined, true, -Infinity, x => x > 6)
    const p = g.getAttribute('position'), weights = g.getAttribute('confluence')
    let ended = 0
    for (let i = 0; i < p.count; i++) {
      const out = p.getX(i) > 6 && Math.hypot(p.getX(i), p.getZ(i)) > 8.9
      if (out) ended++
      expect(weights.getY(i)).toBe(out ? 0 : 1)
    }
    expect(ended).toBeGreaterThan(2)
    g.dispose()
  })

  it('thins a stream out where no bank holds it, and leaves it whole against its bank', () => {
    // A stream along a ledge: a bank on its left, a 6 m drop on its right.
    const points = Array.from({ length: 21 }, (_, x) => ({ x: x * 2, y: 10 - x * 0.02, z: 0 }))
    const g = buildRiverSurface({ heightAt: (_, z) => z > 4.2 ? 4 : z < -4.2 ? 12 : 9 }, points, 10.5, () => 1, 1.5,
      { bankTucked: true, waterBanks: { cell: 4, carvedHead: false }, halfWidths: points.map(() => ({ left: 4, right: 4 })) })
    const weights = g.getAttribute('confluence'), across = g.getAttribute('uv'), held: number[] = [], open: number[] = [], core: number[] = []
    for (let i = 0; i < weights.count; i++) (across.getX(i) < -3.9 ? held : across.getX(i) > 3.9 ? open : core).push(weights.getY(i))
    expect(Math.min(...held, ...core)).toBe(1)
    expect(Math.max(...open)).toBe(0)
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
