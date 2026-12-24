import { describe, expect, it } from 'vitest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'
import { DROP_FALL, ROAD_CLEARANCE, findDrops, lavaSurfaceAt, liquidFlowAt, riverGrown, riverHalfAt, riverSpeed, riverStripAt } from '../../src/world/terrain/lava'
import { waterRiverLines } from '../../src/world/water/falls'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { FORD_DEPTH } from '../../src/world/terrain/roads'
import { solvedFloorAt, solvedPlanAt } from '../../src/world/terrain/caves/springSolve'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../../src/world/terrain/roadConstants'

const settings = defaultTerrainSettings()
const SEEDS = [1, 2, 3, 4, 5, 99, 777, 12345]

describe('lava and vents', () => {
  it('produce a lake, rivers, pools and vents, deterministically', () => {
    const counts: string[] = []
    for (const seed of SEEDS) {
      const d = sharedTerrain(seed, settings)
      const { lake, rivers, pools } = d.lava
      expect(lake).not.toBeNull()
      expect(lake!.surface).toBeGreaterThan(lake!.floor)
      expect(rivers.length).toBeGreaterThanOrEqual(2)
      expect(rivers.length).toBeLessThanOrEqual(9)
      for (const river of rivers) {
        if (river.seaMouth || river.tributary || (river.overflow && river.pool.surface === 0)) {
          // The sea or a host river confluence receives this flow directly (no inland terminal pool disc).
          expect(pools).not.toContain(river.pool)
        } else {
          expect(pools).toContain(river.pool)
        }
      }
      expect(d.vents.length).toBeGreaterThanOrEqual(10)
      expect(d.vents.length).toBeLessThanOrEqual(30)
      for (const v of d.vents) expect(['flame', 'embers', 'smoke']).toContain(v.kind)
      counts.push(`${seed}: ${rivers.length} rivers, ${d.vents.length} vents`)
    }
    process.stdout.write(`lava: ${counts.join('; ')}\n`)
    const a = generateTerrain(9, settings)
    const b = generateTerrain(9, settings)
    expect(a.lava).toEqual(b.lava)
    expect(a.vents).toEqual(b.vents)
  })

  it('rivers run downhill in carved channels to their pool, clear of roads', () => {
    for (const seed of SEEDS) {
      const d = sharedTerrain(seed, settings)
      const s = new HeightSampler(d)
      const v = d.layout.volcano
      for (const r of d.lava.rivers) {
        const pts = r.points
        // Every river rises on the volcano: below the rim road, or below a wrap of the spiral road.
        expect(Math.hypot(pts[0].x - v.x, pts[0].z - v.z)).toBeLessThan(v.radius * (1 + v.gentleStretch))
        for (let i = 1; i < pts.length; i++) expect(pts[i].y).toBeLessThanOrEqual(pts[i - 1].y)
        const cave = r.source ? d.caves?.find(c => c.poolX === r.source!.x && c.poolZ === r.source!.z) : undefined
        for (const [i, p] of pts.entries()) {
          // The lava sits in the ground: the channel bed is below the lava surface.
          // Under a spring's roof and over its lip the bed is the cave's own rock (#819).
          const spring = d.caverns?.find(c => c.solved && solvedPlanAt(c.solved, p.x, p.z) < 0)?.solved
          const bed = spring ? solvedFloorAt(spring, p.x, p.z, p.y) ?? Infinity : s.heightAt(p.x, p.z)
          // Where a spring's stream is still a trickle, narrower than the 4 m ground can be cut, the drape lays it on that ground.
          const over = r.headwater && riverGrown(r, p.x, p.z) < 1 ? 0.25 : 0
          expect(Math.min(bed, s.heightAt(p.x, p.z)), `seed ${seed}, point ${i}`).toBeLessThan(p.y + over)
          // Connected headwater basins (#569) and interior cave pools (#629) clear the drivable road
          // (cave pools clear ROAD_FLAT_HALF + 2 m inside the rock chamber; open sources clear the shoulder).
          const clearance = r.source && i < 2 && p.y === r.source.surface
            ? cave
              ? (i === 0 ? ROAD_FLAT_HALF + 1.5 + r.source.radius : ROAD_FLAT_HALF + ROAD_SHOULDER)
              : ROAD_FLAT_HALF + ROAD_SHOULDER + (i === 0 ? r.source.radius : r.width * 0.5)
            : ROAD_CLEARANCE
          for (const road of d.roads) {
            expect(distanceToPolyline(road.points, road.closed, p.x, p.z), `seed ${seed}, point ${i}, ${road.kind}`).toBeGreaterThan(clearance - 0.01)
          }
        }
        const end = pts[pts.length - 1]
        expect(Math.hypot(end.x - r.pool.x, end.z - r.pool.z)).toBeLessThan(r.pool.radius)
        expect(r.pool.surface).toBeLessThanOrEqual(end.y)
        // The pool basin holds its lava.
        expect(s.heightAt(r.pool.x, r.pool.z)).toBeLessThan(r.pool.surface)
      }
    }
  })

  it('marks steep runs of a river as drops', () => {
    // A bed that falls gently, then 6 m in 12 m, then gently again.
    const ys = [50, 49.5, 49, 48.5, 45, 42.5, 42, 41.5, 41]
    const pts = ys.map((y, i) => ({ x: i * 6, y, z: 0 }))
    const drops = findDrops(pts)
    expect(drops.length).toBe(1)
    expect(pts[drops[0].start].y - pts[drops[0].end].y).toBeCloseTo(drops[0].height, 6)
    expect(drops[0].height).toBeGreaterThan(DROP_FALL)
    expect(drops[0].start).toBeLessThanOrEqual(3)
    expect(drops[0].end).toBeGreaterThanOrEqual(5)
    // The steepest 12 m is the 6 m fall in the middle, inside the drop.
    expect(drops[0].steepest.height).toBeCloseTo(6, 6)
    expect(drops[0].steepest.start).toBeGreaterThanOrEqual(drops[0].start)
    expect(drops[0].steepest.end).toBeLessThanOrEqual(drops[0].end)
    expect(findDrops(pts.map((p, i) => ({ ...p, y: 50 - i * 0.5 })))).toEqual([])
    // Every generated river carries the field, with indices inside its points.
    for (const seed of SEEDS) {
      for (const r of sharedTerrain(seed, settings).lava.rivers) {
        for (const d of r.drops) {
          expect(d.start).toBeGreaterThanOrEqual(0)
          expect(d.end).toBeLessThan(r.points.length)
          expect(d.end).toBeGreaterThan(d.start)
          expect(d.height).toBeGreaterThan(DROP_FALL)
        }
      }
    }
  })

  it('fords: on by default for water rivers, optional, shallow and some reach the sea', () => {
    expect(settings.fords).toBe(1)
    const water = { ...settings, kind: 2 }
    for (const seed of SEEDS) for (const r of sharedTerrain(seed, { ...water, fords: 0 }).roads) expect(r.fords).toEqual([])
    let fords = 0
    let toSea = 0
    for (const seed of SEEDS) {
      const d = sharedTerrain(seed, water)
      const s = new HeightSampler(d)
      for (const road of d.roads) {
        // Level plain roads and gentle stretches of hill roads may be forded, never the climb or the rim.
        if (road.kind === 'volcano' || road.kind === 'rim') expect(road.fords).toEqual([])
        for (const f of road.fords) {
          fords++
          expect(f.depth).toBeGreaterThan(0.05)
          expect(f.depth).toBeLessThan(FORD_DEPTH + 0.25)
          expect(f.end).toBeGreaterThanOrEqual(f.start)
          // The road data still describes ground a vehicle can drive: under water, not gone.
          const p = road.points[f.start]
          expect(lavaSurfaceAt(d.lava, p.x, p.z, -1e9) - s.heightAt(p.x, p.z)).toBeLessThan(FORD_DEPTH + 0.25)
        }
      }
      for (const r of d.lava.rivers) {
        const e = r.points[r.points.length - 1]
        if (s.heightAt(e.x, e.z) < 4) toSea++
        for (let i = 1; i < r.points.length; i++) expect(r.points[i].y).toBeLessThanOrEqual(r.points[i - 1].y)
      }
      // Lava never fords.
      for (const road of sharedTerrain(seed, { ...settings, kind: 0, fords: 1 }).roads) expect(road.fords).toEqual([])
    }
    process.stdout.write(`fords: ${fords} fords and ${toSea} rivers to the sea over ${SEEDS.length} alpine seeds\n`)
    expect(fords).toBeGreaterThan(3)
    expect(toSea).toBeGreaterThan(1)
  })

  it('liquid height: lake in the caldera, rivers and pools, fallback elsewhere', () => {
    const d = sharedTerrain(3, settings)
    const lake = d.lava.lake!
    expect(lavaSurfaceAt(d.lava, lake.x, lake.z, 0)).toBe(lake.surface)
    const pool = d.lava.pools[0] ?? d.lava.rivers.find(r => r.source)?.source
    expect(pool).toBeDefined()
    expect(lavaSurfaceAt(d.lava, pool!.x, pool!.z, 0)).toBe(pool!.surface)
    const mid = d.lava.rivers[0].points[10]
    expect(lavaSurfaceAt(d.lava, mid.x, mid.z, 0)).toBeCloseTo(mid.y, 3)
    // Open sea, far from the volcano: only the sea level applies.
    expect(lavaSurfaceAt(d.lava, 950, 950, 0)).toBe(0)
  })

  it('chunked river strip, unseated surface, and flow queries match naive linear scans bit-for-bit', () => {
    const d = sharedTerrain(3, settings)
    const s = new HeightSampler(d)
    const lines = waterRiverLines(d, s, 0)!
    expect(lines.length).toBeGreaterThan(0)

    const refStretchDir = (pts: readonly { x: number; y: number; z: number }[], i: number, step: 1 | -1) => {
      for (let k = i; k >= 0 && k + 1 < pts.length; k += step) {
        const dx = pts[k + 1].x - pts[k].x, dz = pts[k + 1].z - pts[k].z
        const l2 = dx * dx + dz * dz
        if (l2 > 1e-18) { const inv = 1 / Math.sqrt(l2); return [dx * inv, dz * inv] as const }
      }
      return null
    }
    const refStripAt = (pts: readonly { x: number; y: number; z: number }[], half: number, x: number, z: number) => {
      let best = half, y = -Infinity
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], c = pts[i + 1]
        const minX = a.x < c.x ? a.x : c.x, maxX = a.x > c.x ? a.x : c.x
        if (x < minX - best || x > maxX + best) continue
        const minZ = a.z < c.z ? a.z : c.z, maxZ = a.z > c.z ? a.z : c.z
        if (z < minZ - best || z > maxZ + best) continue
        const dx = c.x - a.x, dz = c.z - a.z, len2 = dx * dx + dz * dz
        if (len2 < 1e-18) continue
        const invLen = 1 / Math.sqrt(len2)
        const ux = dx * invLen, uz = dz * invLen
        const across = Math.abs((x - a.x) * -uz + (z - a.z) * ux)
        if (across >= best) continue
        let nax = ux, naz = uz
        if (i > 0) {
          const prev = refStretchDir(pts, i - 1, -1)
          if (prev) {
            const bx = prev[0] + ux, bz = prev[1] + uz, bl2 = bx * bx + bz * bz
            if (bl2 > 1e-12) { const inv = 1 / Math.sqrt(bl2); nax = bx * inv; naz = bz * inv }
          }
        }
        let ncx = ux, ncz = uz
        const next = refStretchDir(pts, i + 1, 1)
        if (next) {
          const bx = ux + next[0], bz = uz + next[1], bl2 = bx * bx + bz * bz
          if (bl2 > 1e-12) { const inv = 1 / Math.sqrt(bl2); ncx = bx * inv; ncz = bz * inv }
        }
        const s0 = (x - a.x) * nax + (z - a.z) * naz, s1 = (x - c.x) * ncx + (z - c.z) * ncz
        if (s0 < -0.01 || s1 > 0.01) continue
        const t = s0 - s1 > 1e-9 ? Math.min(1, Math.max(0, s0 / (s0 - s1))) : 0
        best = across
        y = a.y + (c.y - a.y) * t
      }
      return y
    }
    const refUnseatedAt = (x: number, z: number, fallback: number) => {
      let y = fallback
      const lake = d.lava.lake
      if (lake && (x - lake.x) ** 2 + (z - lake.z) ** 2 < lake.radius ** 2 && lake.surface > y) y = lake.surface
      for (const p of d.lava.pools) if ((x - p.x) ** 2 + (z - p.z) ** 2 < p.radius ** 2 && p.surface > y) y = p.surface
      for (const r of d.lava.rivers) {
        const source = r.source
        if (source && (x - source.x) ** 2 + (z - source.z) ** 2 < source.radius ** 2 && source.surface > y) y = source.surface
        const w = riverHalfAt(r, x, z), w2 = w * w
        for (let i = 0; i + 1 < r.points.length; i++) {
          const a = r.points[i], c = r.points[i + 1]
          const dx = c.x - a.x, dz = c.z - a.z, len2 = dx * dx + dz * dz
          let t = len2 > 0 ? ((x - a.x) * dx + (z - a.z) * dz) / len2 : 0
          t = t < 0 ? 0 : t > 1 ? 1 : t
          if ((a.x + dx * t - x) ** 2 + (a.z + dz * t - z) ** 2 < w2) {
            const sy = a.y + (c.y - a.y) * t
            if (sy > y) y = sy
          }
        }
      }
      return y
    }
    const refFlowAt = (x: number, z: number, maxSpeed: number) => {
      let fx = 0, fz = 0, best = -Infinity
      for (const r of d.lava.rivers) {
        const w = riverHalfAt(r, x, z), w2 = w * w
        for (let i = 0; i + 1 < r.points.length; i++) {
          const a = r.points[i], c = r.points[i + 1]
          const dx = c.x - a.x, dz = c.z - a.z, len2 = dx * dx + dz * dz
          if (len2 <= 0) continue
          let t = ((x - a.x) * dx + (z - a.z) * dz) / len2
          t = t < 0 ? 0 : t > 1 ? 1 : t
          if ((a.x + dx * t - x) ** 2 + (a.z + dz * t - z) ** 2 >= w2) continue
          const sy = a.y + (c.y - a.y) * t
          if (sy <= best) continue
          best = sy
          const len = Math.sqrt(len2)
          const speed = riverSpeed(Math.max(0, a.y - c.y) / len, maxSpeed)
          fx = (dx / len) * speed; fz = (dz / len) * speed
        }
      }
      if (best > -Infinity) {
        const lake = d.lava.lake
        if (lake && (x - lake.x) ** 2 + (z - lake.z) ** 2 < lake.radius ** 2 && lake.surface > best) { fx = 0; fz = 0 }
        for (const p of d.lava.pools) if ((x - p.x) ** 2 + (z - p.z) ** 2 < p.radius ** 2 && p.surface > best) { fx = 0; fz = 0 }
        for (const r of d.lava.rivers) {
          const s = r.source
          if (s && (x - s.x) ** 2 + (z - s.z) ** 2 < s.radius ** 2 && s.surface > best) { fx = 0; fz = 0 }
        }
      }
      return { x: fx, z: fz }
    }

    // Gather points right on river segments, joints, banks, plus random island points.
    const samples: [number, number][] = []
    for (let ri = 0; ri < lines.length; ri++) {
      const pts = lines[ri]
      const half = d.lava.rivers[ri].width * 0.5
      for (let i = 0; i < pts.length; i += 7) {
        const p = pts[i]
        samples.push([p.x, p.z], [p.x + half * 0.6, p.z - half * 0.4], [p.x - half * 1.1, p.z + half * 0.8])
      }
    }
    let seed = 918273645
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)
    for (let i = 0; i < 400; i++) samples.push([(rand() - 0.5) * 1400, (rand() - 0.5) * 1400])

    const flowOut = { x: 0, z: 0 }
    let riverHits = 0
    for (const [x, z] of samples) {
      for (let ri = 0; ri < lines.length; ri++) {
        const half = d.lava.rivers[ri].width * 0.5
        const got = riverStripAt(lines[ri], half, x, z)
        const ref = refStripAt(lines[ri], half, x, z)
        if (got > -Infinity) riverHits++
        expect(got).toBe(ref)
      }
      expect(lavaSurfaceAt(d.lava, x, z, -1e9)).toBe(refUnseatedAt(x, z, -1e9))
      const flow = liquidFlowAt(d.lava, x, z, 12, flowOut)
      const refFlow = refFlowAt(x, z, 12)
      expect(flow.x).toBe(refFlow.x)
      expect(flow.z).toBe(refFlow.z)
    }
    expect(riverHits).toBeGreaterThan(100)
  })
})
