/**
 * The written order plants are seated in (issue 1016, PLANT_RANK in plantSpace.ts), for a kind
 * that must know who already stands. Each function here answers "who of higher rank stands in
 * this world" as a pure function of the world and the sea, so two systems that rebuild in any
 * order, or the same system rebuilding twice at one sea, see the same plants.
 *
 * The forest pass is not seated here yet: plant cover is off on every default world, and forest
 * trees against the biome plants come with the other worlds' filters.
 */
import type { TerrainData } from './generate'
import { PlantSpace } from './plantSpace'
import { buildTropicFloraLayout, standingTropicCanopy } from './tropicFlora/tropicLayout'

const canopies = new WeakMap<TerrainData, { sea: number; space: PlantSpace }>()

/**
 * The canopy trees standing in a world at sea level `sea` (the Tropic's figs and Sunscrolls; empty
 * on every other world today), for the kinds that yield to them. One world's answer is kept for
 * the last sea asked, since the canopy's shore line moves with the sea.
 */
export function canopySpace(data: TerrainData, sea: number): PlantSpace {
  const cached = canopies.get(data)
  if (cached && Object.is(cached.sea, sea)) return cached.space
  const space = new PlantSpace(data.size)
  // The same call the Tropic system draws from (TropicFlora.populateLayout), unfiltered, then
  // seated here so the survivors are the ones in `space`.
  const planted = buildTropicFloraLayout(data, sea, 1, false, { unfiltered: true, canopyOnly: true }).canopy
  if (planted.length) standingTropicCanopy(planted, data.size, space)
  canopies.set(data, { sea, space })
  return space
}
