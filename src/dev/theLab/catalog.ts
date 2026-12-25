import { RECIPE_IDS, type RecipeId } from '../../../shared/recipes'
import type { Exhibit } from './types'
import { worldIdOf } from './worlds'
import { exhibits as structures } from './structures'
import { exhibits as flora } from './flora'
import { exhibits as vehicles } from './vehicles'
import { exhibits as rey } from './rey'
import { exhibits as bigfoot } from './bigfoot'
import { ANIMALS, exhibits as animals } from './animals'
import { exhibits as creatures } from './life'
import { exhibits as effects } from './effects'

import { exhibits as specimens } from './specimens'

/** Who to meet first on the NPCs page, which opens on the first of them: the goats, the deer, the Yetis, Bigfoot, the polar bears, Rey. */
const FIRST = [/^goat-/, /^deer-/, /^yeti/, /^bigfoot$/, /^polar-bear/, /^rey$/]
const worlds = new Map(ANIMALS.map(animal => [animal.id, RECIPE_IDS.indexOf(worldIdOf(animal.world as RecipeId))]))
/** Then everybody else, world by world, and last the shoals and lights that belong to no one world. */
function rank({ id, category }: Exhibit): number {
  if (category !== 'NPCs') return 0
  const first = FIRST.findIndex(name => name.test(id))
  return first >= 0 ? first : FIRST.length + (worlds.get(id) ?? RECIPE_IDS.length)
}

export const exhibits: Exhibit[] = [...structures, ...flora, ...vehicles, ...rey, ...bigfoot, ...animals, ...creatures, ...effects, ...specimens]
  .sort((a, b) => rank(a) - rank(b))
