import { test } from 'node:test'
import assert from 'node:assert/strict'
import { REALTIME_CODECS, frameTiming, realtimeBitrate, realtimeMuxArgs, realtimeRefusals } from './cinema-realtime.mjs'

// Bugs caught: a real-time draft whose frame times drift by rounding (a 30 fps clip that ends up
// running long or out of step with the song), frames out of order or overlapping; a mux that
// re-encodes or loses the rate; and a real-time run that silently drops motion blur, a lens or a
// matte it cannot make.

test('frame times are exact integers that add up to the film\'s seconds, at every rate', () => {
  for (const fps of [24, 30, 60]) {
    let next = 0, total = 0
    for (let i = 0; i < fps * 10; i++) {
      const { timestamp, duration } = frameTiming(i, fps)
      assert.ok(Number.isInteger(timestamp) && Number.isInteger(duration) && duration > 0)
      assert.equal(timestamp, next, `frame ${i} at ${fps} fps starts where the last one ended`)
      next = timestamp + duration; total += duration
    }
    assert.equal(total, 10e6, `${fps} fps: ten seconds of frames last exactly ten seconds`)
  }
})

test('the page stream is copied into the film at exactly its rate, tagged BT.709', () => {
  const args = realtimeMuxArgs({ format: 'hevc', fps: 30, output: '/tmp/x.mp4' }).join(' ')
  // Bug caught (12 December 2026): -framerate let the stream's own timing win, and a 3 s draft played in 1.43 s.
  assert.ok(args.includes('-r 30 -i pipe:0') && !args.includes('-framerate'), 'the rate is forced on the input')
  for (const want of ['-f hevc', '-i pipe:0', '-c copy', '-color_primaries bt709', '-color_range tv', '+write_colr']) assert.ok(args.includes(want), want)
  assert.ok(!/libx26|videotoolbox|-crf|-b:v/.test(args), 'no re-encode')
  assert.deepEqual(REALTIME_CODECS.map((c) => c.format), ['hevc', 'h264'])
  assert.equal(realtimeBitrate(1920, 1080, 30), 30e6)
  assert.equal(realtimeBitrate(1920, 1080, 60), 60e6)
})

test('a real-time draft refuses what needs pixels read back, and runs a plain draft', () => {
  assert.deepEqual(realtimeRefusals({ blur: null, lens: null, matte: null }, {}), [])
  const all = realtimeRefusals({ blur: { subframes: 16 }, lens: { keys: [] }, matte: { creatures: true } }, { compare: 'x.json', encoder: 'prores_ks' })
  assert.equal(all.length, 5)
  assert.match(all.join(' '), /motion blur.*lens.*matte.*--compare.*--encoder/)
})
