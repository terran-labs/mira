/**
 * No road runs along the floor of a slot to a dead end (#1009).
 *
 * The bug this catches: the monument's approach drawn as one straight line and graded whatever
 * stood in its way. Measured 24 December 2026 on these twelve shipped Alpine seeds, the monument
 * pass cut its own road 29 to 191 m deep on eight of them: walls either side, the monument at the
 * far end and no other way out. The owner, the same day: "roads that lead into dead-end box
 * canyons on several worlds".
 *
 * Held with roads that arrive (terrain.roadArrivals 1), which routes that road over the ground
 * and takes a monument site only where such a road reaches it (src/world/terrain/monumentRoad.ts):
 *  - the world still has its monument;
 *  - on that road's centre line the monument pass neither cut nor filled past the outer roads'
 *    earthwork limit (the ground just before the pass against the ground just after);
 *  - the junction is the one #1060 asks for: no cell of another road's flat is moved, and no 4 m
 *    of the new road is steeper than a Buggy stands on, read on its centre line and, through the
 *    junction, 6 m either side.
 *
 * A world where no candidate site has a road within the limits keeps its monument without a
 * road (never the classic slot). That is not a fault a player meets, so it is not held here:
 * tools/monument-road-sites.ts counts it (noRoad; none in 24 builds on 24 December 2026).
 *
 * Each world is built only as far as the monument pass, which keeps twelve under ten seconds.
 * What later passes do to this ground is theirs to hold. tools/monument-road-sites.ts prints the
 * same figures beside the classic road's, and where each monument stood before.
 */
import { describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { defaultPasses, generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { MAX_EARTHWORK } from '../../src/world/terrain/roadArrivals'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { CLIMB_DEG } from '../../src/world/terrain/roadEnds'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

const SEEDS = [349433, 894493, 4, 7, 42, 1337, 2024, 31415, 65537, 123456, 271828, 777777]
/**
 * The planner holds the limit at every 4 m point of the road and half way between; this reads
 * every metre, between grid cells 4 m apart. Half a metre is what the two readings can differ by.
 */
const READING = 0.5

/** Height of a grid between its four cells. */
function read(data: TerrainData, grid: Float32Array, x: number, z: number): number {
  const n = data.resolution, half = data.size / 2
  const fx = Math.min(n - 1.001, Math.max(0, (x + half) / data.cell)), fz = Math.min(n - 1.001, Math.max(0, (z + half) / data.cell))
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, w = fz - j, k = j * n + i
  return (grid[k] * (1 - u) + grid[k + 1] * u) * (1 - w) + (grid[k + n] * (1 - u) + grid[k + n + 1] * u) * w
}

describe('no road runs along the floor of a slot to a dead end (#1009)', () => {
  for (const seed of SEEDS) {
    it(`alpine seed ${seed}: the monument's road goes over the ground, not through it`, () => {
      applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
      const all = defaultPasses()
      const stop = all.findIndex(pass => pass.name === 'monument')
      // (Cast, not annotated: both are set inside the pass, which the checker does not follow.)
      let before = null as Float32Array | null, beside = null as Float32Array | null
      const data = generateTerrain(seed, { ...currentTerrainSettings(), roadArrivals: 1 }, {
        passes: all.slice(0, stop + 1).map(pass => ({
          name: pass.name,
          run(world: TerrainData) {
            if (pass.name === 'monument') { before = world.heights.slice(); beside = world.roadDist.slice() }
            pass.run(world)
          },
        })),
      })
      const where = `alpine seed ${seed}`
      expect(data.monument, `${where}: a monument`).toBeTruthy()
      const note = data.monumentRoad
      expect(note, `${where}: roads that arrive apply`).toBeTruthy()
      // No road within the limits: the monument stands without one, and there is nothing to cut.
      if (note!.road < 0) return
      const road = data.roads[note!.road]
      const after = data.heights

      // A point every metre, with the road's direction there.
      const line: { x: number; z: number; dx: number; dz: number }[] = []
      for (let t = 0; t < road.points.length - 1; t++) {
        const a = road.points[t], b = road.points[t + 1]
        const len = Math.hypot(b.x - a.x, b.z - a.z)
        if (len < 1e-6) continue
        const dx = (b.x - a.x) / len, dz = (b.z - a.z) / len
        for (let d = 0; d < len; d += 1) line.push({ x: a.x + dx * d, z: a.z + dz * d, dx, dz })
      }

      let cut = 0, fill = 0, cutAt = line[0]
      for (const p of line) {
        const d = read(data, before!, p.x, p.z) - read(data, after, p.x, p.z)
        if (d > cut) { cut = d; cutAt = p }
        if (-d > fill) fill = -d
      }
      expect(cut, `${where}: deepest cut the monument pass made on its road's centre line, at x ${Math.round(cutAt.x)} z ${Math.round(cutAt.z)}`).toBeLessThanOrEqual(MAX_EARTHWORK + READING)
      expect(fill, `${where}: deepest fill the monument pass made on its road's centre line`).toBeLessThanOrEqual(MAX_EARTHWORK + READING)

      let flats = 0
      for (let k = 0; k < after.length; k++) if (beside![k] <= ROAD_FLAT_HALF && Math.abs(after[k] - before![k]) > 0.01) flats++
      expect(flats, `${where}: cells of other roads' flats the monument pass moved`).toBe(0)

      let step = 0, stepAt = line[0]
      for (let t = 0; t + 4 < line.length; t++) {
        const p = line[t], q = line[t + 4]
        // Either side as well through the junction (the first 60 m, where two flats meet at
        // different heights unless the grading eases them); beyond it the flat is level across.
        for (const side of t < 60 ? [-6, 0, 6] : [0]) {
          const px = p.x - p.dz * side, pz = p.z + p.dx * side, qx = q.x - q.dz * side, qz = q.z + q.dx * side
          const deg = Math.atan2(Math.abs(read(data, after, qx, qz) - read(data, after, px, pz)), Math.max(Math.hypot(qx - px, qz - pz), 1e-6)) * 180 / Math.PI
          if (deg > step) { step = deg; stepAt = p }
        }
      }
      expect(step, `${where}: steepest 4 m of the monument's road, near x ${Math.round(stepAt.x)} z ${Math.round(stepAt.z)}`).toBeLessThanOrEqual(CLIMB_DEG)
    })
  }
})
