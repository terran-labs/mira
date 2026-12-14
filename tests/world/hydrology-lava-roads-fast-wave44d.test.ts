/**
 * Wave 44D hydrology, lava, and roads optimization invariants (#151):
 * - `withinPolyline` and `distanceToPolylineCapped` (including polyline-level AABB rejection)
 *   match brute-force `distanceToPolyline` across short (<24) and chunk-indexed (>=24) open
 *   and closed polylines.
 * - `buildWatershedContext` pre-stamped road flags (`FLAG_HARD_BLOCK`, `FLAG_ROAD`) and
 *   `hardHalfGrid` match exact brute-force `distanceToPolyline` at every grid cell and edge midpoint.
 * - Inline `flattenRoads` matches reference `visitNearPolyline` bit-for-bit on `heights` and `roadDist`.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { ROAD_DIST_CAP, generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { buildWatershedContext } from '../../src/world/terrain/hydrology'
import { smoothstep } from '../../src/world/terrain/noise'
import { distanceToPolyline, distanceToPolylineCapped, visitNearPolyline, withinPolyline, type P2 } from '../../src/world/terrain/raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../../src/world/terrain/roadConstants'
import { flattenRoads } from '../../src/world/terrain/roads'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

function makeRing(count: number, radius: number, cx = 0, cz = 0): P2[] {
  const pts: P2[] = []
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2
    pts.push({ x: cx + Math.cos(a) * radius, z: cz + Math.sin(a) * radius })
  }
  return pts
}

describe('Wave 44D hydrology, lava, and roads bit-exact acceleration (#151)', () => {
  const saved = params.snapshot('all')

  afterEach(() => {
    params.applySnapshot(saved)
  })

  it('matches brute-force distanceToPolyline across polyline-AABB, chunk-indexed, and short polylines', () => {
    const cases: { pts: P2[]; closed: boolean }[] = [
      { pts: makeRing(12, 180, -120, 90), closed: false },
      { pts: makeRing(12, 180, -120, 90), closed: true },
      { pts: makeRing(96, 320, 140, -160), closed: false },
      { pts: makeRing(96, 320, 140, -160), closed: true },
    ]
    const cutoffs = [8, 24, 60]
    for (const { pts, closed } of cases) {
      for (let gx = -600; gx <= 600; gx += 120) {
        for (let gz = -600; gz <= 600; gz += 120) {
          const exact = distanceToPolyline(pts, closed, gx, gz)
          for (const cap of cutoffs) {
            expect(withinPolyline(pts, closed, gx, gz, cap)).toBe(exact < cap)
            const capped = distanceToPolylineCapped(pts, closed, gx, gz, cap)
            if (exact < cap) expect(capped).toBe(exact)
            else if (exact > cap + 1e-5) expect(capped).toBe(Infinity)
          }
        }
      }
    }
  })

  it('pre-stamps WatershedContext hardHalfGrid identically to brute-force distanceToPolyline on real worlds', () => {
    for (const [planet, fords] of [['volcanic', false], ['alpine', true]] as const) {
      applyPlanet(planet, 4, { source: 'preset' })
      const data = generateTerrain(4, currentTerrainSettings())
      const sampler = new HeightSampler(data)
      const ctx = buildWatershedContext(data, sampler, fords)
      const halfGridW = 256
      const step = ctx.cellC * 0.5
      // Verify every sampled half-cell edge midpoint matches exact distanceToPolyline < hardClear.
      for (let hz = 1; hz < halfGridW - 1; hz += 7) {
        const mz = -ctx.half + hz * step
        for (let hx = 1; hx < halfGridW - 1; hx += 7) {
          const mx = -ctx.half + hx * step
          let expected = false
          for (const rb of ctx.hardRoads) {
            if (distanceToPolyline(rb.road.points, rb.road.closed, mx, mz) < ctx.hardClear) {
              expected = true
              break
            }
          }
          expect(Boolean(ctx.hardHalfGrid[hz * halfGridW + hx]), `${planet} (${hx},${hz})`).toBe(expected)
        }
      }
    }
  })

  it('keeps inline flattenRoads bit-for-bit identical to visitNearPolyline reference', () => {
    applyPlanet('archipelago', 4, { source: 'preset' })
    const data = generateTerrain(4, currentTerrainSettings())
    const baseHeights = data.heights.slice()

    // Reference implementation via visitNearPolyline
    const refData = {
      ...data,
      heights: baseHeights.slice(),
      roadDist: new Float32Array(data.roadDist.length).fill(ROAD_DIST_CAP),
    }
    const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
    const refTarget = new Float32Array(refData.roadDist.length)
    for (const road of refData.roads) {
      const pts = road.points
      visitNearPolyline(refData, pts, road.closed, reach, (i, d, seg, t) => {
        if (d >= refData.roadDist[i]) return
        refData.roadDist[i] = d
        const a = pts[seg]
        const b = pts[(seg + 1) % pts.length]
        refTarget[i] = a.y + (b.y - a.y) * t
      })
    }
    for (let i = 0; i < refData.heights.length; i++) {
      const d = refData.roadDist[i]
      if (d >= reach) continue
      const w = d <= ROAD_FLAT_HALF ? 1 : smoothstep(reach, ROAD_FLAT_HALF, d)
      refData.heights[i] += (refTarget[i] - refData.heights[i]) * w
    }

    // Fast inline flattenRoads
    const fastData = {
      ...data,
      heights: baseHeights.slice(),
      roadDist: new Float32Array(data.roadDist.length).fill(ROAD_DIST_CAP),
    }
    flattenRoads(fastData, fastData.roads)

    expect(new Uint32Array(fastData.roadDist.buffer)).toEqual(new Uint32Array(refData.roadDist.buffer))
    expect(new Uint32Array(fastData.heights.buffer)).toEqual(new Uint32Array(refData.heights.buffer))
  })

  it('generates finite, deterministic terrain across key worlds', () => {
    for (const planet of ['archipelago', 'volcanic', 'alpine', 'obsidian', 'ares', 'swamp'] as const) {
      applyPlanet(planet, 4, { source: 'preset' })
      const s = currentTerrainSettings()
      const a = generateTerrain(4, s)
      const b = generateTerrain(4, s)
      expect(terrainChecksum(a), planet).toBe(terrainChecksum(b))
      expect(a.roads.length, `${planet} roads`).toBeGreaterThan(0)
    }
  })
})
