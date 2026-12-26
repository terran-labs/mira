/**
 * Seasons (#602). Off by default: the same hour gives the same sun on every world, for every player
 * in a room and after a reload. On, a stopped day clock holds the season still. A failure here is a
 * player seeing the light change at a fixed hour, or two players in a room under different suns.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { PLANETS } from '../../src/world/planets'
import { SUMMER_DECLINATION } from '../../src/world/sky/dayCycle'
import { surfaceSky } from '../../src/world/sky/ephemeris'
import { sunDirection, type Vec3 } from '../../src/world/sky/skyMath'
import { sunDayEpoch, sunDayLength, sunYearDays } from '../../src/world/sky/dayParams'

const T = Date.parse('2026-12-12T00:13:54Z') / 1000
const CLOCKS = [T, T + 60, T + 90, T + 3_600, T + 86_400 * 9]
const sunAt = (sky: typeof surfaceSky, id: string, now: number, hour = 9, latitude = 12): Vec3 => {
  const sun: Vec3 = [0, 0, 0]
  sky(id, now, hour, latitude, 0, sun)
  return sun
}
const saved = { year: sunYearDays.value, length: sunDayLength.value, epoch: sunDayEpoch.value }
afterEach(() => {
  params.set(sunYearDays.def.id, saved.year); params.set(sunDayLength.def.id, saved.length); params.set(sunDayEpoch.def.id, saved.epoch)
})

it('is off by default on every channel', () => {
  expect(sunYearDays.def.default).toBe(0)
  expect(sunYearDays.def.scope).toBe('world')
})

it.each(PLANETS.map(p => p.id))('with seasons off, %s has one fixed summer sun for each hour whatever the room clock', id => {
  params.set(sunDayEpoch.def.id, T - 500)
  const summer = sunDirection(9, 12, 0, [0, 0, 0], SUMMER_DECLINATION)
  for (const now of CLOCKS) {
    const sun = sunAt(surfaceSky, id, now)
    for (let i = 0; i < 3; i++) expect(sun[i]).toBeCloseTo(summer[i], 12)
  }
})

it('a reload computes the same sun as the page before it', async () => {
  params.set(sunDayEpoch.def.id, T - 500)
  const before = PLANETS.map(p => sunAt(surfaceSky, p.id, T + 123))
  vi.resetModules()
  const fresh = await import('../../src/world/sky/ephemeris')
  const after = PLANETS.map(p => sunAt(fresh.surfaceSky, p.id, T + 987))
  expect(after).toEqual(before)
})

it.each(PLANETS.map(p => p.id))('with seasons on and the day clock stopped, %s holds its season', id => {
  params.set(sunYearDays.def.id, 360)
  params.set(sunDayLength.def.id, 0)
  params.set(sunDayEpoch.def.id, T)
  const first = sunAt(surfaceSky, id, T)
  for (const now of CLOCKS) expect(sunAt(surfaceSky, id, now)).toEqual(first)
})

it('with seasons on, the noon sun moves through the year', () => {
  params.set(sunYearDays.def.id, 4)
  params.set(sunDayLength.def.id, 300)
  params.set(sunDayEpoch.def.id, T)
  const heights = Array.from({ length: 8 }, (_, k) => sunAt(surfaceSky, 'volcanic', T + k * 150, 12, 30)[1])
  expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.1)
})
