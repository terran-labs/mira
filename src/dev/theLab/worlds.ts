import { RECIPE_IDS, worldIdOf } from '../../../shared/recipes'
import type { Category } from './types'

/** The looks a page's biome list and lineup offer. Plants and rocks are compared on every ground there is. Animals
 *  live in worlds, and a world that joined another is not one any more. */
export const looksOn = (category: Category): number[] =>
  RECIPE_IDS.flatMap((id, look) => category === 'NPCs' && worldIdOf(id) !== id ? [] : [look])
/** The look a link's `biome` opens on such a page: its own, or that of the world it joined. */
export const lookOn = (category: Category, look: number): number =>
  looksOn(category).includes(look) ? look : RECIPE_IDS.indexOf(worldIdOf(RECIPE_IDS[look]))
