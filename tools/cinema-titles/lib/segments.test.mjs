import { test } from 'node:test'
import assert from 'node:assert/strict'
import { segmentKey, segmentsOf } from './segments.mjs'

// Bugs caught: frames rendered for stretches with nothing on screen; a clip reused after its words,
// size or the renderer changed; every clip rendered again when only the closing card changed.
const ITEMS = [
  { kind: 'opening', in: 1, out: 3, words: [{ text: 'Hello', at: 1 }] },
  { kind: 'lyric', in: 5, out: 6, group: 'drift:0', words: [{ text: 'One', at: 5.1 }] },
  { kind: 'lyric', in: 6, out: 7.5, group: 'drift:0', words: [{ text: 'two', at: 6.2 }] },
  { kind: 'end', in: 10, out: 20, words: [{ text: 'Thanks' }], url: 'Mira.cc', domainStyle: 'pastel' },
]
const SIZE = { width: 1920, height: 1080, fps: 30, beat: 0.5, renderer: 'r1' }

test('segments cover only what is on screen, one per item, in frames of the cut', () => {
  const segs = segmentsOf(ITEMS, 30, 20)
  assert.deepEqual(segs.map((s) => [s.kind, s.first, s.frames]), [['opening', 30, 60], ['lyric', 150, 30], ['lyric', 180, 45], ['end', 300, 300]])
  assert.equal(segs.reduce((n, s) => n + s.frames, 0), 435, 'not the 600 frames of the whole cut')
  assert.equal(segs[3].start, 10); assert.equal(segs[3].duration, 10)
  // Two items on screen together share a segment; an item past the cut's end makes none.
  const both = segmentsOf([{ kind: 'label', in: 1, out: 4 }, { kind: 'lyric', in: 3, out: 5 }, { kind: 'end', in: 30, out: 40 }], 30, 20)
  assert.deepEqual(both.map((s) => [s.kind, s.first, s.frames]), [['label+lyric', 30, 120]])
})

test('a segment\'s key changes with its own picture and nothing else', () => {
  const segs = segmentsOf(ITEMS, 30, 20)
  const keys = segs.map((s) => segmentKey(s, ITEMS, SIZE))
  assert.equal(new Set(keys).size, 4)
  // Only the closing card changed: only its key changes.
  const restyled = ITEMS.map((it) => it.kind === 'end' ? { ...it, domainStyle: 'underline' } : it)
  const after = segmentsOf(restyled, 30, 20).map((s) => segmentKey(s, restyled, SIZE))
  assert.deepEqual(after.slice(0, 3), keys.slice(0, 3)); assert.notEqual(after[3], keys[3])
  // Size, rate and renderer version each change every key.
  for (const other of [{ ...SIZE, width: 3840, height: 2160 }, { ...SIZE, renderer: 'r2' }]) {
    segs.forEach((s, i) => assert.notEqual(segmentKey(s, ITEMS, other), keys[i]))
  }
  // A segment that only moves in the cut keeps its key.
  const moved = ITEMS.map((it) => it.kind === 'opening' ? { ...it, in: 2, out: 4, words: [{ text: 'Hello', at: 2 }] } : it)
  assert.equal(segmentKey(segmentsOf(moved, 30, 20)[0], moved, SIZE), keys[0])
  // The halves of one sung line share a size, so a change to one half re-renders the other.
  const reworded = ITEMS.map((it, i) => i === 2 ? { ...it, words: [{ text: 'two and a great deal more', at: 6.2 }] } : it)
  assert.notEqual(segmentKey(segmentsOf(reworded, 30, 20)[1], reworded, SIZE), keys[1])
})

// Bug caught: every frame of a held title rendered and encoded, though the picture does not change.
test('a held picture is one still, changing frames are a clip, and nothing is made where nothing shows', async () => {
  const { partsOf } = await import('./segments.mjs')
  //            nothing  moving   held (6 frames)   moving  nothing  short hold joins the clip
  const scan = [0, 0, 1, 2, 3, 4, 4, 4, 4, 4, 4, 5, 6, 0, 7, 7, 8]
  assert.deepEqual(partsOf(scan), [
    { still: false, first: 2, frames: 3 }, { still: true, first: 5, frames: 6 }, { still: false, first: 11, frames: 2 }, { still: false, first: 14, frames: 3 }])
  assert.equal(partsOf(scan).reduce((n, p) => n + p.frames, 0), scan.filter((x) => x).length, 'every shown frame is in exactly one part')
  assert.deepEqual(partsOf([0, 0, 0]), [])
})
