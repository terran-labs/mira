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
import { LOBBY_ORBIT_HIDDEN, PLANETS, planetById } from '../planetRecipes'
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

/**
 * The recipe a world really is. Kalraith merged the two lava worlds onto 'volcanic' (#690) and
 * the Badlands onto Mars (#746): their old ids still resolve for saves and links, so an arch
 * standing on one of them must not offer its own merged world as somewhere else.
 */
function realRecipe(id: string): string {
  const resolved = planetById(id)?.id ?? id
  if (resolved === 'obsidian') return 'volcanic'
  if (resolved === 'badlands') return 'ares'
  return resolved
}

/**
 * Every other world a public arch can lead to, in the recipes' own order (stable across
 * releases: `RECIPE_IDS` never reorders), each at its canonical public seed.
 *
 * `home` is the world a player crossed from, when it is not a public one (a private room has
 * its own seed): the entry of that kind then carries the home world's seed, so the picture in
 * the opening and the ground prepared for the way back are the world they return to.
 *
 * The list is the worlds the lobby offers (`LOBBY_ORBIT_HIDDEN` holds the retired and the
 * withheld ones), so an arch never leads somewhere a player could not otherwise choose.
 */
export function archDestinations(currentRecipe: string | null | undefined, home?: ArchDestination | null): ArchDestination[] {
  const here = currentRecipe ? realRecipe(currentRecipe) : ''
  const homeRecipe = home ? realRecipe(home.recipe) : ''
  const out: ArchDestination[] = []
  for (const planet of PLANETS) {
    if (LOBBY_ORBIT_HIDDEN.has(planet.id) || planet.id === here) continue
    // The way back shows the world the player left, not the public one of the same kind.
    if (planet.id === homeRecipe && home && Number.isFinite(home.seed)) {
      out.push({ recipe: planet.id, seed: home.seed, ...(home.spaceBases !== undefined ? { spaceBases: home.spaceBases } : {}) })
    } else out.push({ recipe: planet.id, seed: canonicalSeed(planet.id) })
  }
  return out
}
