/** Cross section of a mushroom in the plane of a push. Distances are metres from the soil. */
export interface MushroomBendSample { offset: number; height: number; angle: number }

/**
 * The quadratic Bézier has an upright root tangent and the spring's angle at the neck.
 * Its control point is halfway up the resting stem. The cap rides the tangent at t = 1.
 * Grottos applies this same polynomial to its vertices using the tip direction.
 */
export function sampleMushroomBend(neckHeight: number, angle: number, t: number, out: MushroomBendSample): void {
  const u = Math.max(0, Math.min(1, t))
  const x = Math.sin(angle), dy = Math.cos(angle) - 1
  const half = 0.5 * neckHeight * u * u
  out.offset = half * x
  out.height = neckHeight * u + half * dy
  out.angle = Math.atan2(u * x, 1 + u * dy)
}
