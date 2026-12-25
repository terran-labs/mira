import { expect, it } from 'vitest'
import { GEOMORPH, GLACIATED } from '../../src/world/terrain/alpineGeo/geomorph'
import { troughLedges } from '../../src/world/terrain/alpineGeo/wallRelief'

// A 120 m wall with a break in the marks. On seed 349433 an unmarked
// point kept its height while a spur pulled the valley floor across it.
// Check the wall itself, before the later fin cap can hide the fault.
it.each(['trough', 'horn'])('%s beds leave neither a broad flat nor an isolated pillar', kind => {
  const n = 40, span = 2 * n, cell = 4
  const t = { ...GEOMORPH, ...GLACIATED, troughLedge: 8, troughSpur: 26, hornBeds: kind === 'horn' ? 1 : 0 }
  const wall = troughLedges(n, cell, 349433, t, 8071)
  const dist = Float64Array.from({ length: n * n }, (_, k) => (k % n) * 2 * cell)
  const relief = Float64Array.from({ length: span * span }, (_, k) =>
    Math.max(0, Math.min(120, (Math.min(k % span, span - k % span) - 5) * cell)))
  for (let k = 0; k < dist.length; k++) {
    const i = k % n, j = Math.floor(k / n)
    if (i === 14 && j % 4 === 0) continue
    if (kind === 'horn') wall.markHorn(k, 1, i / n, relief[2 * j * span + 2 * i])
    else wall.mark(k, i, j, 120, dist)
  }
  const h = relief.map((y, k) => wall.shape(k % span, Math.floor(k / span), 0, y, relief, y, 1))
  let widest = 0, spike = 0
  for (let j = 0; j < span; j++) {
    let run = 0
    for (let i = 6; i <= 35; i++) {
      const k = j * span + i
      run = Math.abs(h[k] - h[k - 1]) < cell * Math.tan(14 * Math.PI / 180) ? run + cell : 0
      widest = Math.max(widest, run)
      spike = Math.max(spike, h[k] - Math.max(h[k - 1], h[k + 1],
        h[(k + span) % h.length], h[(k + h.length - span) % h.length]))
    }
  }
  expect(widest).toBeLessThanOrEqual(t.troughLedge)
  expect(spike).toBeLessThanOrEqual(t.troughPitch)
})
