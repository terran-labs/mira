import { cleanRecipeId, type RecipeId } from '../../../shared/recipes'
import { lobbyOrbitPlanets, PLANETS, type PlanetRecipe } from '../../world/planetRecipes'
import { featured } from '../../world/architecture/featuredBase'

function destination(recipe: PlanetRecipe) {
  const biome = cleanRecipeId(recipe.id)
  if (!biome) throw new Error(`Unknown planet recipe ${recipe.id}`)
  return { biome, label: recipe.label, archetype: featured[biome], seed: 42 }
}

export const basePlanets = lobbyOrbitPlanets().map(destination)
export const otherBaseWorlds = PLANETS.filter(p => !basePlanets.some(b => b.biome === p.id)).map(destination)

export function featuredBase(biome: RecipeId) {
  return basePlanets.find(p => p.biome === biome) ?? otherBaseWorlds.find(p => p.biome === biome)!
}

export function nextBasePlanet(biome: RecipeId) {
  const index = basePlanets.findIndex(p => p.biome === biome)
  return basePlanets[(index + 1) % basePlanets.length]
}
