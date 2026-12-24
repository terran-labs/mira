import type { RecipeId } from '../../../shared/recipes'
import type { SpaceBaseArchetypeId } from './grammar'

export type FeaturedDesign = SpaceBaseArchetypeId | 'arrival-court'

export const featured: Readonly<Record<RecipeId, FeaturedDesign>> = {
  volcanic: 'shard-crown',
  desert: 'star-pavilion-biosphere',
  alpine: 'arrival-court',
  archipelago: 'geodesic-overpass',
  ice: 'spiral-skydeck',
  moon: 'pavilion-hangar',
  swamp: 'mire-spire-atrium',
  obsidian: 'shard-crown',
  badlands: 'pavilion-hangar',
  ares: 'pavilion-hangar',
}
