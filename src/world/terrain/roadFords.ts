/**
 * Where a river may ford a road (#1009, ruled 24 December 2026).
 *
 * A ford is a river crossing a road in shallow water. Where the stream arrives below the road,
 * the road is cut down to it on either bank and ramps back up (lava.ts, gradeFordBanks). Water
 * cannot lie level across a slope, and a ramp never catches a road that climbs away as steeply
 * as the ramp does: on Desert 417 the cut simply stopped, a 1.1 m step in a hill road two points
 * past its ford, 18 degrees on the collider against a rule of 15.
 *
 * So the rule, shared by both river planners and by the ramp itself:
 *
 * - The ring round the mountain's foot may be forded anywhere.
 * - A hill road or a planned outer road may be forded only where no step of it within
 *   FORD_STRETCH of the river's line is steeper than FORD_ROAD_GRADE, and where the ramp, at its
 *   steepest, has met the road inside that stretch.
 * - Anywhere else the river stops at the road, in a pool, as it does at the road that climbs
 *   the mountain.
 * - The ramp regrades only the road it fords. Nothing built beside a road regrades the road.
 *
 * This file holds the part of the rule that needs only the road's plan, so hydrology.ts can use
 * it without importing lava.ts.
 */
import type { Road, RoadPoint } from './roads'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'

/** The steepest a road may run where a river fords it. */
export const FORD_ROAD_GRADE = 0.06

/**
 * How far from a river's line a forded road must be gentle, and so how far a ford's ramp may
 * regrade it. The same distance the river planner keeps a river from a road it may not cross
 * (hydrology.ts, hardClear), so a steep stretch held off by that clearance is this rule held.
 */
export const FORD_STRETCH = ROAD_FLAT_HALF + ROAD_SHOULDER + 5

/** Whether a road's fords are held to the gentle stretch. The foot ring's are not: it is level. */
export function fordsTested(road: Road): boolean {
  return road.kind === 'hill' || (road.kind === 'plain' && road.arrives !== undefined)
}

/**
 * The stretches of a road too steep to ford, each a run of consecutive points. Empty for a
 * road that may be forded anywhere.
 */
export function steepStretches(road: Road): RoadPoint[][] {
  const runs: RoadPoint[][] = []
  if (!fordsTested(road)) return runs
  const pts = road.points
  const n = pts.length
  const steps = road.closed ? n : n - 1
  let run: RoadPoint[] | null = null
  for (let k = 0; k < steps; k++) {
    const a = pts[k]
    const b = pts[k + 1 < n ? k + 1 : 0]
    const dx = b.x - a.x
    const dz = b.z - a.z
    const rise = b.y - a.y
    // rise^2 > grade^2 * run^2, without a square root.
    if (rise * rise > FORD_ROAD_GRADE * FORD_ROAD_GRADE * (dx * dx + dz * dz)) {
      if (!run) { run = [a]; runs.push(run) }
      run.push(b)
    } else run = null
  }
  return runs
}
