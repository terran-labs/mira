/**
 * A bot can come to a player who has just arrived at a planet's base (#542).
 *
 * Bug this would catch: the whole base was one solid disc to a bot, arrival pad included. A player
 * parked there was out of reach, so no bot followed them, and each drove for the nearest spot
 * outside the disc, shoving the player's empty vehicle out of the way. Daydream, asked to drive from
 * the pad, was told there was no way anywhere and sat there with its brakes on (#1200).
 */
import { expect, it } from 'vitest'
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { cleanRecipeId } from '../../../shared/recipes'
import { createNavigator } from '../../../src/bots/nav/grid'
import type { Terrain, TerrainStaticObstacle } from '../../../src/world/Terrain'
import { spaceBaseDiscs, spaceBaseSolids } from '../../../src/world/architecture/baseFootprint'
import { settingsForRecipe } from '../../../src/world/planetMap'
import { PLANETS, lobbyOrbitPlanets } from '../../../src/world/planetRecipes'
import { generateTerrain } from '../../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../../src/world/terrain/lava'
import { HeightSampler } from '../../../src/world/terrain/sampler'
import { GROUND } from './fixtures'

const apart = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z)

// The planets the lobby does not offer yet have bases too, and open from a link.
it.each(PLANETS)('there is a way between the arrival pad of $label and open ground', recipe => {
  const biome = cleanRecipeId(recipe.id)!
  const data = generateTerrain(canonicalSeed(biome), { ...settingsForRecipe(recipe), spaceBases: 2 })
  const base = data.spaceBases?.[0], pad = base?.featured, s = new HeightSampler(data)
  if (!base || !pad) {
    expect(lobbyOrbitPlanets().map(p => p.id), 'a planet the lobby offers opens at a base').not.toContain(recipe.id)
    return
  }
  const obstacles: TerrainStaticObstacle[] = spaceBaseSolids(base).map(d => ({ x: d.x, z: d.z, radius: d.r, topY: base.y + 42, groundOnly: true }))
  const over = (solids: TerrainStaticObstacle[]) => createNavigator({
    size: data.size, heightAt: (x: number, z: number) => s.heightAt(x, z), normalAt: (x: number, z: number, out: never) => s.normalAt(x, z, out),
    liquidHeightAt: (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, -1e3), staticObstacles: () => solids,
    roadPaths: () => data.roads, dispose() {},
  } as unknown as Terrain)
  const nav = over(obstacles), bare = over([])
  expect(nav.passable(pad.x, pad.z, GROUND), 'the pad itself').toBe(true)
  // From the nearest open ground outside the whole base that the hills themselves do not cut off.
  const out = base.footprintRadius + 12
  const from = Array.from({ length: 72 }, (_, k) => ({ x: base.x + Math.cos(k / 36 * Math.PI) * out, z: base.z + Math.sin(k / 36 * Math.PI) * out }))
    .filter(at => nav.passable(at.x, at.z, GROUND)).sort((a, b) => apart(a, pad) - apart(b, pad))
    .find(at => bare.route(at, pad, GROUND)?.reached)
  expect(from, 'ground outside the base that leads to the pad').toBeDefined()
  expect(nav.route(from!, pad, GROUND)?.reached, `from ${Math.round(apart(from!, pad))} m away`).toBe(true)
  // And out again, which is what Daydream asks first (#1200).
  expect(nav.route(pad, from!, GROUND)?.reached, `from the pad to ground ${Math.round(apart(from!, pad))} m away`).toBe(true)
  // Still solid: the decks and ramps themselves. Scenery keeps clear of more than bots do.
  expect(obstacles.length).toBeGreaterThan(0)
  expect(spaceBaseDiscs(base).length).toBeGreaterThan(obstacles.length)
}, 30000)
