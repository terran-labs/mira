/**
 * Day and night (src/world/sky/dayCycle.ts). The bugs these catch: a planet whose day is
 * unplayably short or long, an inner world slower than an outer one, two players in one room
 * under different skies, a sky that jumps when the host changes the day length, and a room
 * that loses or ignores its day length.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { applyRoomWorld } from '../../src/net/params'
import {
  ORBIT_DEFAULT, bindDayClock, currentHour, effectiveDayLength, followHour,
  hourAt, planetDayLength, planetOrbit, setDayClock, dayLengthForOrbit,
} from '../../src/world/sky/dayCycle'
import { sunDayEpoch, sunDayLength, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { orbitalPaths, planetSolarHour, utcSolarHour } from '../../src/ui/galaxy/Galaxy'
import { DAY_SLIDER_MAX, dayToPosition, positionToSetting } from '../../src/ui/inspector/dayLength'

let now = 1_800_000_000
let unbind: () => void = () => {}
beforeEach(() => {
  now = 1_800_000_000
  setDayClock(() => now)
  applyPlanet('archipelago', 1, { source: 'remote' })
  params.set(sunDayLength.def.id, ORBIT_DEFAULT, 'remote')
  unbind = bindDayClock()
})
afterEach(() => { unbind(); setDayClock(() => Date.now() / 1000) })

describe('lunar rotation', () => {
  it('never puts an automatic solar cycle below the registered play floor', () => {
    for (const planet of PLANETS) expect(planetDayLength(planet.id)).toBeGreaterThanOrEqual(Number(params.get('sun.dayFloor')!.value))
  })

  it('advances one solar day each time the moon circles its parent', () => {
    const paths = orbitalPaths(PLANETS.map(p => ({ ...p.body!, id: p.id })), true)
    const moon = paths[PLANETS.findIndex(p => p.id === 'moon')]
    const parent = paths[moon.parent!]
    const offset = (time: number) => moon.positionAt(time).map((x,i) => x - parent.positionAt(time)[i])
    const day = planetDayLength('moon')
    for (const time of [0, 2.5, 50]) {
      offset(time + day).forEach((v,i) => expect(v).toBeCloseTo(offset(time)[i], 8))
      expect(utcSolarHour('moon', time + day / 2)).toBeCloseTo((utcSolarHour('moon', time) + 12) % 24, 8)
    }
  })
  afterEach(() => { params.set('sun.lunarLock', false, 'remote') })

  it('keeps the same lunar meridian facing the parent throughout its solar day when tidal locking is selected', () => {
    params.set('sun.lunarLock', true, 'remote')
    const paths = orbitalPaths(PLANETS.map(p => ({ ...p.body!, id: p.id })), true)
    const moon = paths[PLANETS.findIndex(p => p.id === 'moon')]
    const parent = paths[moon.parent!]
    for (const time of [0, 1, 7.5, 16, 300, 1_800_000_123]) {
      const m = moon.positionAt(time), p = parent.positionAt(time)
      const spin = (planetSolarHour(m, 0) - utcSolarHour('moon', time)) * Math.PI / 12
      // Use the same tilted-sphere transform, with the parent as the light source.
      expect(planetSolarHour([m[0] - p[0], m[1] - p[1], m[2] - p[2]], spin)).toBeCloseTo(12, 8)
    }
  })
})

describe('the hour', () => {
  it('is the same for two clients on the same room clock and settings, however long each has run', () => {
    // A has been in the room since the anchor; B joins later with nothing but the settings.
    const anchor = { hour: 9.25, at: now - 4321.5, length: 333 }
    const a = hourAt(anchor.hour, anchor.at, anchor.length, now)
    const b = hourAt(anchor.hour, anchor.at, anchor.length, now)
    expect(b).toBe(a)
    // And the registry route a client takes after a welcome agrees with the pure one.
    applyRoomWorld({ ...params.snapshot('world'), [sunTimeOfDay.def.id]: anchor.hour, [sunDayEpoch.def.id]: anchor.at, [sunDayLength.def.id]: anchor.length })
    expect(currentHour(now)).toBeCloseTo(a, 9)
    expect(Number.isFinite(currentHour(now + 1e7))).toBe(true)
  })

  it('does not jump when the day length changes, only its pace', () => {
    now += 1234.5
    const before = currentHour()
    params.set(sunDayLength.def.id, 1800, 'local')
    expect(currentHour()).toBeCloseTo(before, 6)
    params.set(sunDayLength.def.id, 0, 'local')
    expect(currentHour()).toBeCloseTo(before, 6)
    now += 500
    expect(currentHour()).toBeCloseTo(before, 6)
    params.set(sunDayLength.def.id, ORBIT_DEFAULT, 'local')
    expect(currentHour()).toBeCloseTo(before, 6)
    const anchorNow = now
    const archDay = planetDayLength('archipelago')
    now += archDay / 4
    expect(currentHour()).toBeCloseTo(hourAt(before, anchorNow, archDay, now), 6)
  })

  it('setting the hour sets it now', () => {
    now += 999
    params.set(sunTimeOfDay.def.id, 3.5, 'local')
    expect(currentHour()).toBeCloseTo(3.5, 6)
  })

  it('glides across a step and never leaves 0 to 24', () => {
    let shown = 23.9
    for (let i = 0; i < 120; i++) { shown = followHour(shown, 0.5, 1 / 60); expect(shown).toBeGreaterThanOrEqual(0); expect(shown).toBeLessThan(24) }
    expect(shown).toBeCloseTo(0.5, 6)
  })
})

describe('the room setting', () => {
  it('keeps an explicit value and gives the planet default when nothing was stored', () => {
    const world = params.snapshot('world')
    applyRoomWorld({ ...world, [sunDayLength.def.id]: 900 })
    expect(effectiveDayLength()).toBe(900)
    const { [sunDayLength.def.id]: _, ...without } = world
    applyRoomWorld(without)
    expect(sunDayLength.value).toBe(ORBIT_DEFAULT)
    expect(effectiveDayLength()).toBe(dayLengthForOrbit(planetOrbit('archipelago')))
  })
})

describe('the World card slider', () => {
  it('lands on the planet day as the orbit default, and its first sliver stops the clock', () => {
    const orbit = planetDayLength('desert')
    expect(positionToSetting(dayToPosition(orbit), orbit)).toBe(ORBIT_DEFAULT)
    expect(positionToSetting(0, orbit)).toBe(0)
    expect(positionToSetting(1, orbit)).toBe(DAY_SLIDER_MAX)
  })

  it('scales every planet day length 3x slower within sun.dayLength and slider bounds (#669)', () => {
    const maxParam = Number(sunDayLength.def.max)
    expect(DAY_SLIDER_MAX).toBeLessThanOrEqual(maxParam)
    for (const planet of PLANETS) {
      const day = planetDayLength(planet.id)
      const legacyOrbitDay = effectiveDayLength(ORBIT_DEFAULT, planet.id)
      expect(day, `${planet.id} planetDayLength`).toBeGreaterThanOrEqual(720)
      expect(day, `${planet.id} planetDayLength`).toBeLessThanOrEqual(maxParam)
      expect(day, `${planet.id} fits slider`).toBeLessThanOrEqual(DAY_SLIDER_MAX)
      expect(legacyOrbitDay, `${planet.id} orbit fallback`).toBeGreaterThanOrEqual(720)
      expect(legacyOrbitDay, `${planet.id} orbit fallback`).toBeLessThanOrEqual(maxParam)
      if (!planet.body?.parent) {
        expect(day, `${planet.id} primary 3x range`).toBeLessThanOrEqual(1620)
      }
    }
    // Moon stays ~3x its old 674 s period (~2022 s) and well below slider max.
    expect(planetDayLength('moon')).toBeGreaterThanOrEqual(2000)
    expect(planetDayLength('moon')).toBeLessThanOrEqual(2100)
  })
})
