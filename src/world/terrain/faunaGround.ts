import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { waterRiverLines } from '../water/falls'
import { terrainSnowHeight } from './alpineIce'
import { zoneTop } from './elevationZones'
import { lavaSurfaceAt } from './lava'
import { paletteFor } from './palettes'
import type { TerrainData } from './generate'
import { HeightSampler } from './sampler'
import { alpineRevision, isLandlocked } from './settings'
import { classifySurface, sampleGrid } from './surface'

function survey(data: TerrainData, waterline: number) {
  const { settings, size } = data
  const sea = isLandlocked(settings) ? -Infinity : waterline
  let lines: ReturnType<typeof waterRiverLines>
  return {
    data, settings, size, sea, seated: settings.riverSeating && !settings.waterwaysV2, rev: alpineRevision(settings),
    get rivers() { return lines ??= waterRiverLines(data, new HeightSampler(data), sea) },
  }
}

/** The ground for a shared plan. Use the generated shore and elevation bands.
 * Waves, client snow settings and a cavity bake finishing must never move a seat.
 * A frozen lake still has a surface to clear. Landlocked worlds have no sea. */
export function faunaGround(sampler: HeightSampler, waterline: number) {
  const normal = { x: 0, y: 1, z: 0 }
  // Animals outlive a stroke of a brush (#542), so this answers for the ground the sampler has now.
  let of: ReturnType<typeof survey> | undefined
  const now = () => of?.data === sampler.data ? of : (of = survey(sampler.data, waterline))

  function stillWater(x: number, z: number) {
    const { data, size, sea, seated, rivers } = now()
    const wx = wrapCoord(x, size), wz = wrapCoord(z, size)
    return lavaSurfaceAt(data.lava, wx, wz, sea, rivers, seated ? sampler.heightAt(wx, wz) : undefined)
  }

  function grassy(x: number, z: number) {
    const { data, settings, size, sea, rev } = now()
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
