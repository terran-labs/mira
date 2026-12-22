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
  if (!Number.isFinite(start) || !Number.isFinite(count) || start < 0 || count <= 0) return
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

/** A buffer attribute uploaded as a prefix each frame. */
export interface PrefixAttribute extends RangedAttribute {
  readonly array: ArrayBufferView
  readonly itemSize: number
  clearUpdateRanges(): void
  needsUpdate: boolean
}

/** What an attribute last sent: its words, and how many from the start the GPU holds as these. */
interface Sent { view: Uint32Array; copy: Uint32Array; valid: number }
const sentBy = new WeakMap<object, Sent>()

/**
 * Upload the first `count` items of `attribute`, unless they are word for word what it last
 * uploaded (all of its uploads made here): then the GPU already holds them and nothing is sent.
 * A lamp batch rewrites every slot each frame though most lamps' aim and colour hold still: on
 * Archipelago at Cinematic with 9 bots, 4.3 of the lamp and cone uploads a frame were repeats.
 * Compared as bit patterns, so a NaN repeats and a negative zero does not. Returns whether it uploads.
 */
export function uploadChanged(attribute: PrefixAttribute, count: number): boolean {
  if (!Number.isFinite(count) || count <= 0 || !Number.isFinite(attribute.itemSize) || attribute.itemSize <= 0) return false
  const array = attribute.array
  const words = array instanceof Float32Array || array instanceof Uint32Array || array instanceof Int32Array
  const maxLen = words ? (array.byteLength >> 2) : ((array as { length?: number }).length ?? 0)
  const len = Math.min(maxLen, Math.floor(count) * attribute.itemSize)
  if (len <= 0) return false
  let sent = words ? sentBy.get(attribute) : undefined
  if (sent && sent.view.buffer !== array.buffer) sent = undefined
  if (sent && len <= sent.valid) {
    const v = sent.view, c = sent.copy
    let same = true
    for (let i = 0; i < len; i++) if (v[i] !== c[i]) { same = false; break }
    if (same) return false
  }
  attribute.clearUpdateRanges()
  attribute.addUpdateRange(0, len)
  attribute.needsUpdate = true
  if (words) {
    if (!sent) {
      const view = new Uint32Array(array.buffer, array.byteOffset, array.byteLength >> 2)
      sentBy.set(attribute, sent = { view, copy: new Uint32Array(view.length), valid: 0 })
    }
    sent.copy.set(sent.view.subarray(0, len))
    // What lies past this upload is still what the GPU was last sent.
    if (len > sent.valid) sent.valid = len
  }
  return true
}
