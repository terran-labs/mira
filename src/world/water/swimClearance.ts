import type { WorldPerson } from '../people'

/** Circumscribe the whole plan view, including wheels and the longer end of a hull. */
export function hull(v: WorldPerson): number {
  return Math.max(v.hull ?? v.radius ?? 2.6, Math.hypot(v.beam ?? 0, Math.max(v.long ?? 0, v.nose ?? 0, v.tail ?? 0)))
}

/** The tangent parabola lies outside a circular hull. Round the join
 * from the free stroke over a metre, without cutting inside the arc. */
export function bowAround(along: number, across: number, keep: number): number {
  const x = along + keep - across * across / (2 * keep)
  return x > 1 ? x : x < -1 ? 0 : .25 * (1 + x) ** 2
}

/** Fraction of the requested displacement a swimmer can make this step.
 * A paused clock spends nothing. On the first sighting there is no prior step. */
export function strokeFraction(step2: number, speed2: number, dt: number): number {
  const max2 = speed2 * dt * dt
  return dt >= 0 && step2 > max2 ? Math.sqrt(max2 / step2) : 1
}
