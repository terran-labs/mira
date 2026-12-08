/**
 * The heights a world-space batch's content can reach while any of it is alive, for culling its
 * far-side water clone (sideOfSurface.ts WaterHalfExtent).
 *
 * Content is added with the span of heights it can reach over its whole life and the clock time
 * it expires. Spans are kept in buckets by expiry time, so what has expired drops out without a
 * walk over the batch: a bucket whose latest expiry has passed is empty. Two spans landing in one
 * bucket are merged, which only widens it, so the answer is never narrower than the truth.
 */
import type { WaterHalfExtent } from './sideOfSurface'

const SLOTS = 16
/** Seconds of expiry time per bucket: 16 buckets cover eight seconds before two share one. */
const BUCKET = 0.5

export class HeightEnvelope {
  private readonly lo = new Float64Array(SLOTS).fill(Infinity)
  private readonly hi = new Float64Array(SLOTS).fill(-Infinity)
  private readonly until = new Float64Array(SLOTS).fill(-Infinity)
  /** Content added with a span that is not a number makes the extent unknown until it expires. */
  private unknownUntil = -Infinity

  /** Content spanning heights `min` to `max` until clock time `expiry`; `now` is the batch's clock. */
  add(min: number, max: number, expiry: number, now: number): void {
    if (!(min <= max) || !Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(expiry)) {
      this.unknownUntil = Math.max(this.unknownUntil, Number.isFinite(expiry) ? expiry : Infinity)
      return
    }
    const s = ((Math.floor(expiry / BUCKET) % SLOTS) + SLOTS) % SLOTS
    if (this.until[s] < now) {
      this.lo[s] = min; this.hi[s] = max; this.until[s] = expiry
      return
    }
    if (min < this.lo[s]) this.lo[s] = min
    if (max > this.hi[s]) this.hi[s] = max
    if (expiry > this.until[s]) this.until[s] = expiry
  }

  /** The span of everything still alive at `now` into `out`; false when not known. */
  read(now: number, out: { min: number; max: number; empty: boolean }): boolean {
    if (this.unknownUntil >= now) return false
    let lo = Infinity, hi = -Infinity
    for (let s = 0; s < SLOTS; s++) {
      if (this.until[s] < now) continue
      if (this.lo[s] < lo) lo = this.lo[s]
      if (this.hi[s] > hi) hi = this.hi[s]
    }
    out.empty = !(lo <= hi)
    out.min = lo; out.max = hi
    return true
  }

  /** Forget everything: the batch was emptied. */
  clear(): void {
    this.lo.fill(Infinity); this.hi.fill(-Infinity); this.until.fill(-Infinity)
    this.unknownUntil = -Infinity
  }

  /** This envelope as a clone's extent, read at the batch's clock. */
  extent(clock: { value: number }): WaterHalfExtent {
    return { read: out => this.read(clock.value, out) }
  }
}

/**
 * Into `out`, the heights reached by the bounding box of `mesh`'s geometry under its first
 * `count` instance matrices, for a batch placed at the world origin whose far half is chosen by
 * unbent world position (a round world bends in view space: curve.ts applyCurve). A slot hidden by
 * a zero matrix is skipped: it would otherwise pull the range to the origin's height. False
 * (unknown) when a matrix holds a non-finite number.
 */
export function readInstancedHeights(mesh: { geometry: { boundingBox: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null; computeBoundingBox(): void }; instanceMatrix: { array: ArrayLike<number> } }, count: number, out: { min: number; max: number; empty: boolean }): boolean {
  const g = mesh.geometry
  if (!g.boundingBox) g.computeBoundingBox()
  const b = g.boundingBox!
  const cx = (b.min.x + b.max.x) * 0.5, cy = (b.min.y + b.max.y) * 0.5, cz = (b.min.z + b.max.z) * 0.5
  const hx = (b.max.x - b.min.x) * 0.5, hy = (b.max.y - b.min.y) * 0.5, hz = (b.max.z - b.min.z) * 0.5
  const m = mesh.instanceMatrix.array
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < count; i++) {
    const o = i * 16
    const e1 = m[o + 1], e5 = m[o + 5], e9 = m[o + 9]
    if (m[o] === 0 && e1 === 0 && m[o + 2] === 0 && m[o + 4] === 0 && e5 === 0 && m[o + 6] === 0 && m[o + 8] === 0 && e9 === 0 && m[o + 10] === 0) continue
    const y = e1 * cx + e5 * cy + e9 * cz + m[o + 13]
    const r = Math.abs(e1) * hx + Math.abs(e5) * hy + Math.abs(e9) * hz
    if (!Number.isFinite(y) || !Number.isFinite(r)) return false
    if (y - r < lo) lo = y - r
    if (y + r > hi) hi = y + r
  }
  out.empty = !(lo <= hi)
  out.min = lo; out.max = hi
  return true
}
