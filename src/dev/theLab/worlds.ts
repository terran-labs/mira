import { RECIPE_IDS, type RecipeId } from '../../../shared/recipes'
import type { Category, Exhibit } from './types'

/** Worlds that joined another one (#1093). `shared/recipes.ts` on fix/1093-merged-worlds has this same function: take that one, and delete this. */
const JOINED: Partial<Record<RecipeId, RecipeId>> = { obsidian: 'volcanic', badlands: 'ares' }
export const worldIdOf = (id: RecipeId): RecipeId => JOINED[id] ?? id

/** The looks a page's biome list and lineup offer. Plants and rocks are compared on every ground there is. Animals
 *  live in worlds, and a world that joined another is not one any more. */
export const looksOn = (category: Category): number[] =>
  RECIPE_IDS.flatMap((id, look) => category === 'NPCs' && worldIdOf(id) !== id ? [] : [look])
/** The look a link's `biome` opens on such a page: its own, or that of the world it joined. */
export const lookOn = (category: Category, look: number): number =>
  looksOn(category).includes(look) ? look : RECIPE_IDS.indexOf(worldIdOf(RECIPE_IDS[look]))

/** A visitor’s choice follows them between stands. A stand’s default stays on that stand. */
export const exhibitLook = (exhibit: Exhibit, chosen?: RecipeId): number =>
  lookOn(exhibit.category, RECIPE_IDS.indexOf(chosen ?? exhibit.defaultBiome ?? RECIPE_IDS[0]))
