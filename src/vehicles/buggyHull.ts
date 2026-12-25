/** The standard Buggy's solid chassis in metres, nose towards negative Z. */
// prettier-ignore
export const BUGGY_HULL = [
  1.369, 0.426, 1.921, 1.369, 0.352, -1.608, 1.175, 0.41, -0.046, 1.274, 0.172, 1.819, 1.274, 0.172, -1.688,
  1.079, 0.172, -0.046, 0, 0.954, 2.165, -1.369, 0.426, 1.921, 0, 0.196, -2.012, -1.369, 0.352, -1.608,
  0, 0.172, -0.046, 0, 1.072, -0.046, -1.175, 0.41, -0.046, 0, 0.172, 1.798, -1.274, 0.172, 1.819,
  0, 0.172, -1.872, -1.274, 0.172, -1.688, -1.079, 0.172, -0.046,
]

// Rapier builds both pieces from these same single precision points.
// On the stock Buggy they extend past all four wheels and the skid.
function extent(axis: number): number {
  let reach = 0
  for (let i = axis; i < BUGGY_HULL.length; i += 3) reach = Math.max(reach, Math.abs(BUGGY_HULL[i]))
  return Math.fround(reach)
}
export const BUGGY_BEAM = extent(0)
export const BUGGY_LONG = extent(2)

/** Animal shields already allow for the stock Buggy, which counted as a 1.5 m circle.
 * Subtract its projection in the same direction. For a circular estimate use the
 * average absolute sine and cosine over a turn. */
export const BUGGY_REACH = 1.5
export function vehicleReach(beam: number, long: number, side = 2 / Math.PI, along = 2 / Math.PI): number {
  return Math.max(1.25, BUGGY_REACH + (beam - BUGGY_BEAM) * side + (long - BUGGY_LONG) * along)
}
