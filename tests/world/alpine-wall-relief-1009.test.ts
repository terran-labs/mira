import { expect, it } from 'vitest'
import { GEOMORPH, GLACIATED } from '../../src/world/terrain/alpineGeo/geomorph'
import { troughLedges } from '../../src/world/terrain/alpineGeo/wallRelief'

// A 120 m wall with a break in the marks. On seed 349433 an unmarked
// point kept its height while a spur pulled the valley floor across it.
// Check the wall itself, before the later fin cap can hide the fault.
it.each(['trough', 'horn'])('%s beds leave neither a broad flat nor an isolated pillar', kind => {
  const n = 40, span = 2 * n, cell = 4
  const t = { ...GEOMORPH, ...GLACIATED, troughLedge: 8, troughSpur: 26, hornBeds: kind === 'horn' ? 1 : 0, hornRibs: 0, hornFoot: 0 }
  const wall = troughLedges(n, cell, 349433, t, 8071)
  const dist = Float64Array.from({ length: n * n }, (_, k) => (k % n) * 2 * cell)
  const inward = Float64Array.from(dist, d => d / (n * 2 * cell))
  const relief = Float64Array.from({ length: span * span }, (_, k) =>
    Math.max(0, Math.min(120, (Math.min(k % span, span - k % span) - 5) * cell)))
  for (let k = 0; k < dist.length; k++) {
    const i = k % n, j = Math.floor(k / n)
    if (i === 14 && j % 4 === 0) continue
    if (kind === 'horn') wall.markHorn(k, 1, inward, relief[2 * j * span + 2 * i])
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

// A peak centred on the wrap seam, with a driveable shelf halfway up.
// A rib beside a shelf can sever the route even if the shelf itself stays
// put, since its grade uses both neighbours on each axis.
it('keeps the summit and every climbable crossing through a ribbed face', () => {
  const n = 48, span = 2 * n, cell = 4
  const t = { ...GEOMORPH, ...GLACIATED, hornRibs: 1, hornBeds: 1, hornFoot: 1 }
  const wall = troughLedges(n, cell, 349433, t, 8071)
  const bare = troughLedges(n, cell, 349433, { ...t, hornFoot: 0 }, 8071)
  const inward = (x: number, z: number) =>
    Math.max(0, 1 - Math.hypot(Math.min(x, span - x), z - n) * cell / 160)
  const u = Float64Array.from({ length: n * n }, (_, k) => inward(2 * (k % n), 2 * Math.floor(k / n)))
  const relief = Float64Array.from({ length: span * span }, (_, k) => {
    const y = inward(k % span, Math.floor(k / span)) * t.summit
    return y - 0.84 * Math.max(0, Math.min(24, y - 56))
  })
  for (let k = 0; k < u.length; k++) {
    const y = relief[2 * Math.floor(k / n) * span + 2 * (k % n)]
    wall.markHorn(k, 1, u, y)
    bare.markHorn(k, 1, u, y)
  }
  const h = relief.map((y, k) => wall.shape(k % span, Math.floor(k / span), 0, y, relief, y, 1))
  const limit = 2 * cell * Math.tan(14 * Math.PI / 180)
  let changed = 0, spike = 0, dams = 0, cuts = 0
  for (let k = 0; k < h.length; k++) {
    const x = k % span
    const l = x ? k - 1 : k + span - 1, r = x === span - 1 ? k - span + 1 : k + 1
    const a = (k + h.length - span) % h.length, b = (k + span) % h.length
    const before = bare.shape(x, Math.floor(k / span), 0, relief[k], relief, relief[k], 1)
    if (h[k] < before) cuts++
    if (h[k] > before && h[k] >= Math.max(relief[l], relief[r], relief[a], relief[b])) dams++
    if (Math.hypot(relief[r] - relief[l], relief[b] - relief[a]) <= limit) {
      if ([k, l, r, a, b].some(p => h[p] !== relief[p])) changed++
    }
    spike = Math.max(spike, h[k] - Math.max(h[l], h[r], h[a], h[b]))
  }
  expect(changed).toBe(0)
  expect(cuts).toBe(0)
  expect(dams).toBe(0)
  expect(spike).toBeLessThanOrEqual(t.troughPitch)
  expect(Math.max(...h)).toBe(relief[n * span])
})
