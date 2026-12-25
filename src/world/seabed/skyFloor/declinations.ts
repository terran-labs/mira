/**
 * The whales' sky floor (issue #1089): how far north or south of a world's equator the other
 * planets stand, for choosing where the floor lies (site.ts).
 *
 * Everyone in a room must find the same floor, and it must not move, so nothing here reads the
 * clock, the season or the player's own lobby orbit sliders: the planets are the lobby's, on the
 * canonical orbits (as src/world/yetiCamp/sky/index.ts lays them out), at the world's equinox,
 * which is where the sky holds them while seasons are off. Moons are left out: they stay within a
 * few degrees of their planet and swing with the clock.
 */
import { lobbyResonantOrbits } from '../../../../shared/previewParams'
import { orbitalPaths, solarDeclination } from '../../../ui/galaxy/Galaxy'
import { lobbyOrbitPlanets, ORDINARY_BODY, planetById } from '../../planetRecipes'
import { equinoxTime, sunPath } from '../../sky/dayCycle'

const RAD_TO_DEG = 180 / Math.PI
let kept: { recipe: string; resonance: number; degrees: readonly number[] } | undefined

/** Degrees north (positive) or south of `recipe`'s equator at which each other planet stands at its equinox. */
export function planetDeclinations(recipe: string): readonly number[] {
  const resonance = lobbyResonantOrbits.value
  if (kept?.recipe === recipe && kept.resonance === resonance) return kept.degrees
  const worlds = lobbyOrbitPlanets().slice(), mars = planetById('ares')
  // The sky keeps Mars whether or not the lobby offers it (Galaxy.ts, surfaceBodies).
  if (mars?.body && !worlds.includes(mars)) worlds.push(mars)
  const paths = orbitalPaths(worlds.map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id })), true)
  const own = paths[worlds.findIndex(p => p.id === recipe)]
  const degrees: number[] = []
  if (own) {
    const time = equinoxTime(sunPath(paths, own)), [x, y, z] = own.positionAt(0, time)
    for (const path of paths) {
      if (path === own || path.parent !== undefined) continue
      const at = path.positionAt(0, time)
      degrees.push(solarDeclination([x - at[0], y - at[1], z - at[2]]) * RAD_TO_DEG)
    }
  }
  kept = { recipe, resonance, degrees }
  return degrees
}
