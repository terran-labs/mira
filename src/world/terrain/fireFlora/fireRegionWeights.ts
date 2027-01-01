/**
 * Compatible reader for #1699's three-region Fire terrain weights (`ridge`, `canyon`, `plains`)
 * without requiring `fireRegions.ts` on trees that have not merged #1699 yet (#1700 Round 3).
 *
 * When `data.fireRegions` is absent (pre-#1699 Fire or legacy look 5 Obsidian), returns
 * `{ ridge: 1, canyon: 0, plains: 0 }` and density `1`, keeping legacy layouts bit-identical.
 * When present, evaluates the exact bilinear + `smoothstep(-68, 68, ...)` formula from
 * `src/world/terrain/fireRegions.ts`.
 */
import { wrapDelta } from '../../../../shared/wrap'
import type { TerrainData } from '../generate'
import { smoothstep } from '../noise'

export interface FireRegionWeights {
  ridge: number
  canyon: number
  plains: number
}

interface FireRegionsLike {
  side: number
  valley: Float32Array
  coast: Float32Array
}

function sampleGrid(a: Float32Array, k: number, n: number, u: number, v: number): number {
  const left = a[k] + v * (a[k + n] - a[k])
  return left + u * (a[k + 1] + v * (a[k + n + 1] - a[k + 1]) - left)
}

/** Match `fireRegionAt(data, x, z)` in `src/world/terrain/fireRegions.ts` identically when regions exist. */
export function fireRegionWeightsAt(
  data: TerrainData,
  x: number,
  z: number,
  out: FireRegionWeights = { ridge: 1, canyon: 0, plains: 0 },
): FireRegionWeights {
  const map = (data as TerrainData & { fireRegions?: FireRegionsLike }).fireRegions
  if (!map) {
    out.ridge = 1
    out.canyon = 0
    out.plains = 0
    return out
  }
  const n = map.side
  const span = (n - 1) / data.size
  const u = (wrapDelta(x, 0, data.size) + data.size / 2) * span
  const v = (wrapDelta(z, 0, data.size) + data.size / 2) * span
  const i = Math.max(0, Math.min(n - 2, Math.floor(u)))
  const j = Math.max(0, Math.min(n - 2, Math.floor(v)))
  const k = j * n + i
  out.canyon = smoothstep(-68, 68, sampleGrid(map.valley, k, n, u - i, v - j))
  out.plains = (1 - out.canyon) * smoothstep(-68, 68, sampleGrid(map.coast, k, n, u - i, v - j))
  out.ridge = 1 - out.canyon - out.plains
  return out
}

const regionScratch: FireRegionWeights = { ridge: 1, canyon: 0, plains: 0 }

/**
 * Grove density multiplier across Fire's three regions (#1700 Round 3):
 * - Ridge hollows & canyon levels: full `1.0x` grove density
 * - Glass plains: sparse `0.20x` (~1/5) grove density so wide obsidian glass plains stay open
 */
export function fireRegionGroveDensity(data: TerrainData, x: number, z: number): number {
  const w = fireRegionWeightsAt(data, x, z, regionScratch)
  return 1 - 0.8 * w.plains
}
