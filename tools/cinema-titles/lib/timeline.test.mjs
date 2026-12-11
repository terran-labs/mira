import { test } from 'node:test'
import assert from 'node:assert/strict'
import { beatGrid, episodeItems, parseLyrics, readWordTimings, splitLine, sungLines, timeOf, wordsOf } from './timeline.mjs'

// Bugs caught: titles off the music (beats not shifted to the cut, a bar reference that lands
// wrong); a sung line shown before or after it is sung, or over the closing card; a missing timing
// file leaving the captions blank; more than one sung line on screen at once.

const LYRICS = `(L2) bouncy
[intro] 0.00 to 4.00 s (calm)
Up above the weather
Easy on the throttle
  facts: cold open

[drift] 4.00 to 8.00 s (lift)
I dug a bunch of caverns
Bring your headlights for hide and seek
  facts: caves
`

test('beats come from the analysis, shifted to the cut, and bars name downbeats', () => {
  const g = beatGrid({ musicIn: 8 }, { beats: [8, 8.5, 9, 9.5, 10, 10.5], downbeats: [8, 10] })
  assert.deepEqual(g.beats.slice(0, 3), [0, 0.5, 1])
  assert.equal(timeOf({ bar: 1 }, g), 2)
  assert.equal(timeOf({ beat: 2, plus: 0.1 }, g), 1.1)
  assert.equal(g.beat, 0.5)
})

test('sung lines follow their word timings, one at a time, inside their section', () => {
  const g = beatGrid({ bpm: 120 }, null, 10)
  const timings = readWordTimings({ words: [
    { word: 'I', start_ms: 4100 }, { word: 'dug', start_ms: 4300 }, { word: 'a', start_ms: 4500 }, { word: 'bunch', start_ms: 4700 },
    { word: 'of', start_ms: 4900 }, { word: 'caverns', start_ms: 5100, end_ms: 5500 },
    { word: 'Bring', start_ms: 6000 }, { word: 'your', start_ms: 6200 }, { word: 'headlights', start_ms: 6400 }, { word: 'for', start_ms: 6800 },
    { word: 'hide', start_ms: 7000 }, { word: 'and', start_ms: 7200 }, { word: 'seek', start_ms: 7400, end_ms: 9900 }] })
  const lines = sungLines(parseLyrics(LYRICS).filter((s) => s.name === 'drift'), timings, g)
  assert.equal(lines.length, 2)
  assert.ok(lines.every((l) => l.timed))
  assert.equal(lines[0].words[1].at, 4.3)
  assert.ok(lines[0].out <= lines[1].in, 'never two sung lines at once')
  assert.ok(lines[1].out <= 8, 'never past the section, where the closing card may start')
  assert.equal(lines[1].words.at(-1).emph, true, 'the punchline\'s last word')
})

test('a missing timing file falls back to the section start, on the beat', () => {
  const g = beatGrid({ bpm: 120 }, null, 10)
  const lines = sungLines(parseLyrics(LYRICS), [], g)
  assert.equal(lines.length, 4)
  assert.ok(lines.every((l) => !l.timed))
  assert.equal(lines[0].words[0].at, 0)
  assert.equal(lines[2].words[0].at, 4)
  for (let i = 1; i < lines.length; i++) assert.ok(lines[i - 1].out <= lines[i].in)
})

// Bug caught: the owner's name anywhere but the closing card's credit (his choice, 10 December 2026).
test('an episode has its opening, its lines and the closing card, with a name only in the credit', () => {
  const g = beatGrid({ bpm: 120 }, null, 20)
  const copy = { opening: 'Hello there', marker: 'Four weeks in', features: { caverns: 'Caverns.' }, close: 'That is the week.', small: 'mira.cc · Free', credit: 'An Aubrey Falconer project' }
  const items = episodeItems({ duration: 20, opening: { in: 0, out: 2 }, lines: [{ feature: 'caverns', in: 2, out: 6, avoid: { '9x16': [0, 0, 1, 0.5] } }], end: { in: { bar: 3 } } },
    copy, g, { name: '9x16' })
  assert.deepEqual(items.map((i) => i.kind), ['opening', 'label', 'end'])
  assert.deepEqual(items[1].avoid, [0, 0, 1, 0.5])
  assert.equal(items[2].url, 'mira.cc'); assert.equal(items[2].small, 'Free'); assert.equal(items[2].out, 20)
  assert.equal(items[2].credit, 'An Aubrey Falconer project')
  assert.ok(!JSON.stringify(items.map((i) => ({ ...i, credit: undefined }))).match(/signature|Aubrey|Falconer/i))
  assert.equal(episodeItems({ duration: 20, opening: false, end: { in: 10, credit: false } }, copy, g, { name: '16x9' })[0].credit, null)
})

test('a section picked on its own finds its words in the whole song\'s timings', () => {
  const g = beatGrid({ bpm: 120 }, null, 10)
  const timings = readWordTimings({ metadata: { words_timestamps: [
    ...'Up above the weather Easy on the throttle'.split(' ').map((w, i) => ({ word: w, start_ms: 200 + i * 300, end_ms: 400 + i * 300 })),
    ...'I dug a bunch of caverns'.split(' ').map((w, i) => ({ word: w, start_ms: 4100 + i * 200, end_ms: 4250 + i * 200 })),
    ...'Bring your headlights for hide and seek'.split(' ').map((w, i) => ({ word: w, start_ms: 6000 + i * 200, end_ms: 6150 + i * 200 })),
  ] } })
  const lines = sungLines(parseLyrics(LYRICS).filter((s) => s.name === 'drift'), timings, g)
  assert.ok(lines.every((l) => l.timed))
  assert.equal(lines[0].words[0].at, 4.1)
})

// Bug caught: a closing card that can only sit centred, landing its small line on a subject in the
// middle or lower middle of the closing clip.
test('the closing card is centred by default and takes an anchor and a rectangle to avoid', () => {
  const g = beatGrid({ bpm: 120 }, null, 20)
  const copy = { opening: 'Hi', marker: 'Episode 1', features: {}, close: 'That is the week.', small: 'mira.cc · Free' }
  const plain = episodeItems({ duration: 20, opening: false, end: { in: 10 } }, copy, g, { name: '16x9' })
  assert.equal(plain[0].anchor, 'center'); assert.equal(plain[0].avoid, null)
  const moved = episodeItems({ duration: 20, opening: false, end: { in: 10, anchor: { '9x16': 'top' }, avoid: { '9x16': [0.1, 0.5, 0.8, 0.4] } } }, copy, g, { name: '9x16' })
  assert.equal(moved[0].anchor, 'top'); assert.deepEqual(moved[0].avoid, [0.1, 0.5, 0.8, 0.4])
  // Bug caught: a centred card back on the horizon (the owner raised it by a wordmark height, 11 December 2026).
  assert.equal(plain[0].raise, 1)
  assert.equal(episodeItems({ duration: 20, opening: false, end: { in: 10, raise: { '9x16': 0.5 } } }, copy, g, { name: '9x16' })[0].raise, 0.5)
  assert.equal(episodeItems({ duration: 20, opening: false, end: { in: 10, raise: 0 } }, copy, g, { name: '16x9' })[0].raise, 0)
})

// Bugs caught: a caption showing the lyric sheet's pause marks ("TAKING IT ALL... SLOW"); an opening
// that cannot go without its sentence; a closing card that cannot be centred in the sky of its shot.
test('captions carry no ellipsis; the opening sentence and the closing band are settings', () => {
  const g = beatGrid({ bpm: 120 }, null, 20)
  const lines = sungLines(parseLyrics('[aurora] 0.00 to 8.00 s\nQuiet little planet,\ntaking it all... slow.\nand on\u2026 and on\n'), [], g)
  assert.deepEqual(lines.map((l) => l.words.map((w) => w.text).join(' ')), ['Quiet little planet,', 'taking it all slow.', 'and on and on'])
  const copy = { opening: 'Hello there', marker: 'Four weeks in', features: {}, close: 'Bye.', small: 'Mira.cc \u00b7 Free' }
  const bare = episodeItems({ duration: 20, opening: { in: 0, out: 2, sentence: false }, end: { in: 10, band: [0, 0.74] } }, copy, g, { name: '16x9' })
  assert.deepEqual(bare[0].words, []); assert.equal(bare[0].marker, 'Four weeks in')
  assert.deepEqual(bare[1].band, [0, 0.74])
  const plain = episodeItems({ duration: 20, opening: { in: 0, out: 2 }, end: { in: 10, band: { '9x16': [0, 0.6] } } }, copy, g, { name: '16x9' })
  assert.equal(plain[0].words.length, 2); assert.equal(plain[1].band, null)
  // The horizon and the subject differ between the wide and tall crops of one shot: band and credits are set per format.
  const tall = episodeItems({ duration: 20, opening: false, end: { in: 10, band: { '16x9': [0, 0.74], '9x16': [0, 0.84] }, credits: { '9x16': { y: 0.89 } } } }, copy, g, { name: '9x16' })
  assert.deepEqual(tall[0].band, [0, 0.84]); assert.deepEqual(tall[0].creditsAt, { y: 0.89 })
  assert.equal(episodeItems({ duration: 20, opening: false, end: { in: 10, credits: { '9x16': { y: 0.89 } } } }, copy, g, { name: '16x9' })[0].creditsAt, null)
  assert.deepEqual(episodeItems({ duration: 20, opening: false, end: { in: 10, credits: { layout: 'left' } } }, copy, g, { name: '16x9' })[0].creditsAt, { layout: 'left' })
})

// Bug caught: a long sung line set small in the narrow 9:16 frame; or its halves on screen together.
test('a long sung line is split in two for 9:16, one half after the other', () => {
  const words = 'Bring your headlights, it is too dark in there for hide and seek'.split(' ').map((text, i) => ({ text, at: 10 + i * 0.25 }))
  const parts = splitLine(words, 7, 9.9, 14)
  assert.equal(parts.length, 2)
  assert.equal(parts[0].words.at(-1).text, 'dark', 'split at the middle when no comma is near it')
  const comma = 'One two three four five, six seven eight nine ten'.split(' ').map((text, i) => ({ text, at: i }))
  assert.equal(splitLine(comma, 7, 0, 12)[0].words.at(-1).text, 'five,', 'after a comma near the middle')
  assert.ok(parts[0].out <= parts[1].in, 'never both halves at once')
  assert.equal(parts[1].out, 14)
  assert.equal(splitLine(words.slice(0, 6), 7, 9.9, 14).length, 1)
})

// Bug caught: the chosen opening breaking mid-phrase ("caverns, a / submarine").
test('a line marked with | breaks only at its marks', () => {
  const w = wordsOf('This week I built caverns, | a submarine | and Mars.')
  assert.deepEqual(w.map((x) => x.text).join(' '), 'This week I built caverns, a submarine and Mars.')
  assert.deepEqual(w.filter((x) => !x.glue).map((x) => x.text), ['caverns,', 'submarine', 'Mars.'])
  assert.ok(wordsOf('Plain words here').every((x) => !x.glue))
})
