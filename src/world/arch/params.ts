/**
 * World arch (#993): its one world-scoped setting and the list of worlds an arch can lead to.
 *
 * The setting has the same default on beta and production (#680, held by
 * tests/core/channel-parity-680.test.ts). With it off nothing of the arch is built, drawn,
 * listed on the map or requested. The room validates world settings from the modules it
 * imports, so `server/room.ts` must import this file.
 *
 * No three.js imports: this runs in the room server and in tests.
 */
import { confirmedRoomCreator } from '../../core/confirmedRoomCreator'
import { defineParam } from '../../../shared/params'
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { isMergedWorld, worldIdOf } from '../../../shared/recipes'
import { LOBBY_ORBIT_HIDDEN, ORDINARY_BODY, PLANETS, planetById, solarOrder } from '../planetRecipes'
import type { ArchDestination } from './contract'

/** Stand the world arch on this world and let players drive through it to another world. */
export const worldArch = defineParam<boolean>({
  id: 'world.arch',
  label: 'World arch',
  group: 'World',
  scope: 'world',
  default: false,
  get hidden(): boolean { return !worldArch.value && !confirmedRoomCreator() },
})

/**
 * Which ring stands: 0 one smooth band, 1 one heavy band that rolls over, 2 two bands wound round
 * each other. The owner picked 2 for every world on 24 December 2026 (docs/ART-STYLE.md, section 2).
 * The same on beta and production (#680).
 */
export const archLook = defineParam({
  id: 'arch.look', label: 'World arch look: 0, 1, 2', group: 'Graphics', scope: 'client',
  get hidden() { return !worldArch.value },
  default: 2, min: 0, max: 2, step: 1,
})

/** How much of its world's weather lies on the stone: 0 clean, 1 as designed, 2 heavy. */
export const archWeathering = defineParam({
  id: 'arch.weathering', label: 'World arch weathering', group: 'Graphics', scope: 'client',
  get hidden() { return !worldArch.value },
  default: 1, min: 0, max: 2, step: 0.05,
})

/** How strongly the light grazes the inner face of the opening: 0 none, 1 as designed. */
export const archLight = defineParam({
  id: 'arch.light', label: 'World arch inner light', group: 'Graphics', scope: 'client',
  get hidden() { return !worldArch.value },
  default: 1, min: 0, max: 2, step: 0.05,
})

/** A private group's home keeps its own place even if the lobby has retired it. */
export function archDestinations(currentRecipe: string | null | undefined, home?: ArchDestination | null, group = home?.recipe): ArchDestination[] {
  const world = (recipe: string): ArchDestination => home && recipe === home.recipe && Number.isFinite(home.seed)
    ? { ...home } : { recipe, seed: canonicalSeed(recipe) }
  const offered = ({ id }: typeof PLANETS[number]) => id === group || !LOBBY_ORBIT_HIDDEN.has(id)
  const planets = PLANETS.filter(offered)
  const { order, moons } = solarOrder(planets.map(p => ({ id: p.id, ...(p.body ?? ORDINARY_BODY) })))
  const orbit = order.flatMap(i => [i, ...moons.get(i) ?? []]).map(i => planets[i])
  if (!currentRecipe) return orbit.map(p => world(p.id))
  const id = currentRecipe !== group && isMergedWorld(currentRecipe) ? worldIdOf(currentRecipe) : currentRecipe
  const here = orbit.indexOf(planetById(id) ?? orbit[0])
  const circle = [...orbit.slice(here + 1), ...orbit.slice(0, here)]
  return [world(circle[0].id), world(circle[circle.length - 1].id)]
}
