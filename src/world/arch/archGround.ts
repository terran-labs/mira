/**
 * World arch (#993): the ground of the world an arch leads to, decided in one place.
 *
 * Three things must build the same ground, or the picture in the opening, the arrival and a
 * player who joins that world directly each put its arch somewhere else: the far view's copy
 * (farWorld.ts), the heights paid for on approach (`terrain.prepare`), and the rebuild the
 * crossing causes. They all take their settings from here.
 *
 * The first crossing driven found out why it matters: a public world is played with its space
 * bases, which the recipe does not say, and its landing is the featured base's. The picture was
 * built without them and stood 1.6 km from the arch the vehicle came out of.
 *
 * No three.js or DOM imports: the far world's worker and the tests use it.
 */
import { ALPINE_SIERRA_SETTINGS } from '../../../shared/alpineSierra'
import { sanitize } from '../../../shared/params'
import { currentLinkVersion, linkVersionValues } from '../../../shared/worldLinkVersion'
import { planetById, PLANETS, type PlanetRecipe } from '../planetRecipes'
import { applyRealHoleOpenings } from '../terrain/caves/realHoles'
import type { GenerateOptions, TerrainData } from '../terrain/generate'
import { sealSeam } from '../terrain/sampler'
import { defaultTerrainSettings, TERRAIN_PARAMS, type TerrainSettings } from '../terrain/settings'
import { type ArchSea, archGroundOf, archSite } from './archLayout'
import { archGrade } from './archWayRound'
import type { ArchDestination, ArchSite } from './contract'

/**
 * The recipe a destination names (the first if it names none we know) as a world of it is made
 * today: the plain recipe is only the baseline that old links open. A new world also takes what
 * `applyPlanet` stamps on a fresh one, which is Alpine's Sierra settings, and any versioned
 * world setting (`shared/worldLinkVersion.ts`, none today).
 */
export function archWorldRecipe(world: ArchDestination): PlanetRecipe {
  const recipe = planetById(world.recipe) ?? PLANETS[0]
  const sierra = recipe.id === 'alpine'
  const stamped = linkVersionValues(recipe.id, sierra, currentLinkVersion())
  if (!sierra && Object.keys(stamped).length === 0) return recipe
  return { ...recipe, values: { ...recipe.values, ...(sierra ? ALPINE_SIERRA_SETTINGS : {}), ...stamped } }
}

/**
 * The terrain settings that world's ground is generated from, exactly as the registry holds them
 * once a crossing has switched to it: every ground setting by its registry id, held to its range,
 * with the space bases a home world was left with. The key order is `currentTerrainSettings`', so the
 * heights prepared from these are found by the rebuild (it looks them up by their JSON).
 */
export function archWorldSettings(world: ArchDestination): TerrainSettings {
  const values = archWorldRecipe(world).values
  const settings = defaultTerrainSettings()
  for (const key of Object.keys(TERRAIN_PARAMS) as (keyof TerrainSettings)[]) {
    const def = TERRAIN_PARAMS[key].def
    const value = values[def.id]
    if (value !== undefined) settings[key] = sanitize(def, value) as number
  }
  // Every other world opens with the registry's, as `applyPlanet` leaves it.
  if (world.spaceBases !== undefined) settings.spaceBases = world.spaceBases
  return settings
}

/** The sea that world opens with, as the search for its arch's place takes it: a room may have set another since. */
export function archWorldSea(world: ArchDestination): ArchSea {
  const values = archWorldRecipe(world).values, level = values['world.lavaAltitude']
  const gravity = values['world.gravity']
  return { grade: archGrade(typeof gravity === 'number' ? gravity : undefined), level: typeof level === 'number' && Number.isFinite(level) ? level : 0, frozen: values['world.seaKind'] !== 0 && values['world.seaFrozen'] === true }
}

/** What selects the site in addition to the seed and terrain settings. */
export interface ArchSeat {
  readonly recipe: string
  readonly sea: ArchSea
}
export const archSeatKey = ({ recipe, sea }: ArchSeat): string => `${recipe}:${sea.level}:${sea.frozen}:${sea.grade ?? archGrade()}`

/** Find the site before any player passes. The worker receives only the recipe and sea. */
export function archOnPlanet(seat: ArchSeat): NonNullable<GenerateOptions['arch']> {
  return { key: archSeatKey(seat), find: (planet): ArchSite => archSite(archGroundOf(asPlayed(planet), seat.sea), seat.recipe, planet.seed) }
}

/**
 * Make ground straight from `generateTerrain` the ground the game stands on, in place, before the
 * arch's site is looked for on it: the wrap seam sealed, the hills restored over caverns that open
 * through real holes, and Fire's old forest left out. The same steps, in the same order, as the
 * terrain worker and `ProceduralTerrain`'s rebuild.
 */
export function asPlayed(data: TerrainData): TerrainData {
  sealSeam(data)
  applyRealHoleOpenings(data)
  // Fire's old forest is left out, and its plan with it: the search reads the plan (archLayout.ts).
  if (data.settings.look === 0) { data.trees = new Float32Array(0); delete data.treePlan }
  return data
}
