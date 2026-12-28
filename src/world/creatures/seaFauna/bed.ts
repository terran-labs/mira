/**
 * The real seabed, for animals that live on it (issue #863).
 *
 * The swim core's sea counts anything standing on the bed (a wreck, a reef, a vent chimney)
 * as bed, in a coarse raster, generously: right for keeping swimmers out of obstacles, wrong
 * for an animal that sits on the sand, which would be set on the raster's phantom top metres
 * above the ground (the first capture showed an octopus and its den hanging in open water).
 *
 * `bed` is the same sea with its depth measured to the ground itself. `open` is true where
 * nothing stands on that ground, and `slope` is how steep it is, so a den or a sand circle can
 * ask for clear, level sand.
 */
import type { TerrainData } from '../../terrain/generate'
import { HeightSampler } from '../../terrain/sampler'
import type { SwimSea } from '../swim/plan'

export interface SeaBed {
  bed: SwimSea
  /** True where the sea's bed is the ground itself: nothing stands there. */
  open(x: number, z: number): boolean
  /** Rise over run of the ground at (x, z), measured across three metres. */
  slope(x: number, z: number): number
}

export function seaBedOf(data: TerrainData, sea: SwimSea): SeaBed {
  const sampler = new HeightSampler(data)
  const ground = (x: number, z: number): number => {
    // Dry land, inland water and anything not liquid sea stay closed, as the sea itself says.
    if (!(sea.oceanDepthAt(x, z) > 0)) return 0
    const d = sea.sea - sampler.heightAt(x, z)
    return d > 0 && Number.isFinite(d) ? d : 0
  }
  return {
    bed: { ...sea, oceanDepthAt: ground },
    open: (x, z) => { const d = ground(x, z); return d > 0 && sea.oceanDepthAt(x, z) > d - 0.2 },
    slope: (x, z) => {
      const gx = (sampler.heightAt(x + 1.5, z) - sampler.heightAt(x - 1.5, z)) / 3
      const gz = (sampler.heightAt(x, z + 1.5) - sampler.heightAt(x, z - 1.5)) / 3
      return Math.sqrt(gx * gx + gz * gz)
    },
  }
}

/** A place test for `planDwellers`: clear ground everywhere, and level ground at the den itself. */
export const clearSand = (b: SeaBed, steepest: number) => (x: number, z: number, den: boolean): boolean =>
  b.open(x, z) && (!den || b.slope(x, z) <= steepest)
