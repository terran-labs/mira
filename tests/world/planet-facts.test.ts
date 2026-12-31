/**
 * The lobby's planet cards (src/world/planetFacts.ts, issue #411). Bugs these catch: a planet
 * with no card or an empty one; a card whose gravity or day length is not what the player finds
 * on landing; a history that rambles past two sentences or carries a dash; and lore left behind
 * for a planet that no longer exists.
 */
import { describe, expect, it } from 'vitest'
import { worldGravity } from '../../shared/params'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { PLANETS } from '../../src/world/planets'
import { currentDeclination, formatDayLength, hourAt, planetDayLength, rotationHours } from '../../src/world/sky/dayCycle'
import { sunNightShare } from '../../src/world/sky/dayParams'
import { sunDirection, type Vec3 } from '../../src/world/sky/skyMath'
import { sunTilt } from '../../src/world/sky/skyParams'
import {
  EARTH_GRAVITY, PLANET_LORE, formatDayNight, formatGravity, formatTemperature,
  planetCard, planetCardById, planetDayNightSeconds, planetDaySeconds, planetGravity,
} from '../../src/world/planetFacts'

describe('planet cards', () => {
  it('has a card for every planet, and no lore for a planet that is gone', () => {
    for (const planet of PLANETS) expect(planetCard(planet), planet.id).toBeDefined()
    expect(Object.keys(PLANET_LORE).sort()).toEqual(PLANETS.map(p => p.id).sort())
    expect(planetCardById('no-such-world')).toBeUndefined()
    expect(planetCardById(undefined)).toBeUndefined()
    expect(planetCardById('moon')).toBe(planetCardById('moon'))
  })

  it('tells each planet\'s history in two sentences, with no dashes', () => {
    const seen = new Set<string>()
    for (const planet of PLANETS) {
      const { history } = planetCard(planet)!
      expect(history.length, planet.id).toBeGreaterThan(60)
      expect(history.length, planet.id).toBeLessThan(260)
      expect(history.match(/[.!?](\s|$)/g)?.length, planet.id).toBe(2)
      expect(history, planet.id).not.toMatch(/[–—]|--/)
      expect(seen.has(history)).toBe(false)
      seen.add(history)
    }
  })

  it('gives six filled facts, one of each kind', () => {
    for (const planet of PLANETS) {
      const { facts } = planetCard(planet)!
      expect(facts.map(f => f.key), planet.id).toEqual(['day', 'gravity', 'temperature', 'weather', 'air', 'surface'])
      for (const fact of facts) for (const text of [fact.label, fact.value, fact.detail]) {
        expect(text.trim().length, `${planet.id} ${fact.key}`).toBeGreaterThan(0)
        expect(text, `${planet.id} ${fact.key}`).not.toMatch(/NaN|undefined|Infinity|[–—]/)
      }
    }
  })

  it('states the gravity the planet has', () => {
    for (const planet of PLANETS) {
      const g = typeof planet.values['world.gravity'] === 'number' ? planet.values['world.gravity'] as number : worldGravity.def.default
      expect(planetGravity(planet), planet.id).toBe(g)
      const fact = planetCard(planet)!.facts.find(f => f.key === 'gravity')!
      expect(fact.value, planet.id).toBe(`${g.toFixed(2)} m/s² · ${(g / EARTH_GRAVITY).toFixed(2)} g`)
    }
    expect(planetCardById('moon')!.facts.find(f => f.key === 'gravity')!.value).toBe('3.72 m/s² · 0.38 g')
    expect(formatGravity(EARTH_GRAVITY)).toBe('9.81 m/s² · 1.00 g')
  })

  it('matches each world\'s actual new-room day and night clock durations (#1195)', () => {
    const out: Vec3 = [0, 0, 0]
    const dec = currentDeclination()
    const samples = 2400
    for (const planet of PLANETS) {
      const explicitLen = typeof planet.values['sun.dayLength'] === 'number' ? planet.values['sun.dayLength'] as number : -1
      const roomTotal = explicitLen < 0 ? planetDayLength(planet.id) : explicitLen > 0 ? explicitLen : 0
      const nightShare = typeof planet.values['sun.nightShare'] === 'number' ? planet.values['sun.nightShare'] as number : sunNightShare.def.default
      const tiltDeg = typeof planet.values['sun.tilt'] === 'number' ? planet.values['sun.tilt'] as number : sunTilt.def.default

      // Measure daylight and night directly from the room's clock (hourAt) and sun elevation (sunDirection).
      let litSamples = 0
      for (let i = 0; i < samples; i++) {
        const t = ((i + 0.5) / samples) * roomTotal
        const hour = hourAt(12, 0, roomTotal, t, nightShare)
        if (sunDirection(hour, tiltDeg, 0, out, dec)[1] >= 0) litSamples++
      }
      const measuredDay = roomTotal * (litSamples / samples)
      const measuredNight = roomTotal - measuredDay

      expect(planetDaySeconds(planet), planet.id).toBe(roomTotal)
      const dn = planetDayNightSeconds(planet)
      expect(dn.total, planet.id).toBe(roomTotal)
      expect(Math.abs(dn.day - measuredDay), `${planet.id} day s`).toBeLessThan(2)
      expect(Math.abs(dn.night - measuredNight), `${planet.id} night s`).toBeLessThan(2)

      const fact = planetCard(planet)!.facts.find(f => f.key === 'day')!
      expect(fact.value, planet.id).toBe(formatDayNight(dn.day, dn.night, dn.total))
      if (Math.round(dn.day) !== Math.round(dn.night)) {
        expect(fact.value, `${planet.id} shows two lengths`).toBe(`${formatDayLength(dn.day)} / ${formatDayLength(dn.night)}`)
      } else {
        expect(fact.value, `${planet.id} equal lengths`).toBe(`${formatDayLength(dn.day)} each`)
      }
      const hours = rotationHours(planet.id)
      expect(fact.detail, planet.id).toBe(`${hours >= 100 ? Math.round(hours) : hours.toFixed(1)} h local day`)
    }

    // A world whose Sun stands still still says so, and equal day/night formats as "X each".
    const stopped = { ...PLANETS[0], values: { ...PLANETS[0].values, 'sun.dayLength': 0 } }
    expect(planetDaySeconds(stopped)).toBe(0)
    expect(planetCard(stopped)!.facts.find(f => f.key === 'day')!.value).toBe('Sun stands still')
    expect(formatDayNight(600, 600, 1200)).toBe('10m each')
    expect(formatDayNight(1536.72, 485.28, 2022)).toBe('25m 37s / 8m 5s')
  })

  it('reads air, cloud and surface from the recipe', () => {
    const fact = (id: string, key: string) => planetCardById(id)!.facts.find(f => f.key === key)!
    expect(fact('moon', 'air')).toMatchObject({ value: '0.32 atm', detail: 'Black sky, sharp stars' })
    expect(fact('ares', 'air').value).toBe('1.00 atm')
    expect(fact('moon', 'weather').detail).not.toMatch(/cloud/)
    expect(fact('moon', 'surface').value).toBe('Dust and craters')
    expect(fact('volcanic', 'surface').value).toMatch(/lava sea$/)
    expect(fact('ice', 'surface').value).toMatch(/frozen sea$/)
    expect(fact('archipelago', 'surface').value).toBe('70% sea')
    expect(fact('alpine', 'air').detail).toBe('Aurora 105%')
    expect(fact('alpine', 'weather').detail).toContain(`${Math.round(100 * ALPINE_SIERRA_SETTINGS['weather.cloudCoverage'])}% cloud`)
    expect(fact('alpine', 'surface').value).not.toMatch(/sea/)
    const swampCloud = Math.round(100 * Number(PLANETS.find(p => p.id === 'swamp')!.values['weather.cloudCoverage']))
    expect(fact('swamp', 'weather').detail).toContain(`${swampCloud}% cloud`)
    expect(fact('swamp', 'air').value).toBe('1.00 atm')
  })

  it('gives a temperature range that runs from cold to warm', () => {
    for (const planet of PLANETS) {
      const [low, high] = PLANET_LORE[planet.id].temperature
      expect(low, planet.id).toBeLessThan(high)
      expect(planetCard(planet)!.facts.find(f => f.key === 'temperature')!.value).toBe(formatTemperature([low, high]))
    }
    expect(formatTemperature([-173, 127])).toBe('-173 to 127 °C')
  })
})
