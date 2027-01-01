/** The standard Buggy's solid chassis in metres, nose towards negative Z. */
// prettier-ignore
export const BUGGY_HULL = [
  1.369, 0.426, 1.921, 1.369, 0.352, -1.608, 1.175, 0.41, -0.046, 1.274, 0.172, 1.819, 1.274, 0.172, -1.688,
  1.079, 0.172, -0.046, 0, 0.954, 2.165, -1.369, 0.426, 1.921, 0, 0.196, -2.012, -1.369, 0.352, -1.608,
  0, 0.172, -0.046, 0, 1.072, -0.046, -1.175, 0.41, -0.046, 0, 0.172, 1.798, -1.274, 0.172, 1.819,
  0, 0.172, -1.872, -1.274, 0.172, -1.688, -1.079, 0.172, -0.046,
]

// The skid wraps around the lower hull. Its raised lip is the frontmost
// point on the stock Buggy. The shell is widest and reaches furthest aft.
export const SKID_ROCKER = .025
export const SKID_LIP = .008
function extent(axis: number, sign: number): number {
  let reach = 0
  for (let i = axis; i < BUGGY_HULL.length; i += 3) reach = Math.max(reach, sign * BUGGY_HULL[i])
  return reach
}
// Match the single precision points used by Rapier.
const BUGGY_BEAM = Math.fround(Math.max(extent(0, 1), extent(0, -1)))
export const BUGGY_NOSE = Math.fround(extent(2, -1) + SKID_ROCKER + SKID_LIP)
const BUGGY_TAIL = Math.fround(extent(2, 1))

export function extendsBeyondBuggy(beam: number, nose: number, tail: number): boolean {
  return beam > BUGGY_BEAM || nose > BUGGY_NOSE || tail > BUGGY_TAIL
}

/** Animal shields already allow for the stock Buggy, which counted as a 1.5 m circle.
 * Subtract its projection in the same direction. Its tail reaches further than
 * its nose. Without a direction use the average projection over a turn. */
export const BUGGY_REACH = 1.5
export function vehicleReach(beam: number, nose: number, tail: number, side = 2 / Math.PI, forward?: number): number {
  const extra = forward === undefined ? (nose - BUGGY_NOSE + tail - BUGGY_TAIL) / Math.PI
    : forward >= 0 ? (nose - BUGGY_NOSE) * forward : (tail - BUGGY_TAIL) * -forward
  return Math.max(1.25, BUGGY_REACH + (beam - BUGGY_BEAM) * side + extra)
}
