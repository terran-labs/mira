import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frameSteps, proresArgs, readScene, sceneAddress, softwareAdapter } from './cinema-scene.mjs'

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

test('the master is ProRes 422 HQ, tagged BT.709 limited range', () => {
  const args = proresArgs({ width: 3840, height: 2160, fps: 60, output: '/tmp/x.mov' }).join(' ')
  for (const want of ['-c:v prores_ks', '-profile:v 3', '-color_primaries bt709', '-color_trc bt709', '-colorspace bt709', '-color_range tv', '-movflags +write_colr', 'yuv422p10le', 'out_range=tv']) {
    assert.ok(args.includes(want), want)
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
})

test('a software adapter is refused', () => {
  assert.equal(softwareAdapter({ vendor: 'apple', architecture: 'metal-3' }), null)
  assert.ok(softwareAdapter({ vendor: 'google', description: 'SwiftShader Device' }))
  assert.ok(softwareAdapter({ isFallbackAdapter: true }))
  assert.ok(softwareAdapter(null))
})
