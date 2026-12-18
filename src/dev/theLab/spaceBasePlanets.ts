import { cleanRecipeId, type RecipeId } from '../../../shared/recipes'
import { lobbyOrbitPlanets, PLANETS, type PlanetRecipe } from '../../world/planetRecipes'
import type { SpaceBaseDesignId } from './spaceBasesState'

// Curated starting views for the Lab only. A full world chooses its own stations.
const featured: Readonly<Record<RecipeId, SpaceBaseDesignId>> = {
  volcanic: 'geodesic-overpass',
  desert: 'star-pavilion-biosphere',
  alpine: 'arrival-court',
  archipelago: 'geodesic-overpass',
  ice: 'spiral-skydeck',
  moon: 'pavilion-hangar',
  swamp: 'mire-spire-atrium',
  obsidian: 'geodesic-overpass',
  badlands: 'pavilion-hangar',
  ares: 'pavilion-hangar',
}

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
