import { chimeObstacles, singerClearings } from '../../src/world/chime/sites'
import { forestOccupancy } from '../../src/world/terrain/forest'
import type { TerrainData } from '../../src/world/terrain/generate'
import { plantGround, plantGrottos } from '../../tools/lib/plantGround'
import type { WorldPlant } from '../../src/world/creatures/plantClearance'
import { FIRE_BANK_MARGIN, fireSites } from '../../src/world/terrain/fireFlora/layout'
import { fireFootprint } from '../../src/world/terrain/fireFlora/plantFootprints'
import type { HeightSampler } from '../../src/world/terrain/sampler'

/** Every plant's site, for a test that builds their solid stems. */
export function firePlantSites(sampler: HeightSampler, sea: number) {
  const { liquid, banks } = plantGround(sampler, sea)
  return fireSites(sampler, liquid, banks, FIRE_BANK_MARGIN, { grottos: plantGrottos(sampler, liquid) })
}

/** The ground the game gives its animals to plan on (`ProceduralTerrain`, `clear` of the cast): off the trees, and off the Chime's plates and paths on Fire. Its loose rocks are not in it. */
export function animalGround(data: TerrainData): (x: number, z: number, radius: number) => boolean {
  const forest = forestOccupancy(data), reserved = [...chimeObstacles(data, 'steer'), ...singerClearings(data)]
  return (x, z, r) => !forest.overlaps(x, z, r) && reserved.every(p => (x - p.x) ** 2 + (z - p.z) ** 2 >= (r + p.radius) ** 2)
}

/** What the animals plan their homes clear of. */
export const firePlants = (sampler: HeightSampler, sea: number): WorldPlant[] => firePlantSites(sampler, sea).map(fireFootprint)
