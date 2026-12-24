import { describe, expect, it } from 'vitest'
import { buildRiverSurface, buildStillSurface } from '../../src/world/water/surface'
import { RiverBed } from '../../src/world/water/riverBed'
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
