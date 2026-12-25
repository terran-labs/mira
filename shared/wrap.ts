/**
 * Wrapping world helpers.
 *
 * The world is a square tile, `size` metres on a side and centred on the origin, that
 * repeats exactly: leaving by one edge arrives at the opposite one. Positions are kept in
 * the canonical range [-size / 2, size / 2). Anything that compares two positions (a chase
 * camera, a bot seeking a target, a minimap, a remote vehicle) must compare the nearest
 * images, or things on the far side of the seam appear a whole world away.
 *
 * No imports, so the client, the server and tests all share one definition.
 */

/** A coordinate brought into [-size / 2, size / 2). */
export function wrapCoord(v: number, size: number): number {
  if (!Number.isFinite(v)) return 0
  if (!(size > 0) || !Number.isFinite(size)) return v === 0 ? 0 : v
  const half = size * 0.5
  if (v >= -half && v < half) return v === 0 ? 0 : v
  let r = v - size * Math.floor(v / size + 0.5)
  if (r >= half) r -= size
  else if (r < -half) r += size
  if (r >= half || r < -half) {
    r = (((v + half) % size) + size) % size - half
    if (r >= half || r < -half) r = 0
  }
  return r === 0 ? 0 : r
}

/** The image of coordinate `v` nearest to `ref`: within half a world of it. */
export function nearestImage(v: number, ref: number, size: number): number {
  if (!Number.isFinite(v)) return Number.isFinite(ref) ? (ref === 0 ? 0 : ref) : 0
  if (!Number.isFinite(ref) || !(size > 0) || !Number.isFinite(size)) return v === 0 ? 0 : v
  const half = size * 0.5
  const d = v - ref
  if (d >= -half && d < half) return v === 0 ? 0 : v
  const shift = size * Math.floor(d / size + 0.5)
  const r = Number.isFinite(shift) ? v - shift : ref + wrapCoord(d, size)
  return r === 0 ? 0 : r
}

/** Shortest signed distance from `from` to `to` along one axis of the wrapping world. */
export function wrapDelta(from: number, to: number, size: number): number {
  // Most pairs are already nearest: answered here, without the checks wrapCoord makes. Anything odd falls through.
  const d = to - from, half = size * 0.5
  return d >= -half && d < half && d !== 0 ? d : wrapCoord(d, size)
}

/** Shortest distance between two points on the wrapping world. */
export function wrapDistance(ax: number, az: number, bx: number, bz: number, size: number): number {
  const rx = bx - ax
  const rz = bz - az
  if (!Number.isFinite(rx) || !Number.isFinite(rz)) return Number.NaN
  if (!(size > 0) || !Number.isFinite(size)) return Math.hypot(rx, rz)
  const dx = wrapCoord(rx, size)
  const dz = wrapCoord(rz, size)
  return Math.hypot(dx, dz)
}
