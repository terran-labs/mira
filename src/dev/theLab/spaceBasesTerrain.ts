import { type RecipeId } from '../../../shared/recipes'
import { planetById, PLANETS } from '../../world/planetRecipes'
import { fitFeaturedSite } from '../../world/architecture/fitFeaturedSite'
import { generateTerrain, shapePass, type TerrainData } from '../../world/terrain/generate'
import { settingsForRecipe } from '../../world/planetMap'
import type { SpaceBaseDesignId } from './spaceBasesState'

export function spaceBaseRecipe(id: RecipeId) {
  const recipe = planetById(id) ?? PLANETS[0]
  const values = recipe.values
  return {
    recipe,
    sea: Number(values['world.lavaAltitude'] ?? 0),
    lava: values['world.seaKind'] === 0,
    ice: values['world.seaFrozen'] === true,
  }
}

export function spaceBaseBiome(id: RecipeId, seed: number) {
  const environment = spaceBaseRecipe(id)
  const data = generateTerrain(seed, settingsForRecipe(environment.recipe), { passes: [shapePass] })
  return { ...environment, data }
}

export type SpaceBaseSite = NonNullable<ReturnType<typeof spaceBaseSite>>
export interface SpaceBaseSiteRequest {
  readonly id: number
  readonly biome: RecipeId
  readonly seed: number
  readonly design: SpaceBaseDesignId
}
export type SpaceBaseSiteResponse =
  | { readonly id: number; readonly site: Omit<SpaceBaseSite, 'sampler'> | null }
  | { readonly id: number; readonly error: string }

export function spaceBaseSite(source: TerrainData, design: SpaceBaseDesignId, sea: number) {
  const site = fitFeaturedSite({ ...source, heights: source.heights.slice() }, design, sea)
  if (!site) return null
  const { data, sampler, core, plan, x, y, z, yaw } = site
  return { data, sampler, core, plan, x, y, z, yaw }
}
