/**
 * What the build cursor points at (#542).
 *
 * The planet is drawn round (world/curve.ts) and played flat: at 100 m the drawn ground lies 6 m or
 * more below where the physics has it. A straight ray against the flat ground therefore met it short
 * of the cursor, further short the further off the player built. Here the ray is followed through
 * the drawn world and each point is carried back to its place in the flat one, where the ground, the
 * pieces and the save all are.
 */
import type { Vector3 } from 'three/webgpu'
import { unbendPoint } from '../ui/nameplates/curvature'

export interface Spot { x: number; y: number; z: number }
export interface CursorRay { readonly origin: Vector3; readonly direction: Vector3 }

const seen: Spot = { x: 0, y: 0, z: 0 }
/** The flat place of the ray's point `t` metres out. False over the far side of the planet. */
function flatAt(ray: CursorRay, bend: Vector3, t: number, out: Spot): boolean {
  seen.x = ray.origin.x + ray.direction.x * t
  seen.y = ray.origin.y + ray.direction.y * t
  seen.z = ray.origin.z + ray.direction.z * t
  return unbendPoint(seen, bend, out)
}

/**
 * How far along the ray the ground is, m, with its flat place in `out`, or Infinity for none within
 * `reach`: march until the ray is under the surface, then close in.
 */
export function groundUnder(ray: CursorRay, bend: Vector3, surface: (x: number, z: number) => number, reach: number, out: Spot): number {
  const under = (t: number): boolean => flatAt(ray, bend, t, out) && out.y < surface(out.x, out.z)
  let last = 0
  for (let t = 1; t < reach; t += Math.max(1, t * 0.03)) {
    if (under(t)) {
      let lo = last, hi = t
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) * 0.5
        if (under(mid)) hi = mid; else lo = mid
      }
      flatAt(ray, bend, hi, out)
      return hi
    }
    last = t
  }
  return Infinity
}

/**
 * How far along the ray the level `y` is met from above, m, with its flat place in `out`, or
 * Infinity. Drawn, a level is a shell round the planet's centre, so this is a ray and a sphere.
 */
export function levelUnder(ray: CursorRay, bend: Vector3, y: number, out: Spot): number {
  const { origin: o, direction: d } = ray
  let t: number
  if (bend.z > 0) {
    const R = 1 / bend.z
    const x = o.x - bend.x, up = o.y + R, z = o.z - bend.y
    const b = x * d.x + up * d.y + z * d.z
    const c = x * x + up * up + z * z - (R + y) ** 2
    const root = b * b - c
    if (c <= 0 || b >= 0 || root < 0) return Infinity
    t = -b - Math.sqrt(root)
  } else {
    if (d.y > -0.01) return Infinity
    t = (y - o.y) / d.y
  }
  return t > 0 && flatAt(ray, bend, t, out) ? t : Infinity
}
