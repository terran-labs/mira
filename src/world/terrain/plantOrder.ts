/**
 * The written order plants are seated in (issue 1016, PLANT_RANK in plantSpace.ts), for a kind
 * that must know who already stands. The answer is a pure function of the world, the sea and the
 * ground's liquid, so two systems that rebuild in any order, or one system rebuilding twice at one
 * sea, see the same plants.
 *
 * Seated here, above the mushrooms: the Tropic canopy, the Desert plants and the Glacial plants,
 * each by the same layout call its own system draws from. Not seated here: the Volcanic plants
 * and the Mire grove, whose code loads on demand after the grottos are built, and the forest pass
 * (plant cover is off on every default world).
 */
import { buildDesertFloraLayout } from './biomeFlora/desertLayout'
import type { TerrainData } from './generate'
import { planGlacialFlora } from './glacialFlora/glacialPlacement'
import { PlantSpace } from './plantSpace'
import type { HeightSampler } from './sampler'
import { buildTropicFloraLayout, standingTropicCanopy } from './tropicFlora/tropicLayout'

/** The ground as the biome systems are given it (ProceduralTerrain.ts): the liquid's surface and whether liquid lies there. */
export interface PlantGround {
  sampler: HeightSampler
  liquidTop: (x: number, z: number) => number
  wet: (x: number, z: number) => boolean
}

const spaces = new WeakMap<TerrainData, { sea: number; ground: boolean; space: PlantSpace }>()

/**
 * The plants of higher rank than a mushroom standing in a world at sea level `sea`. With no
 * `ground` only the Tropic canopy is seated (it needs the sea alone). One world's answer is kept
 * for the last sea asked, since the canopy's shore line moves with the sea.
 */
export function canopySpace(data: TerrainData, sea: number, ground?: PlantGround): PlantSpace {
  const cached = spaces.get(data)
  if (cached && Object.is(cached.sea, sea) && cached.ground === !!ground) return cached.space
  const space = new PlantSpace(data.size)
  // The same call the Tropic system draws from (TropicFlora.populateLayout), unfiltered, then
  // seated here so the survivors are the ones in `space`. Empty off the Tropic.
  const planted = buildTropicFloraLayout(data, sea, 1, false, { unfiltered: true, canopyOnly: true }).canopy
  if (planted.length) standingTropicCanopy(planted, data.size, space)
  if (ground) {
    // Each returns at once off its own world, and seats its survivors into `space` on it.
    buildDesertFloraLayout(data, ground.sampler, ground.liquidTop, ground.wet, { space })
    planGlacialFlora(ground.sampler, { space })
  }
  spaces.set(data, { sea, ground: !!ground, space })
  return space
}
