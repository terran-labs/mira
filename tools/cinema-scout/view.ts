/**
 * Sight lines, frames and shade over a loaded world: what a camera sees, whether a point is
 * in the sun, and how far a view runs before ground stops it.
 */
import type { Structure } from './structures'
import { flatDist } from './structures'
import type { World } from './world'

export interface Camera {
  x: number; y: number; z: number
  /** Look target. */
  tx: number; ty: number; tz: number
  /** Vertical field of view, degrees: a scene's `fov`, which is three.js PerspectiveCamera.fov. */
  fov: number
  /** Frame width over height (16:9 by default; 9:16 for a vertical scene). */
  aspect?: number
}

/** Horizontal field of view, degrees, of a camera whose vertical one is `fov`. */
export function horizontalFov(fov: number, aspect = 16 / 9): number {
  return 2 * Math.atan(Math.tan(fov * Math.PI / 360) * aspect) * 180 / Math.PI
}

/** True when the straight line from a to b clears the ground (and stays above it by `margin`). */
export function lineOfSight(w: World, ax: number, ay: number, az: number, bx: number, by: number, bz: number, margin = 0.2, step = 2): boolean {
  const dx = w.delta(ax, bx), dz = w.delta(az, bz), dy = by - ay
  const len = Math.hypot(dx, dz), n = Math.max(2, Math.ceil(len / step))
  for (let i = 1; i < n; i++) {
    const t = i / n
    if (ay + dy * t < w.ground(ax + dx * t, az + dz * t) + margin) return false
  }
  return true
}

/** In the sun: a ray from the point toward the sun leaves the terrain within `reach` metres. */
export function sunlit(w: World, x: number, y: number, z: number, sun: { x: number; y: number; z: number }, reach = 1500): boolean {
  if (sun.y <= 0.02) return false
  const h = Math.hypot(sun.x, sun.z) || 1e-6
  const step = 4, rise = sun.y / h
  for (let d = step; d < reach; d += step) {
    const px = x + sun.x / h * d, pz = z + sun.z / h * d
    const ry = y + rise * d
    const g = w.ground(px, pz)
    if (g > ry) return false
    if (ry > 900) return true
  }
  return true
}

/** How far the view runs from (x, y, z) along a ground bearing before terrain blocks it, metres (capped). */
export function viewDistance(w: World, x: number, y: number, z: number, dirX: number, dirZ: number, cap = 1500, dropPerM = 0): number {
  for (let d = 4; d < cap; d += 4) {
    const g = w.ground(x + dirX * d, z + dirZ * d)
    if (g > y + dropPerM * d) return d
  }
  return cap
}

/** The highest ground (and its distance) visible behind a target along the camera's line, out to `reach`. */
export function backdrop(w: World, cam: Camera, reach = 1500): { height: number; distance: number } {
  const dx = w.delta(cam.x, cam.tx), dz = w.delta(cam.z, cam.tz), len = Math.hypot(dx, dz) || 1
  const ux = dx / len, uz = dz / len
  let best = { height: -Infinity, distance: 0 }
  for (let d = len; d < reach; d += 8) {
    const g = w.ground(cam.x + ux * d, cam.z + uz * d)
    if (g > best.height && lineOfSight(w, cam.x, cam.y, cam.z, cam.x + ux * d, g + 1, cam.z + uz * d, 0, 6)) best = { height: g, distance: d }
  }
  return best
}

/**
 * Structures in the camera's horizontal frame and in sight (any of base, middle or top unblocked),
 * out to `reach` metres.
 */
export function structuresInView(w: World, cam: Camera, list: Structure[], reach = 900): Structure[] {
  const fx = w.delta(cam.x, cam.tx), fz = w.delta(cam.z, cam.tz), fl = Math.hypot(fx, fz) || 1
  const out: Structure[] = []
  for (const s of list) {
    const sx = w.delta(cam.x, s.x), sz = w.delta(cam.z, s.z), d = Math.hypot(sx, sz)
    if (d > reach) continue
    if (d < s.radius) { out.push(s); continue }
    const cos = (sx * fx + sz * fz) / (d * fl)
    const ang = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI
    const half = Math.asin(Math.min(1, s.radius / d)) * 180 / Math.PI
    if (ang - half > horizontalFov(cam.fov, cam.aspect) / 2) continue
    const top = s.y + (s.height ?? 12)
    const ex = cam.x + sx, ez = cam.z + sz
    if ([s.y + 1, (s.y + top) / 2, top].some(y => lineOfSight(w, cam.x, cam.y, cam.z, ex, y, ez, 0, 4))) out.push(s)
  }
  return out
}

export function dist(w: World, ax: number, az: number, bx: number, bz: number) { return flatDist(w, ax, az, bx, bz) }
