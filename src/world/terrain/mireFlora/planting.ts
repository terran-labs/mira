/**
 * What grows on the Mire, for every player alike, once the water has settled at a level.
 *
 * The trees and the lobed plants are the ones of level 0, wherever the water stands. A tree two metres deep in a swamp is
 * what a swamp looks like, and one that moved with the water would come up where somebody is parked. They are planned with
 * the pads of level 0, because one stream of random numbers deals both and a pad more or less moves every tree after it.
 *
 * Pads, lotuses and star-blooms belong to the shore. They are planned by the level the water has now, and keep clear of
 * what stands already. At level 0 that is the plan the trees came from, plant for plant.
 *
 * Both are planned on the world as it was made (madeGround.ts). Ground a player has shaped is then asked only which of them
 * it still takes, so a stroke moves no plant it does not touch (#542).
 */
import { wrapCoord } from '../../../../shared/wrap'
import { cavernPoolAt } from '../caves/cavernShape'
import { fireBaseGround } from '../fireFlora/layout'
import type { TerrainData } from '../generate'
import { builtOn, carried, keepPlants, laidOnce, madeGround, roundStands, standing, type WaterIn } from '../madeGround'
import { ROAD_FLAT_HALF } from '../roadConstants'
import type { HeightSampler } from '../sampler'
import { SceneryOccupancy } from '../sceneryOccupancy'
import { bloomSites } from '../starBloom/bloomSites'
import { LOOK_MIRE } from '../SucculentGroves'
import { lobeSites, type LobeSite } from './lobeSites'
import { mireSites, poolFits, stem, type Plant, type Site, type Water } from './sites'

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
function covered({ data, plants, lobes }: Forest): SceneryOccupancy {
  const taken = new SceneryOccupancy(data.size)
  const register = (p: Site, radius: number) => taken.register({ x: p.x, z: p.z, radius, category: 'Mire flora', clearance: 0 })
  for (const p of plants) if (!p.floating) register(p, stem(p.kind, p.scale))
  for (const p of lobes) register(p, p.radius)
  return taken
}

export type MirePlants = Omit<Forest, 'data'>

/** The trees, pads and lobed plants the world was made with, whatever has been dug or poured since. */
export function mireLaid(now: HeightSampler, water: WaterIn, grottos: readonly Site[]): MirePlants {
  const made = madeGround(now), forest = forestOf(made, grottos)
  const level: Water = (x, z) => water(x, z, made.data)
  if (atRest(forest, level)) return forest
  return laidOnce(now, `mire ${roundStands(grottos)}`, () => {
    // A host can fill the lakes with lava or freeze them. The level is not a number there, and nothing of the Mire grows in it.
    const dry = (p: Site) => !Number.isNaN(level(p.x, p.z))
    const taken = covered(forest), plants = forest.plants.filter(p => !p.floating && dry(p))
    for (const p of mireSites(made, level, grottos)) {
      if (p.floating && !taken.overlaps(p.x, p.z, stem(p.kind, p.scale), .45)) plants.push(p)
    }
    return { plants, lobes: forest.lobes.filter(dry) }
  })
}

/** The same, on the ground as it now is. `grottos`: where they were laid (Grottos.laid), so one a stroke has removed shifts nothing. */
export function mirePlants(now: HeightSampler, water: WaterIn, grottos: readonly Site[]): MirePlants {
  const laid = mireLaid(now, water, grottos), girth = (p: Plant) => stem(p.kind, p.scale)
  keepPlants(now.data, 'mire', laid.plants, girth)
  keepPlants(now.data, 'mire cups', laid.lobes, p => p.radius)
  if (!now.data.made) return laid
  const level: Water = (x, z) => water(x, z, now.data)
  // The trees were planned by the water of level 0, so that is what may flood one: the tide does not.
  const here = mireWater(now), before = mireWater(madeGround(now))
  const rest: WaterIn = (x, z, world) => (world === now.data ? here : before)(x, z)
  return {
    plants: laid.plants.flatMap(p => {
      // What floats needs its pool, what is rooted its dry bank.
      if (p.floating) {
        const y = level(p.x, p.z)
        return !builtOn(now.data, p.x, p.z, girth(p)) && poolFits(now, level, p.x, p.z, y, p.scale) ? [y === p.y ? p : { ...p, y }] : []
      }
      const radius = girth(p)
      const rise = carried(now, rest, p.x, p.z, { radius, up: .964, dry: 1.9, road: ROAD_FLAT_HALF + radius + 2, trees: 0 })
      return rise === null ? [] : [rise === 0 ? p : { ...p, y: p.y + rise }]
    }),
    lobes: standing(now, 'mire cups', rest, [...laid.lobes], p => ({ radius: p.radius, up: .985, dry: 2, road: ROAD_FLAT_HALF + p.radius + 2, trees: 2 })),
  }
}

type Blooms = ReturnType<typeof bloomSites>
/** The star-blooms the shore was given when the world was new. */
export function bloomsLaid(now: HeightSampler, water: WaterIn, grottos: readonly Site[]): Blooms {
  const made = madeGround(now), level: Water = (x, z) => water(x, z, made.data)
  if (Math.round(made.data.settings.look) !== LOOK_MIRE) return []
  return laidOnce(now, `blooms ${roundStands(grottos)}`, () => {
    const forest = forestOf(made, grottos)
    if (atRest(forest, level)) return bloomSites(made, level, grottos)
    const taken = covered(forest)
    return bloomSites(made, level, grottos, (x, z) => !taken.overlaps(x, z, BLOOM_REACH, 0))
  })
}

/** The same, on the ground as it now is. */
export function mireBlooms(now: HeightSampler, water: WaterIn, grottos: readonly Site[]): Blooms {
  return standing(now, 'blooms', water, bloomsLaid(now, water, grottos), () => ({ radius: 3, up: .98, dry: -.7, road: ROAD_FLAT_HALF + 6, trees: 3 }))
}
