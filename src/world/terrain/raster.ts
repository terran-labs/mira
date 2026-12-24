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

const POLY_CHUNK = 16

interface PolylineIndex {
  len: number
  closed: boolean
  segs: number
  chunkCount: number
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  /** [minX, maxX, minZ, maxZ] per 16-segment chunk. */
  chunkBounds: Float64Array
  /** [minX, maxX, minZ, maxZ, ax, az, dx, dz] per segment (8 floats). */
  segData: Float64Array
  /** Squared length per segment. */
  segLen2: Float64Array
}

const openPolylineCache = new WeakMap<readonly P2[], PolylineIndex>()
const closedPolylineCache = new WeakMap<readonly P2[], PolylineIndex>()

function getPolylineIndex(pts: readonly P2[], closed: boolean): PolylineIndex {
  const cache = closed ? closedPolylineCache : openPolylineCache
  const ptsLen = pts.length
  const cached = cache.get(pts)
  if (cached && cached.len === ptsLen && cached.closed === closed) return cached

  const segs = closed ? ptsLen : ptsLen - 1
  const chunkCount = (segs + POLY_CHUNK - 1) >> 4
  const chunkBounds = new Float64Array(chunkCount * 4)
  const segData = new Float64Array(segs * 8)
  const segLen2 = new Float64Array(segs)

  let pMinX = Infinity, pMaxX = -Infinity, pMinZ = Infinity, pMaxZ = -Infinity
  for (let c = 0; c < chunkCount; c++) {
    let cMinX = Infinity, cMaxX = -Infinity, cMinZ = Infinity, cMaxZ = -Infinity
    const sStart = c << 4
    const sEnd = sStart + POLY_CHUNK < segs ? sStart + POLY_CHUNK : segs
    for (let s = sStart; s < sEnd; s++) {
      const a = pts[s]
      const b = pts[s + 1 < ptsLen ? s + 1 : 0]
      const ax = a.x, az = a.z, bx = b.x, bz = b.z
      const minX = ax < bx ? ax : bx, maxX = ax > bx ? ax : bx
      const minZ = az < bz ? az : bz, maxZ = az > bz ? az : bz
      if (minX < cMinX) cMinX = minX
      if (maxX > cMaxX) cMaxX = maxX
      if (minZ < cMinZ) cMinZ = minZ
      if (maxZ > cMaxZ) cMaxZ = maxZ
      const dx = bx - ax, dz = bz - az
      const o = s << 3
      segData[o] = minX
      segData[o + 1] = maxX
      segData[o + 2] = minZ
      segData[o + 3] = maxZ
      segData[o + 4] = ax
      segData[o + 5] = az
      segData[o + 6] = dx
      segData[o + 7] = dz
      segLen2[s] = dx * dx + dz * dz
    }
    const co = c << 2
    chunkBounds[co] = cMinX
    chunkBounds[co + 1] = cMaxX
    chunkBounds[co + 2] = cMinZ
    chunkBounds[co + 3] = cMaxZ
    if (cMinX < pMinX) pMinX = cMinX
    if (cMaxX > pMaxX) pMaxX = cMaxX
    if (cMinZ < pMinZ) pMinZ = cMinZ
    if (cMaxZ > pMaxZ) pMaxZ = cMaxZ
  }

  const index: PolylineIndex = { len: ptsLen, closed, segs, chunkCount, minX: pMinX, maxX: pMaxX, minZ: pMinZ, maxZ: pMaxZ, chunkBounds, segData, segLen2 }
  cache.set(pts, index)
  return index
}

/** Distance from (x, z) to the nearest segment of a polyline within `cap`, or Infinity if none is within `cap`. */
export function distanceToPolylineCapped(pts: readonly P2[], closed: boolean, x: number, z: number, cap: number): number {
  if (!(cap > 0)) return Infinity
  let best = cap * cap * (1 + 1e-12)
  let pad = cap + 1e-6
  let found = false
  const ptsLen = pts.length
  const segs = closed ? ptsLen : ptsLen - 1
  if (segs >= 24) {
    const idx = getPolylineIndex(pts, closed)
    if (x < idx.minX - pad || x > idx.maxX + pad || z < idx.minZ - pad || z > idx.maxZ + pad) return Infinity
    const { chunkCount, chunkBounds, segData, segLen2 } = idx
    for (let c = 0; c < chunkCount; c++) {
      const co = c << 2
      if (x < chunkBounds[co] - pad || x > chunkBounds[co + 1] + pad) continue
      if (z < chunkBounds[co + 2] - pad || z > chunkBounds[co + 3] + pad) continue
      const sStart = c << 4
      const sEnd = sStart + POLY_CHUNK < segs ? sStart + POLY_CHUNK : segs
      for (let s = sStart; s < sEnd; s++) {
        const o = s << 3
        if (x < segData[o] - pad || x > segData[o + 1] + pad) continue
        if (z < segData[o + 2] - pad || z > segData[o + 3] + pad) continue
        const ax = segData[o + 4], az = segData[o + 5]
        const dx = segData[o + 6], dz = segData[o + 7]
        const len2 = segLen2[s]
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
    }
    return found ? Math.sqrt(best) : Infinity
  }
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
  if (segs >= 24) {
    const idx = getPolylineIndex(pts, closed)
    if (x < idx.minX - pad || x > idx.maxX + pad || z < idx.minZ - pad || z > idx.maxZ + pad) return false
    const { chunkCount, chunkBounds, segData, segLen2 } = idx
    for (let c = 0; c < chunkCount; c++) {
      const co = c << 2
      if (x < chunkBounds[co] - pad || x > chunkBounds[co + 1] + pad) continue
      if (z < chunkBounds[co + 2] - pad || z > chunkBounds[co + 3] + pad) continue
      const sStart = c << 4
      const sEnd = sStart + POLY_CHUNK < segs ? sStart + POLY_CHUNK : segs
      for (let s = sStart; s < sEnd; s++) {
        const o = s << 3
        if (x < segData[o] - pad || x > segData[o + 1] + pad) continue
        if (z < segData[o + 2] - pad || z > segData[o + 3] + pad) continue
        const ax = segData[o + 4], az = segData[o + 5]
        const dx = segData[o + 6], dz = segData[o + 7]
        const len2 = segLen2[s]
        let t = len2 > 0 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0
        t = t < 0 ? 0 : t > 1 ? 1 : t
        const px = ax + dx * t - x
        const pz = az + dz * t - z
        const d2 = px * px + pz * pz
        if (d2 <= r2 && Math.sqrt(d2) < dist) return true
      }
    }
    return false
  }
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
