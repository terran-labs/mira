import {
  spaceBaseBiome, spaceBaseSite, type SpaceBaseSiteRequest, type SpaceBaseSiteResponse,
} from './spaceBasesTerrain'

let previous = ''
let biome: ReturnType<typeof spaceBaseBiome>

self.onmessage = ({ data: { id, biome: recipe, seed, design } }: MessageEvent<SpaceBaseSiteRequest>) => {
  try {
    const key = `${recipe}:${seed}`
    if (previous !== key) {
      biome = spaceBaseBiome(recipe, seed)
      previous = key
    }
    const found = spaceBaseSite(biome.data, design, biome.sea)
    if (!found) {
      self.postMessage({ id, site: null } satisfies SpaceBaseSiteResponse)
      return
    }
    const { sampler, ...site } = found
    self.postMessage({ id, site } satisfies SpaceBaseSiteResponse, {
      transfer: [site.data.heights.buffer],
    })
  } catch (error) {
    self.postMessage({ id, error: String(error) } satisfies SpaceBaseSiteResponse)
  }
}
