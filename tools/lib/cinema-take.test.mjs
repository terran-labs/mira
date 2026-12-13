import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readScene } from './cinema-scene.mjs'
import { drawnDifference, readTake, replayScene, writeTake } from './cinema-take.mjs'

// Bugs caught: a replay that films another world, fleet or start than its take (vehicles placed
// where nothing matches), a replay that drives the player with the recording's keys on top of the
// take's controls, a replay that cannot change the camera or the time ramp, and a take file that
// does not read back as written.

const recorded = {
  name: 'ramp', world: { planet: 'archipelago', seed: 7, params: { 'bots.freeSpirit': 0 } }, timeOfDay: 6.1, fps: 30, duration: 9.5, preroll: 4, lead: 3,
  camera: { type: 'track', subject: 0, keys: [{ t: 0, position: [0, 5, 0] }] }, bots: { bots: 2, kinds: ['buggy', 'buggy'], cues: [] },
  input: [{ at: 0, code: 'KeyW', down: true }], axes: [{ at: 0, z: 1 }], params: { 'sun.dayLength': 0, a: 1 },
}

test('a replay keeps the take\'s world, fleet and start, drops its keys, and takes its own camera and timing', () => {
  const { scene, ignored } = replayScene({
    replay: 'x.take.json.gz', camera: { type: 'free', keys: [] }, timeScale: 0.25, fps: 60, duration: 6, params: { a: 2 },
    bots: { bots: 3 }, world: { planet: 'terra' }, input: [], seed: 7,
  }, recorded)
  assert.deepEqual(scene.camera, { type: 'free', keys: [] })
  assert.equal(scene.timeScale, 0.25)
  assert.equal(scene.fps, 60)
  assert.equal(scene.duration, 6)
  assert.deepEqual(scene.bots, recorded.bots)
  assert.deepEqual(scene.world, recorded.world)
  assert.equal(scene.input, undefined)
  assert.equal(scene.axes, undefined)
  assert.deepEqual(scene.params, { 'sun.dayLength': 0, a: 2 })
  assert.equal(scene.lead, 3)
  assert.equal(scene.name, 'ramp-replay')
  assert.deepEqual(ignored.sort(), ['bots', 'input', 'seed', 'world'])
  // And it is a scene the tool reads.
  const read = readScene(scene)
  assert.equal(read.frames, 360)
  assert.deepEqual(read.input, [])
  assert.deepEqual(read.axes, [])
})

test('a take file reads back as written', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cinema-take-'))
  try {
    const take = { version: 1, keys: ['player', 'bot0'], steps: 2, body: 'AAAA', meta: { scene: recorded } }
    const file = join(dir, 'a.take.json.gz')
    assert.ok(await writeTake(file, take) > 0)
    assert.deepEqual(await readTake(file), take)
    await writeTake(file, { ...take, version: 2 })
    await assert.rejects(readTake(file), /version 1/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('drawn positions are compared over the frames and vehicles both runs have', () => {
  const a = { keys: ['player', 'bot0'], positions: [[0, 0, 0, 1, 1, 1], [0, 0, 0, 2, 2, 2]] }
  const b = { keys: ['bot0'], positions: [[1, 1, 1], [2, 2, 2.5], [9, 9, 9]] }
  assert.deepEqual(drawnDifference(a, b), { frames: 2, keys: ['bot0'], compared: 2, max: 0.5, frame: 1, key: 'bot0' })
  assert.equal(drawnDifference(a, { keys: ['bot5'], positions: [[0, 0, 0]] }), null)
  assert.equal(drawnDifference(null, b), null)
})

test('a replay with bullet-time clocks replaces a recording made with a time ramp, and the reverse', () => {
  const ramped = { ...recorded, timeScale: [{ at: 0, scale: 1 }, { at: 2, scale: 0.25 }] }
  const a = replayScene({ clocks: { world: [[0, 1], [1, 0]], camera: 1 } }, ramped).scene
  assert.equal(a.timeScale, undefined)
  assert.doesNotThrow(() => readScene(a))
  const clocked = { ...recorded, clocks: { world: [[0, 1], [1, 0]] } }
  const b = replayScene({ timeScale: [{ at: 0, scale: 1 }, { at: 1, scale: 0.5 }] }, clocked).scene
  assert.equal(b.clocks, undefined)
  assert.doesNotThrow(() => readScene(b))
  // Saying nothing about time keeps the recording's.
  assert.deepEqual(replayScene({ camera: { type: 'free', keys: [] } }, clocked).scene.clocks, clocked.clocks)
})
