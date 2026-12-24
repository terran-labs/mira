// node --test tools/cinema-previs/previs.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cameraLanes, moveKey, sceneKeys, sceneSpan } from './lib/adapter.mjs'
import { gameScale, lineAt, placement, readWords, recordedOfSim, shotInOut, simOfRecorded, songToTimeline, sungLines, timelineToSong } from './lib/song.mjs'
import { parseYaml, setTimelineValue } from './lib/yaml-lite.mjs'
import { readFilm } from './lib/film.mjs'
import { readScene } from '../lib/cinema-scene.mjs'

const oneShot = {
  name: 'one', duration: 8, lead: 2, preroll: 2,
  camera: { type: 'follow', subject: 'player', keys: [{ t: 0, offset: [0, 1, 5] }, { t: 4, offset: [0, 2, 6] }, { t: 8, offset: [0, 3, 7] }] },
  bots: { bots: 1, cues: [{ t: 0, bot: 0, place: { at: [0, 0] } }, { t: 1, bot: 0, do: 'waypoints', points: [[10, 10]] }] },
  input: [{ at: 0.5, code: 'Space', down: true }],
  axes: [{ at: 0, z: 0.5 }, { at: 3, z: 1 }],
}
const twoShots = { name: 'two', duration: 10, camera: { shots: [{ at: 0, type: 'free', keys: [{ t: 0, position: [0, 0, 0], target: [1, 0, 0] }] }, { at: 5, type: 'track', subject: 0, keys: [{ t: 0, position: [1, 1, 1] }, { t: 2, position: [2, 2, 2] }] }] } }

test('every timed key is on the timeline, camera keys offset by their shot', () => {
  const keys = sceneKeys(oneShot)
  assert.deepEqual(keys.map((k) => k.id), ['camera/0/0', 'camera/0/1', 'camera/0/2', 'cues/0', 'cues/1', 'input/0', 'axes/0', 'axes/1'])
  const two = sceneKeys(twoShots).filter((k) => k.row === 'camera')
  assert.deepEqual(two.map((k) => k.t), [0, 5, 7])
  assert.equal(sceneSpan(oneShot), 10)
})

test('moving a key writes its own field in the file shape, and keeps camera keys in order', () => {
  const moved = moveKey(twoShots, 'camera/1/1', 6.234)
  assert.equal(moved.camera.shots[1].keys[1].t, 1.23)
  assert.equal(twoShots.camera.shots[1].keys[1].t, 2, 'the original is untouched')
  // Past the next key: held just before it. Before the shot: held just after the previous key.
  assert.equal(moveKey(oneShot, 'camera/0/1', 20).camera.keys[1].t, 7.99)
  assert.equal(moveKey(oneShot, 'camera/0/1', -3).camera.keys[1].t, 0.01)
  assert.equal(moveKey(oneShot, 'cues/1', 2.5).bots.cues[1].t, 2.5)
  assert.equal(moveKey(oneShot, 'input/0', 1).input[0].at, 1)
  assert.equal(moveKey(oneShot, 'axes/1', 4).axes[1].at, 4)
  assert.throws(() => moveKey(oneShot, 'camera/3/0', 1), /No key/)
  // A moved scene still reads.
  readScene(moveKey(oneShot, 'axes/1', 4))
})

test('song placement: timeline and song times invert, in and out from the shot list', () => {
  const p = placement(oneShot, { at: 45.27, in: 5.9, speed: 0.999, out: 53.85 })
  const [tin, tout] = shotInOut(p)
  assert.ok(Math.abs(tin - (2 + 5.9)) < 1e-9)
  assert.ok(Math.abs(timelineToSong(p, tin) - 45.27) < 1e-9)
  assert.ok(Math.abs(timelineToSong(p, tout) - 53.85) < 1e-9)
  assert.ok(Math.abs(songToTimeline(p, timelineToSong(p, 3.3)) - 3.3) < 1e-9)
  // No shot list: the whole recorded clip from song time 0.
  const d = placement(oneShot)
  assert.deepEqual(shotInOut(d), [2, 10])
})

test('sung lines from word timings: split on pauses and sentence ends, shown until the next line', () => {
  const raw = { metadata: { words_timestamps: [
    { word: 'Up', start_ms: 6500, end_ms: 6700 }, { word: 'above', start_ms: 6740, end_ms: 7180 }, { word: 'it.', start_ms: 7200, end_ms: 7400 },
    { word: 'Then', start_ms: 7500, end_ms: 7700 }, { word: 'down', start_ms: 7750, end_ms: 8000 },
    { word: 'later', start_ms: 9000, end_ms: 9300 },
  ] } }
  assert.equal(readWords(raw).length, 6)
  const lines = sungLines(raw)
  assert.deepEqual(lines.map((l) => l.text), ['Up above it.', 'Then down', 'later'])
  assert.equal(lines[0].end, 7.45, 'held to just before the next line')
  assert.equal(lines[1].end, 8.4, 'held 0.4 s after its last word')
  assert.equal(lineAt(lines, 7.0).text, 'Up above it.')
  assert.equal(lineAt(lines, 8.6), null)
  assert.deepEqual(sungLines({ lines: [{ text: 'all... slow', start: 1, end: 2 }] }).map((l) => l.text), ['all slow'])
})

test('yaml-lite reads an edit description as the edit tools write it', () => {
  const doc = parseYaml(`# a comment
version: 1
music:
  source: file
  file: music/song.wav   # trailing comment
shots:
  - id: cold-sunrise
    clip: drafts/a-draft.mp4
  - id: "quoted: id"
    clip: 'b # not a comment.mp4'
cuts:
  long:
    musicIn: 0
    until: 111.24
    captions: []
    copy: { weekLabel: "This week", dateText: Week 50 }
    timeline:
      - shot: cold-sunrise
        in: 0
        speed: 0.999
        at: 0
      - { card: opening, at: 7.5 }
      - shot: quoted: id
        at: 28.19
        transition: cut
`)
  assert.equal(doc.music.file, 'music/song.wav')
  assert.equal(doc.shots[1].id, 'quoted: id')
  assert.equal(doc.shots[1].clip, 'b # not a comment.mp4')
  assert.deepEqual(doc.cuts.long.captions, [])
  assert.deepEqual(doc.cuts.long.copy, { weekLabel: 'This week', dateText: 'Week 50' })
  assert.deepEqual(doc.cuts.long.timeline[0], { shot: 'cold-sunrise', in: 0, speed: 0.999, at: 0 })
  assert.deepEqual(doc.cuts.long.timeline[1], { card: 'opening', at: 7.5 })
  assert.equal(doc.cuts.long.timeline[2].at, 28.19)
})

test('a film ties each shot to its scene through the capture record beside the clip', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'previs-'))
  try {
    const week = join(dir, 'week'), scenes = join(dir, 'scenes')
    await mkdir(join(week, 'drafts'), { recursive: true }); await mkdir(join(scenes, 'w50'), { recursive: true })
    await writeFile(join(scenes, 'w50', 'one.json'), JSON.stringify({ ...oneShot, name: 'w50-one' }))
    await writeFile(join(week, 'drafts', 'w50-one-1-draft.json'), JSON.stringify({ scene: { name: 'w50-one', file: '/nowhere/one.json' } }))
    await writeFile(join(week, 'drafts', 'w50-gone-1-draft.json'), JSON.stringify({ scene: { name: 'w50-gone', file: '/nowhere/gone.json', duration: 3, camera: {} } }))
    await writeFile(join(week, 'shots.yaml'), `music:\n  file: music/song.wav\nshots:\n  - id: one\n    clip: drafts/w50-one-1-draft.mp4\n  - id: gone\n    clip: drafts/w50-gone-1-draft.mp4\n  - id: none\n    clip: drafts/none.mp4\ncuts:\n  long:\n    until: 20\n    timeline:\n      - { shot: one, in: 1, at: 0 }\n      - { card: opening, at: 5 }\n      - { shot: gone, at: 8 }\n      - { shot: none, at: 12 }\n`)
    const film = await readFilm(join(week, 'shots.yaml'), scenes)
    assert.equal(film.song, join(week, 'music/song.wav'))
    assert.deepEqual(film.entries.map((e) => [e.kind, e.songAt, e.songOut]), [['shot', 0, 5], ['card', 5, 8], ['shot', 8, 12], ['shot', 12, 20]])
    assert.deepEqual(film.entries[0].scene, { file: join('w50', 'one.json'), name: 'w50-one' })
    assert.equal(film.entries[0].clipIn, 1)
    assert.equal(film.entries[2].scene.embedded.name, 'w50-gone')
    assert.match(film.entries[3].problem, /no capture record/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('the page loads only its own files and the shared pure modules', async () => {
  // The previs must never reach into game source: its browser modules import only these.
  const allowed = new Set(['./drive.mjs', './timeline.mjs', './lib/adapter.mjs', './lib/song.mjs', './lib/cinema-scene.mjs'])
  for (const f of ['ui/app.mjs', 'ui/drive.mjs', 'ui/timeline.mjs']) {
    const text = await readFile(new URL(f, import.meta.url), 'utf8')
    for (const m of text.matchAll(/from '([^']+)'/g)) assert.ok(allowed.has(m[1]), `${f} imports ${m[1]}`)
  }
})

test('slow motion: recorded and simulated time follow the time scale keys, and the song keeps time', () => {
  // Real time for 2 s, eased to quarter speed by 4 s, held.
  const scene = { ...oneShot, timeScale: [{ at: 0, scale: 1 }, { at: 2, scale: 1 }, { at: 4, scale: 0.25 }] }
  const p = placement(scene, { at: 10, in: 0, speed: 1 })
  assert.ok(Math.abs(simOfRecorded(p.keys, 2) - 2) < 1e-9)
  assert.ok(Math.abs(simOfRecorded(p.keys, 4) - (2 + 2 * 0.625)) < 1e-9, 'the ramp is a trapezoid')
  assert.ok(Math.abs(simOfRecorded(p.keys, 8) - (3.25 + 1)) < 1e-9)
  for (const r of [0.5, 3, 6.5]) assert.ok(Math.abs(recordedOfSim(p.keys, simOfRecorded(p.keys, r)) - r) < 1e-6)
  // The song plays 4 recorded seconds while the timeline covers 1 simulated second at a quarter.
  assert.ok(Math.abs(timelineToSong(p, 2 + 4.25) - timelineToSong(p, 2 + 3.25) - 4) < 1e-6)
  assert.equal(gameScale(p, 2 + 5), 0.25)
  assert.equal(gameScale(p, 1), 1, 'real time before frame 0 (the lead)')
  // An edit's speed slows the picture the same way.
  assert.equal(gameScale(placement(oneShot, { speed: 0.5 }), 5), 0.5)
})

test('time scale keys are on the timeline at the simulated time they fall on, and move in recorded time', () => {
  const scene = { ...oneShot, timeScale: [{ at: 0, scale: 1 }, { at: 2, scale: 0.5 }, { at: 6, scale: 0.5 }] }
  const keys = sceneKeys(scene).filter((k) => k.row === 'speed')
  assert.deepEqual(keys.map((k) => Math.round(k.t * 100) / 100), [2, 3.5, 5.5])
  const moved = moveKey(scene, 'speed/2', 5.5 + 1)
  assert.equal(moved.timeScale[2].at, 8, 'one simulated second at half speed is two recorded seconds')
})

test('an in or out is written into the shots yaml in place, block or flow, comments kept', () => {
  const text = `# head
cuts:
  long:
    until: 30   # end
    timeline:
      - shot: a
        in: 0.5   # note
        at: 0
      - { shot: b, at: 8 }
      - shot: c
        at: 15
`
  const a = setTimelineValue(text, 'long', 0, 'in', 1.25)
  assert.match(a, /in: 1.25   # note/)
  assert.equal(a.split('\n').length, text.split('\n').length)
  assert.match(setTimelineValue(text, 'long', 1, 'at', 9.5), /- \{ shot: b, at: 9.5 \}/)
  assert.match(setTimelineValue(text, 'long', 1, 'in', 2), /- \{ shot: b, at: 8, in: 2 \}/)
  const c = setTimelineValue(text, 'long', 2, 'in', 3)
  assert.equal(parseYaml(c).cuts.long.timeline[2].in, 3)
  assert.equal(parseYaml(c).cuts.long.timeline[2].at, 15)
  assert.throws(() => setTimelineValue(text, 'long', 5, 'in', 1), /no timeline entry 5/)
  assert.throws(() => setTimelineValue(text, 'teaser', 0, 'in', 1), /no cut teaser/)
})

test('a film reads entries without at after the one before, and a cut planned by beats from its plan', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'previs-'))
  try {
    await mkdir(join(dir, 'work'), { recursive: true })
    await writeFile(join(dir, 'shots.yaml'), `shots:\n  - id: a\n    clip: x.mp4\ncuts:\n  long:\n    musicIn: 2\n    until: 20\n    timeline:\n      - { card: opening, length: 3 }\n      - { shot: a, in: 1 }\n  teaser:\n    duration: 15\n    shots: [a]\n`)
    const long = await readFilm(join(dir, 'shots.yaml'), dir)
    assert.deepEqual(long.entries.map((e) => [e.kind, e.index, e.songAt, e.songOut]), [['card', 0, 2, 5], ['shot', 1, 5, 20]])
    assert.equal(long.editable, true)
    await assert.rejects(readFilm(join(dir, 'shots.yaml'), dir, 'teaser'), /no work\/teaser-plan.json/)
    await writeFile(join(dir, 'work', 'teaser-plan.json'), JSON.stringify({ musicIn: 100, segments: [{ shot: 'a', start: 0, end: 4, srcIn: 2, speed: 0.5 }, { card: true, start: 4, end: 15 }] }))
    const teaser = await readFilm(join(dir, 'shots.yaml'), dir, 'teaser')
    assert.equal(teaser.editable, false)
    assert.deepEqual(teaser.entries.map((e) => [e.kind, e.songAt, e.songOut, e.clipIn ?? null, e.speed ?? null]), [['shot', 100, 104, 2, 0.5], ['card', 104, 115, null, null]])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('rig shots (cinema/tools-rig): every curve is a lane of draggable keys, places are not curves', () => {
  const scene = { name: 'rig', duration: 8, camera: { shots: [
    { at: 0, type: 'free', keys: [{ t: 0, position: [0, 1, 0], target: [1, 0, 0] }] },
    { at: 2, type: 'rig', subject: 0, path: [[0, 0], [10, 10]],
      follow: { offset: { keys: [[0, [0, 1.5, 10]], [4, [2, 6, 0]]], start: 'moving' } }, crane: [[0, 0], [4, 16], [6, 0]], look: { smooth: 0.4, path: [[1, 2], [3, 4]] }, fov: 45 },
  ] } }
  assert.deepEqual(cameraLanes(scene), ['keys', 'follow.offset', 'crane'])
  const rig = sceneKeys(scene).filter((k) => k.id.includes('/rig/'))
  assert.deepEqual(rig.map((k) => [k.id, k.lane, k.t]), [
    ['camera/1/rig/follow.offset/0', 1, 2], ['camera/1/rig/follow.offset/1', 1, 6],
    ['camera/1/rig/crane/0', 2, 2], ['camera/1/rig/crane/1', 2, 6], ['camera/1/rig/crane/2', 2, 8]])
  const moved = moveKey(scene, 'camera/1/rig/crane/1', 7)
  assert.deepEqual(moved.camera.shots[1].crane, [[0, 0], [5, 16], [6, 0]])
  assert.equal(moveKey(scene, 'camera/1/rig/crane/1', 20).camera.shots[1].crane[1][0], 5.99, 'held before the next key')
  assert.equal(moveKey(scene, 'camera/1/rig/follow.offset/1', 7.5).camera.shots[1].follow.offset.keys[1][0], 5.5)
  assert.deepEqual(moved.camera.shots[1].path, [[0, 0], [10, 10]])
})
