/**
 * What the lobby says about each planet (issue #411): a short history and a card of facts.
 *
 * Two kinds of thing, kept apart. Measured facts are read from the planet's own recipe and the
 * day cycle, so they are what the player will find on landing and move when the recipe does:
 * gravity (world.gravity), the length of its day (dayCycle.ts), how much cloud and air it has,
 * and how much of it is sea, lava or ice. Lore is written here: the history, a temperature
 * range and the kind of weather, chosen to suit the biome. No renderer imports.
 */
import { worldGravity } from '../../shared/params'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { MERGED_WORLDS, WORLD_NAMES } from '../../shared/recipes'
import { PLANETS, type PlanetRecipe } from './planetRecipes'
import {
  currentDeclination, cyclePhaseFromSolarHour, formatDayLength, planetDayLength, rotationHours,
} from './sky/dayCycle'
import { sunDayLength, sunNightShare } from './sky/dayParams'
import { sunTilt } from './sky/skyParams'

/** Standard gravity, m/s^2: what "1 g" means on a card. */
export const EARTH_GRAVITY = 9.80665

export type PlanetFactKey = 'day' | 'gravity' | 'temperature' | 'weather' | 'air' | 'surface'
export interface PlanetFact {
  key: PlanetFactKey
  /** The card's small heading, e.g. "Gravity". */
  label: string
  /** The figure, e.g. "3.72 m/s² · 0.38 g". */
  value: string
  /** A line under it, e.g. "655 h local day". */
  detail: string
}
export interface PlanetCard {
  id: string
  /** The biome's name as players see it. */
  name: string
  /** Two sentences. */
  history: string
  facts: PlanetFact[]
  /** The lobby sphere's two colours, 0xRRGGBB: land and sea. The card's sheen takes them. */
  swatch: readonly [number, number]
  /** The biome's accent, 0xRRGGBB (PlanetRecipe.accent, else its sea colour): heading, row icons, border. */
  accent: number
}

interface Lore {
  history: string
  /** Coldest and warmest it gets at the surface, Celsius. */
  temperature: readonly [number, number]
  /** What falls from its sky, and a line about it. */
  weather: readonly [string, string]
}

/**
 * Written for each planet by recipe id. Every recipe must have one (tests/world/planet-facts.test.ts).
 * 'obsidian' and 'badlands' are regions of the Fire world and Mars (#1093): an old save or link
 * still opens them, and their text says whose region they are. Both names in that text come from
 * shared/recipes.ts (the world from WORLD_NAMES, the country from MERGED_WORLDS), so renaming
 * either is one line there.
 */
export const PLANET_LORE: Readonly<Record<string, Lore>> = {
  volcanic: {
    history: 'Carve through rust plains and black obsidian spires toward a live volcano spilling straight into a molten sea. Skim the glowing surf on a hovercraft, or climb the caldera rim and unfold your wings over the heat.',
    temperature: [340, 680], weather: ['Ashfall', 'Grey, warm and constant'],
  },
  desert: {
    history: 'Glittering sand sweeps past orange sandstone cliffs toward a single warm, turquoise remnant of an ancient ocean. Behind your tires, golden dust plumes hang in the dry air until the breeze carries them off.',
    temperature: [18, 54], weather: ['Bone dry', 'Rain is a rumour'],
  },
  alpine: {
    history: 'Clear glacial water mirrors banded granite cliffs, sheltered fir stands, and bright drifts of alpine wildflowers. Stay past sunset, when cool mist gathers on the lake and auroras ribbon across the peaks.',
    temperature: [-22, 14], weather: ['Snowfall', 'Heavy above the tree line'],
  },
  archipelago: {
    history: 'Skip a hovercraft across luminous turquoise shallows, weave past giant ferns and shelf waterfalls, or dive straight into a living coral reef. Head offshore to spot a whale shark and catch a tow if you can keep up.',
    temperature: [21, 31], weather: ['Warm rain', 'Brief, most afternoons'],
  },
  ice: {
    history: 'Pale opaline glaciers wind between snowbound highlands toward an endless sheet of cracked, glittering sea ice. Fine diamond dust drifts from a crisp winter sky before the brightest auroras in the system take over.',
    temperature: [-140, -45], weather: ['Diamond dust', 'Ice crystals from a clear sky'],
  },
  obsidian: {
    history: `This is ${MERGED_WORLDS.obsidian.region}, the glass side of the ${WORLD_NAMES[MERGED_WORLDS.obsidian.into]} world: a firestorm glazed it black and left without cleaning up. The magenta veins are what still glows underneath, and it has not cooled its temper.`,
    temperature: [210, 520], weather: ['Glass rain', 'Fine, sharp and rare'],
  },
  badlands: {
    history: `These are the ${MERGED_WORLDS.badlands.region} of ${WORLD_NAMES[MERGED_WORLDS.badlands.into]}, where shallow canyon fords and remnant waters still wind between striped clay buttes, alkali flats and golden sandstone hoodoos. Dark basalt caprock still crowns the mesas like the last stubborn lid on the desert.`,
    temperature: [4, 41], weather: ['Dust storms', 'Ochre, by the hour'],
  },
  moon: {
    history: 'Alpine knocked this moon loose ages ago, and it still refuses to offer wind, weather, or sensible gravity. Pick any crater rim, floor it, and see how much of the horizon you can clear before physics notices.',
    temperature: [-173, 127], weather: ['None', 'No air to carry any'],
  },
  swamp: {
    history: 'Thick green air softens the mesas and reed flats while murky shallows hold a quiet chorus of night light. Park near a mushroom grotto at dusk and watch the whole marsh come alive in slow colour.',
    temperature: [24, 38], weather: ['Spore mist', 'Green, low and all day'],
  },
  ares: {
    history: 'The sixth world out is small, cold and rusted through, and it kept its canyons as a receipt for the rivers it once had. Probes were landing here long before anyone drove it, and two captured rocks still hurry across its sky as if late for something.',
    temperature: [-125, 20], weather: ['Ochre dust', 'Thin air, butterscotch days, blue sunsets'],
  },
}

const num = (recipe: PlanetRecipe, id: string, fallback: number): number => {
  const v = recipe.values[id]
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/** "3.72 m/s² · 0.38 g". */
export function formatGravity(metresPerSecondSquared: number): string {
  return `${metresPerSecondSquared.toFixed(2)} m/s² · ${(metresPerSecondSquared / EARTH_GRAVITY).toFixed(2)} g`
}

/** "-173 to 127 °C". */
export function formatTemperature(range: readonly [number, number]): string {
  return `${range[0]} to ${range[1]} °C`
}

/** A planet's gravity, m/s^2: its recipe's, or the setting's own default. */
export function planetGravity(recipe: PlanetRecipe): number {
  return num(recipe, 'world.gravity', worldGravity.def.default)
}

/**
 * Real seconds one full day and night take in a new room on this planet (0 when stopped).
 * Follows `planetDayLength(recipe.id)` when `sun.dayLength` is automatic (`< 0`), matching
 * `src/net/index.ts` and `bindDayClock()` (#1195).
 */
export function planetDaySeconds(recipe: PlanetRecipe): number {
  const setting = num(recipe, 'sun.dayLength', sunDayLength.def.default)
  if (setting < 0) return planetDayLength(recipe.id)
  return setting > 0 ? setting : 0
}

/**
 * Real seconds of daylight (`sunY >= 0`) and night (`sunY < 0`) in one full cycle of a new
 * room on `recipe` (#1195). Combines spherical sunrise/sunset from `sun.tilt` and
 * `currentDeclination()` with `cyclePhaseFromSolarHour`, so the card stays in lockstep with
 * both the room's clock (`sun.nightShare`) and mild summer axial tilt (`#1335`).
 */
export function planetDayNightSeconds(recipe: PlanetRecipe): { total: number; day: number; night: number } {
  const total = planetDaySeconds(recipe)
  if (!(total > 0)) return { total: 0, day: 0, night: 0 }
  const tiltDeg = num(recipe, 'sun.tilt', sunTilt.def.default)
  const dec = currentDeclination()
  const latRad = Math.min(89.9, Math.max(-89.9, tiltDeg)) * (Math.PI / 180)
  const decRad = Math.min(Math.PI * 0.499, Math.max(-Math.PI * 0.499, dec))
  const cosH0 = -Math.tan(latRad) * Math.tan(decRad)
  let dayShare: number
  if (cosH0 <= -1) {
    dayShare = 1
  } else if (cosH0 >= 1) {
    dayShare = 0
  } else {
    const halfDay = Math.acos(cosH0) * (12 / Math.PI)
    const sunrise = 12 - halfDay
    const sunset = 12 + halfDay
    const nightShare = num(recipe, 'sun.nightShare', sunNightShare.def.default)
    const pRise = cyclePhaseFromSolarHour(sunrise, nightShare)
    const pSet = cyclePhaseFromSolarHour(sunset, nightShare)
    dayShare = ((pSet - pRise) % 1 + 1) % 1
  }
  const day = total * dayShare
  return { total, day, night: total - day }
}

/** Format the Day / Night card value: two lengths when they differ, "X each" when equal, "Sun stands still" when stopped. */
export function formatDayNight(day: number, night: number, total: number = day + night): string {
  if (!(total > 0)) return 'Sun stands still'
  const dayS = Math.round(day), nightS = Math.round(night)
  if (dayS <= 0) return 'Always night'
  if (nightS <= 0) return 'Always day'
  if (dayS === nightS) return `${formatDayLength(dayS)} each`
  return `${formatDayLength(dayS)} / ${formatDayLength(nightS)}`
}

function airFact(recipe: PlanetRecipe): PlanetFact {
  const air = num(recipe, 'world.atmosphere', 1), aurora = Math.round(num(recipe, 'sky.aurora', 0) * 100)
  const value = !(air > 0) ? 'Vacuum' : air >= 1.5 ? `Dense, ${air.toFixed(2)} atm` : air > 1.05 ? `Thick, ${air.toFixed(2)} atm` : `${air.toFixed(2)} atm`
  return { key: 'air', label: 'Atmosphere', value, detail: recipe.id === 'moon' || !(air > 0) ? 'Black sky, sharp stars' : aurora > 0 ? `Aurora ${aurora}%` : 'No aurora' }
}

function surfaceFact(recipe: PlanetRecipe): PlanetFact {
  const land = num(recipe, 'terrain.landShare', 0.5), sea = Math.round((1 - land) * 100)
  const dry = num(recipe, 'terrain.dry', 0) > 0, lava = num(recipe, 'world.seaKind', 1) === 0, frozen = recipe.values['world.seaFrozen'] === true
  if (dry) return { key: 'surface', label: 'Surface', value: 'Dust and craters', detail: `${Math.round(num(recipe, 'terrain.craters', 0) * 100)}% cratered` }
  if (recipe.id === 'ares' && num(recipe, 'terrain.marsOceans', 0) > 0) return { key: 'surface', label: 'Surface', value: 'Dust, craters and small seas', detail: recipe.centre }
  if (lava) return { key: 'surface', label: 'Surface', value: `${sea}% lava sea`, detail: 'Molten at the shore' }
  if (frozen) return { key: 'surface', label: 'Surface', value: `${sea}% frozen sea`, detail: 'Thick enough to drive on' }
  if (recipe.id === 'alpine') return { key: 'surface', label: 'Surface', value: 'Glacial valley', detail: recipe.centre }
  return { key: 'surface', label: 'Surface', value: `${sea}% sea`, detail: recipe.centre }
}

/** The card for a recipe, or undefined when nothing is written for it (a custom world). */
export function planetCard(recipe: PlanetRecipe | undefined): PlanetCard | undefined {
  const lore = recipe && PLANET_LORE[recipe.id]
  if (!recipe || !lore) return undefined
  const { total, day, night } = planetDayNightSeconds(recipe), hours = rotationHours(recipe.id)
  // The lobby describes a new world. Old Alpine codes keep their original recipe.
  const coverage = recipe.id === 'alpine' ? ALPINE_SIERRA_SETTINGS['weather.cloudCoverage'] : num(recipe, 'weather.cloudCoverage', 0)
  const cloud = Math.round(coverage * 100)
  const facts: PlanetFact[] = [
    { key: 'day', label: 'Day / Night', value: formatDayNight(day, night, total), detail: `${hours >= 100 ? Math.round(hours) : hours.toFixed(1)} h local day` },
    { key: 'gravity', label: 'Gravity', value: formatGravity(planetGravity(recipe)), detail: planetGravity(recipe) < 4 ? 'Jump. Really.' : 'Feels like home' },
    { key: 'temperature', label: 'Temperature', value: formatTemperature(lore.temperature), detail: lore.temperature[1] > 100 ? 'Mind the paintwork' : lore.temperature[1] < 0 ? 'Bring a heater' : 'Shirtsleeves, mostly' },
    { key: 'weather', label: 'Weather', value: lore.weather[0], detail: cloud > 0 ? `${lore.weather[1]} · ${cloud}% cloud` : lore.weather[1] },
    airFact(recipe),
    surfaceFact(recipe),
  ]
  return { id: recipe.id, name: recipe.label, history: lore.history, facts, swatch: recipe.swatch, accent: recipe.accent ?? recipe.swatch[1] }
}

const cards = new Map<string, PlanetCard | undefined>()
/** The card for a recipe id, worked out once. */
export function planetCardById(id: string | undefined): PlanetCard | undefined {
  if (!id) return undefined
  if (!cards.has(id)) cards.set(id, planetCard(PLANETS.find(p => p.id === id)))
  return cards.get(id)
}
