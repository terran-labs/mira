/**
 * What grows on the Mire, for every player alike, once the water has settled at a level.
 *
 * The trees and the lobed plants are the ones of level 0, wherever the water stands. A tree two metres deep in a swamp is
 * what a swamp looks like, and one that moved with the water would come up where somebody is parked. They are planned with
 * the pads of level 0, because one stream of random numbers deals both and a pad more or less moves every tree after it.
 *
 * Pads, lotuses and star-blooms belong to the shore. They are planned by the level the water has now, and keep clear of
 * what stands already. At level 0 that is the plan the trees came from, plant for plant.
 */
import { wrapCoord } from '../../../../shared/wrap'
import { cavernPoolAt } from '../caves/cavernShape'
import { fireBaseGround } from '../fireFlora/layout'
import type { TerrainData } from '../generate'
import type { HeightSampler } from '../sampler'
import { SceneryOccupancy } from '../sceneryOccupancy'
import { bloomSites } from '../starBloom/bloomSites'
import { LOOK_MIRE } from '../SucculentGroves'
import { lobeSites, type LobeSite } from './lobeSites'
import { mireSites, stem, type Plant, type Site, type Water } from './sites'

/** How far the widest star-bloom's leaves reach, metres. */
const BLOOM_REACH = 1.31

/** The still water at level 0, with the pools inside the hills, in whichever world the sampler reads. */
export function mireWater(sampler: HeightSampler): Water {
  return (x, z) => {
    const { caverns = [], size } = sampler.data, y = fireBaseGround(sampler).liquid(x, z)
    return cavernPoolAt(caverns, wrapCoord(x, size), wrapCoord(z, size), y)?.mineralPool?.surface ?? y
  }
}

interface Forest { data: TerrainData; plants: readonly Plant[]; lobes: readonly LobeSite[] }
/** By the mushrooms the trees leave room for: the game hands over one list for as long as they stand. */
const forests = new WeakMap<readonly Site[], Forest>()
function forestOf(sampler: HeightSampler, grottos: readonly Site[]): Forest {
  const known = forests.get(grottos)
  if (known?.data === sampler.data) return known
  const water = mireWater(sampler), plants = mireSites(sampler, water, grottos)
  const forest = { data: sampler.data, plants, lobes: lobeSites(sampler, water, grottos, plants) }
  forests.set(grottos, forest)
  return forest
}

/** Whether the water stands where the forest was planned: every pad of level 0 floats at its own height. */
function atRest({ plants }: Forest, level: Water): boolean {
  let pads = 0
  for (const p of plants) {
    if (!p.floating) continue
    if (!(Math.abs(level(p.x, p.z) - p.y) < .001)) return false
    pads++
  }
  return pads > 0
}

/** The ground the trees and the lobed plants cover. */
function standing({ data, plants, lobes }: Forest): SceneryOccupancy {
  const taken = new SceneryOccupancy(data.size)
  const register = (p: Site, radius: number) => taken.register({ x: p.x, z: p.z, radius, category: 'Mire flora', clearance: 0 })
  for (const p of plants) if (!p.floating) register(p, stem(p.kind, p.scale))
  for (const p of lobes) register(p, p.radius)
  return taken
}

export function mirePlants(sampler: HeightSampler, level: Water, grottos: readonly Site[]): Omit<Forest, 'data'> {
  const forest = forestOf(sampler, grottos)
  if (atRest(forest, level)) return forest
  // A host can fill the lakes with lava or freeze them. The level is not a number there, and nothing of the Mire grows in it.
  const dry = (p: Site) => !Number.isNaN(level(p.x, p.z))
  const taken = standing(forest), plants = forest.plants.filter(p => !p.floating && dry(p))
  for (const p of mireSites(sampler, level, grottos)) {
    if (p.floating && !taken.overlaps(p.x, p.z, stem(p.kind, p.scale), .45)) plants.push(p)
  }
  return { plants, lobes: forest.lobes.filter(dry) }
}

export function mireBlooms(sampler: HeightSampler, level: Water, grottos: readonly Site[]): ReturnType<typeof bloomSites> {
  if (Math.round(sampler.data.settings.look) !== LOOK_MIRE) return []
  const forest = forestOf(sampler, grottos)
  if (atRest(forest, level)) return bloomSites(sampler, level, grottos)
  const taken = standing(forest)
  return bloomSites(sampler, level, grottos, (x, z) => !taken.overlaps(x, z, BLOOM_REACH, 0))
}
