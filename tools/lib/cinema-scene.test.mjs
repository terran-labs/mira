import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CLOCK_RANGE, ENCODERS, FILM_PARAMS, TIME_SCALE_RANGE, clockRateAt, applyAxes, axesAt, crops, draftOf, encoderArgs, frameSteps, readScene, sceneAddress, softwareAdapter, timeScaleAt, cameraKeyWarnings, cameraTimeAt, cameraKeyTimes } from './cinema-scene.mjs'

// Bugs caught: sub-frames that do not add up to one frame, so a shot drifts off its timeline and
// out of step with sound; a master without its BT.709 limited-range tags, which an editor reads
// with the wrong colours; a page opened without capture mode; a software adapter accepted.

test('the sub-frames of a frame add up to exactly one frame', () => {
  for (const fps of [60, 30, 24]) {
    for (const blur of [null, { subframes: 16, shutter: 180 }, { subframes: 7, shutter: 270 }]) {
      const steps = frameSteps(fps, blur)
      assert.equal(steps.length, blur ? blur.subframes : 1)
      assert.ok(Math.abs(steps.reduce((s, x) => s + x.dtMs, 0) - 1000 / fps) < 1e-9)
      for (const s of steps) {
        assert.ok(s.dtMs > 0)
        if (s.jitter) for (const j of s.jitter) assert.ok(j >= -0.5 && j < 0.5)
      }
    }
  }
})

test('every encoder tags its film BT.709 limited range', () => {
  for (const encoder of Object.keys(ENCODERS)) {
    const args = encoderArgs({ width: 3840, height: 2160, fps: 60, output: '/tmp/x', encoder }).join(' ')
    for (const want of ['-color_primaries bt709', '-color_trc bt709', '-colorspace bt709', '-color_range tv', '-movflags +write_colr', 'out_range=tv', 'out_color_matrix=bt709']) {
      assert.ok(args.includes(want), `${encoder}: ${want}`)
    }
  }
})

test('a scene opens in capture mode in a room of its own, and bad scenes are refused', () => {
  const scene = readScene({ name: 'Ridge-run', world: 'https://mira.cc/?planet=terra&seed=7', vehicle: 'jet', resolution: '2160x3840', fps: 24 })
  assert.equal(scene.width, 2160); assert.equal(scene.height, 3840); assert.equal(scene.frames, 240)
  const url = new URL(sceneAddress('http://127.0.0.1:5349/', scene, 'abc'))
  assert.equal(url.searchParams.get('capture'), '1')
  assert.equal(url.searchParams.get('planet'), 'terra')
  assert.equal(url.searchParams.get('vehicle'), 'jet')
  assert.ok(url.searchParams.get('room').length <= 32)
  assert.throws(() => readScene({ fps: 50 }), /fps/)
  assert.throws(() => readScene({ resolution: '3841x2160' }), /resolution/)
  // The GPU sum is kept in bands (src/core/captureFrame.ts), so a size past one storage binding is taken.
  assert.equal(readScene({ resolution: '4096x2304' }).width, 4096)
  assert.throws(() => readScene({ resolution: '4098x2304' }), /resolution/)
  assert.deepEqual([draftOf(scene).width, draftOf(scene).height, draftOf(scene).blur], [1080, 1920, null])
})

test('the scene files of tools/scenes/cinema are read as written, world.params applied', () => {
  for (const file of ['rim-run', 'formation-pass']) {
    const scene = readScene(JSON.parse(readFileSync(new URL(`../scenes/cinema/${file}.json`, import.meta.url), 'utf8')))
    assert.equal(scene.params['sun.dayLength'], 0)
    assert.equal(typeof scene.params['sun.timeOfDay'], 'number')
    assert.ok(scene.camera && scene.bots && scene.planet)
  }
})

test('a software adapter is refused', () => {
  assert.equal(softwareAdapter({ vendor: 'apple', architecture: 'metal-3' }), null)
  assert.ok(softwareAdapter({ vendor: 'google', description: 'SwiftShader Device' }))
  assert.ok(softwareAdapter({ isFallbackAdapter: true }))
  assert.ok(softwareAdapter(null))
})

// Bugs caught: a slow-motion ramp that jumps between keys (a visible lurch), runs past its ends, or
// stops simulated time altogether; a scale outside the range accepted.
test('slow motion ramps between its keys and never stops time', () => {
  const keys = readScene({ timeScale: [{ at: 4, scale: 1 }, { at: 0, scale: 1 }, { at: 2, scale: 0.25 }] }).timeScale
  assert.deepEqual(keys.map((k) => k.at), [0, 2, 4])
  let before = timeScaleAt(keys, 0)
  for (let t = 0; t <= 6; t += 1 / 60) {
    const s = timeScaleAt(keys, t)
    assert.ok(s >= TIME_SCALE_RANGE[0] && s <= 1)
    assert.ok(Math.abs(s - before) < 0.02, `no jump at ${t.toFixed(3)} s`)
    before = s
  }
  assert.equal(timeScaleAt(keys, 2), 0.25)
  assert.equal(timeScaleAt(keys, 9), 1)
  assert.deepEqual(readScene({}).timeScale, [{ at: 0, scale: 1 }])
  assert.throws(() => readScene({ timeScale: 0 }), /timeScale/)
  assert.throws(() => readScene({ timeScale: [{ at: -1, scale: 1 }] }), /timeScale/)
})

// Bugs caught: an eased control that jumps (the jet's roll snapping in, as keys do), a value out of
// range or not finite reaching the flight model, and a shot that ends with the player's stick still held.
test('analogue controls ease between keys, stay finite and are handed back when the shot ends', () => {
  const axes = readScene({ axes: [{ at: 6, x: 0.6, z: 1, ease: 'in' }, { at: 0, z: 0.5 }, { at: 9, x: 0, y: -1, ease: 'linear' }, { at: 12, y: 0 }] }).axes
  assert.deepEqual(axes.map((k) => k.at), [0, 6, 9, 12])
  assert.deepEqual(axesAt(axes, -1), {})
  const external = { fire: true }
  let before = axesAt(axes, 0)
  for (let t = 0; t <= 14; t += 1 / 240) {
    const v = axesAt(axes, t)
    for (const [k, n] of Object.entries(v)) {
      assert.ok(Number.isFinite(n) && n >= -1 && n <= 1, `${k} at ${t.toFixed(3)} s`)
      if (k in before) assert.ok(Math.abs(n - before[k]) < 0.02, `${k} does not jump at ${t.toFixed(3)} s`)
    }
    applyAxes(external, v)
    before = v
  }
  assert.equal(axesAt(axes, 3).z, 0.75)
  assert.equal(axesAt(axes, 20).z, 1)
  assert.ok(!('x' in axesAt(axes, 3)), 'an axis is not driven before its first key')
  applyAxes(external, {})
  assert.deepEqual(external, { fire: true })
  assert.deepEqual(readScene({}).axes, [])
  assert.throws(() => readScene({ axes: [{ at: 0, x: 2 }] }), /axes/)
  assert.throws(() => readScene({ axes: [{ at: 0 }] }), /axes/)
  assert.throws(() => readScene({ axes: [{ at: 0, x: 0.5, ease: 'bounce' }] }), /axes/)
})

// Bug caught: a malformed saved choice reaching the page (the game would fall back silently and the
// take would show the wrong vehicle).
test('a scene can carry the player\'s saved vehicle choice, and a bad one is refused', () => {
  const choice = { vehicleKind: 'omega', bodyColor: '#c0392b', accentColor: '#222222', vehicleConfigs: { omega: 3 } }
  assert.deepEqual(readScene({ playerChoice: choice }).playerChoice, choice)
  assert.equal(readScene({}).playerChoice, null)
  assert.throws(() => readScene({ playerChoice: { bodyColor: '#fff' } }), /playerChoice/)
})

// Bugs caught: an open-gate master whose centre crop is not the frame the shot was composed for (a
// recomposed shot), a crop off the master or with an odd side (no 4:2:0 encode takes it), and a
// draft of a different shape from its master.
test('an open gate films 4:3 with the composed frame and each delivery as exact centre crops', () => {
  const wide = readScene({ resolution: '3840x2160', openGate: true })
  assert.deepEqual([wide.width, wide.height, wide.openGate], [3840, 2880, 16 / 9])
  assert.deepEqual(wide.crops, { '16x9': [0, 360, 3840, 2160], '4x5': [768, 0, 2304, 2880], '9x16': [1110, 0, 1620, 2880], composed: [0, 360, 3840, 2160] })
  const tall = readScene({ resolution: '2160x3840', openGate: true })
  assert.deepEqual([tall.width, tall.height], [2880, 3840])
  assert.deepEqual(tall.crops.composed, [360, 0, 2160, 3840])
  assert.deepEqual(readScene({ resolution: '3840x2880', openGate: '16x9' }).crops.composed, [0, 360, 3840, 2160])
  assert.equal(readScene({ resolution: '3840x2160' }).openGate, null)
  assert.throws(() => readScene({ openGate: 'wide' }), /openGate/)
  for (const [w, h] of [[3840, 2880], [2880, 3840], [3840, 2160], [1920, 1440], [2160, 3840]]) {
    for (const [x, y, cw, ch] of Object.values(crops(w, h, 16 / 9))) {
      assert.ok(x >= 0 && y >= 0 && x + cw <= w && y + ch <= h && cw % 2 === 0 && ch % 2 === 0, `${w}x${h}`)
    }
  }
  const d = draftOf(wide)
  assert.deepEqual([d.width, d.height, d.crops.composed], [1920, 1440, [0, 180, 1920, 1080]])
})

// Bug caught: the film look overriding a value the scene set on purpose (a scene's fog density
// turned back up), or a film value outside its registry range, which the game clamps silently.
test('the film look layers under the scene\'s own params', () => {
  const plain = readScene({})
  assert.equal(plain.film, false); assert.ok(!('cover.detail' in plain.params))
  const film = readScene({ film: true, world: { params: { 'post.cloudSteps': 16 } }, params: { 'cover.detail': 30 } })
  assert.equal(film.params['cover.detail'], 30)
  assert.equal(film.params['post.cloudSteps'], 16)
  assert.equal(film.params['vehicle.detailNear'], FILM_PARAMS['vehicle.detailNear'])
  assert.throws(() => readScene({ film: 'yes' }), /film/)
})

test('a scene lead starts the timeline inside the preroll, never before it', () => {
  const scene = readScene({ name: 'run-in', fps: 30, preroll: 4, lead: 3 })
  assert.equal(scene.lead, 3)
  assert.equal(scene.leadFrames, 90)
  assert.equal(scene.prerollFrames, 120)
  assert.equal(readScene({ name: 'none' }).leadFrames, 0)
  assert.throws(() => readScene({ preroll: 1, lead: 2 }), /lead/)
})

// Bugs caught (issue 619): a world clock that runs backwards or jumps (a visible lurch in a ramp),
// a rate past its keys (a ramp that overshoots into reverse or a burst), an old timeScale scene
// whose speed changed, and a camera clock missing when a scene asks for two clocks.
test('the world and camera clocks ease between keys, never run backwards, and keep old scenes as they were', () => {
  const scene = readScene({ clocks: { world: [[0, 1], [2, 0.02], [3.5, 0], [4.5, 0], [6, 1.5]], camera: [[0, 1], [6, 0.5]] } })
  for (const clock of [scene.clocks.world, scene.clocks.camera]) {
    let before = clockRateAt(clock, 0), elapsed = 0
    for (let t = 0; t <= 8; t += 1 / 240) {
      const r = clockRateAt(clock, t)
      assert.ok(r >= 0 && r <= CLOCK_RANGE[1], `rate ${r} at ${t.toFixed(3)}`)
      assert.ok(Math.abs(r - before) < 0.02, `no jump at ${t.toFixed(3)}`)
      elapsed += r / 240
      before = r
    }
    assert.ok(elapsed > 0)
  }
  // Keys are met exactly, a frozen stretch is frozen, and the ends hold.
  assert.equal(clockRateAt(scene.clocks.world, 2), 0.02)
  assert.equal(clockRateAt(scene.clocks.world, 4), 0)
  assert.equal(clockRateAt(scene.clocks.world, 9), 1.5)
  // Between keys a ramp stays between them (no overshoot below a key or above the next).
  for (let t = 0; t <= 2; t += 0.01) { const r = clockRateAt(scene.clocks.world, t); assert.ok(r <= 1 + 1e-9 && r >= 0.02 - 1e-9) }
  // The older timeScale keys: linear, the same rates as before, and the camera on world time.
  const old = readScene({ timeScale: [{ at: 0, scale: 1 }, { at: 2, scale: 0.25 }, { at: 4, scale: 1 }] })
  for (let t = 0; t <= 5; t += 0.1) assert.ok(Math.abs(clockRateAt(old.clocks.world, t) - timeScaleAt(old.timeScale, t)) < 1e-12)
  assert.equal(old.clocks.camera, null)
  assert.deepEqual(readScene({ clocks: { world: 0.1 } }).clocks.camera.v, [1])
  assert.throws(() => readScene({ clocks: { world: [[0, -1]] } }), /clocks.world/)
  assert.throws(() => readScene({ clocks: { world: [[0, 9]] } }), /clocks.world/)
  assert.throws(() => readScene({ clocks: { world: 0.5 }, timeScale: [{ at: 0, scale: 1 }, { at: 1, scale: 0.5 }] }), /not both/)
})

// Bug caught (12 December 2026): cold-open scenes keyed their rig in recorded seconds under a ramped
// camera clock, so the dive's keys (23.55 to 28.19) lay past the clock's end (about 20.64) and were
// never played; the dives showed a level look instead of the base.
test('camera keys are checked against the camera clock: unreached keys and early ends are warned', () => {
  const base = { fps: 24, duration: 10, preroll: 3, lead: 2 }
  const rig = (last) => ({ type: 'rig', subject: 'player', follow: { offset: [[2, [0, 3, 10]], [last, [0, 2, 5]]] }, roll: [[2, 0], [last, 5]] })
  // Camera at half speed: 10 s of film is 5 s of camera, from the lead at 2: the clock ends at 7.
  const half = readScene({ ...base, clocks: { world: 1, camera: 0.5 }, camera: rig(12) })
  assert.ok(Math.abs(cameraTimeAt(half, 10) - 7) < 1e-9)
  const w = cameraKeyWarnings(half)
  assert.equal(w.length, 1)
  assert.match(w[0], /^CAMERA KEYS NEVER REACHED: 2 camera keys lie past the camera clock's last frame at 7 s, from 12 s/)
  assert.deepEqual(cameraKeyWarnings(readScene({ ...base, clocks: { world: 1, camera: 0.5 }, camera: rig(7) })), [])
  assert.match(cameraKeyWarnings(readScene({ ...base, clocks: { world: 1, camera: 0.5 }, camera: rig(3) }))[0], /camera keys end at 3 s, 4 s before/)
  // No clocks: the camera runs on world time, real time here; the older timeScale slows it too.
  assert.deepEqual(cameraKeyWarnings(readScene({ ...base, camera: rig(12) })), [])
  assert.equal(cameraKeyWarnings(readScene({ ...base, camera: rig(13) })).length, 1)
  assert.equal(cameraKeyWarnings(readScene({ ...base, timeScale: 0.5, camera: rig(12) })).length, 1)
  // Keys of the older shot types and shots cut in later are counted from their shot's start.
  assert.deepEqual(cameraKeyTimes({ shots: [{ at: 0, type: 'free', keys: [{ t: 0 }, { t: 4 }] }, { at: 4, type: 'rig', orbit: { radius: [[0, 10], [3, 5]] } }] }).map((k) => k.t), [0, 4, 4, 7])
})
