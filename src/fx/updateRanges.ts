/**
 * Marking part of a buffer attribute for upload, one range per run of neighbouring writes.
 *
 * three uploads every range of `attribute.updateRanges` with its own GPUQueue.writeBuffer, and
 * each call costs about 0.04 ms of queue work on a phone GPU (measured on a Pixel 11 Pro,
 * src/core/writeBufferCoalesce.ts), whatever its size. A particle or ribbon batch writes one
 * ring slot at a time, and the slots written in a frame are neighbours: twenty sparks born are
 * twenty adjacent ranges and twenty calls per attribute. Folding a range into a recent one when
 * they touch or overlap uploads exactly the same bytes in one call.
 */
export interface RangedAttribute {
  readonly updateRanges: { start: number; count: number }[]
  addUpdateRange(start: number, count: number): void
}

/** How many of the latest ranges a new one may join: writes from a few interleaved streams (one ribbon's new quads and its last quad's end) each keep their run. */
const LOOK_BACK = 8

/** Mark `count` items from `start` of `attribute` for upload, joined to a recent range when they touch or overlap. */
export function markRange(attribute: RangedAttribute, start: number, count: number): void {
  const ranges = attribute.updateRanges
  const end = start + count
  for (let k = ranges.length - 1, stop = Math.max(0, ranges.length - LOOK_BACK); k >= stop; k--) {
    const r = ranges[k], rEnd = r.start + r.count
    if (start <= rEnd && end >= r.start) {
      const from = start < r.start ? start : r.start
      r.count = (end > rEnd ? end : rEnd) - from
      r.start = from
      return
    }
  }
  attribute.addUpdateRange(start, count)
}
