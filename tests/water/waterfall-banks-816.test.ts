import { Group, type InstancedBufferGeometry } from 'three/webgpu'
import { WaterfallMist, cascadeSpraySources } from '../../src/world/water/mist'
import { describe, expect, it } from 'vitest'
import { buildRiverSurface } from '../../src/world/water/surface'
import { buildFallSheet, computeContainedHalfWidths, RIVER_DRAPE_DEPTH } from '../../src/world/water/falls'

describe('waterfall banks', () => {
  it('buries both margins across a notch between rows and keeps the flow off high rock', () => {
    // The grid valley at x = 4 lies between the rows at 3.5 and 4.5.
    const ground = { heightAt(x: number, z: number) {
      return 15 - x + (z > 1 ? 7 : 0) - 4 * Math.max(0, 1 - Math.abs(x - 4) / 4)
    } }
    const points = [{ x: 3.5, y: 13, z: 0 }, { x: 4.5, y: 12, z: 0 }]
    for (const bankTucked of [false, true]) {
      const g = buildRiverSurface(ground, points, 8, () => 4, 1, {
        bankTucked, waterBanks: { cell: 4, carvedHead: false }, alongSurface: true,
      })
      const p = g.getAttribute('position'), edge = g.getAttribute('edge'), uv = g.getAttribute('uv')
      const stride = p.count / 2
      expect(uv.getY(stride)).toBeCloseTo(Math.SQRT2)
      for (const i of [0, stride - 1]) {
        for (const t of [0, 0.25, 0.5, 0.75, 1]) {
          const y = p.getY(i) * (1 - t) + p.getY(i + stride) * t
          expect(y).toBeLessThan(ground.heightAt(3.5 + t, p.getZ(i)))
        }
        expect(edge.getX(i)).toBe(0)
        expect(edge.getX(i + stride)).toBe(0)
      }
      for (let i = 0; i < p.count; i++) {
        const bed = ground.heightAt(p.getX(i), p.getZ(i))
        expect(p.getY(i)).toBeLessThanOrEqual(bed + RIVER_DRAPE_DEPTH + 1e-5)
        if (bed > points[Math.floor(i / stride)].y + RIVER_DRAPE_DEPTH) {
          expect(p.getY(i)).toBeLessThan(bed)
          expect(edge.getX(i)).toBe(0)
        }
      }
      expect(edge.getX(Math.floor(stride / 2))).toBeGreaterThan(0)
      g.dispose()
    }
  })

  it('tapers into and out of a sudden notch without a sideways wall', () => {
    const points = Array.from({ length: 25 }, (_, x) => ({ x, y: 32 - x, z: 0 }))
    const ground = { heightAt(x: number, z: number) {
      return 32 - x - (x === 12 && z < -1 ? 8 : 1)
    } }
    const widths = computeContainedHalfWidths(ground, points, 5, undefined, true)
    expect(widths[12].left).toBeLessThanOrEqual(1)
    expect(widths[12].right).toBe(5)
    for (let i = 1; i < widths.length; i++) {
      const run = points[i].x - points[i - 1].x
      expect(Math.abs(widths[i].left - widths[i - 1].left)).toBeLessThan(run)
    }
  })

  it('carries separate fade coordinates at both sides, launch and impact', () => {
    const g = buildFallSheet({ heightAt: () => -10 }, { x: 0, y: 10, z: 0 }, { x: 6, y: 0, z: 0 }, 4, 9.81, 8)!
    const flight = g.getAttribute('flight'), uv = g.getAttribute('uv')
    for (let i = 0; i < flight.count; i += 2) {
      expect(uv.getX(i)).toBe(0)
      expect(uv.getX(i + 1)).toBe(1)
      expect(flight.getX(i)).toBeCloseTo(i / (flight.count - 2))
      expect(flight.getX(i + 1)).toBe(flight.getX(i))
    }
    g.dispose()
  })
})

describe('waterfall spray', () => {
  it('starts spray below the ice and follows successive ledges', () => {
    const points = Array.from({ length: 21 }, (_, i) => ({ x: i, y: 40 - 2 * i, z: 0 }))
    const sites = cascadeSpraySources([{ points, width: 6 }], 24)
    expect(sites.length).toBeGreaterThan(1)
    for (const f of sites) {
      expect(f.y + f.height).toBeLessThan(24)
      expect(f.y).toBe(40 - 2 * f.x)
      expect(f.dirX).toBeCloseTo(1)
    }
  })

  it('keeps a single bounded draw and releases the old batch on quality changes', () => {
    const group = new Group(), mist = new WaterfallMist(group)
    const falls = Array.from({ length: 20 }, (_, x) => ({ x, y: 0, z: 0, height: 10, run: 3 }))
    let disposed = 0
    for (const [level, cap] of [[1, 80], [2, 144], [3, 1600], [4, 3200], [5, 4800]]) {
      mist.set(falls, 1024, level, 10)
      expect(group.children).toHaveLength(1)
      const mesh = mist.coveredMesh!
      const g = mesh.geometry as InstancedBufferGeometry
      expect(g.instanceCount).toBeGreaterThan(0)
      expect(g.instanceCount).toBeLessThanOrEqual(cap)
      g.addEventListener('dispose', () => disposed++)
      mesh.material.addEventListener('dispose', () => disposed++)
      const motion = g.getAttribute('mistMotion')
      const rates = Array.from({ length: motion.count }, (_, i) => motion.getZ(i))
      // Below High nothing but plain puffs is drawn; the attribute stays, so the shader does too (#943).
      if (level <= 2) {
        expect(rates.every(rate => rate === 0)).toBe(true)
      } else {
        expect(Math.max(...rates)).toBeCloseTo(1 / Math.sqrt(2))
        expect(Math.min(...rates)).toBeLessThan(0)
        expect(rates).toContain(0)
      }
    }
    expect(disposed).toBe(4) // the batch of every level but the last
    mist.clear()
    expect(group.children).toHaveLength(0)
    mist.dispose()
    expect(disposed).toBe(10) // the last batch, and the one material heard by its five listeners
  })
})
