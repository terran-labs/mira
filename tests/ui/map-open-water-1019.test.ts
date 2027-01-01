import { describe, expect, it } from 'vitest'
import { UNITS, mapPoint, mapScroll } from '../../src/ui/Minimap'
import { planWaterShapes, waterWidths } from '../../src/ui/mapOpenWater'
import { mapOpenWaterWidth } from '../../src/ui/minimapLayers'
import { leadPlanOf } from '../../src/world/terrain/seaLeads'
import { wrapDelta } from '../../shared/wrap'

// #1019. The bug these catch: a crack in the ice a player cannot see on the map in time to dodge,
// because it is drawn under a pixel wide, in two pieces across the world's seam, or off its place.
const world = 2048, shelf = 10
/** One lead: leadPlanOf makes each capsule its own shape, so join them into a single chain. */
const chain = (caps: number[]) => ({ ...leadPlanOf(caps, shelf, world, 0), shapes: Int32Array.from([0, caps.length / 5]) })

describe('open water on the minimap (#1019)', () => {
  it('draws the narrowest lead at a visible width on a phone map and never narrower than it is', () => {
    const floorPx = mapOpenWaterWidth.def.default as number
    for (const mapPx of [96, 160, 210]) {
      const metresPerPx = world / mapPx
      // An 18 m lead with its shelf, and a 120 m pool.
      for (const r of [19, 60]) {
        const w = waterWidths(r, floorPx * metresPerPx, .75 * metresPerPx)
        expect(w.water / metresPerPx).toBeGreaterThanOrEqual(floorPx - 1e-9)
        expect(w.water).toBeGreaterThanOrEqual(2 * r)
        // The bright edge shows on both sides of the water.
        expect((w.edge - w.water) / metresPerPx).toBeGreaterThan(1)
      }
    }
  })

  it('keeps a lead that crosses the seam of the world in one piece', () => {
    // A chain of three capsules running east across x = +1024, which wraps to -1024.
    const plan = chain([980, 100, 1020, 110, 19, 1020, 110, -1000, 120, 19, -1000, 120, -960, 115, 19])
    const shapes = planWaterShapes(plan, false)
    expect(shapes.length).toBe(1)
    const s = shapes[0]!
    expect(s.segments.length).toBe(3)
    for (const seg of s.segments) expect(Math.hypot(seg.bx - seg.ax, seg.bz - seg.az)).toBeLessThan(60)
    // Each capsule starts where the one before ended.
    expect(s.segments[1]!.ax).toBeCloseTo(s.segments[0]!.bx, 9)
    expect(s.segments[2]!.ax).toBeCloseTo(s.segments[1]!.bx, 9)
    expect(s.reach).toBeLessThan(200)
  })

  it('gives a pool with no length a disc to draw', () => {
    const plan = leadPlanOf([300, -400, 300, -400, 60], shelf, world, 0)
    const seg = planWaterShapes(plan, false)[0]!.segments[0]!
    expect(Math.hypot(seg.bx - seg.ax, seg.bz - seg.az)).toBeGreaterThan(0)
  })

  it('lands a point on a lead on the same map point as the ground picture under it', () => {
    const plan = chain([980, 100, 1020, 110, 19, 1020, 110, -1000, 120, 19])
    const shape = planWaterShapes(plan, false)[0]!, n = 160
    // The far end of the second capsule: world (-1000, 120), reached across the seam.
    const end = shape.segments[1]!
    for (const [cx, cz] of [[0, 0], [1001.3, 77.7], [-1023.9, 130.2], [640.5, -900.25]]) {
      const layerX = (wrapDelta(cx, shape.x, world) + end.bx) * UNITS / world
      const layerZ = (wrapDelta(cz, shape.z, world) + end.bz) * UNITS / world
      const [px, pz] = mapPoint(-1000, 120, world, n)
      const pictureX = (px + mapScroll(cx, world, n)) * UNITS / n - UNITS / 2
      const pictureZ = (pz + mapScroll(cz, world, n)) * UNITS / n - UNITS / 2
      // The picture repeats every UNITS, so compare within one repeat.
      const dx = layerX - pictureX, dz = layerZ - pictureZ
      expect(dx - UNITS * Math.round(dx / UNITS)).toBeCloseTo(0, 6)
      expect(dz - UNITS * Math.round(dz / UNITS)).toBeCloseTo(0, 6)
    }
  })
})
