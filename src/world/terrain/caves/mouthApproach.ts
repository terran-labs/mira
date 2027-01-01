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
import { alpineRevision, KIND_ALPINE } from '../settings'

/** Steepest average climb (rise over run) from any point of the approach lane up to the floor. */
export const MAX_APPROACH_GRADE = 0.44
/** How far out from the mouth the approach lane is checked (m). */
export const APPROACH_REACH = 24
/**
 * How far out from the mouth the approach lane must stay free of sheer cliff drops and vertical
 * blocking walls (m). Extending beyond APPROACH_REACH catches mesa ledges and cliff faces sitting
 * right outside the 24 m apron window (#720).
 */
export const APPROACH_CLIFF_REACH = 36
/** Deepest a mouth may be lowered into its hill to meet the grade (m). */
export const MAX_MOUTH_LOWER = 3
/** Half the approach lane's width (m): the widest vehicle's wheel tracks and a margin. */
const LANE_SIDE = 2
/** Vertical slack (m) allowed above the grade envelope for gentle rolling approach bumps. */
const APPROACH_WALL_SLACK = 2
/** Steepest local 2 m terrain step (rise or drop over run) allowed across the approach lane. */
export const MAX_APPROACH_STEP_SLOPE = 1.2

/**
 * The highest floor, no higher than `floor`, for a mouth at (x, z) facing into its hill along
 * (dirX, dirZ) from which every point of the approach lane is within MAX_APPROACH_GRADE and free
 * of sheer cliff ledges or vertical blocking walls out to APPROACH_CLIFF_REACH.
 *
 * Pass `submerged = true` for underwater lake caves entered by swimming or submarine inside a
 * confined basin whose opposite shore lies within APPROACH_CLIFF_REACH.
 */
export function reachableFloor(
  s: HeightSampler,
  x: number,
  z: number,
  dirX: number,
  dirZ: number,
  floor: number,
  giveUpBelow = -Infinity,
  submerged = false,
): number {
  let f = floor
  // Preserve bit-identical ground for saved pre-Sierra (relief < 4) and frozen rev-0 / rev-1 Alpine rooms.
  const legacyOrSubmerged = submerged || (
    s.data.settings.kind === KIND_ALPINE
    && Boolean(s.data.settings.alpineAscent)
    && ((s.data.settings.alpineRelief ?? 0) < 4 || alpineRevision(s.data.settings) < 2)
  )
  const reach = legacyOrSubmerged ? APPROACH_REACH : APPROACH_CLIFF_REACH
  const maxStepDelta = MAX_APPROACH_STEP_SLOPE * 2
  let prevL = 0, prevC = 0, prevR = 0
  // Every 2 m: at 4 m the samples straddled a gully 3 m deep across an Alpine 7 approach, which
  // stopped every truck (#720).
  for (let a = 2; a <= reach && f >= giveUpBelow; a += 2) {
    const wallCap = floor + MAX_APPROACH_GRADE * a + APPROACH_WALL_SLACK
    for (let k = -1; k <= 1; k++) {
      const lat = k * LANE_SIDE
      const h = s.heightAt(x - dirX * a - dirZ * lat, z - dirZ * a + dirX * lat)
      const cap = h + MAX_APPROACH_GRADE * a
      if (cap < f) f = cap
      if (!legacyOrSubmerged) {
        if (h > wallCap) return -Infinity
        if (a > 2) {
          const prev = k === -1 ? prevL : k === 0 ? prevC : prevR
          if (Math.abs(h - prev) > maxStepDelta) return -Infinity
        }
        if (k === -1) prevL = h
        else if (k === 0) prevC = h
        else prevR = h
      }
    }
  }
  return f
}

/**
 * `floor` lowered to meet the approach rule, or null where that needs more than MAX_MOUTH_LOWER
 * (the site is refused).
 */
export function reachableMouthFloor(
  s: HeightSampler,
  x: number,
  z: number,
  dirX: number,
  dirZ: number,
  floor: number,
  submerged = false,
): number | null {
  const f = reachableFloor(s, x, z, dirX, dirZ, floor, floor - MAX_MOUTH_LOWER, submerged)
  return floor - f > MAX_MOUTH_LOWER ? null : f
}

/**
 * True where the approach to a mouth with its floor at `floor` already meets the rule, so the
 * mouth needs no lowering. Hillside burrows use this alone and refuse a site that fails it (#705):
 * a Volcanic 1 burrow's approach dipped 2.9 m below its floor 4 m out and stopped every truck.
 */
export function approachDrivable(s: HeightSampler, x: number, z: number, dirX: number, dirZ: number, floor: number): boolean {
  return reachableFloor(s, x, z, dirX, dirZ, floor, floor - 1e-6) >= floor - 1e-6
}

/** Grid points (x, z) refused for their approach since the last reset: where a finer search looks. */
export const approachRefusedAt: [number, number][] = []

/**
 * The points a finder scans: the whole world at `step`, or, given `around`, only a window of
 * `window` metres round each of those points (a finer search where the usual one found ridges
 * whose mouths failed the approach rule, rather than the whole world again).
 */
export function searchPoints(half: number, edge: number, step: number, around?: readonly [number, number][], window = 24): [number, number][] {
  const out: [number, number][] = []
  if (!around) {
    for (let z = -half + edge; z <= half - edge; z += step) for (let x = -half + edge; x <= half - edge; x += step) out.push([x, z])
    return out
  }
  // A point can lie in dozens of overlapping windows. Pack whole metres
  // into one row-major index without rounding a fractional search grid.
  const stride = Math.ceil(half * 2) + 1
  const seen = new Set<number | string>()
  for (const [cx, cz] of around) {
    for (let dz = -window; dz <= window; dz += step) {
      for (let dx = -window; dx <= window; dx += step) {
        const x = cx + dx, z = cz + dz
        if (x < -half + edge || x > half - edge || z < -half + edge || z > half - edge) continue
        const key = Number.isInteger(x) && Number.isInteger(z) ? z * stride + x : `${x},${z}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push([x, z])
      }
    }
  }
  return out
}
