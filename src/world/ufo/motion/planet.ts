/**
 * Where a craft can hide on a Mira world, worked out from the same geometry the game draws.
 *
 * Mira's physics world is flat and wraps; the planet is how it is drawn (src/world/curve.ts).
 * A point at ground distance d from the camera's ground point and height h above the sea is
 * drawn at angle t = d / R round a sphere of radius R:
 *
 *   along the ground   (R + h) sin t
 *   up                 (R + h) cos t - R
 *
 * So a craft is placed in ordinary flat world coordinates and the bend does the rest: a craft
 * flying level towards the camera from beyond the horizon rises over it on its own.
 *
 * Seen from an eye `e` metres up, the sea-level horizon is at angle acos(R / (R + e)). A thing
 * whose top is `h` up pokes over the horizon until it is further round than that plus its own
 * share, acos(R / (R + h)) (the same test as curve.ts `overHorizon`, without its safety
 * margin). Hills only hide more, so the sphere is the conservative floor: a point hidden by
 * the sphere is hidden on every world, whatever its terrain.
 *
 * R for the default world: the 2048 m tile's true planet, 2048 / (2 sqrt(pi)) = 578 m, drawn
 * at roundness 0.75, so R = 770 m. A room that stores another roundness changes R; every
 * function here takes R so nothing is tuned to one value.
 */
import { curveParam, curveRadius } from '../../curve'
import { DEFAULT_WORLD_SIZE } from '../../terrain/generate'

/** The drawn planet radius for the default world at the shipped roundness. */
export function defaultPlanetRadius(size = DEFAULT_WORLD_SIZE, curve = curveParam.def.default): number {
  // Roundness 0 is a flat world with no horizon to hide behind; the lab still needs a planet,
  // so it falls back to the true one (roundness 1) rather than an infinite radius.
  const R = curveRadius(size, curve)
  return Number.isFinite(R) && R > 0 ? R : curveRadius(size, 1)
}

/**
 * Angle round the planet (radians) from an eye `eye` metres up to its sea-level horizon.
 * 0 on a flat world (R not finite), where every distance is still in sight.
 */
export function horizonAngle(R: number, eye: number): number {
  if (!(R > 0) || !Number.isFinite(R)) return 0
  return Math.acos(R / (R + Math.max(0, Number.isFinite(eye) ? eye : 0)))
}

/** Ground distance (metres, along the surface) to the sea-level horizon from height `eye`. */
export function horizonDistance(R: number, eye: number): number {
  if (!(R > 0) || !Number.isFinite(R)) return Infinity
  return R * horizonAngle(R, eye)
}

/**
 * Ground distance beyond which a thing whose top is `top` metres up is entirely hidden from an
 * eye `eye` metres up, by the sphere alone.
 */
export function hiddenBeyond(R: number, eye: number, top: number): number {
  if (!(R > 0) || !Number.isFinite(R)) return Infinity
  return R * (horizonAngle(R, eye) + horizonAngle(R, top))
}

/** Is a thing whose top is `top` up, `distance` metres of ground away, below the horizon? */
export function isHidden(R: number, eye: number, distance: number, top: number): boolean {
  return distance > hiddenBeyond(R, eye, top)
}

/**
 * How many metres a point at ground distance `distance` and height `height` sits above (+) or
 * below (-) the eye's sightline that grazes the sea-level horizon. Negative means hidden.
 * Exact for the sphere; used by the lab's section diagram and the tests.
 */
export function clearanceOverSightline(R: number, eye: number, distance: number, height: number): number {
  if (!(R > 0) || !Number.isFinite(R)) return Math.max(1e-9, height + 1) // flat: always in sight
  const a0 = horizonAngle(R, eye)
  const t = distance / R
  if (t <= a0) return height + 1e-9 + (a0 - t) * R // before the horizon: always visible over the sea
  // Distance from the planet centre to the grazing line, measured along the point's own radius:
  // the line is tangent at angle a0; a point at angle t is clear of it when (R + h) cos(t - a0) > R.
  return (R + height) * Math.cos(t - a0) - R
}

/** Bend a flat world point about the origin onto the drawn sphere (centre at (0, -R, 0)). */
export function bendPoint(R: number, x: number, y: number, z: number, out: { x: number; y: number; z: number }) {
  const d = Math.hypot(x, z)
  if (!Number.isFinite(d) || !Number.isFinite(y)) { out.x = 0; out.y = 0; out.z = 0; return out }
  if (!(R > 0) || !Number.isFinite(R) || d < 1e-9) { out.x = x; out.y = y; out.z = z; return out }
  const t = Math.min(Math.PI, d / R)
  const r = R + y
  const along = r * Math.sin(t)
  out.x = (x / d) * along
  out.z = (z / d) * along
  out.y = r * Math.cos(t) - R
  return out
}

/** The tilt (radians) of the local up at a bent point and the horizontal axis it tilts about. */
export function bendTilt(R: number, x: number, z: number): { angle: number; ax: number; az: number } {
  const d = Math.hypot(x, z)
  if (!(R > 0) || !Number.isFinite(R) || !Number.isFinite(d) || d < 1e-9) return { angle: 0, ax: 1, az: 0 }
  // The up vector turns away from the origin; the axis is up x outward direction.
  return { angle: Math.min(Math.PI, d / R), ax: z / d, az: -x / d }
}

export interface HorizonRow { label: string; eye: number; horizon: number; hidden: Record<string, number> }

/** The table the notes print: horizon and hiding distances for eyes and craft tops that matter. */
export function horizonTable(R = defaultPlanetRadius()): HorizonRow[] {
  const eyes: [string, number][] = [
    ['Driver at the wheel (2 m)', 2], ['Chase camera (5 m)', 5], ['Hovering jet (40 m)', 40], ['High flight (200 m)', 200],
  ]
  const tops: [string, number][] = [['top 10 m', 10], ['top 60 m', 60], ['top 300 m', 300], ['top 1500 m', 1500]]
  return eyes.map(([label, eye]) => ({
    label, eye, horizon: Math.round(horizonDistance(R, eye)),
    hidden: Object.fromEntries(tops.map(([k, top]) => [k, Math.round(hiddenBeyond(R, eye, top))])),
  }))
}
