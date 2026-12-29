// A late arrival must see the same catch as a player who stayed in the room.
import { expect, it } from 'vitest'
import { flightAt, hopperAt, parkedHeight, portTime, type FlightSite } from './schedule'
import { CATCH, STAND } from './flight'

const site: FlightSite = {
  mounts: [{ x: -28, y: 0, z: 0 }, { x: 28, y: 0, z: 0 }],
  pads: [{ x: -6, y: .325, z: 4 }, { x: 50, y: .325, z: 4 }],
  town: { x: 68, y: 4, z: 748 }, cruiseY: 98,
}

it('exchanges towers without resetting the other ship or the hopper', () => {
  for (const time of [0, 180, 390, 600, 780, 990, 1200]) {
    const past = portTime(time - .000001, 0), next = portTime(time + .000001, 0)
    const p = hopperAt(past, site), q = hopperAt(next, site)
    expect(p.parked && q.parked).toBe(true)
    for (const tower of [0, 1] as const) {
      const a = flightAt(past, tower), b = flightAt(next, tower)
      for (const k of ['x', 'y', 'z'] as const) expect(p[k]).toBeCloseTo(q[k], 6)
      for (const k of ['y', 'z', 'pitch', 'armY', 'spread', 'thrust'] as const) {
        expect(a[k]).toBeCloseTo(b[k], 4)
      }
    }
  }
})

it('samples a late join directly, including a catch across the previous watch', () => {
  const seed = 102488
  const t = 1_800_000_000 - seed % 1200
  const clock = portTime(t - 8, seed)
  expect(flightAt(clock, 0).phase).toBeCloseTo(.368)
  expect(flightAt(clock, 0).pitch).toBe(0)
  expect(flightAt(clock, 0).thrust).toBeGreaterThan(0)
  expect(parkedHeight(clock, 0)).toBeNull()
  expect(parkedHeight(clock, 1)).toBe(STAND)
  expect(parkedHeight(portTime(t, seed), 0)).toBe(CATCH)
  expect(flightAt(portTime(t + 1192, seed), 0)).toEqual(flightAt(clock, 0))
})

it('keeps the parked hull at rest and changes flights only outside the visible approach', () => {
  for (const tower of [0, 1] as const) {
    let last = flightAt(-.25, tower)
    let bad = 0
    for (let i = 0; i < 4800; i++) {
      const t = i / 4, f = flightAt(t, tower), h = parkedHeight(t, tower)
      if (h !== null && (f.pitch !== 0 || f.z !== 0 || Math.abs(f.y - h) > 1e-6)) bad++
      if (f.age < last.age && Math.min(f.y, last.y) < 3000) bad++
      last = f
    }
    expect(bad).toBe(0)
  }
})
