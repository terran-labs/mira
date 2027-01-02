import { afterEach, describe, expect, it } from 'vitest'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { params } from '../../shared/params'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { planetDayLength } from '../../src/world/sky/dayCycle'
import { defaultOf, differs, NOT_RESET, worldRecipeDefault } from '../../src/ui/inspector/defaults'
import { fraction, storedValue } from '../../src/ui/inspector/model'
import { bindStepRange } from '../../src/ui/inspector/stepRange'

function resetWorldToVolcanic(): void {
  applyPlanet('volcanic', 1, { resetWorld: true })
  params.set('sun.dayLength', planetDayLength('volcanic'), 'preset')
}

describe('inspector biome-recipe defaults across all 10 biomes', () => {
  afterEach(() => {
    resetWorldToVolcanic()
  })

  it('keeps fresh worlds at their true recipe default across all 10 biomes without false active resets', () => {
    expect(PLANETS.length).toBe(10)
    for (const planet of PLANETS) {
      applyPlanet(planet.id, 1, { fresh: planet.id === 'alpine', resetWorld: true })
      params.set('sun.dayLength', planetDayLength(planet.id), 'preset')

      const unexpected: string[] = []
      for (const p of params.all()) {
        if (p.def.scope !== 'world' || p.def.hidden || NOT_RESET[p.def.id]) continue
        if (p.def.id === 'terrain.look') continue
        const target = defaultOf(p.def)
        if (differs(p.value, target)) {
          unexpected.push(`${planet.id}:${p.def.id} value=${String(p.value)} defaultOf=${String(target)}`)
        }
      }
      expect(unexpected, `fresh ${planet.id} should match defaultOf()`).toEqual([])
      expect(defaultOf(params.get('sun.dayLength')!.def)).toBe(planetDayLength(planet.id))
    }
  })

  it('resolves Volcanic recipe fog/aurora/dayLength overrides and detects player deviations', () => {
    resetWorldToVolcanic()
    // Volcanic cosmic violet recipe (#1695) lowers fogDensity to 0.00009 and lifts aurora to 0.95.
    const checks: [string, number, number][] = [
      ['weather.fogDensity', 0.00009, 0.002],
      ['sky.aurora', 0.95, 1.5],
      ['weather.fogCoast', 0, 0.8],
      ['weather.fogValley', 0, 0.9],
      ['sun.dayLength', planetDayLength('volcanic'), 120],
    ]
    for (const [id, expected, edited] of checks) {
      const p = params.get(id)!
      expect(defaultOf(p.def), id).toBe(expected)
      expect(differs(p.value, defaultOf(p.def)), `${id} starts clean`).toBe(false)

      params.set(id, edited, 'local')
      expect(differs(p.value, defaultOf(p.def)), `${id} lights up after edit`).toBe(true)

      params.set(id, defaultOf(p.def), 'local')
      expect(differs(p.value, defaultOf(p.def)), `${id} clears after reset`).toBe(false)
      expect(p.value, `${id} restored`).toBe(expected)
    }
  })

  it('distinguishes Alpine Sierra (rev 1/2) from legacy Alpine (rev 0) and keeps revision/ascent resettable', () => {
    // Fresh Sierra Alpine rev 2
    applyPlanet('alpine', 1, { fresh: true, resetWorld: true })
    expect(defaultOf(params.get('terrain.snowLine')!.def)).toBe(ALPINE_SIERRA_SETTINGS['terrain.snowLine'])
    expect(defaultOf(params.get('weather.fogDensity')!.def)).toBe(ALPINE_SIERRA_SETTINGS['weather.fogDensity'])
    expect(defaultOf(params.get('sun.timeOfDay')!.def)).toBe(ALPINE_SIERRA_SETTINGS['sun.timeOfDay'])
    expect(defaultOf(params.get('sky.aurora')!.def)).toBe(1.05)

    // Editing terrain.alpineRevision alone to 0 still keeps Sierra active via alpineAscent === 1
    params.set('terrain.alpineRevision', 0, 'local')
    expect(defaultOf(params.get('terrain.alpineRevision')!.def)).toBe(ALPINE_SIERRA_SETTINGS['terrain.alpineRevision'])
    expect(differs(params.get('terrain.alpineRevision')!.value, defaultOf(params.get('terrain.alpineRevision')!.def))).toBe(true)
    params.set('terrain.alpineRevision', defaultOf(params.get('terrain.alpineRevision')!.def), 'local')

    // Editing terrain.alpineAscent alone to 0 still keeps Sierra active via alpineRevision === 2
    params.set('terrain.alpineAscent', 0, 'local')
    expect(defaultOf(params.get('terrain.alpineAscent')!.def)).toBe(ALPINE_SIERRA_SETTINGS['terrain.alpineAscent'])
    expect(differs(params.get('terrain.alpineAscent')!.value, defaultOf(params.get('terrain.alpineAscent')!.def))).toBe(true)

    // Legacy Alpine rev 0 uses base alpine recipe values, not ALPINE_SIERRA_SETTINGS
    applyPlanet('alpine', 1, { fresh: false, resetWorld: true })
    expect(defaultOf(params.get('terrain.snowLine')!.def)).toBe(0.36)
    expect(defaultOf(params.get('weather.fogDensity')!.def)).toBe(0.0003)
    expect(defaultOf(params.get('terrain.alpineRevision')!.def)).toBe(0)
  })

  it('restores Moon gravity, Ice frozen sea, Mire clarity, and Mars snowLine to their biome defaults', () => {
    applyPlanet('moon', 1, { resetWorld: true })
    for (const id of ['world.gravity', 'world.atmosphere']) {
      const { def } = params.get(id)!
      expect(defaultOf(def)).toBe(def.default)
    }

    applyPlanet('ice', 1, { resetWorld: true })
    expect(defaultOf(params.get('world.seaFrozen')!.def)).toBe(true)

    applyPlanet('swamp', 1, { resetWorld: true })
    const clarity = params.get('water.clarity')!
    params.set('water.clarity', clarity.def.default, 'local')
    expect(defaultOf(clarity.def)).toBe(PLANETS.find(p => p.id === 'swamp')!.values['water.clarity'])

    applyPlanet('ares', 1, { resetWorld: true })
    expect(defaultOf(params.get('terrain.snowLine')!.def)).toBe(0.72)
  })

  // Bug (#964): "Reset 2 changes" in the World card set the seed to 1 and the biome to Volcanic,
  // replacing the planet for everyone in the room. Each new world is given its seed and its biome,
  // so neither is ever "changed", and no reset may count or move them.
  it('never counts a world’s own seed or biome as a change, on any planet', () => {
    for (const planet of PLANETS) {
      applyPlanet(planet.id, 918273, { fresh: planet.id === 'alpine', resetWorld: true })
      params.set('sun.dayLength', planetDayLength(planet.id), 'preset')
      // What a group or card reset would run: every world row that reads as changed.
      const wouldReset = params.all()
        .filter(p => p.def.scope === 'world' && !p.def.hidden && !NOT_RESET[p.def.id] && differs(p.value, defaultOf(p.def)))
        .map(p => p.def.id)
      expect(wouldReset, `fresh ${planet.id}, seed 918273`).toEqual([])
      expect(params.get('world.seed')!.value).toBe(918273)
    }
  })

  it('falls back to registry defaults for client params whatever the biome', () => {
    resetWorldToVolcanic()
    // Client-scoped settings always ignore active biome recipes
    expect(worldRecipeDefault({ id: 'weather.fogDensity', default: 0.0002, scope: 'client' })).toBeUndefined()
    expect(defaultOf({ id: 'weather.fogDensity', default: 0.0002, scope: 'client' })).toBe(0.0002)
  })
})

describe('inspector numeric and range edge guards', () => {
  it('returns null from fraction() for non-finite values instead of NaN', () => {
    const def = { id: 'test.num', label: 'Num', group: 'Test', scope: 'world' as const, default: 1, min: 0, max: 10 }
    expect(fraction(def, Number.NaN)).toBeNull()
    expect(fraction(def, Number.POSITIVE_INFINITY)).toBeNull()
    expect(fraction(def, 5)).toBe(0.5)
  })

  it('returns NaN from storedValue() for non-positive log-scale display inputs instead of -Infinity', () => {
    const logDef = { display: { offset: 0, scale: 1, power: 2 } }
    expect(Number.isNaN(storedValue(logDef, 0))).toBe(true)
    expect(Number.isNaN(storedValue(logDef, -4))).toBe(true)
    expect(storedValue(logDef, 8)).toBe(3)
  })

  it('guards single-stop and non-finite inputs in bindStepRange without NaN', () => {
    const listeners: Record<string, (() => void)[]> = {}
    const input = {
      type: '',
      min: '',
      max: '',
      step: '',
      value: '',
      valueAsNumber: Number.NaN,
      setAttribute: () => {},
      addEventListener: (event: string, fn: () => void) => { (listeners[event] ??= []).push(fn) },
    } as unknown as HTMLInputElement
    const output = { textContent: '' } as unknown as HTMLOutputElement
    const applied: number[] = []

    const single = bindStepRange(input, output, [42], v => String(v), v => applied.push(v))
    expect(single.fraction(42)).toBe(0)
    expect(single.fraction(Number.NaN)).toBe(0)
    // Non-finite input index should not call apply(undefined)
    for (const fn of listeners.input ?? []) fn()
    expect(applied).toEqual([])
  })
})
