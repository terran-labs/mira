// Invariants of the weekly edit that would ship a broken video or a bad request if they failed.
// Pure: no ffmpeg, no network, no npm dependencies, no Python. This file matches the root
// `npm run test:tools` glob, which tools/release.sh runs, so a release must pass it on a checkout where
// the video tooling was never installed. Import only modules built on Node's own APIs (plan, elevenlabs,
// paths); a test that needs resvg, ffmpeg, the venv or media belongs in another file outside that glob.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normaliseEdit, planCut, planManual } from './lib/plan.mjs'
import { buildRequest, fitStructure, parseMultipart, loadBrief, SECTION_MS, MAX_TRACK_MS } from './lib/elevenlabs.mjs'
import { isoWeek, rangeText } from './lib/paths.mjs'

// A steady 120 BPM track of 180 s with a big hit at 32 s and another at 96 s.
function analysis() {
  const beats = Array.from({ length: 360 }, (_, i) => i * 0.5)
  return {
    duration: 180, bpm: 120, beats, downbeats: beats.filter((_, i) => i % 4 === 0),
    energy: beats.map(t => Math.min(1, t / 150)),
    sections: [], hits: [{ t: 32, score: 1 }, { t: 96, score: 0.9 }],
  }
}
function edit() {
  const shots = Array.from({ length: 24 }, (_, i) => ({ id: `s${i}`, clip: `clips/c${i % 6}.mov`, speed: i % 3 ? 1 : 0.5, transition: ['cut', 'dissolve', 'dip'][i % 3] }))
  return normaliseEdit({ shots, cuts: { long: { duration: 150, shots: shots.map(s => s.id) }, teaser: { duration: 15, shots: shots.slice(0, 8).map(s => s.id) } } }, '/tmp/week')
}
const clipDurations = e => new Map([...e.shots.values()].map(s => [s.clipPath, 9]))

for (const cut of ['long', 'teaser']) {
  test(`${cut}: segments tile the timeline exactly, frame aligned, ending on the end card`, () => {
    const e = edit()
    const plan = planCut(e.cuts[cut], analysis(), clipDurations(e))
    const fps = plan.format.fps
    assert.equal(plan.segments[0].start, 0)
    for (let k = 1; k < plan.segments.length; k++) assert.equal(plan.segments[k].start, plan.segments[k - 1].end, `gap or overlap before segment ${k}`)
    assert.equal(plan.segments.at(-1).end, plan.duration)
    assert.ok(plan.segments.at(-1).card)
    for (const s of plan.segments) {
      assert.ok(Math.abs(s.start * fps - Math.round(s.start * fps)) < 1e-6, 'start off the frame grid')
      assert.equal(s.frames, Math.round(s.renderLength * fps))
      if (!s.card) assert.ok((s.srcStart + s.renderLength * s.speed) <= 9 + 1e-6, `segment ${s.shot.id} needs more footage than its clip has`)
    }
    if (cut === 'teaser') assert.equal(plan.duration, 15)
    else assert.ok(plan.duration >= 120 && plan.duration <= 180)
  })
}

test('the title lands on the biggest hit, with a cut on it', () => {
  const e = edit()
  const long = planCut(e.cuts.long, analysis(), clipDurations(e))
  assert.equal(long.titleAt, 32)
  assert.ok(long.segments.some(s => s.start === 32), 'no cut on the hit')
  const teaser = planCut(e.cuts.teaser, analysis(), clipDurations(e))
  assert.equal(teaser.musicIn + teaser.titleAt, 32)
})

test('an edit description with problems lists every one', () => {
  assert.throws(() => normaliseEdit({ shots: [{ id: 'a', clip: 'x.mov', transition: 'slide', speed: 0 }, { id: 'a' }], cuts: { long: { shots: ['nope'] } } }, '/tmp'),
    e => /slide/.test(e.message) && /speed/.test(e.message) && /duplicate/.test(e.message) && /unknown shot "nope"/.test(e.message))
})

for (const template of ['upbeat-edm.v1', 'melodic-trance.v1', 'japanese-lofi.v1', 'soviet-sawtooth.v1']) {
  test(`${template}: every request stays inside the documented limits and is instrumental`, () => {
    for (const seconds of [15, 150, 400]) for (const model of ['music_v2_5', 'music_v1']) {
      const brief = { ...loadBrief({ template }, '/tmp'), model }
      const req = buildRequest(brief, seconds)
      const ms = req.sections.map(s => s.ms)
      for (const m of ms) assert.ok(m >= SECTION_MS[0] && m <= SECTION_MS[1], `${template} ${seconds}s: section ${m} ms`)
      assert.ok(ms.reduce((a, b) => a + b, 0) <= MAX_TRACK_MS)
      const plan = req.body.composition_plan
      if (model === 'music_v1') assert.ok(plan.negative_global_styles.includes('vocals') && plan.sections.every(s => s.lines.length === 0))
      else assert.ok(plan.chunks.every(c => c.negative_styles.includes('vocals') && /^\[[^\]]+\]$/.test(c.text)))
      assert.equal(JSON.stringify(req.body).includes('xi-api-key'), false)
    }
  })
}

test('section lengths follow the edit length', () => {
  const brief = loadBrief({ template: 'upbeat-edm.v1' }, '/tmp')
  const total = fitStructure(brief, 150).reduce((s, x) => s + x.ms, 0) / 1000
  assert.ok(Math.abs(total - 150) <= (4 * 240) / brief.tempo + 1, `got ${total} s`)
})

test('private or identifying text is refused before anything is sent', () => {
  const brief = { ...loadBrief({ template: 'upbeat-edm.v1' }, '/tmp'), mood: ['upbeat', 'for the Mira trailer'] }
  assert.throws(() => buildRequest(brief, 60), /must not be sent/)
  assert.throws(() => buildRequest({ ...loadBrief({ template: 'upbeat-edm.v1' }, '/tmp'), traits: ['see https://example.com'] }, 60), /must not be sent/)
})

test('a multipart reply yields its JSON and its audio byte for byte', () => {
  const audio = Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x0d, 0x0a, 0x2d, 0x2d, 0x01, 0x02])
  const json = Buffer.from(JSON.stringify({ song_metadata: { title: 't' } }))
  const b = 'XyZ123'
  const body = Buffer.concat([Buffer.from(`--${b}\r\nContent-Type: application/json\r\n\r\n`), json, Buffer.from(`\r\n--${b}\r\nContent-Type: audio/mpeg\r\n\r\n`), audio, Buffer.from(`\r\n--${b}--\r\n`)])
  const parts = parseMultipart(body, `multipart/mixed; boundary=${b}`)
  assert.equal(parts.length, 2)
  assert.deepEqual(JSON.parse(parts[0].body.toString()), { song_metadata: { title: 't' } })
  assert.ok(parts[1].body.equals(audio))
})

test('ISO weeks and their date text', () => {
  assert.equal(isoWeek(new Date(2026, 11, 9)), '2026-W50')
  assert.equal(rangeText('2026-W50'), '7 to 13 December 2026')
  assert.equal(rangeText('2026-W53'), '28 December 2026 to 3 January 2027')
})

// A hand-cut timeline placed on music times, as week 50 was cut.
function manualEdit(overrides = {}) {
  return normaliseEdit({
    shots: [{ id: 'a', clip: 'clips/a.mov' }, { id: 'b', clip: 'clips/b.mov' }, { id: 'c', clip: 'clips/c.mov' }],
    cuts: { long: { musicIn: 100, until: 120, timeline: [
      { shot: 'a', in: 1, at: 100 },
      { card: 'opening', at: 104 },
      { shot: 'b', in: 0.5, at: 107, transition: 'dip', transitionLength: 0.8, chapter: 'New ground', lower: 'A label' },
      { card: 'chapter', text: 'Other worlds', at: 112, transition: 'dip', transitionLength: 0.6 },
      { shot: 'c', in: 0.3, at: 113.5, transition: 'dissolve', transitionLength: 0.6, ...overrides },
      { card: 'end', at: 117, transition: 'dip' },
    ] } },
  }, '/tmp/week')
}
const tenSeconds = e => new Map([...e.shots.values()].map(s => [s.clipPath, 10]))

test('a hand cut tiles the timeline and puts every cut where its music time says', () => {
  const e = manualEdit()
  const plan = planManual(e.cuts.long, tenSeconds(e))
  assert.equal(plan.duration, 20)
  assert.deepEqual(plan.segments.map(s => s.start), [0, 4, 7, 12, 13.5, 17])
  for (let k = 1; k < plan.segments.length; k++) assert.equal(plan.segments[k].start, plan.segments[k - 1].end)
  // A dissolve borrows half its length of footage before the in point.
  const c = plan.segments[4]
  assert.ok(Math.abs(c.srcStart - (0.3 - 0.3)) < 1e-9)
  assert.deepEqual(plan.titles.map(t => t.kind).sort(), ['chapter', 'chapter', 'end', 'lower', 'opening'])
})

test('a hand cut that needs more footage than a clip has is refused', () => {
  const e = manualEdit({ in: 0.1 })
  assert.throws(() => planManual(e.cuts.long, tenSeconds(e)), /needs 0.20 s of footage before in 0.1/)
  const short = new Map([...e.shots.values()].map(s => [s.clipPath, 3]))
  assert.throws(() => planManual(manualEdit().cuts.long, short), /not enough footage/)
})
