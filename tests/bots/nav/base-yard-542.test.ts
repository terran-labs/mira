/**
 * A bot can come to a player who has just arrived at a planet's base (#542).
 *
 * Bug this would catch: the whole base was one solid disc to a bot, arrival pad included. A player
 * parked there was out of reach, so no bot followed them, and each drove for the nearest spot
 * outside the disc, shoving the player's empty vehicle out of the way.
 */
import { expect, it } from 'vitest'
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { cleanRecipeId } from '../../../shared/recipes'
import { createNavigator } from '../../../src/bots/nav/grid'
import type { Terrain, TerrainStaticObstacle } from '../../../src/world/Terrain'
import { spaceBaseDiscs, spaceBaseSolids } from '../../../src/world/architecture/baseFootprint'
import { settingsForRecipe } from '../../../src/world/planetMap'
import { lobbyOrbitPlanets } from '../../../src/world/planetRecipes'
import { generateTerrain } from '../../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../../src/world/terrain/lava'
import { HeightSampler } from '../../../src/world/terrain/sampler'
import { GROUND } from './fixtures'

const apart = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z)

it.each(lobbyOrbitPlanets())('a bot reaches a player on the arrival pad of $label', recipe => {
  const biome = cleanRecipeId(recipe.id)!
  const data = generateTerrain(canonicalSeed(biome), { ...settingsForRecipe(recipe), spaceBases: 2 })
  const base = data.spaceBases![0], pad = base.featured!, s = new HeightSampler(data)
  const obstacles: TerrainStaticObstacle[] = spaceBaseSolids(base).map(d => ({ x: d.x, z: d.z, radius: d.r, topY: base.y + 42, groundOnly: true }))
  const nav = createNavigator({
    size: data.size, heightAt: (x: number, z: number) => s.heightAt(x, z), normalAt: (x: number, z: number, out: never) => s.normalAt(x, z, out),
    liquidHeightAt: (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, -1e3), staticObstacles: () => obstacles,
    roadPaths: () => data.roads, dispose() {},
  } as unknown as Terrain)
  expect(nav.passable(pad.x, pad.z, GROUND), 'the pad itself').toBe(true)
  // From the open ground nearest the pad outside the whole base, wherever that is.
  const out = base.footprintRadius + 12
  let from: { x: number; z: number } | null = null
  for (let k = 0; k < 72; k++) {
    const at = { x: base.x + Math.cos(k / 36 * Math.PI) * out, z: base.z + Math.sin(k / 36 * Math.PI) * out }
    if (nav.passable(at.x, at.z, GROUND) && (!from || apart(at, pad) < apart(from, pad))) from = at
  }
  expect(from, 'open ground outside the base').not.toBeNull()
  const route = nav.route(from!, pad, GROUND)
  expect(route?.reached, `from ${Math.round(apart(from!, pad))} m away`).toBe(true)
  // Still solid: the decks and ramps themselves. Scenery keeps clear of more than bots do.
  expect(obstacles.length).toBeGreaterThan(0)
  expect(spaceBaseDiscs(base).length).toBeGreaterThan(obstacles.length)
}, 30000)
