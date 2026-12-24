import { wrapCoord } from '../../../shared/wrap'
export interface Point { x: number; y: number; z: number }

const segA: Point = { x: 0, y: 0, z: 0 }
const segB: Point = { x: 0, y: 0, z: 0 }
const cuts: number[] = []
const compareAsc = (a: number, b: number) => a - b
let lastSize = -1
let lastInvSize = 0
let lastHalfSize = 0

/**
 * Split a sight line at tile boundaries. The physics terrain is canonical, while the camera
 * and rendered vehicle can be in a neighbour tile. Each segment is translated, not wrapped
 * point by point (which would shoot a ray backwards across the whole map at a seam).
 */
export function wrappedOccluded(from: Point, to: Point, size: number, hit: (a: Point, b: Point) => boolean): boolean {
  if (!Number.isFinite(from.x + from.y + from.z + to.x + to.y + to.z)) return true
  if (!(size > 0 && Number.isFinite(size))) return hit(from, to)
  if (size !== lastSize) {
    lastSize = size
    lastInvSize = 1 / size
    lastHalfSize = size * 0.5
  }
  const half = lastHalfSize
  // Canonical-tile fast path avoids four Math.floor calls for rays staying inside the home tile.
  if (
    from.x >= -half && from.x < half &&
    to.x >= -half && to.x < half &&
    from.z >= -half && from.z < half &&
    to.z >= -half && to.z < half
  ) {
    return hit(from, to)
  }
  const invSize = lastInvSize
  const tx0 = Math.floor(from.x * invSize + .5), tx1 = Math.floor(to.x * invSize + .5)
  const tz0 = Math.floor(from.z * invSize + .5), tz1 = Math.floor(to.z * invSize + .5)
  if (Math.abs(tx1 - tx0) > 64 || Math.abs(tz1 - tz0) > 64) return true
  // Fast path: endpoints stay in the same tile (no seam crossing), zero allocations.
  if (tx0 === tx1 && tz0 === tz1) {
    if (tx0 === 0 && tz0 === 0) return hit(from, to)
    const dx = -tx0 * size, dz = -tz0 * size
    segA.x = from.x + dx; segA.y = from.y; segA.z = from.z + dz
    segB.x = to.x + dx; segB.y = to.y; segB.z = to.z + dz
    return hit(segA, segB)
  }
  cuts.length = 0
  cuts.push(0, 1)
  const dxAll = to.x - from.x
  if (Math.abs(dxAll) >= 1e-8 && tx0 !== tx1) {
    const lo = Math.min(from.x, to.x), hi = Math.max(from.x, to.x)
    const invDx = 1 / dxAll
    for (let edge = (Math.floor(lo * invSize + .5) + .5) * size; edge < hi; edge += size) {
      const t = (edge - from.x) * invDx
      if (t > 1e-8 && t < 1 - 1e-8) cuts.push(t)
    }
  }
  const dzAll = to.z - from.z
  if (Math.abs(dzAll) >= 1e-8 && tz0 !== tz1) {
    const lo = Math.min(from.z, to.z), hi = Math.max(from.z, to.z)
    const invDz = 1 / dzAll
    for (let edge = (Math.floor(lo * invSize + .5) + .5) * size; edge < hi; edge += size) {
      const t = (edge - from.z) * invDz
      if (t > 1e-8 && t < 1 - 1e-8) cuts.push(t)
    }
  }
  if (cuts.length > 2) cuts.sort(compareAsc)
  const dyAll = to.y - from.y
  for (let i = 1; i < cuts.length; i++) {
    const a = cuts[i - 1], b = cuts[i]
    if (b - a <= 1e-8) continue
    const mid = (a + b) * 0.5
    const mx = from.x + dxAll * mid, mz = from.z + dzAll * mid
    const dx = wrapCoord(mx, size) - mx, dz = wrapCoord(mz, size) - mz
    segA.x = from.x + dxAll * a + dx; segA.y = from.y + dyAll * a; segA.z = from.z + dzAll * a + dz
    segB.x = from.x + dxAll * b + dx; segB.y = from.y + dyAll * b; segB.z = from.z + dzAll * b + dz
    if (hit(segA, segB)) return true
  }
  return false
}
