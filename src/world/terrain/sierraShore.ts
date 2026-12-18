import { pperlin, smoothstep } from './noise'

const clearings = [[9, 3, 4.8], [-3, 6, 2], [5, -8, 2], [-13, 0, 2]] as const

/** Leave a quiet path through the mouth and preserve wildlife footing. */
export function sierraShoreOpen(x: number, z: number): boolean {
  if (z > -42 && z < 12 && Math.abs(x) < 4.4) return true
  return clearings.some(([cx, cz, radius]) => (x - cx) ** 2 + (z - cz) ** 2 < (radius + .8) ** 2)
}

export interface ShoreCover {
  bank: number
  gravel: number
  turf: number
  open: boolean
}

export interface SierraFloorCover {
  grass: number
  scrub: number
  sprigs: number
}

/** Shape the existing cover grids around turf runs, shingle openings and real canopy edges. */
export function sierraFloorCover(shore: ShoreCover, shelter: number, root: number, out: SierraFloorCover): void {
  const turf = smoothstep(0.29, 0.78, shore.turf)
  const canopy = smoothstep(0.12, 0.65, shelter)
  const plantedBank = shore.bank * (1 - shore.gravel)
  if (shore.open) {
    out.grass = 0.09 + 0.14 * turf
    out.scrub = 0
    out.sprigs = 0
    return
  }
  const pocket = Math.max(plantedBank, canopy)
  const shingle = 1 - 0.78 * shore.gravel
  out.grass = (0.035 + 0.23 * turf + (0.12 + 0.24 * turf) * pocket) * shingle
  // Start the scrub outside the roots and let the bank and canopy share the
  // turf's broken edge. In open gravel there are only occasional strays.
  out.scrub = (0.025 + 0.7 * turf * Math.max(plantedBank, canopy * (1 - 0.60 * root))) * shingle
  out.sprigs = (0.015 + 0.19 * plantedBank * turf + 0.05 * canopy * (1 - turf)) * shingle
}

export function makeSierraShoreField(size: number, seed: number) {
  const patchPeriod = Math.max(1, Math.round(size / 14))
  const regionPeriod = Math.max(1, Math.round(size / 43))
  const detail = patchPeriod / size
  const broad = regionPeriod / size
  return (x: number, z: number, y: number, out: ShoreCover): void => {
    // Broad runs alternate between shingle and rooted grass. A finer field
    // breaks their edges across both the stone and grass placement grids.
    const patch = pperlin(x * detail, z * detail, seed + 137, patchPeriod, patchPeriod)
    const region = pperlin(x * broad, z * broad, seed + 211, regionPeriod, regionPeriod)
    const basin = Math.abs(x) < 169 && z > -395 && z < 13
    const bank = basin ? smoothstep(.42, 1.03, y) * (1 - smoothstep(2.3, 6.4, y)) : 0
    const beds = smoothstep(-.24, .42, region * .68 + patch * .71)
    out.open = sierraShoreOpen(x, z)
    out.bank = bank
    out.gravel = out.open ? 0 : bank * beds
    out.turf = smoothstep(-.36, .39, region * .84 - patch * .57)
  }
}
