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

export { animalGround } from '../../tools/lib/plantGround'

/** What the animals plan their homes clear of. */
export const firePlants = (sampler: HeightSampler, sea: number): WorldPlant[] => firePlantSites(sampler, sea).map(fireFootprint)
