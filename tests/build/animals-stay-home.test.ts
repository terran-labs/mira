/**
 * The animals of Kalraith, the Desert, the Badlands and the Mire live where a player met them (#542).
 *
 * The bug this catches: a family's home was the best place in the world as it stood, or in the first view of
 * it. A hill raised in front of the start, a road or a pond somewhere else made another place the best, and a
 * herd somebody was building beside was gone. And the other way round: a pit dug right through a home left
 * the animals walking on ground that was no longer there.
 */
import { describe, expect, it } from 'vitest'
import { worldLavaAltitude } from '../../shared/params'
import { wrapCoord, wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { Arrival } from '../../src/world/creatures/arrival'
import { DRYLAND_HOME } from '../../src/world/creatures/drylandFauna/plan'
import { homeOf, staysHome, type HomeRecipe } from '../../src/world/creatures/home'
import { MIRE_HOME } from '../../src/world/creatures/mireFauna/bank'
import { TORTOISES } from '../../src/world/creatures/volcanicFauna/plan'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { fireLaid, fireSites, FIRE_BANK_MARGIN } from '../../src/world/terrain/fireFlora/layout'
import { fireFootprint } from '../../src/world/terrain/fireFlora/plantFootprints'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain, type GenerateOptions, type TerrainData } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { mireLaid, mireSites } from '../../src/world/terrain/mireFlora/grove'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

type Spot = { x: number; z: number }

function world(planet: string, seed: number, how?: GenerateOptions): WorldFaunaContext {
  applyPlanet(planet, seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings(), how ? { ...how, made: true } : {})
  sealSeam(data)
  if (data.made) sealSeam(data.made)
  const sampler = new HeightSampler(data), sea = worldLavaAltitude.value, forest = forestOccupancy(data)
  const water = (x: number, z: number, of: TerrainData) => lavaSurfaceAt(of.lava, wrapCoord(x, of.size), wrapCoord(z, of.size), sea)
  const clear = (x: number, z: number, r: number) => !forest.overlaps(x, z, r)
  const { lava, size } = data.made ?? data
  const banks = { worldSize: size, strips: lava.rivers.map(r => ({ points: r.points, half: r.width * .5 })), discs: [...lava.pools, ...(lava.lake ? [lava.lake] : [])] }
  const flora = planet === 'volcanic' ? { plants: fireSites(sampler, water, banks, FIRE_BANK_MARGIN).map(fireFootprint), asMade: { plants: fireLaid(sampler, water, banks, FIRE_BANK_MARGIN).map(fireFootprint) } }
    : planet === 'swamp' ? { grove: { grottos: [], plants: mireSites(sampler, water, []) }, asMade: { grove: { grottos: [], plants: mireLaid(sampler, water, []) } } } : {}
  return { data, sampler, clear, game: {} as Game, liquidHeightAt: (x, z) => water(x, z, data), arrival: new Arrival(data, sampler, clear), ...flora }
}

const apart = (size: number, a: Spot, b: Spot) => Math.hypot(wrapDelta(a.x, b.x, size), wrapDelta(a.z, b.z, size))

function holds<T>(planet: string, seed: number, recipe: HomeRecipe<T>, places: (home: T) => Spot[]) {
  const plain = world(planet, seed), living = homeOf(plain, recipe), { plan } = living, { size } = plain.data
  expect(plan, 'a family to watch').toBeDefined()
  const homes = places(plan!), { x, z, hx, hz } = plain.arrival!
  const far = (at: Spot, least: number) => homes.every(home => apart(size, home, at) > least)
  const spots: Spot[] = []
  // Ahead of the start, where the first view is, and all round it.
  for (let i = 0; i < 40 && spots.length < 4; i++) {
    const a = i ? i * 2.4 : 0, r = 60 + (i % 5) * 30, c = Math.cos(a), s = Math.sin(a)
    const at = { x: wrapCoord(x + (hx * c - hz * s) * r, size), z: wrapCoord(z + (hz * c + hx * s) * r, size) }
    if (far(at, 50) && spots.every(other => apart(size, other, at) > 40)) spots.push(at)
  }
  expect(spots.length, 'places to build away from home').toBeGreaterThan(1)
  for (const at of spots) for (const [name, how] of [
    ['a hill', { sculpt: [{ t: SCULPT.raise, ...at, r: 22, a: 14 }] }],
    ['a pit', { sculpt: [{ t: SCULPT.carve, ...at, r: 22, a: 6 }] }],
    ['a road', { paths: { v: 1, r: [[at.x - 20, at.z, at.x, at.z, at.x + 20, at.z]], s: [] } }],
  ] as const) {
    const now = world(planet, seed, how as unknown as GenerateOptions)
    expect(staysHome(now, recipe, living), `${name} at ${at.x.toFixed(0)}, ${at.z.toFixed(0)}`).toBe(true)
    // Somebody who joins afterwards meets them in the same place.
    expect(homeOf(now, recipe)).toEqual({ plan, asMade: true })
  }
  for (const home of homes) {
    const dug = world(planet, seed, { sculpt: [{ t: SCULPT.carve, x: wrapCoord(home.x, size), z: wrapCoord(home.z, size), r: 16, a: 9 }] } as unknown as GenerateOptions)
    if (dug.sampler.heightAt(home.x, home.z) === plain.sampler.heightAt(home.x, home.z)) continue
    expect(staysHome(dug, recipe, living), 'their own ground was dug away').toBeUndefined()
    expect(homeOf(dug, recipe).asMade).toBe(false)
    // Put back, they come home.
    expect(homeOf(world(planet, seed, { sculpt: [] } as unknown as GenerateOptions), recipe)).toEqual({ plan, asMade: true })
  }
}

describe.each([7, 373048])('a world somebody shapes, seed %i', seed => {
  it('keeps the tortoises of Kalraith at home', () => holds('volcanic', seed, TORTOISES, ({ groups: [{ stops }] }) => stops), 60_000)
  it('keeps the fox and the jerboa of the Desert at home', () => holds('desert', seed, DRYLAND_HOME, home => [home]), 60_000)
  it('keeps the town of the Badlands where it is', () => holds('badlands', seed, DRYLAND_HOME, home => [home]), 60_000)
  it('keeps the herd and the frogs of the Mire at home', () => holds('swamp', seed, MIRE_HOME, ({ bank, lawn, rise, frogs }) => [bank, ...[lawn, rise].filter(p => p !== undefined), ...frogs]), 60_000)
})
