import { afterEach, describe, expect, it } from 'vitest'
import { sunDayLength, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { sunSpatialScale } from '../../shared/params'
import { solarCoordinates, wrapHour } from '../../src/world/sky/skyMath'
import { planetHourFor } from '../../src/world/linkStart'
import {
  formatSolarClock,
  formatWorldRowSummary,
  localHourOr,
  localSolarHour,
  solarClockMinute,
} from '../../src/world/sky/localHour'

const RAD_TO_HOURS = 12 / Math.PI

const saved = {
  local: localSolarHour.value,
  scale: sunSpatialScale.value,
  hour: sunTimeOfDay.value,
  dayLength: sunDayLength.value,
}

afterEach(() => {
  localSolarHour.value = saved.local
  sunSpatialScale.value = saved.scale
  sunTimeOfDay.value = saved.hour
  sunDayLength.value = saved.dayLength
})

describe('closed World row local solar clock (#1192)', () => {
  it('shows local dusk 17:06 at Glacial Yeti camp instead of the 09:25 planet room clock', () => {
    sunSpatialScale.value = 1
    sunDayLength.value = 0
    const worldSize = 4096
    // Place the Yeti camp ~7.68 hours east around the planet, matching the #1192 dusk capture.
    const yetiCampX = worldSize * (7.68 / 24)
    const planetHour = planetHourFor(yetiCampX, worldSize, 17.1, 0)
    sunTimeOfDay.value = planetHour

    // Confirm the room clock sits around 09:25 while the sun over the camp is 17:06.
    expect(formatSolarClock(planetHour)).toBe('09:25')

    const observer = { longitude: 0, latitude: 0 }
    solarCoordinates(yetiCampX, 0, worldSize, sunSpatialScale.value, 0, observer)
    localSolarHour.value = wrapHour(planetHour + observer.longitude * RAD_TO_HOURS)

    expect(formatWorldRowSummary('Kaldra', 'Glacial', planetHour)).toBe('Kaldra · Glacial · 17:06')
    expect(localHourOr(planetHour)).toBeCloseTo(17.1, 6)
  })

  it('tracks longitude shifts across planets and wraps cleanly across midnight', () => {
    sunSpatialScale.value = 1
    const worldSize = 4096
    const planetHour = 22.5 // 22:30 UTC at longitude 0
    const observer = { longitude: 0, latitude: 0 }

    const cases: { planet: string; x: number; expected: string }[] = [
      { planet: 'Alpine', x: 0, expected: '22:30' },
      { planet: 'Alpine', x: worldSize * (2 / 24), expected: '00:30' },
      { planet: 'Mars', x: worldSize * (-6 / 24), expected: '16:30' },
      { planet: 'Glacial', x: worldSize * (12 / 24), expected: '10:30' },
    ]

    for (const { planet, x, expected } of cases) {
      solarCoordinates(x, 0, worldSize, sunSpatialScale.value, 0, observer)
      localSolarHour.value = wrapHour(planetHour + observer.longitude * RAD_TO_HOURS)
      expect(formatWorldRowSummary('Vael', planet, planetHour)).toBe(`Vael · ${planet} · ${expected}`)
    }
  })

  it('matches the planet clock when round-planet light is off (sun.spatialScale = 0)', () => {
    sunSpatialScale.value = 0
    const worldSize = 4096
    const planetHour = 9.42
    const observer = { longitude: 0, latitude: 0 }

    solarCoordinates(worldSize * 0.32, 0, worldSize, sunSpatialScale.value, 0, observer)
    expect(observer.longitude).toBe(0)
    localSolarHour.value = wrapHour(planetHour + observer.longitude * RAD_TO_HOURS)

    expect(formatWorldRowSummary('Kaldra', 'Glacial', planetHour)).toBe('Kaldra · Glacial · 09:25')
  })

  it('falls back to the planet clock before any sky frame has run', () => {
    localSolarHour.value = Number.NaN
    expect(formatWorldRowSummary('Kaldra', 'Glacial', 9.42)).toBe('Kaldra · Glacial · 09:25')
  })

  it('formats fixed-width HH:MM across boundary and wrapped hours', () => {
    expect(formatSolarClock(0)).toBe('00:00')
    expect(formatSolarClock(9.42)).toBe('09:25')
    expect(formatSolarClock(17.1)).toBe('17:06')
    expect(formatSolarClock(23.99)).toBe('23:59')
    expect(formatSolarClock(24)).toBe('00:00')
    expect(formatSolarClock(-0.5)).toBe('23:30')
    expect(solarClockMinute(17.1)).toBe(17 * 60 + 6)
  })
})
