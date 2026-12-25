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

describe('the bed of a pool in a cave (#819)', () => {
  it('lies under the water and nowhere on the dry ground round it', () => {
    const wet = (x: number, z: number) => x > -10 && x < 10 && z > -14 && z < 6
    const bed = new RiverBed([], 2048, 12, 2, [{ y: 30, x: -20, z: -24, nx: 41, nz: 41, wet }])
    for (const [ex, ez] of [[0, 0], [2048 + 7, -9]] as const) {
      bed.update(ex, ez)
      const origin = bed.rows[0], n = Math.sqrt(bed.rows.length - 1)
      let under = 0
      for (let k = 1; k < bed.rows.length; k++) {
        const x = origin.x + (k - 1) % n * 4, z = origin.y + Math.floor((k - 1) / n) * 4
        const inside = wet(x - Math.round(x / 2048) * 2048, z)
        expect(bed.rows[k].x > 0, `${x}, ${z}`).toBe(inside)
        if (inside) { under++; expect(bed.rows[k].y).toBe(30) }
      }
      expect(under).toBe(25)
      expect(origin.z).toBe(1)
    }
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
