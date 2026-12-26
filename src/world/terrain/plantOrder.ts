import { buildDesertFloraLayout, LOOK_DESERT } from './biomeFlora/desertLayout'
import type { HeightSampler } from './sampler'
import type { TerrainData } from './generate'
import type { GrottoSite } from './Grottos'
import { GROTTO_SPECIES } from './grottoSpecies'
import { mushroomStack, PlantSpace } from './plantSpace'
import { buildTropicFloraLayout } from './tropicFlora/tropicLayout'

interface Ground {
  sampler: HeightSampler
  liquid: (x: number, z: number) => number
  wet: (x: number, z: number) => boolean
}

/** Mushrooms yield to the same plants the game draws, including their final positions. */
export function canopySpace(data: TerrainData, sea: number, ground?: Ground): PlantSpace {
  const space = new PlantSpace(data.size)
  if (ground && data.settings.look === LOOK_DESERT) {
    buildDesertFloraLayout(data, ground.sampler, ground.liquid, ground.wet, { space })
  } else {
    buildTropicFloraLayout(data, sea, 1, false, { canopyOnly: true, space })
  }
  return space
}

/** Later layouts read the actual stands, including the player's chosen density and seed. */
export function reserveMushrooms(space: PlantSpace, sites: readonly GrottoSite[], seed: number): void {
  for (const site of sites) {
    const { girth, tall } = GROTTO_SPECIES[site.species]
    for (const p of site.plants) space.stand(mushroomStack(site.style, p, seed, girth, tall))
  }
}
