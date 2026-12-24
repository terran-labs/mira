/**
 * The fault this catches: a driver turning onto the monument road meets a wall (#1060).
 *
 * On four of twelve shipped Alpine seeds (the owner's 349433 among them) the monument's causeway
 * left the road network over a step of 29 to 77 degrees within its first 26 m: the approach's
 * grading kept the network road's own bank across its mouth. Two things must stay true on every
 * Alpine world:
 *
 *  - walked from its junction to the monument, on its centre line and on both wheel lines 6 m
 *    out, the approach has no 4 m step (one terrain cell) steeper than a wheeled vehicle takes;
 *  - grading the approach moves no cell of a network road's own flat.
 *
 * Twelve worlds, each built once and only as far as the monument pass, which lays and grades the
 * approach: building them whole took the file to 14 s (24 December 2026) against the ten second
 * rule. So this holds the junction as the monument pass leaves it. What the passes after it do to
 * that ground is not held here; tools/approach-junction-steps.ts reads the finished world and
 * names any later pass that moves the approach or a road's flat (its JUNCTION and LATER lines).
 * The limit is ROAD_STEP_MOST_DEG, held beside the grader.
 */
import { describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { ROAD_STEP_MOST_DEG } from '../../src/world/terrain/architectureLayout'
import { defaultPasses, generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

const SEEDS = [349433, 894493, 4, 7, 42, 1337, 2024, 31415, 65537, 123456, 271828, 777777]
/** One terrain cell: the run a step is read over, metres. */
const BASE = 4
/** Where the wheels of the widest builds run either side of the centre line, metres. */
const WHEEL_LINE = 6

describe('monument approach junction (#1060)', () => {
  for (const seed of SEEDS) {
    it(`alpine ${seed}: the monument road leaves the network without a wall`, () => {
      applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
      // The ground and the road distances either side of the monument pass.
      let before: Float32Array | null = null, after: Float32Array | null = null, net: Float32Array | null = null
      const all = defaultPasses()
      const passes = all.slice(0, all.findIndex(pass => pass.name === 'monument') + 1).map(pass => ({
        name: pass.name,
        run(data: TerrainData) {
          if (pass.name === 'monument') { before = data.heights.slice(); net = data.roadDist.slice() }
          pass.run(data)
          if (pass.name === 'monument') after = data.heights.slice()
        },
      }))
      const data = generateTerrain(seed, currentTerrainSettings(), { passes })
      const join = data.monumentJoin
      expect(join, 'an Alpine world lays a monument approach').toBeDefined()
      const road = data.roads[join!.road]
      const sampler = new HeightSampler(data)

      // The approach a metre at a time, with the way it runs.
      const line: { x: number; z: number; tx: number; tz: number; s: number }[] = []
      let s = 0
      for (let i = 1; i < road.points.length; i++) {
        const a = road.points[i - 1], b = road.points[i]
        const len = Math.hypot(b.x - a.x, b.z - a.z)
        if (len < 1e-6) continue
        const tx = (b.x - a.x) / len, tz = (b.z - a.z) / len
        for (let d = 0; d < len; d += 1) line.push({ x: a.x + tx * d, z: a.z + tz * d, tx, tz, s: s + d })
        s += len
      }
      let worst = 0, where = ''
      for (let i = 0; i + BASE < line.length; i++) {
        const p = line[i], q = line[i + BASE]
        for (const off of [0, WHEEL_LINE, -WHEEL_LINE]) {
          const rise = sampler.heightAt(q.x - q.tz * off, q.z + q.tx * off) - sampler.heightAt(p.x - p.tz * off, p.z + p.tx * off)
          const slope = Math.atan2(Math.abs(rise), Math.hypot(q.x - p.x, q.z - p.z)) * 180 / Math.PI
          if (slope > worst) {
            worst = slope
            where = `${Math.round(p.s)} m up the approach at x ${Math.round(p.x)} z ${Math.round(p.z)}${off ? `, ${WHEEL_LINE} m ${off > 0 ? 'right' : 'left'} of centre` : ''}`
          }
        }
      }
      expect(worst, `alpine seed ${seed}: steepest 4 m step on the monument road, ${where}`).toBeLessThanOrEqual(ROAD_STEP_MOST_DEG)

      // The network road's own flat is as the roads pass left it.
      let moved = 0
      const was = before as Float32Array | null, now = after as Float32Array | null, dist = net as Float32Array | null
      expect(was && now && dist, 'the monument pass ran').toBeTruthy()
      for (let k = 0; k < dist!.length; k++) {
        if (dist![k] <= ROAD_FLAT_HALF && Math.abs(now![k] - was![k]) > 1e-4) moved++
      }
      expect(moved, `alpine seed ${seed}: cells of a network road's flat the monument pass moved`).toBe(0)
    })
  }
})
