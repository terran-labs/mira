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
import { effectiveDayLength, formatDayLength, rotationHours } from '../../src/world/sky/dayCycle'
import { EARTH_GRAVITY, PLANET_LORE, formatGravity, formatTemperature, planetCard, planetCardById, planetDaySeconds, planetGravity } from '../../src/world/planetFacts'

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
    expect(planetCardById('moon')!.facts.find(f => f.key === 'gravity')!.value).toBe('1.62 m/s² · 0.17 g')
    expect(formatGravity(EARTH_GRAVITY)).toBe('9.81 m/s² · 1.00 g')
  })

  it('states the day and night the planet\'s clock keeps', () => {
    for (const planet of PLANETS) {
      const seconds = planetDaySeconds(planet)
      expect(seconds, planet.id).toBe(effectiveDayLength(typeof planet.values['sun.dayLength'] === 'number' ? planet.values['sun.dayLength'] as number : -1, planet.id))
      expect(seconds, planet.id).toBeGreaterThan(0)
      const fact = planetCard(planet)!.facts.find(f => f.key === 'day')!
      expect(fact.value, planet.id).toBe(`${formatDayLength(seconds / 2)} each`)
      const hours = rotationHours(planet.id)
      expect(fact.detail, planet.id).toBe(`${hours >= 100 ? Math.round(hours) : hours.toFixed(1)} h local day`)
    }
  })

  it('reads air, cloud and surface from the recipe', () => {
    const fact = (id: string, key: string) => planetCardById(id)!.facts.find(f => f.key === key)!
    expect(fact('moon', 'air').value).toBe('Vacuum')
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
    expect(fact('swamp', 'air').value).toMatch(/^(Thick|Dense), 1\./)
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
