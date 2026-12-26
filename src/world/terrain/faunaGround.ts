import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { waterRiverLines } from '../water/falls'
import { terrainSnowHeight } from './alpineIce'
import { zoneTop } from './elevationZones'
import { lavaSurfaceAt } from './lava'
import { paletteFor } from './palettes'
import type { HeightSampler } from './sampler'
import { alpineRevision, isLandlocked } from './settings'
import { classifySurface, sampleGrid } from './surface'

/** The ground for a shared plan. Use the generated shore and elevation bands.
 * Waves, client snow settings and a cavity bake finishing must never move a seat.
 * A frozen lake still has a surface to clear. Landlocked worlds have no sea. */
export function faunaGround(sampler: HeightSampler, waterline: number) {
  const { data } = sampler
  const { settings, size } = data
  const sea = isLandlocked(settings) ? -Infinity : waterline
  const seated = settings.riverSeating && !settings.waterwaysV2
  const rev = alpineRevision(settings)
  const normal = { x: 0, y: 1, z: 0 }
  let rivers: ReturnType<typeof waterRiverLines>

  function stillWater(x: number, z: number) {
    const wx = wrapCoord(x, size), wz = wrapCoord(z, size)
    rivers ??= waterRiverLines(data, sampler, sea)
    return lavaSurfaceAt(data.lava, wx, wz, sea, rivers, seated ? sampler.heightAt(wx, wz) : undefined)
  }

  function grassy(x: number, z: number) {
    const height = sampler.heightAndNormalAt(x, z, normal)
    let padDist = Infinity
    for (const pad of data.layout.spawns) {
      padDist = Math.min(padDist, Math.hypot(wrapDelta(x, pad.x, size), wrapDelta(z, pad.z, size)))
    }
    return classifySurface({
      look: settings.look, height, slope: 1 - normal.y, sea, lavaSea: false,
      waterDepth: Math.max(0, stillWater(x, z) - height),
      alpineRev: rev, zoneTop: rev >= 1 ? zoneTop(data) : 0, snowHeight: terrainSnowHeight(data),
      volcanic: sampleGrid(data, data.volcanic, x, z),
      roadDist: sampleGrid(data, data.roadDist, x, z), madeRoad: paletteFor(settings.look).track === 0, padDist,
    }) === 'grass'
  }

  return { grassy, stillWater }
}
