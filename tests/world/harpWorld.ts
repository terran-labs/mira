import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain } from '../../src/world/terrain/generate'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'

/** A finished Glacial world with its family planned, for the ice harp's tests (#1437). */
export function harpWorld(seed: number) {
  const data = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  applyRealHoleOpenings(data)
  const sampler = new HeightSampler(data)
  const plants = planGlacialFlora(sampler).map(glacialFootprint)
  return { data, sampler, plants, plans: planResidents(data, sampler, 1, undefined, undefined, plants) }
}
