import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { SPAWN_BLEND_RADIUS, SPAWN_FLAT_RADIUS, generateTerrain } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { type Road } from '../../src/world/terrain/roads'
import { roadEnds } from '../../src/world/terrain/roadEnds'
import { RoadField } from '../../src/world/terrain/material'
import { FORD_DEPTH } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, defaultTerrainSettings } from '../../src/world/terrain/settings'

const settings = defaultTerrainSettings()
const SEEDS = [1, 2, 3, 4, 5, 99, 777, 12345]
const GRADE_CAP = Math.tan((15 * Math.PI) / 180)
const CROSS_CAP = Math.tan((4 * Math.PI) / 180)

/** Points of `road` far enough from road ends and other roads to be plain road, not a junction. */
function interior(road: Road, roads: Road[]) {
  const pts = road.points
  const out: number[] = []
  for (let i = 0; i < pts.length - 2; i++) {
    const p = pts[i]
    if (!road.closed && (i < 8 || i > pts.length - 9)) continue
    if (roads.some((o) => o !== road && distanceToPolyline(o.points, o.closed, p.x, p.z) < 35)) continue
    out.push(i)
  }
  return out
}

describe('roads', () => {
  it('climb from spawn pad 0 to the summit road\'s end', () => {
    for (const seed of SEEDS) {
      const d = sharedTerrain(seed, settings)
      const main = d.roads.find((r) => r.kind === 'volcano')!
      const rim = d.roads.find((r) => r.kind === 'rim')
      expect(main, `seed ${seed}: a climb`).toBeTruthy()
      const pad = d.layout.spawns[0]
      const start = main.points[0]
      expect(Math.hypot(start.x - pad.x, start.z - pad.z)).toBeLessThan(SPAWN_FLAT_RADIUS)
      const end = main.points[main.points.length - 1]
      // The summit road may stop at a built place below the top and lay no spur (#1009). What
      // that place must be is road-ends-1009.test.ts; here, only that one was built.
      if (!rim) {
        expect(d.roadSummit && !d.roadSummit.refused, `seed ${seed}: no spur, so a built place`).toBeTruthy()
        continue
      }
      expect(distanceToPolyline(rim.points, rim.closed, end.x, end.z)).toBeLessThan(main.width / 2)
      // The road arrives at the height of the summit ring, with no step at the junction.
      const near = rim.points.reduce((a, p) => (Math.hypot(p.x - end.x, p.z - end.z) < Math.hypot(a.x - end.x, a.z - end.z) ? p : a))
      expect(Math.abs(near.y - end.y)).toBeLessThan(1.5)
    }
  })

  it('ring the volcano and join every outer road to the network', () => {
    for (const seed of SEEDS) {
      const d = sharedTerrain(seed, { ...settings, massifStyle: 0 })
      const ring = d.roads.find((r) => r.kind === 'plain' && r.closed)!
      expect(ring).toBeTruthy()
      expect(d.layout.spawns).toHaveLength(1)
      // The outer roads are planned from the ground and laid only where they arrive somewhere
      // (#1009), so a direction may have no road and none starts at its anchor. Whatever is laid
      // must be part of the network: one end at least joins another road. Where the far ends go
      // is road-ends-1009.test.ts.
      const ends = roadEnds(d, null)
      d.roads.forEach((road, index) => {
        if (road.kind !== 'plain' || road.closed) return
        expect(ends.some((end) => end.road === index && end.joins), `seed ${seed}: outer road ${index} joins the network`).toBe(true)
      })
    }
  })

  it('keep grades and cross slopes under the caps on the collider surface', () => {
    const s = { worstGrade: 0, worstCross: 0, samples: 0 }
    for (const seed of SEEDS) {
      const d = sharedTerrain(seed, settings)
      const h = new HeightSampler(d)
      for (const road of d.roads) {
        const pts = road.points
        for (const i of interior(road, d.roads)) {
          const a = pts[i]
          const b = pts[i + 2]
          const len = Math.hypot(b.x - a.x, b.z - a.z)
          const grade = Math.abs(h.heightAt(b.x, b.z) - h.heightAt(a.x, a.z)) / len
          // Perpendicular to the road, 3.5 m either side of the centreline.
          const nx = -(b.z - a.z) / len
          const nz = (b.x - a.x) / len
          const cross = Math.abs(h.heightAt(a.x + nx * 3.5, a.z + nz * 3.5) - h.heightAt(a.x - nx * 3.5, a.z - nz * 3.5)) / 7
          s.worstGrade = Math.max(s.worstGrade, grade)
          s.worstCross = Math.max(s.worstCross, cross)
          s.samples++
          // The road data must describe the surface the collider has.
          // Within three quarters of a metre: on the tightest part of the spiral the 4 m grid
          // cannot follow a curving, climbing centreline more closely than that.
          expect(Math.abs(h.heightAt(a.x, a.z) - a.y)).toBeLessThan(0.75)
        }
      }
    }
    const deg = (t: number) => ((Math.atan(t) * 180) / Math.PI).toFixed(1)
    process.stdout.write(`roads: ${s.samples} samples, worst grade ${deg(s.worstGrade)} deg, worst cross slope ${deg(s.worstCross)} deg\n`)
    expect(s.worstGrade).toBeLessThan(GRADE_CAP)
    expect(s.worstCross).toBeLessThan(CROSS_CAP)
  })

  // Two full terrain generations: the 5 s default timed out under load (16) on 17 Nov.
  it('are deterministic', () => {
    expect(generateTerrain(5, settings).roads).toEqual(generateTerrain(5, settings).roads)
  })

  afterEach(() => {
    applyPlanet('volcanic', 1)
    params.set('terrain.hillRoads', 1)
  })

  it('adds drivable highland and canyon roads across rugged biomes within grade, cross-slope, seam, and clearance invariants', () => {
    for (const seed of [1, 7, 17]) {
      applyPlanet('badlands', seed)
      const s = currentTerrainSettings()
      const a = sharedTerrain(seed, s)
      const hills = a.roads.filter((r) => r.kind === 'hill')
      expect(hills.length, `badlands seed ${seed} has hill roads`).toBeGreaterThan(0)
      if (seed === 17) {
        const b = generateTerrain(seed, s)
        expect(b.roads).toEqual(a.roads)
      }
    }

    const counts: string[] = []
    for (const biome of ['badlands', 'alpine', 'volcanic', 'obsidian', 'ice', 'desert'] as const) {
      applyPlanet(biome, 17)
      const s = currentTerrainSettings()
      const d = sharedTerrain(17, s)
      const h = new HeightSampler(d)
      const hills = d.roads.filter((r) => r.kind === 'hill')
      expect(hills.length, `${biome} hill count`).toBeGreaterThanOrEqual(1)
      counts.push(`${biome}:${hills.length}`)
      const half = d.size / 2
      for (const road of hills) {
        if (d.settings.kind === 0 || d.settings.dry > 0) {
          expect(road.fords, `${biome} lava/dry hill fords`).toEqual([])
        } else {
          for (const f of road.fords) {
            expect(f.depth, `${biome} hill ford depth`).toBeGreaterThan(0.05)
            expect(f.depth, `${biome} hill ford depth`).toBeLessThan(FORD_DEPTH + 0.25)
          }
        }
        for (const p of road.points) {
          expect(Math.abs(p.x), `${biome} seam X`).toBeLessThanOrEqual(half - 42)
          expect(Math.abs(p.z), `${biome} seam Z`).toBeLessThanOrEqual(half - 42)
          if (d.settings.dry === 0) expect(p.y, `${biome} dry clearance`).toBeGreaterThanOrEqual(2.0)
          for (const sp of d.layout.spawns) {
            expect(Math.hypot(p.x - sp.x, p.z - sp.z), `${biome} endpoint spawn clearance`).toBeGreaterThanOrEqual(SPAWN_BLEND_RADIUS + 8)
          }
        }
        const pts = road.points
        for (const i of interior(road, d.roads)) {
          const a = pts[i]
          for (const sp of d.layout.spawns) {
            expect(Math.hypot(a.x - sp.x, a.z - sp.z), `${biome} interior spawn clearance`).toBeGreaterThanOrEqual(SPAWN_BLEND_RADIUS + 18)
          }
          const b = pts[i + 2]
          const len = Math.hypot(b.x - a.x, b.z - a.z)
          const grade = Math.abs(h.heightAt(b.x, b.z) - h.heightAt(a.x, a.z)) / len
          const nx = -(b.z - a.z) / len
          const nz = (b.x - a.x) / len
          const cross = Math.abs(h.heightAt(a.x + nx * 3.5, a.z + nz * 3.5) - h.heightAt(a.x - nx * 3.5, a.z - nz * 3.5)) / 7
          expect(Math.abs(h.heightAt(a.x, a.z) - a.y), `${biome} collider height`).toBeLessThan(0.75)
          expect(grade, `${biome} grade`).toBeLessThan(GRADE_CAP)
          expect(cross, `${biome} cross`).toBeLessThan(CROSS_CAP)
        }
      }
    }
    process.stdout.write(`hill roads: ${counts.join(', ')}\n`)

    applyPlanet('badlands', 17)
    params.set('terrain.hillRoads', 0)
    const disabled = generateTerrain(17, currentTerrainSettings())
    expect(disabled.roads.filter((r) => r.kind === 'hill')).toEqual([])
  })

  it('keeps road vertical curvature smooth without sharp grade breaks and joins approaches flush to foot ring', () => {
    for (const biome of ['volcanic', 'badlands'] as const) {
      applyPlanet(biome, 17)
      const d = sharedTerrain(17, { ...currentTerrainSettings(), massifStyle: 0 })
      const foot = d.roads.find((r) => r.kind === 'plain' && r.closed)!
      for (const app of d.roads.filter((r) => r.kind === 'plain' && !r.closed)) {
        const end = app.points[app.points.length - 1]
        const near = foot.points.reduce((a, p) => (
          Math.hypot(p.x - end.x, p.z - end.z) < Math.hypot(a.x - end.x, a.z - end.z) ? p : a
        ))
        expect(Math.abs(end.y - near.y), `${biome} approach junction step`).toBeLessThan(1.0)
      }
      let worstJump = 0
      for (const road of d.roads) {
        const pts = road.points
        const idxs = interior(road, d.roads)
        for (let k = 0; k < idxs.length - 1; k++) {
          const i = idxs[k]
          if (idxs[k + 1] !== i + 1 || i + 4 >= pts.length) continue
          const d0 = Math.hypot(pts[i + 2].x - pts[i].x, pts[i + 2].z - pts[i].z)
          const d1 = Math.hypot(pts[i + 4].x - pts[i + 2].x, pts[i + 4].z - pts[i + 2].z)
          if (d0 < 1 || d1 < 1) continue
          const g0 = (pts[i + 2].y - pts[i].y) / d0
          const g1 = (pts[i + 4].y - pts[i + 2].y) / d1
          worstJump = Math.max(worstJump, Math.abs(g1 - g0))
        }
      }
      process.stdout.write(`${biome} max 8 m grade jump: ${worstJump.toFixed(4)}\n`)
      expect(worstJump, `${biome} curvature kink`).toBeLessThan(0.14)
    }
  })

  it('rasterizes continuous sub-metre distances on diagonal roads without diamond dropouts (#170)', () => {
    const field = new RoadField()
    try {
      const pts = Array.from({ length: 30 }, (_, i) => ({ x: -20 + i * 3, y: 14, z: -20 + i * 3 }))
      const diagRoad: Road = { kind: 'plain', closed: false, width: 11, points: pts, fords: [] }
      field.setRoads([diagRoad], 2048)
      field.update(20, 20)

      // Along the 45-degree centerline (including between 4 m vertices), distance stays near 0.
      for (let s = -4; s <= 44; s += 0.5) {
        const d = field.distAt(s, s)
        expect(d, `centerline at (${s},${s})`).toBeLessThan(0.35)
      }
      // Along parallel 1.3 m wheel track offsets on both sides, distance stays continuously near 1.3 m.
      const invSqrt2 = Math.SQRT1_2
      for (const side of [-1, 1]) {
        for (let s = -4; s <= 44; s += 0.5) {
          const x = s + side * 1.3 * invSqrt2
          const z = s - side * 1.3 * invSqrt2
          const d = field.distAt(x, z)
          expect(d, `track at s=${s} side=${side}`).toBeGreaterThan(0.95)
          expect(d, `track at s=${s} side=${side}`).toBeLessThan(1.65)
        }
      }

      // A road that ends at a turnout: drawn as road to near the disc's rim on every side, and
      // not past it (#1009: up close the disc was not drawn at all).
      const end = pts[pts.length - 1]
      field.setRoads([diagRoad], 2048, [{ x: end.x, y: end.y, z: end.z, radius: 16 }])
      field.update(end.x, end.z)
      for (let k = 0; k < 16; k++) {
        const c = Math.cos(k * Math.PI / 8), s = Math.sin(k * Math.PI / 8)
        expect(field.distAt(end.x + 14 * c, end.z + 14 * s), `turnout paint, bearing ${k}`).toBeLessThan(5.5)
        if (c + s > -0.5) expect(field.distAt(end.x + 17 * c, end.z + 17 * s), `past the turnout, bearing ${k}`).toBeGreaterThan(5.5)
      }

      // Real Archipelago road network also maintains continuous parallel tracks along diagonal stretches.
      applyPlanet('archipelago', 17)
      const arch = sharedTerrain(17, currentTerrainSettings())
      field.setRoads(arch.roads, arch.size)
      const sampleRoad = arch.roads.find((r) => r.kind === 'plain' && !r.closed) ?? arch.roads[0]
      const mid = sampleRoad.points[Math.floor(sampleRoad.points.length * 0.5)]
      field.update(mid.x, mid.z)
      for (let i = Math.max(2, Math.floor(sampleRoad.points.length * 0.45)); i < Math.min(sampleRoad.points.length - 2, Math.floor(sampleRoad.points.length * 0.55)); i++) {
        const a = sampleRoad.points[i]
        const b = sampleRoad.points[i + 1]
        const mx = (a.x + b.x) * 0.5
        const mz = (a.z + b.z) * 0.5
        expect(field.distAt(mx, mz)).toBeLessThan(0.35)
      }
    } finally {
      field.dispose()
    }
  })
})
