import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apertureSamples, blendFocus, boxInCrops, lensAt, readLens, readMatte } from './cinema-lens.mjs'
import { crops, readScene } from './cinema-scene.mjs'

// Bugs caught: a lens that blurs old scenes, aperture points outside the iris (a lens wider than
// its f-number), a focus pull that lands on the wrong distance, and boxes put in the wrong place
// in a crop, which would set captions and the portrait centre off the subject.

test('a scene without a lens or matte has none', () => {
  const s = readScene({})
  assert.equal(s.lens, null)
  assert.equal(s.matte, null)
})

test('a bad lens is refused with its reason', () => {
  assert.throws(() => readScene({ lens: { fStop: 0.1, focus: 3 } }), /fStop/)
  assert.throws(() => readScene({ lens: { fStop: 2 } }), /a focus/)
  assert.throws(() => readScene({ lens: { fStop: 2, focus: { subject: 'moon' } } }), /focus/)
})

test('aperture points stay inside the iris for every shape', () => {
  for (const bokeh of [{ blades: 0, rotation: 0, squeeze: 1 }, { blades: 6, rotation: 15, squeeze: 1 }, { blades: 0, rotation: 0, squeeze: 2 }]) {
    const points = apertureSamples(64, bokeh, 'x')
    assert.equal(points.length, 64)
    for (const [x, y] of points) {
      // Undo the squeeze: the iris is the unit disc, or a polygon inside it.
      const ux = x * Math.sqrt(bokeh.squeeze), uy = y / Math.sqrt(bokeh.squeeze)
      assert.ok(Math.hypot(ux, uy) <= 1 + 1e-9)
    }
    // Centred: the average aperture point is the lens's centre, so the in-focus picture does not move.
    const mx = points.reduce((a, p) => a + p[0], 0) / 64, my = points.reduce((a, p) => a + p[1], 0) / 64
    assert.ok(Math.hypot(mx, my) < 0.05)
  }
  assert.deepEqual(apertureSamples(16, undefined, 'a'), apertureSamples(16, undefined, 'a'))
})

test('a focus pull holds its keys and eases between them in dioptres', () => {
  const lens = readLens({ fStop: 1.4, focus: 2, keys: [{ t: 1, focus: 2 }, { t: 3, focus: { subject: 0 }, fStop: 2.8 }] }, assert.ok)
  assert.equal(lensAt(lens.keys, 0).focus.a, 2)
  const mid = lensAt(lens.keys, 2)
  assert.deepEqual(mid.focus.b, { subject: 0 })
  // The f-number runs from its key at 0 s to its key at 3 s: half way in stops, at 1.5 s, is f/2.
  assert.ok(Math.abs(lensAt(lens.keys, 1.5).fStop - 2) < 0.03)
  assert.equal(blendFocus(2, 40, 0.5), 1 / (0.25 + 0.0125))
  const end = lensAt(lens.keys, 9)
  assert.equal(end.fStop, 2.8)
  assert.deepEqual(end.focus.a, { subject: 0 })
})

test('a matte reads true or creatures off', () => {
  assert.deepEqual(readMatte(true, assert.ok), { creatures: true })
  assert.deepEqual(readMatte({ creatures: false }, assert.ok), { creatures: false })
})

test('boxes land in each crop in its own pixels, or nowhere', () => {
  const c = crops(1920, 1440, 16 / 9)
  const b = boxInCrops([900, 600, 100, 200], c)
  assert.deepEqual(b.master, [900, 600, 100, 200])
  assert.deepEqual(b['16x9'], [900, 600 - c['16x9'][1], 100, 200])
  assert.deepEqual(b['9x16'], [900 - c['9x16'][0], 600 - c['9x16'][1], 100, 200])
  assert.equal(boxInCrops([0, 0, 10, 10], c)['9x16'], null)
  // Cut by the crop's edge.
  const edge = boxInCrops([c['9x16'][0] - 20, 700, 50, 10], c)['9x16']
  assert.deepEqual(edge, [0, 700 - c['9x16'][1], 30, 10])
})
