import { RECIPE_IDS, worldIdOf, type RecipeId } from '../../../shared/recipes'
import type { Exhibit } from './types'
import { exhibits as structures } from './structures'
import { exhibits as flora } from './flora'
import { exhibits as vehicles } from './vehicles'
import { exhibits as rey } from './rey'
import { ANIMALS, exhibits as animals } from './animals'
import { exhibits as wafts } from './waft'
import { exhibits as eels } from './eels'
import { exhibits as creatures } from './life'
import { exhibits as effects } from './effects'

import { exhibits as specimens } from './specimens'
import { exhibits as chime } from '../../world/chime/labExhibit'
import { exhibits as murmur } from './murmur'

/** Who to meet first on the NPCs page, which opens on the first of them: the deer, the Yetis, the polar bears, Rey. */
const FIRST = [/^deer-/, /^yeti/, /^polar-bear/, /^rey$/]
const homes = new Map<string, string>([...ANIMALS.map(({ id, world }): [string, string] => [id, world]), ['waft', 'swamp'], ['garden-eels', 'archipelago'], ['fish-school', 'archipelago']])
// A family's own stand, which holds any of its animals, comes last in the world of those that have an entry.
const families = new Map(ANIMALS.map(({ family, world }): [string, string] => [`everybody-${family}`, world]))
/** Then everybody else, world by world, and last the shoals and lights that belong to no one world. */
function rank({ id, category }: Exhibit): number {
  if (category !== 'NPCs') return 0
  const first = FIRST.findIndex(name => name.test(id)), home = homes.get(id) ?? families.get(id)
  return first >= 0 ? first : FIRST.length + (home ? RECIPE_IDS.indexOf(worldIdOf(home as RecipeId)) + (families.has(id) ? .5 : 0) : RECIPE_IDS.length)
}

export const exhibits: Exhibit[] = [...structures, ...flora, ...vehicles, ...rey, ...animals, ...wafts, ...eels, ...creatures, ...effects, ...specimens, ...chime, ...murmur]
  .sort((a, b) => rank(a) - rank(b))
