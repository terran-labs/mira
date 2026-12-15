/**
 * Every cave mouth is reachable by every wheeled vehicle from the open ground in front of it (#720).
 *
 * The carve only lowers ground, so a mouth's floor set above the ground in front of it ends its
 * apron in a step or a cliff: hillside caverns (#288) asked for falling ground in front, and
 * through-tunnels (#662) allowed the ground 12 m out to lie 18 m below the mouth. 40 of 146 mouths
 * on 14 worlds blocked some vehicle.
 *
 * The rule: across the approach lane, out to APPROACH_REACH metres from the mouth, no ground lies
 * lower than the floor minus MAX_APPROACH_GRADE times its distance (the grade hillside burrows
 * already hold). A finder lowers its mouth into the hill to meet that, by at most MAX_MOUTH_LOWER
 * so the cut stays a modest one, and otherwise refuses the site. Held by
 * tests/vehicles2/cave-drive-through-705.test.ts, which drives every vehicle in.
 */
import type { HeightSampler } from '../sampler'

/** Steepest average climb (rise over run) from any point of the approach lane up to the floor. */
export const MAX_APPROACH_GRADE = 0.44
/** How far out from the mouth the approach lane is checked (m). */
export const APPROACH_REACH = 24
/** Deepest a mouth may be lowered into its hill to meet the grade (m). */
export const MAX_MOUTH_LOWER = 3
/** Half the approach lane's width (m): the widest vehicle's wheel tracks and a margin. */
const LANE_SIDE = 2

/**
 * The highest floor, no higher than `floor`, for a mouth at (x, z) facing into its hill along
 * (dirX, dirZ) from which every point of the approach lane is within MAX_APPROACH_GRADE.
 */
export function reachableFloor(s: HeightSampler, x: number, z: number, dirX: number, dirZ: number, floor: number): number {
  let f = floor
  for (let a = 1; a <= APPROACH_REACH; a += 1) {
    for (let k = -1; k <= 1; k++) {
      const lat = k * LANE_SIDE
      const h = s.heightAt(x - dirX * a - dirZ * lat, z - dirZ * a + dirX * lat)
      const cap = h + MAX_APPROACH_GRADE * a
      if (cap < f) f = cap
    }
  }
  return f
}

/**
 * `floor` lowered to meet the approach rule, or null where that needs more than MAX_MOUTH_LOWER
 * (the site is refused).
 */
export function reachableMouthFloor(s: HeightSampler, x: number, z: number, dirX: number, dirZ: number, floor: number): number | null {
  const f = reachableFloor(s, x, z, dirX, dirZ, floor)
  return floor - f > MAX_MOUTH_LOWER ? null : f
}
