/**
 * The junction rule (#1060), in one place.
 *
 * A road the monument pass lays leaves the road network at a junction. Whichever way that road
 * was planned, two things must be true of the ground the pass leaves:
 *
 *  - walked from its junction to its far end, on its centre line and on both wheel lines 6 m
 *    out, the new road has no 4 m (one terrain cell) steeper than a wheeled vehicle takes
 *    (ROAD_STEP_MOST_DEG, held beside the grader in architectureLayout.ts);
 *  - grading it moved no cell of another road's own flat.
 *
 * Two tests hold it, each on the road it builds anyway:
 *  - monument-approach-join-1060.test.ts on the classic straight approach (gradeRampRoad);
 *  - monument-road-slot-1009.test.ts on the routed road of roads that arrive (gradeMonumentRoad).
 * A third way of laying a road at the monument pass owes a third caller, not a second rule.
 *
 * Not a test file: it has no cases of its own.
 */
import type { TerrainData } from '../../src/world/terrain/generate'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import type { Road } from '../../src/world/terrain/roads'
import { HeightSampler } from '../../src/world/terrain/sampler'

/** One terrain cell: the run a step is read over, metres. */
const BASE = 4
/** Where the wheels of the widest builds run either side of the centre line, metres. */
const WHEEL_LINE = 6

export interface JunctionReading {
  /** The steepest 4 m of the road on its centre line or either wheel line, degrees, and where. */
  step: number
  where: string
  /** Cells of other roads' flats the pass moved. */
  flatsMoved: number
}

/**
 * Read a road laid by the monument pass against the rule. `data` is the world as that pass left
 * it; `before` and `beside` are its heights and road distances as the pass found them.
 */
export function readJunction(data: TerrainData, road: Road, before: Float32Array, beside: Float32Array): JunctionReading {
  const sampler = new HeightSampler(data)
  // The road a metre at a time, with the way it runs.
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
  let step = 0, where = ''
  for (let i = 0; i + BASE < line.length; i++) {
    const p = line[i], q = line[i + BASE]
    for (const off of [0, WHEEL_LINE, -WHEEL_LINE]) {
      const px = p.x - p.tz * off, pz = p.z + p.tx * off, qx = q.x - q.tz * off, qz = q.z + q.tx * off
      // The run is the wheel line's own: on the inside of a bend it is shorter than the centre line's.
      const slope = Math.atan2(Math.abs(sampler.heightAt(qx, qz) - sampler.heightAt(px, pz)), Math.max(Math.hypot(qx - px, qz - pz), 1e-6)) * 180 / Math.PI
      if (slope > step) {
        step = slope
        where = `${Math.round(p.s)} m along it at x ${Math.round(p.x)} z ${Math.round(p.z)}${off ? `, ${WHEEL_LINE} m ${off > 0 ? 'right' : 'left'} of centre` : ''}`
      }
    }
  }
  let flatsMoved = 0
  for (let k = 0; k < beside.length; k++) {
    if (beside[k] <= ROAD_FLAT_HALF && Math.abs(data.heights[k] - before[k]) > 1e-4) flatsMoved++
  }
  return { step, where, flatsMoved }
}
