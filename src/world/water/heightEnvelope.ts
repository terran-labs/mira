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
