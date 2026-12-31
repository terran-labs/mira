/**
 * Ares IV (issue 449), what must stay true:
 *
 *  - It is the tenth world, with Badlands gravity, thin air and frost on its heights.
 *  - Its sunsets are blue and every other world's are as they were.
 *  - Two quick moonlets cross its sky.
 */
import { describe, expect, it } from 'vitest'
import { BIOME_NAMES, RECIPE_IDS, recipeIdForLook } from '../../shared/recipes'
import { PLANETS, planetById } from '../../src/world/planetRecipes'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { generatedWorldName, worldName } from '../../src/world/worldName'
import { PLANET_LORE } from '../../src/world/planetFacts'
import { LOOK_NAMES, PALETTES, paletteFor } from '../../src/world/terrain/palettes'
import { applySkyPreset, SKY_PRESETS, SKY_PRESET_NAMES } from '../../src/world/sky/presets'
import { currentSkyParams, skyBlueSunset } from '../../src/world/sky/skyParams'
import { params, worldGravity } from '../../shared/params'
import { ICE_BLUE, blueShare, glowTint, luminance, twilightTint, type SkyParams } from '../../src/world/sky/skyMath'
import { CAPTURED_MOONLETS, moonletCount } from '../../src/world/sky/ephemeris'
import { BIOME_LOOKS } from '../../src/fx/post/looks'
import { CLOUD_STRATA, strataFor } from '../../src/fx/post/cloudLook'
import { SYNOPTIC } from '../../src/world/weather/synoptic'
import { PLANET_WEATHER } from '../../src/world/weather/planetWeather'
import { surfaceOf } from '../../src/audio/Impacts'
import { MONUMENT_ACCENT_HEX, MONUMENT_VARIANT_NAMES } from '../../src/world/terrain/monumentShapes'
import { ARCHETYPE_MAX_HEIGHT, ARCHETYPE_RADIUS } from '../../src/world/terrain/monumentLayout'
import { LANDMARK_MODES } from '../../src/audio/landmarkVoice'

const ares = planetById('ares')!
const sky = (preset: Record<string, unknown>): SkyParams => ({
  rayleighColor: [Number(preset['sky.rayleighR']), Number(preset['sky.rayleighG']), Number(preset['sky.rayleighB'])],
  rayleigh: Number(preset['sky.rayleigh']), turbidity: Number(preset['sky.turbidity']), mieCoefficient: Number(preset['sky.mieCoefficient']),
  mieDirectionalG: Number(preset['sky.mieDirectionalG']), nightBrightness: Number(preset['sky.nightBrightness']), atmosphere: 1,
  blueSunset: Number(preset['sky.blueSunset'] ?? 0),
})

describe('the tenth world', () => {
  it('is Rift (recipe id ares), last in the list, with the numbers before it unchanged', () => {
    expect(RECIPE_IDS).toHaveLength(10)
    expect(RECIPE_IDS[9]).toBe('ares'); expect(LOOK_NAMES[9]).toBe('ares'); expect(recipeIdForLook(9)).toBe('ares')
    expect(RECIPE_IDS.slice(0, 9)).toEqual(['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'obsidian', 'badlands', 'moon', 'swamp'])
    expect(PLANETS[9]).toBe(ares)
    expect(ares.values['terrain.look']).toBe(9)
    expect(BIOME_NAMES[9]).toBe('Rift')
    expect(ares.label).toBe(BIOME_NAMES[9])
    expect(PLANET_LORE.ares.temperature).toEqual([-125, 20])
  })

  it('uses Badlands gravity and has thin air, barren ground and no cumulus clouds', () => {
    const badlandsGravity = planetById('badlands')?.values['world.gravity'] ?? worldGravity.def.default
    expect(ares.values['world.gravity']).toBe(badlandsGravity)
    expect(ares.values['world.atmosphere']).toBeGreaterThan(0.2); expect(ares.values['world.atmosphere']).toBeLessThan(0.45)
    expect(ares.values['world.seaKind']).toBe(1)
    expect(ares.values['terrain.dry']).toBe(0)
    expect(ares.values['terrain.marsOceans']).toBe(1)
    expect(ares.values['terrain.treeCover']).toBe(0)
    expect(ares.values['terrain.groundCover']).toBe(0)
    expect(ares.values['world.grottos']).toBe(0)
    expect(ares.values['weather.cloudCoverage']).toBe(0)
    // Thin Martian sky: zero puffy Earth cumulus or mid decks, only faint high ice wisps (#485).
    expect(CLOUD_STRATA[9].cumulus).toBe(0)
    expect(CLOUD_STRATA[9].billow).toBe(0)
    expect(CLOUD_STRATA[9].mid).toBe(0)
    expect(CLOUD_STRATA[9].cirrus).toBeGreaterThan(0)
    expect(CLOUD_STRATA[9].cirrus).toBeLessThanOrEqual(0.35)
  })

  it('carries frost on its heights and old craters on its plains', () => {
    // A snow line under 1 puts frost below the summit; over 0.5 keeps it off the plains.
    expect(ares.values['terrain.snowLine']).toBeLessThan(1); expect(ares.values['terrain.snowLine']).toBeGreaterThan(0.5)
    expect(ares.values['terrain.craters']).toBeGreaterThan(0.3)
    // Pale frost, and ground that is redder than it is green or blue.
    const pal = paletteFor(9), channel = (hex: number) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255]
    expect(pal).toBe(PALETTES[9])
    for (const hex of [pal.groundDark, pal.groundLight, pal.rockLight]) { const [r, g, b] = channel(hex); expect(r).toBeGreaterThan(g); expect(g).toBeGreaterThan(b) }
    expect(Math.min(...channel(pal.snow))).toBeGreaterThan(220)
  })

  it('has its own row in every table a world is drawn, heard and described from', () => {
    expect(BIOME_LOOKS.ares).toBeDefined()
    expect(CLOUD_STRATA).toHaveLength(RECIPE_IDS.length); expect(SYNOPTIC).toHaveLength(RECIPE_IDS.length)
    expect(strataFor(9, 0.32)).toBe(CLOUD_STRATA[9])
    expect(PLANET_WEATHER.ares).toBeDefined()
    expect(surfaceOf('ares')).toBe('dust')
    expect(MONUMENT_VARIANT_NAMES).toHaveLength(RECIPE_IDS.length); expect(MONUMENT_ACCENT_HEX).toHaveLength(RECIPE_IDS.length)
    expect(ARCHETYPE_RADIUS).toHaveLength(RECIPE_IDS.length); expect(ARCHETYPE_MAX_HEIGHT).toHaveLength(RECIPE_IDS.length)
    expect(LANDMARK_MODES).toHaveLength(RECIPE_IDS.length)
    for (const planet of PLANETS) expect(PLANET_LORE[planet.id], planet.id).toBeDefined()
  })
})

describe('its name', () => {
  it('rolls an invented proper name on the public world, distinct from its Rift kind and other worlds', () => {
    const canonical = worldName(canonicalNameSeed('ares'), canonicalSeed('ares'))
    expect(canonical).toBe(generatedWorldName(canonicalNameSeed('ares')))
    expect(canonical).not.toBe('Rift')
    expect(canonical).not.toBe('Mars')
    for (const id of RECIPE_IDS) if (id !== 'ares') expect(generatedWorldName(canonicalNameSeed(id)), id).not.toBe(canonical)
    // A player's own world of the biome is named like any other.
    expect(generatedWorldName(12345)).not.toBe('Mars')
  })
})

describe('blue sunsets', () => {
  const dusty = sky(SKY_PRESETS['Mars blue'])
  const warm = { ...dusty, blueSunset: 0 }

  it('restores the selected sky after Mars blue and preserves a custom value on read', () => {
    const saved = params.snapshot('world')
    try {
      for (const name of SKY_PRESET_NAMES) {
        if (name === 'Mars blue') continue
        applySkyPreset('Mars blue')
        expect(currentSkyParams().blueSunset).toBe(1)
        applySkyPreset(name)
        expect(currentSkyParams().blueSunset, name).toBe(0)
      }
      params.set(skyBlueSunset.def.id, 0.45)
      expect(currentSkyParams().blueSunset).toBeCloseTo(0.45)
      expect(skyBlueSunset.value).toBeCloseTo(0.45)
    } finally {
      params.applySnapshot(saved)
    }
  })

  it('are on for Ares IV and for no other world', () => {
    expect(ares.values['sky.blueSunset']).toBe(1)
    for (const planet of PLANETS) if (planet.id !== 'ares') expect(planet.values['sky.blueSunset'] ?? 0, planet.id).toBe(0)
  })

  it('turn the low sun\'s glow and the twilight from warm to blue', () => {
    const glowWarm = glowTint(warm), glowBlue = glowTint(dusty)
    expect(glowWarm[0]).toBeGreaterThan(glowWarm[2])
    expect(glowBlue[2]).toBeGreaterThan(glowBlue[0] * 1.5)
    // The glow tint keeps luminance 1, so the sunset is recoloured, not brightened.
    expect(luminance(glowBlue)).toBeCloseTo(1, 6); expect(luminance(glowWarm)).toBeCloseTo(1, 6)
    const twWarm = twilightTint(warm), twBlue = twilightTint(dusty)
    expect(twWarm[0]).toBeGreaterThan(twWarm[2])
    expect(twWarm).toEqual(twilightTint({ ...dusty, blueSunset: undefined }))
    for (const [i, channel] of ICE_BLUE.entries()) {
      expect(twBlue[i] / twBlue[2]).toBeCloseTo(channel / ICE_BLUE[2], 6)
    }
    expect(Math.max(...twBlue)).toBeCloseTo(1, 6)
  })

  it('are a share from 0 to 1, in between at a half, and nothing at all when off', () => {
    expect(blueShare({ ...dusty, blueSunset: undefined })).toBe(0)
    expect(blueShare({ ...dusty, blueSunset: -2 })).toBe(0); expect(blueShare({ ...dusty, blueSunset: Number.NaN })).toBe(0)
    expect(blueShare({ ...dusty, blueSunset: 7 })).toBe(1)
    const half = glowTint({ ...dusty, blueSunset: 0.5 }), full = glowTint(dusty), off = glowTint(warm)
    expect(half[2]).toBeGreaterThan(off[2]); expect(half[2]).toBeLessThan(full[2])
    // Off is exactly the tint a world without the setting gets.
    expect(glowTint({ ...dusty, blueSunset: undefined })).toEqual(off)
    expect(twilightTint({ ...dusty, blueSunset: undefined })).toEqual(twilightTint(warm))
    for (const v of [...full, ...twilightTint(dusty)]) expect(Number.isFinite(v)).toBe(true)
    expect(ICE_BLUE[2]).toBeGreaterThan(ICE_BLUE[0])
  })
})

describe('its moonlets', () => {
  it('are two, as its recipe says, and no other world gains one (#284)', () => {
    expect(ares.body?.moonlets).toBe(2)
    expect(moonletCount('ares')).toBe(2)
    for (const planet of PLANETS) if (planet.id !== 'ares') { expect(planet.body?.moonlets).toBeUndefined(); expect(moonletCount(planet.id)).toBe(0) }
  })

  it('are close and quick: the inner one crosses the sky more than once a day', () => {
    expect(CAPTURED_MOONLETS).toHaveLength(2)
    expect(CAPTURED_MOONLETS[0].month).toBeLessThan(1)
    expect(CAPTURED_MOONLETS[1].month).toBeGreaterThan(1)
    expect(CAPTURED_MOONLETS[0].reach).toBeLessThan(CAPTURED_MOONLETS[1].reach)
    for (const m of CAPTURED_MOONLETS) expect(m.reach).toBeGreaterThan(1.5)
  })
})
