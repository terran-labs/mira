import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ENCODERS, TIME_SCALE_RANGE, applyAxes, axesAt, draftOf, encoderArgs, frameSteps, readScene, sceneAddress, softwareAdapter, timeScaleAt } from './cinema-scene.mjs'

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
  // Bigger than the GPU frame sum holds by default (src/core/captureFrame.ts).
  assert.throws(() => readScene({ resolution: '4096x2304' }), /storage binding/)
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
