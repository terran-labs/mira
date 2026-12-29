// A late arrival must see the same catch as a player who stayed in the room.
import { expect, it } from 'vitest'
import { flightAt, hopperAt, parkedHeight, portTime, type FlightSite } from './schedule'
import { CATCH, STAND } from './flight'
import { canonical, portSite } from './site'
import { wrapDelta } from '../../../shared/wrap'

it('takes the canyon turn across the seam without moving the parked shuttle or the catch', () => {
  const route=portSite({x:0,y:0,z:0},0,2048,{x:0,y:0,z:750},130)
  route.crossing={town:{...route.town,z:750-2048},gate:{x:260,y:180,z:-600},tangent:{x:140,y:0,z:0}}
  route.entry={x:290,y:260,z:-640}
  for (const catchTime of [180,390]) {
    const tower=catchTime===180?1:0
    const begin=catchTime===180?124:304
    const before=canonical(route,hopperAt(begin-.01,route))
    const after=canonical(route,hopperAt(begin,route))
    expect(wrapDelta(before.z,after.z,route.size)).toBeCloseTo(0)
    expect(hopperAt(begin+14,route)).toMatchObject(route.crossing.gate)
    expect(hopperAt(begin+28,route)).toMatchObject(route.pads[tower])
    expect(flightAt(catchTime,tower,route)).toEqual(flightAt(catchTime,tower))
    for(const age of [-36,-13]){
      const a=flightAt(catchTime+age-.000001,tower,route)
      const b=flightAt(catchTime+age+.000001,tower,route)
      expect(Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)).toBeLessThan(.001)
    }
  }
})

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
