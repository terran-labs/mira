/**
 * A bot can come to a player who has just arrived at a planet's base (#542).
 *
 * Bug this would catch: the whole base was one solid disc to a bot, arrival pad included. A player
 * parked there was out of reach, so no bot followed them, and each drove for the nearest spot
 * outside the disc, shoving the player's empty vehicle out of the way. Daydream, asked to drive from
 * the pad, was told there was no way anywhere and sat there with its brakes on (#1200). The same goes for
 * whoever arrives second, on one of the places beside the pad.
 */
import { expect, it } from 'vitest'
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { cleanRecipeId } from '../../../shared/recipes'
import { createNavigator } from '../../../src/bots/nav/grid'
import type { Terrain, TerrainStaticObstacle } from '../../../src/world/Terrain'
import { spaceBaseDiscs, spaceBaseSolids } from '../../../src/world/architecture/baseFootprint'
import type { SpaceBasePlacement } from '../../../src/world/architecture/spaceBaseLayout'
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
  // Everybody after the first arrives beside the pad, by a plinth or under a ramp's edge as the ground gives it.
  for (const [i, spot] of pad.spots.entries()) {
    expect(nav.passable(spot.x, spot.z, GROUND), `arrival place ${i}, ${Math.round(apart(spot, pad))} m from the pad`).toBe(true)
    expect(nav.route(spot, from!, GROUND)?.reached, `a way out from arrival place ${i}`).toBe(true)
  }
  // Still solid: the decks and ramps themselves. Scenery keeps clear of more than bots do.
  expect(obstacles.length).toBeGreaterThan(0)
  const ground = (discs: readonly { r: number }[]) => discs.reduce((sum, d) => sum + d.r ** 2, 0)
  expect(ground(spaceBaseDiscs(base))).toBeGreaterThan(ground(spaceBaseSolids(base)))
}, 30000)

it('keeps the graded ground round an older station open', () => {
  const [disc, ...more] = spaceBaseSolids({ x: 40, y: 3, z: -20, yaw: 0, archetype: 'overlook', look: 0, seed: 1, footprintRadius: 30, plinthRadius: 24, gradeRadius: 95 } as unknown as SpaceBasePlacement)
  expect(more).toEqual([])
  // Its ramps come down past the footprint and inside the graded ground: bots drive there.
  expect(disc.r).toBeGreaterThan(30)
  expect(disc.r).toBeLessThan(95 / 2)
})

it('has the foot of a glass blade and of a sail in the way of a bot', () => {
  const primitives = [
    { kind: 'shard', x: 30, y: 0, z: 0, yaw: 0, width: 8, depth: 3, height: 60, leanX: 20, leanZ: 6 },
    { kind: 'sail', x: -30, y: 0, z: 10, heading: 0, height: 60, mastRadius: 1.2, foot: 12, reach: 20, belly: 4, rake: 6 },
  ]
  const base = { x: 100, y: 0, z: 50, yaw: 0, footprintRadius: 60, plinthRadius: 0, plan: { primitives } } as unknown as SpaceBasePlacement
  // Neither was listed: bots drove into them and trees grew through them.
  expect(spaceBaseSolids(base).map(d => [d.x, d.z])).toEqual([[130, 50], [70, 60]])
})
