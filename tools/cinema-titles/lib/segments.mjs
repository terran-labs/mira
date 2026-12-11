// The episode's titles as segments: each stretch of the cut where something is on screen, with the
// frames it covers and a key that names its picture. A segment is rendered to its own alpha clip
// (lib/fast.mjs); a clip already on disk under the same key is not rendered again. Pure functions,
// so they are tested without a browser (segments.test.mjs).
import { createHash } from 'node:crypto'

/** The frames an item is on screen for: frame i shows time i / fps, and an item shows from its `in` up to its `out`. */
function framesOf(item, fps, last) {
  const first = Math.max(0, Math.ceil((item.in - 1e-6) * fps - 1e-9))
  const end = Math.min(last, Math.ceil(item.out * fps - 1e-9))
  return [first, end]
}

/**
 * Split an episode's items (timeline.mjs episodeItems) into segments. Each item is its own segment
 * unless two are on screen together, which share one. Stretches with nothing on screen belong to
 * no segment, so no frame is made for them. `start` and `duration` are seconds of the cut.
 */
export function segmentsOf(items, fps, duration) {
  const last = Math.round(duration * fps)
  const spans = items.map((item, index) => { const [first, end] = framesOf(item, fps, last); return { first, end, items: [index] } })
    .filter((s) => s.end > s.first).sort((a, b) => a.first - b.first)
  const out = []
  for (const s of spans) {
    const prev = out[out.length - 1]
    if (prev && s.first < prev.end) { prev.end = Math.max(prev.end, s.end); prev.items.push(...s.items) } else out.push({ ...s })
  }
  return out.map((s, index) => ({ index, first: s.first, frames: s.end - s.first, start: s.first / fps, duration: (s.end - s.first) / fps,
    items: s.items, kind: [...new Set(s.items.map((i) => items[i].kind))].join('+') }))
}

const round = (x) => Math.round(x * 1e4) / 1e4
/** An item with its times counted from `origin`, so a segment that only moves in the cut keeps its key. */
function relative(item, origin) {
  return { ...item, in: round(item.in - origin), out: round(item.out - origin),
    words: item.words?.map((w) => Number.isFinite(w.at) ? { ...w, at: round(w.at - origin) } : w) }
}

/**
 * The key of a segment's picture: everything that decides its pixels. Its own items (words, their
 * times from the segment's start, placement, style, logo), the words of any sung line it shares a
 * size with (the halves of one line set at one size), the frame size and rate, the beat, and the
 * renderer's version (a hash of the page's script, style, fonts and wordmark). Change any of them
 * and the key changes; change another segment and it does not.
 */
export function segmentKey(segment, items, { width, height, fps, beat, renderer }) {
  const own = segment.items.map((i) => relative(items[i], segment.start))
  const groups = new Set(segment.items.map((i) => items[i]).filter((it) => it.kind === 'lyric').map((it) => it.group ?? it.section ?? ''))
  const mates = items.filter((it, i) => it.kind === 'lyric' && groups.has(it.group ?? it.section ?? '') && !segment.items.includes(i))
    .map((it) => it.words.map((w) => w.text).join(' '))
  const body = JSON.stringify({ renderer, width, height, fps, beat: round(beat), frames: segment.frames, own, mates })
  return createHash('sha256').update(body).digest('hex').slice(0, 16)
}

/**
 * A layer of a segment as parts, from the page's scan of it (one number a frame: 0 where the layer
 * shows nothing, otherwise a count that goes up when the picture changes). A picture held for
 * `hold` frames or more is a still, made once and shown for its length; the rest are clips of
 * consecutive frames; where nothing shows there is no part. Each part: { still, first, frames }.
 */
export function partsOf(scan, hold = 4) {
  const parts = []
  let clip = null
  const flush = () => { if (clip) { parts.push(clip); clip = null } }
  for (let i = 0; i < scan.length;) {
    let j = i + 1
    while (j < scan.length && scan[j] === scan[i]) j++
    if (scan[i] === 0) flush()
    else if (j - i >= hold) { flush(); parts.push({ still: true, first: i, frames: j - i }) }
    else if (clip) clip.frames += j - i
    else clip = { still: false, first: i, frames: j - i }
    i = j
  }
  flush()
  return parts
}
