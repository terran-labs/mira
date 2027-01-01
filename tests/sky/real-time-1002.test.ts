/**
 * The Real time clock (#1002).
 *
 * The bugs these catch: Real time drifts off the first player's clock, or a joiner's clock moves it; the planet's own pace
 * does not come back, or jumps the hour; a saved or linked world on Real time opens at the hour it was saved; two players
 * in a room see different hours.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { firstDiveHour, LandingHour } from '../../src/world/landingHour'
import { applyPlanet, currentPlanet } from '../../src/world/planets'
import {
  bindDayClock, currentHour, effectiveDayLength, hourAt, padHour, planetDayLength, REAL_DAY, realTimeOn, setDayClock, setPadHours,
} from '../../src/world/sky/dayCycle'
import { CLOCK_PLANET, CLOCK_REAL, sunClock, sunDayEpoch, sunDayLength } from '../../src/world/sky/dayParams'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { sunTimeOfDay } from '../../src/world/sky/skyParams'

const SIZE = 2048, PAD = 700
let now = 1_800_000_000, unbind: () => void = () => {}, before: ReturnType<typeof params.snapshot>
const own = () => planetDayLength(currentPlanet().id)
const wall = () => { const d = new Date(); return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600 }
/** Hours between two hours of the day, the short way round. */
const apart = (a: number, b: number) => Math.abs((((a - b) % 24) + 36) % 24 - 12)
/** A visit that lands at PAD. */
const visit = (alone: boolean) => new LandingHour({ size: SIZE, wrapSize: SIZE, ready: true, canyonStart: () => undefined, spawnPoint: () => { throw Error('the pad is known') },
  materializationPoint: () => ({ position: { x: PAD, y: 0, z: 0 }, heading: 0 }) } as never, () => alone)

beforeEach(() => {
  before = params.snapshot()
  now = 1_800_000_000
  applyPlanet('volcanic', 42, { source: 'preset' })
  setDayClock(() => now)
  setPadHours(() => 0)
  unbind = bindDayClock()
  params.set(sunTimeOfDay.def.id, 9, 'preset')
})
afterEach(() => {
  unbind()
  params.applySnapshot(before, 'remote')
  setDayClock(() => Date.now() / 1000)
  setPadHours(() => 0)
})

describe('Real time', () => {
  it('is off by default', () => expect(sunClock.def.default).toBe(CLOCK_PLANET))

  it('puts the landing at the clock of whoever turns it on, keeps real pace, and gives the planet\'s own back without a jump', () => {
    setPadHours(() => 5)
    params.set(sunClock.def.id, CLOCK_REAL)
    expect(apart(padHour(), wall())).toBeLessThan(0.01)
    const start = currentHour()
    now += 3 * 3600
    expect(apart(currentHour(), start + 3)).toBeLessThan(1e-6)
    const hour = currentHour()
    params.set(sunClock.def.id, CLOCK_PLANET)
    expect(apart(currentHour(), hour)).toBeLessThan(1e-6)
    expect(effectiveDayLength()).toBe(own())
  })

  it('catches up with the clock after a pause, and an hour chosen by hand ends it', () => {
    params.set(sunClock.def.id, CLOCK_REAL)
    params.set(sunDayLength.def.id, 0)
    const stopped = currentHour()
    now += 5000
    expect(currentHour()).toBeCloseTo(stopped, 9)
    params.set(sunDayLength.def.id, own())
    expect(apart(padHour(), wall())).toBeLessThan(0.01)
    params.set(sunTimeOfDay.def.id, 3)
    expect(realTimeOn()).toBe(false)
    expect(currentHour()).toBeCloseTo(3, 9)
    expect(effectiveDayLength()).toBe(own())
  })

  it('opens a saved or linked world at the clock of its first player, and never moves for a joiner', () => {
    params.set(sunClock.def.id, CLOCK_REAL)
    const saved = { ...params.snapshot('world', true), [sunClock.def.id]: CLOCK_REAL, [sunTimeOfDay.def.id]: wall() > 12 ? 2 : 20 }
    for (const ids of [Object.keys(saved), Object.keys(saved).reverse()]) {
      params.applySnapshot(Object.fromEntries(ids.map(id => [id, saved[id]])), 'local')
      expect(realTimeOn()).toBe(true)
      const first = { saved: true, animal: false, query: new URLSearchParams() }, dive = firstDiveHour('volcanic', false, first)!
      visit(true).begin(first)
      expect(apart(hourWhere(PAD, SIZE, now), wall())).toBeLessThan(0.06)
      expect('local' in dive && apart(dive.local, wall())).toBeLessThan(0.01)
    }
    // Somebody else's room, twelve hours off this player's clock.
    const joiner = visit(false)
    joiner.begin()
    params.set(sunTimeOfDay.def.id, (currentHour() + 12) % 24, 'remote'); params.set(sunDayEpoch.def.id, now - 60, 'remote')
    const room = currentHour()
    joiner.welcomed(); joiner.grounded(); joiner.lift()
    expect(currentHour()).toBe(room)
  })

  it('two players agree on the hour in every mode, from the settings the room holds', () => {
    const ids = [sunTimeOfDay, sunDayEpoch, sunDayLength, sunClock].map(p => p.def.id)
    const modes = [() => {}, () => params.set(sunDayLength.def.id, 60), () => params.set(sunClock.def.id, CLOCK_REAL), () => params.set(sunDayLength.def.id, 0)]
    for (const [i, mode] of modes.entries()) {
      mode(); now += 37
      const room = Object.fromEntries(ids.map(id => [id, params.get(id)!.value])), host = currentHour()
      // A guest's page: clock settings of its own first, then the room's, one message at a time.
      params.set(sunClock.def.id, i % 2 ? CLOCK_REAL : CLOCK_PLANET, 'remote'); params.set(sunDayLength.def.id, 333, 'remote')
      for (const id of [...ids].reverse()) params.set(id, room[id], 'remote')
      expect(currentHour(), `mode ${i}`).toBeCloseTo(host, 9)
      const day = room[sunDayLength.def.id] === 0 ? 0 : room[sunClock.def.id] === CLOCK_REAL ? REAL_DAY : Number(room[sunDayLength.def.id])
      expect(hourAt(Number(room[sunTimeOfDay.def.id]), Number(room[sunDayEpoch.def.id]), day, now), `mode ${i}`).toBeCloseTo(host, 9)
    }
  })
})
