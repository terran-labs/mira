import { forEachAstraSolidTrunkNear } from './astraFloraPhysics'
import { sprungPlantWithin } from './springFlora'

/**
 * Whether anything solid that a planter set out stands within `r` metres of the place, level: the trunks the five living biomes stream
 * round a vehicle, and every sprung plant of any planter. The question goes to what makes the colliders and not to a list of plants for
 * each world, so a plant made next year is known here as soon as a car can hit it. Mushrooms are asked for by their plan
 * (`Grottos.solidWithin`), since theirs are made only near somebody.
 *
 * It answers for the plants that are set out by now. Some are only as the entry cover is about to lift, which is why a link's start is
 * asked for once more then (`NetClient.placeAsCoverLifts`).
 */
export function plantedSolidWithin(x: number, z: number, r: number): boolean {
  if (sprungPlantWithin(x, z, r)) return true
  let hit = false
  forEachAstraSolidTrunkNear(x, z, r, () => { hit = true })
  return hit
}
