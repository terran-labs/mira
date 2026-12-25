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
import { exhibits as wafts } from './waft'
import { exhibits as belugas } from './beluga'
import { exhibits as effects } from './effects'

import { exhibits as specimens } from './specimens'

/** Who to meet first on the NPCs page, which opens on the first of them: the goats, the deer, the Yetis, Bigfoot, the polar bears, Rey. */
const FIRST = [/^goat-/, /^deer-/, /^yeti/, /^bigfoot$/, /^polar-bear/, /^rey$/]
const homes = new Map<string, string>([...ANIMALS.map(({ id, world }): [string, string] => [id, world]), ['waft', 'swamp'], ['beluga', 'ice']])
/** Then everybody else, world by world, and last the shoals and lights that belong to no one world. */
function rank({ id, category }: Exhibit): number {
  if (category !== 'NPCs') return 0
  const first = FIRST.findIndex(name => name.test(id)), home = homes.get(id)
  return first >= 0 ? first : FIRST.length + (home ? RECIPE_IDS.indexOf(worldIdOf(home as RecipeId)) : RECIPE_IDS.length)
}

// The Tropic whale's stand (whale.ts) is not on the page yet: its face is still being worked on (#1089).
export const exhibits: Exhibit[] = [...structures, ...flora, ...vehicles, ...rey, ...bigfoot, ...animals, ...wafts, ...belugas, ...creatures, ...effects, ...specimens]
  .sort((a, b) => rank(a) - rank(b))
