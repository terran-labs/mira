import { studyBase, studyTerrain, type Study } from './planetTerrain'
import {
  spaceBaseBiome, spaceBaseSite, type SpaceBaseSiteRequest, type SpaceBaseSiteResponse,
} from './spaceBasesTerrain'

let previousStudy = ''
let base: ReturnType<typeof studyBase>
let previousBiome = ''
let biome: ReturnType<typeof spaceBaseBiome>

self.onmessage = ({ data }: MessageEvent<Study | SpaceBaseSiteRequest>) => {
  if ('design' in data && 'biome' in data) {
    const { id, biome: recipe, seed, design } = data
    try {
      const key = `${recipe}:${seed}`
      if (previousBiome !== key) {
        biome = spaceBaseBiome(recipe, seed)
        previousBiome = key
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
    return
  }
  try {
    const key = JSON.stringify([data.seed, data.settings])
    if (previousStudy !== key) {
      base = studyBase(data)
      previousStudy = key
    }
    const result = studyTerrain(base, data)
    self.postMessage(result, {
      transfer: [
        result.data.heights.buffer,
        result.data.roadDist.buffer,
        result.data.volcanic.buffer,
        result.molten.buffer,
        result.liquid.buffer,
      ],
    })
  } catch (error) {
    self.postMessage({ error: String(error) })
  }
}
