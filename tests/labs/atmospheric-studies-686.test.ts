import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_LATITUDE, SUMMER_DECLINATION, sunDirection } from '../../src/world/sky/skyMath'
import { params } from '../../shared/params'
import { RECIPE_IDS } from '../../shared/recipes'
import { planetById } from '../../src/world/planetRecipes'
import '../../shared/previewParams'
import '../../src/world/planets'
import {
  ATMOSPHERE_CAMERAS,
  ATMOSPHERE_HOUR_PRESETS,
  ATMOSPHERE_STUDIES,
  DEFAULT_ATMOSPHERE_PLANET,
  applyAtmospherePreset,
  atmospherePlanetLabels,
  findAtmosphereStyle,
  formatAtmospherePresetCopy,
  normalizeAtmospherePlanet,
  restoreAtmosphereParams,
  snapshotAtmosphereParams,
  studiesForPlanet,
} from '../../src/dev/theLab/atmospherePresets'
import { forgeRoute } from '../../src/dev/theLab/forgeRoute'
import { sectionFromQuery, sections } from '../../src/dev/theLab/routes'
// @ts-expect-error untyped ESM tool helper
import { bannedWords } from '../../tools/lib/public-words.mjs'

describe('Solar Lab Atmospheric Studies (#686)', () => {
  const baselineSnapshot = snapshotAtmosphereParams()

  afterEach(() => {
    restoreAtmosphereParams(baselineSnapshot)
  })

  it('registers Atmosphere in The Forge sections and routes ?forge=atmosphere cleanly', () => {
    expect(sections).toContain('Atmosphere')
    expect(sectionFromQuery(forgeRoute(new URLSearchParams('forge=atmosphere')))).toBe('Atmosphere')

    for (const alias of ['atmosphere', 'atmospheric-studies', 'skies']) {
      expect(Object.fromEntries(forgeRoute(new URLSearchParams(`forge=${alias}`)))).toEqual({
        section: 'atmosphere',
        planet: DEFAULT_ATMOSPHERE_PLANET,
      })
    }

    expect(
      Object.fromEntries(
        forgeRoute(new URLSearchParams('forge=atmosphere&planet=karaith&style=jade-ember&camera=orbit&hour=5.75&seed=685348&room=secret')),
      ),
    ).toEqual({
      section: 'atmosphere',
      planet: 'obsidian',
      style: 'jade-ember',
      camera: 'orbit',
      hour: '5.75',
      seed: '685348',
    })

    expect(
      Object.fromEntries(
        forgeRoute(new URLSearchParams('forge=atmosphere&planet=mire&camera=invalid&hour=99&seed=-4')),
      ),
    ).toEqual({
      section: 'atmosphere',
      planet: 'swamp',
    })

    expect(normalizeAtmospherePlanet('kalraith')).toBe('volcanic')
    expect(normalizeAtmospherePlanet('Kalraith')).toBe('volcanic')
    expect(normalizeAtmospherePlanet('volfana')).toBe('volcanic')
    expect(normalizeAtmospherePlanet('karaith')).toBe('obsidian')
    expect(normalizeAtmospherePlanet('mire')).toBe('swamp')
    expect(normalizeAtmospherePlanet('mars')).toBe('ares')
    expect(normalizeAtmospherePlanet('unknown-world')).toBeUndefined()

    expect(
      Object.fromEntries(
        forgeRoute(new URLSearchParams('forge=atmosphere&planet=kalraith&style=jade-obsidian-ember&camera=orbit&hour=5.75&seed=7')),
      ),
    ).toEqual({
      section: 'atmosphere',
      planet: 'volcanic',
      style: 'jade-obsidian-ember',
      camera: 'orbit',
      hour: '5.75',
      seed: '7',
    })
  })

  it('keeps Dawn and Sunset near the horizon and opens the Mire baseline at its recipe hour', () => {
    const height = (hour: number) => sunDirection(hour, DEFAULT_LATITUDE, 0, [0, 0, 0], SUMMER_DECLINATION)[1]
    for (const preset of ATMOSPHERE_HOUR_PRESETS) {
      if (preset.id === 'dawn' || preset.id === 'sunset') expect(Math.abs(height(preset.hour))).toBeLessThan(.15)
    }
    const mire = studiesForPlanet('swamp')[0].suggestedHour
    expect(mire).toBe(planetById('swamp')!.values['sun.timeOfDay'])
    expect(height(mire)).toBeGreaterThan(0)
  })

  it('provides curated finite presets for every biome with Karaith (Obsidian) highlighted by 5 styles', () => {
    expect(DEFAULT_ATMOSPHERE_PLANET).toBe('obsidian')
    expect(ATMOSPHERE_CAMERAS.map((c) => c.id)).toEqual(['ground', 'flight', 'ridge', 'orbit'])
    expect(ATMOSPHERE_HOUR_PRESETS.map((h) => h.id)).toEqual(['dawn', 'midday', 'sunset', 'night'])

    const karaith = studiesForPlanet('obsidian')
    expect(karaith.length).toBe(5)
    expect(karaith.map((s) => s.id)).toEqual([
      'baseline',
      'jade-ember',
      'amethyst-caldera',
      'copper-ash',
      'aurora-viridian',
    ])

    // Kalraith (#690 merged volcanic + obsidian world) includes the green night-limb / jade-obsidian-ember study.
    const kalraith = studiesForPlanet('volcanic')
    expect(kalraith.map((s) => s.id)).toEqual([
      'baseline',
      'jade-obsidian-ember',
      'obsidian-amethyst',
      'brimstone-caldera',
      'cinder-clarity',
      'magma-twilight',
    ])
    const kalraithJade = findAtmosphereStyle('volcanic', 'jade-obsidian-ember')
    expect(kalraithJade.params['sky.nightGlowHue']).toBe(152)
    expect(kalraithJade.params['sky.nightGlow']).toBeGreaterThan(1)
    expect(kalraithJade.suggestedCamera).toBe('orbit')

    for (const biome of RECIPE_IDS) {
      const list = ATMOSPHERE_STUDIES[biome]
      expect(list, `missing studies for ${biome}`).toBeDefined()
      expect(list.length).toBeGreaterThanOrEqual(4)
      expect(list[0].id).toBe('baseline')

      const seenIds = new Set<string>()
      for (const style of list) {
        expect(seenIds.has(style.id), `duplicate style id ${biome}/${style.id}`).toBe(false)
        seenIds.add(style.id)
        expect(style.name.trim().length).toBeGreaterThan(2)
        expect(style.rationale.trim().length).toBeGreaterThan(10)
        expect(Number.isFinite(style.suggestedHour)).toBe(true)
        expect(style.suggestedHour).toBeGreaterThanOrEqual(0)
        expect(style.suggestedHour).toBeLessThan(24)

        // Human prose hygiene: zero banned words and zero em/en dashes or double hyphens.
        const copy = `${style.name} ${style.rationale}`
        expect(bannedWords(copy), `banned words in ${biome}/${style.id}`).toEqual([])
        expect(copy).not.toMatch(/[\u2014\u2013]|--/)

        // Valid 3-chip hex swatches and finite RGB cloud tints.
        expect(style.swatch).toHaveLength(3)
        for (const hex of style.swatch) expect(hex).toMatch(/^#[0-9a-f]{6}$/i)
        for (const rgb of [style.cloudTint.lit, style.cloudTint.shade]) {
          expect(rgb).toHaveLength(3)
          for (const ch of rgb) {
            expect(Number.isFinite(ch)).toBe(true)
            expect(ch).toBeGreaterThanOrEqual(0)
            expect(ch).toBeLessThanOrEqual(1.5)
          }
        }

        // Every overridden parameter must be registered, finite, and within its declared bounds.
        for (const [paramId, val] of Object.entries(style.params)) {
          const registered = params.get(paramId)
          expect(registered, `unregistered param ${paramId} in ${biome}/${style.id}`).toBeDefined()
          expect(Number.isFinite(val), `non-finite ${paramId} in ${biome}/${style.id}`).toBe(true)
          const def = registered!.def
          if (typeof def.min === 'number') expect(val, `${biome}/${style.id} ${paramId} < min`).toBeGreaterThanOrEqual(def.min)
          if (typeof def.max === 'number') expect(val, `${biome}/${style.id} ${paramId} > max`).toBeLessThanOrEqual(def.max)
        }
      }
    }
  })

  it('applies presets cleanly to live params and restores all active defaults on dispose/exit', () => {
    const before = snapshotAtmosphereParams()
    const applied = applyAtmospherePreset('obsidian', 'jade-ember', 685348)
    expect(applied.id).toBe('jade-ember')
    expect(params.get('sky.rayleighR')?.value).toBe(26)
    expect(params.get('sky.nightGlow')?.value).toBe(1.3)
    expect(params.get('sky.nightGlowHue')?.value).toBe(152)
    expect(params.get('weather.hazeDensity')?.value).toBe(0.00072)
    expect(params.get('world.seed')?.value).toBe(685348)

    const summary = formatAtmospherePresetCopy({
      planetId: 'obsidian',
      planetLabel: 'Karaith (Obsidian)',
      styleName: applied.name,
      camera: 'orbit',
      hour: 5.75,
      seed: 685348,
      cloudTint: applied.cloudTint,
    })
    expect(summary).toContain('Karaith (Obsidian)')
    expect(summary).toContain('Jade Limb and Smoked Ember')
    const jsonStart = summary.indexOf('{')
    expect(jsonStart).toBeGreaterThan(0)
    const parsed = JSON.parse(summary.slice(jsonStart))
    expect(parsed.planet).toBe('obsidian')
    expect(parsed.params['sky.nightGlowHue']).toBe(152)
    expect(parsed.cloudTint.lit).toHaveLength(3)

    // Applying via the 'kalraith' alias routes cleanly to merged Kalraith ('volcanic') and restores cleanly.
    const kalApplied = applyAtmospherePreset('kalraith', 'jade-obsidian-ember', 7)
    expect(kalApplied.id).toBe('jade-obsidian-ember')
    expect(params.get('sky.nightGlowHue')?.value).toBe(152)
    expect(params.get('world.seed')?.value).toBe(7)
    expect(atmospherePlanetLabels({ id: 'volcanic', label: 'Volcanic' } as never).pill).toBe('Kalraith')
    expect(atmospherePlanetLabels({ id: 'obsidian', label: 'Obsidian' } as never).option).toBe('Karaith (Legacy Obsidian)')

    // Restoring snapshot returns every tracked parameter to its exact pre-lab value.
    restoreAtmosphereParams(before)
    const after = snapshotAtmosphereParams()
    expect(after).toEqual(before)
    expect(findAtmosphereStyle('obsidian', 'nonexistent').id).toBe('baseline')
  })
})
