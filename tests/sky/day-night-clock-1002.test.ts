/**
 * The World card's Day and Night sliders and the Real time clock (#1002).
 *
 * The bugs these catch: a slider pair the clock cannot run (the sun stops, runs backwards or the
 * night is not as long as it says); moving one slider changes the other half or jumps the hour;
 * the planet's own day cannot be got back; two players in a room see different hours; Real time
 * drifts off the first player's clock, or a second player's clock moves it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { setArrivalClock, localHourAt, longitudeHours } from '../../src/world/sky/arrival'
import {
  anchorRealTime, bindDayClock, currentHour, cyclePhaseFromSolarHour, effectiveDayLength, effectiveNightShare,
  hourAt, padHour, planetDayLength, realTimeOn, setDayClock, setPadHours, solarHourFromCyclePhase,
} from '../../src/world/sky/dayCycle'
import { CLOCK_PLANET, CLOCK_REAL, sunClock, sunDayEpoch, sunDayLength, sunNightShare } from '../../src/world/sky/dayParams'
import { sunTimeOfDay } from '../../src/world/sky/skyParams'
import { currentPlanet } from '../../src/world/planets'
import {
  HALF_MAX, HALF_MIN, HALF_STOPS, currentHalves, halfReset, halfToPosition, ownHalves, parseHalf,
  positionToHalf, setHalf, settingsFor, stepHalf,
} from '../../src/ui/inspector/dayLength'

let now = 1_800_000_000
let unbind: () => void = () => {}
const own = () => planetDayLength(currentPlanet().id)
const wall = () => { const d = new Date(); return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600 }
/** Hours between two hours of the day, the short way round. */
const apart = (a: number, b: number) => Math.abs((((a - b) % 24) + 36) % 24 - 12)

beforeEach(() => {
  now = 1_800_000_000
  params.set(sunClock.def.id, CLOCK_PLANET, 'remote')
  params.set(sunNightShare.def.id, sunNightShare.def.default, 'remote')
  params.set(sunDayLength.def.id, own(), 'remote')
  params.set(sunTimeOfDay.def.id, 9, 'remote')
  params.set(sunDayEpoch.def.id, now, 'remote')
  setDayClock(() => now)
  setPadHours(() => 0)
  unbind = bindDayClock()
})
afterEach(() => {
  unbind()
  setDayClock(() => Date.now() / 1000)
  setPadHours(() => 0)
  params.set(sunClock.def.id, CLOCK_PLANET, 'remote')
  params.set(sunNightShare.def.id, sunNightShare.def.default, 'remote')
})

describe('every pair of slider positions is a day the clock can run', () => {
  it('keeps each half its stated length and the sun moving forward', () => {
    for (const day of HALF_STOPS) for (const night of HALF_STOPS) {
      const { dayLength, nightShare } = settingsFor({ day, night }, own()), what = `day ${day} s, night ${night} s`
      params.set(sunNightShare.def.id, nightShare, 'remote')
      expect(sunNightShare.value, what).toBeCloseTo(nightShare, 12)
      expect(sunDayLength.def.max!, what).toBeGreaterThanOrEqual(dayLength)
      expect(cyclePhaseFromSolarHour(18, nightShare) * dayLength, what).toBeCloseTo(day, 6)
      let last = -1
      for (let i = 0; i < 400; i++) {
        const hours = (solarHourFromCyclePhase(i / 400, nightShare) + 18) % 24
        expect(hours, `${what} at ${i}`).toBeGreaterThan(last)
        last = hours
        const back = cyclePhaseFromSolarHour((hours + 6) % 24, nightShare)
        expect(Math.abs(back - i / 400), `${what} at ${i}`).toBeLessThan(1e-9)
      }
    }
  })
})

describe('the sliders', () => {
  it('changes one half, keeps the other and the hour, and comes back to the planet\'s own', () => {
    const planet = ownHalves(own())
    for (const [half, other] of [['day', 'night'], ['night', 'day']] as const) {
      now += 100
      const hour = currentHour(), kept = currentHalves()[other]
      setHalf(half, HALF_MIN)
      expect(currentHalves()[half]).toBeCloseTo(HALF_MIN, 6)
      expect(currentHalves()[other]).toBeCloseTo(kept, 6)
      expect(apart(currentHour(), hour)).toBeLessThan(1e-6)
      expect(halfReset(half).changed()).toBe(true)
      expect(halfReset(other).changed()).toBe(false)
      halfReset(half).apply()
      expect(currentHalves()[half]).toBeCloseTo(planet[half], 6)
      // Exactly the automatic day: it follows the planet again, not a copy of its length.
      expect(sunDayLength.value).toBe(own())
      expect(sunNightShare.value).toBe(sunNightShare.def.default)
    }
  })

  it('reaches both ends and the planet\'s own by drag, by key and by typing', () => {
    const planet = ownHalves(own()).day
    expect(positionToHalf(0, planet)).toBe(HALF_MIN)
    expect(positionToHalf(1, planet)).toBe(HALF_MAX)
    expect(positionToHalf(halfToPosition(planet), planet)).toBe(planet)
    let at = HALF_MIN
    const seen = new Set<number>([at])
    for (let i = 0; i < 40; i++) { at = stepHalf(at, planet, 1); seen.add(at) }
    expect(at).toBe(HALF_MAX)
    expect(seen.has(planet)).toBe(true)
    expect(stepHalf(HALF_MIN, planet, -1)).toBe(HALF_MIN)
    expect(parseHalf('5', planet)).toBe(300)
    expect(parseHalf('90 s', planet)).toBe(90)
    expect(parseHalf('500', planet)).toBe(HALF_MAX)
    expect(parseHalf('planet', planet)).toBe(planet)
    expect(parseHalf('soon', planet)).toBeNull()
  })
})

describe('Real time', () => {
  it('is off by default', () => expect(sunClock.def.default).toBe(CLOCK_PLANET))

  it('puts the pad at the clock of whoever turns it on, and keeps real pace', () => {
    setPadHours(() => 5)
    setHalf('day', 120)
    params.set(sunClock.def.id, CLOCK_REAL)
    expect(apart(padHour(), wall())).toBeLessThan(0.01)
    const start = currentHour()
    now += 3 * 3600
    expect(apart(currentHour(), start + 3)).toBeLessThan(1e-6)
    // The planet's own pace, as set, comes back without a jump.
    const hour = currentHour()
    params.set(sunClock.def.id, CLOCK_PLANET)
    expect(apart(currentHour(), hour)).toBeLessThan(1e-6)
    expect(currentHalves().day).toBeCloseTo(120, 6)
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

  it('follows the first player in, and never a joiner', () => {
    const size = 2048, padX = 700
    setPadHours(() => longitudeHours(padX, size))
    params.set(sunClock.def.id, CLOCK_REAL, 'remote')
    params.set(sunTimeOfDay.def.id, 1, 'remote')
    expect(setArrivalClock(padX, size, { others: 1, keepsHour: false })).toBeNull()
    expect(sunTimeOfDay.value).toBe(1)
    setArrivalClock(padX, size, { others: 0, keepsHour: true })
    expect(apart(localHourAt(currentHour(), padX, size), wall())).toBeLessThan(0.01)
  })
})

it('two players agree on the hour in every mode, from the settings the room holds', () => {
  const ids = [sunTimeOfDay, sunDayEpoch, sunDayLength, sunNightShare, sunClock].map(p => p.def.id)
  const modes: (() => void)[] = [
    () => {}, () => setHalf('day', HALF_MIN), () => setHalf('night', HALF_MAX),
    () => params.set(sunClock.def.id, CLOCK_REAL), () => params.set(sunDayLength.def.id, 0),
  ]
  for (const [i, mode] of modes.entries()) {
    mode()
    now += 37
    const room = Object.fromEntries(ids.map(id => [id, params.get(id)!.value]))
    const host = currentHour()
    // A guest's page: its own clock settings first, then the room's, one message at a time.
    params.set(sunClock.def.id, i % 2 ? CLOCK_REAL : CLOCK_PLANET, 'remote')
    params.set(sunDayLength.def.id, 333, 'remote')
    params.set(sunNightShare.def.id, 0.4, 'remote')
    for (const id of [...ids].reverse()) params.set(id, room[id], 'remote')
    expect(currentHour(), `mode ${i}`).toBeCloseTo(host, 9)
    expect(hourAt(sunTimeOfDay.value, sunDayEpoch.value, effectiveDayLength(), now, effectiveNightShare())).toBeCloseTo(host, 9)
  }
  anchorRealTime('remote')
})
