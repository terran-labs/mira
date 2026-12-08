/**
 * Grid helpers shared by the road and lava passes: visiting the samples near a polyline,
 * and a turn-limited heading for path tracers. Integer and IEEE arithmetic only, so the
 * results are identical on every machine (see noise.ts).
 */
import type { TerrainData } from './generate'

export interface P2 {
  x: number
  z: number
}

/**
 * Call `visit(sampleIndex, distance, segment, t)` for every grid sample within `radius`
 * of each segment of `pts`. A sample near several segments is visited once per segment,
 * so callers keep whichever result they need (nearest, minimum height, ...).
 */
export function visitNearPolyline(
  data: Pick<TerrainData, 'size' | 'resolution' | 'cell'>,
  pts: readonly P2[],
  closed: boolean,
  radius: number,
  visit: (i: number, dist: number, seg: number, t: number) => void,
): void {
  const n = data.resolution
  const c = data.cell
  const half = data.size / 2
  const ptsLen = pts.length
  const segs = closed ? ptsLen : ptsLen - 1
  const r2 = radius * radius
  const nMax = n - 1
  for (let s = 0; s < segs; s++) {
    const a = pts[s]
    const b = pts[s + 1 < ptsLen ? s + 1 : 0]
    const ax = a.x, az = a.z, bx = b.x, bz = b.z
    const minXRaw = Math.floor(((ax < bx ? ax : bx) - radius + half) / c)
    const maxXRaw = Math.ceil(((ax > bx ? ax : bx) + radius + half) / c)
    const minZRaw = Math.floor(((az < bz ? az : bz) - radius + half) / c)
    const maxZRaw = Math.ceil(((az > bz ? az : bz) + radius + half) / c)
    const minX = minXRaw > 0 ? minXRaw : 0
    const maxX = maxXRaw < nMax ? maxXRaw : nMax
    const minZ = minZRaw > 0 ? minZRaw : 0
    const maxZ = maxZRaw < nMax ? maxZRaw : nMax
    const dx = bx - ax
    const dz = bz - az
    const len2 = dx * dx + dz * dz
    const hasLen = len2 > 0
    for (let iz = minZ; iz <= maxZ; iz++) {
      const z = -half + iz * c
      const zDot = (z - az) * dz
      const izRow = iz * n
      for (let ix = minX; ix <= maxX; ix++) {
        const x = -half + ix * c
        let t = hasLen ? ((x - ax) * dx + zDot) / len2 : 0
        t = t < 0 ? 0 : t > 1 ? 1 : t
        const px = ax + dx * t - x
        const pz = az + dz * t - z
        const d2 = px * px + pz * pz
        if (d2 <= r2) visit(izRow + ix, Math.sqrt(d2), s, t)
      }
    }
  }
}

/** Distance from (x, z) to the nearest segment of a polyline. */
export function distanceToPolyline(pts: readonly P2[], closed: boolean, x: number, z: number): number {
  let best = Infinity
  const ptsLen = pts.length
  const segs = closed ? ptsLen : ptsLen - 1
  for (let s = 0; s < segs; s++) {
    const a = pts[s]
    const b = pts[s + 1 < ptsLen ? s + 1 : 0]
    const ax = a.x, az = a.z
    const dx = b.x - ax
    const dz = b.z - az
    const len2 = dx * dx + dz * dz
    let t = len2 > 0 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0
    t = t < 0 ? 0 : t > 1 ? 1 : t
    const px = ax + dx * t - x
    const pz = az + dz * t - z
    const d2 = px * px + pz * pz
    if (d2 < best) best = d2
  }
  return Math.sqrt(best)
}

/** Distance from (x, z) to the nearest segment of a polyline within `cap`, or Infinity if none is within `cap`. */
export function distanceToPolylineCapped(pts: readonly P2[], closed: boolean, x: number, z: number, cap: number): number {
  if (!(cap > 0)) return Infinity
  let best = cap * cap * (1 + 1e-12)
  let pad = cap + 1e-6
  let found = false
  const ptsLen = pts.length
  const segs = closed ? ptsLen : ptsLen - 1
  for (let s = 0; s < segs; s++) {
    const a = pts[s]
    const b = pts[s + 1 < ptsLen ? s + 1 : 0]
    const ax = a.x, az = a.z, bx = b.x, bz = b.z
    if (x < (ax < bx ? ax : bx) - pad || x > (ax > bx ? ax : bx) + pad) continue
    if (z < (az < bz ? az : bz) - pad || z > (az > bz ? az : bz) + pad) continue
    const dx = bx - ax
    const dz = bz - az
    const len2 = dx * dx + dz * dz
    let t = len2 > 0 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0
    t = t < 0 ? 0 : t > 1 ? 1 : t
    const px = ax + dx * t - x
    const pz = az + dz * t - z
    const d2 = px * px + pz * pz
    if (d2 < best) {
      best = d2
      pad = Math.sqrt(d2) + 1e-6
      found = true
    }
  }
  return found ? Math.sqrt(best) : Infinity
}

/** True if (x, z) is strictly closer than `dist` to any segment of `pts`, with AABB rejection and early exit. */
export function withinPolyline(pts: readonly P2[], closed: boolean, x: number, z: number, dist: number): boolean {
  if (!(dist > 0)) return false
  const ptsLen = pts.length
  const segs = closed ? ptsLen : ptsLen - 1
  const pad = dist + 1e-6
  const r2 = dist * dist * (1 + 1e-12)
  for (let s = 0; s < segs; s++) {
    const a = pts[s]
    const b = pts[s + 1 < ptsLen ? s + 1 : 0]
    const ax = a.x, az = a.z, bx = b.x, bz = b.z
    if (x < (ax < bx ? ax : bx) - pad || x > (ax > bx ? ax : bx) + pad) continue
    if (z < (az < bz ? az : bz) - pad || z > (az > bz ? az : bz) + pad) continue
    const dx = bx - ax
    const dz = bz - az
    const len2 = dx * dx + dz * dz
    let t = len2 > 0 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0
    t = t < 0 ? 0 : t > 1 ? 1 : t
    const px = ax + dx * t - x
    const pz = az + dz * t - z
    const d2 = px * px + pz * pz
    if (d2 <= r2 && Math.sqrt(d2) < dist) return true
  }
  return false
}

// cos and sin of 4 and 9 degrees, as literals: the tracers must not depend on Math.cos.
export const TURN_GENTLE: readonly [number, number] = [0.9975640502598242, 0.0697564737441253]
export const TURN_HAIRPIN: readonly [number, number] = [0.9876883405951378, 0.15643446504023087]

/**
 * Turn unit heading (hx, hz) toward unit direction (dx, dz) by at most the given angle
 * (as [cos, sin]) per step. 4 degrees per 4 m step is a 57 m curve radius, 9 degrees 25 m.
 */
export function steer(hx: number, hz: number, dx: number, dz: number, turn = TURN_GENTLE): [number, number] {
  const [tc, ts] = turn
  const dot = hx * dx + hz * dz
  if (dot >= tc) return [dx, dz]
  const cross = hx * dz - hz * dx
  const s = cross >= 0 ? ts : -ts
  const nx = hx * tc - hz * s
  const nz = hx * s + hz * tc
  const inv = 1 / Math.sqrt(nx * nx + nz * nz)
  return [nx * inv, nz * inv]
}

/** x * x. Prefer it to `x ** 2`, which, like Math.pow, may differ in the last bit between engines. */
export function sq(x: number): number {
  return x * x
}

export function normalize2(x: number, z: number): [number, number] {
  const l = Math.sqrt(x * x + z * z)
  return l > 1e-9 ? [x / l, z / l] : [1, 0]
}
