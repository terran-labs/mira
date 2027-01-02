import type { FireSite } from './fireFlora/layout'
import type { TerrainData } from './generate'
import { CANOPY_SCALE } from './canopyCover'
import { PAD_VEGETATION_CLEAR } from './roadConstants'

// Read only an existing tree plan. Packing the terrain must never plant a forest.
export const litterSites = new WeakMap<TerrainData, readonly FireSite[]>()

// Fire soil has 255 values. The litter flag fits between adjacent codes
// even at the farthest road distance (Float32 spacing of 1/8192).
export const LITTER_MARK = 1 / 2048
export const SOIL_STEP = CANOPY_SCALE / 254

// The second bit below a soil code marks gaps in the fern layer. The road
// fraction has room below every positive code, including a full deposit.
export const FERN_GAP = 2 * LITTER_MARK
type Lane = { x: number; z: number; dirX: number; dirZ: number; run: number; end: number; width: number; fullEnd?: number }
type PlantedLand = { fireCountry?: { corridors: Lane[] }; fireShelves?: { x: number; corridor?: Lane }[] }

/** Soil remains visible in dry clearings. Stamp their footprints once
 * rather than checking every launch and pad at every fragment. */
export function markFernGaps(data: TerrainData, rgba: Float32Array) {
  const land = data as PlantedLand
  if (!land.fireCountry) return
  const n = data.resolution - 1, { cell, size } = data
  function clear(x: number, z: number, r: number) {
    const u = (x + size * .5) / cell, v = (z + size * .5) / cell, reach = r / cell
    for (let j = Math.ceil(v - reach); j <= v + reach; j++) for (let i = Math.ceil(u - reach); i <= u + reach; i++) {
      if ((i - u) ** 2 + (j - v) ** 2 > reach * reach) continue
      const b = 4 * ((i + n) % n + (j + n) % n * n) + 2
      const road = Math.floor(rgba[b]), part = rgba[b] - road
      const level = Math.round(part / SOIL_STEP)
      if (!level) continue
      const flag = Math.round((part - level * SOIL_STEP) / LITTER_MARK)
      if (flag >= 0) rgba[b] -= FERN_GAP
    }
  }
  for (const pad of data.layout?.spawns ?? []) clear(pad.x, pad.z, PAD_VEGETATION_CLEAR)
  if (data.monument) clear(data.monument.x, data.monument.z, data.monument.radius)
  const lanes = land.fireCountry.corridors.slice()
  for (const s of land.fireShelves ?? []) if (s.corridor) lanes.push(s.corridor)
  for (const c of lanes) {
    const count = Math.ceil((c.run + c.end) / cell)
    for (let i = 0; i <= count; i++) {
      const d = -c.run + (c.run + c.end) * i / count
      const shoulder = d > (c.fullEnd ?? c.end) ? 0 : c.width * .5 + Math.max(0, -d) * .087489
      clear(c.x + d * c.dirX, c.z + d * c.dirZ, shoulder + 6 + 1.2)
    }
  }
}

/** Mark the corners below a crown in the existing road and soil channel.
 * Overlapping crowns stamp the same value. Never change a glass corner. */
export function markFireLitter(data: TerrainData, rgba: Float32Array) {
  const sites = litterSites.get(data)
  if (!sites) return
  const n = data.resolution - 1, { size, cell } = data
  for (const tree of sites) {
    if (tree.kind === 'rosette') continue
    const x = (tree.x + size / 2) / cell, z = (tree.z + size / 2) / cell
    const r = Math.max(.8, tree.scale * (tree.kind === 'araucaria' ? 4.2 : 2.7) / cell)
    for (let j = Math.ceil(z - r); j <= z + r; j++) for (let i = Math.ceil(x - r); i <= x + r; i++) {
      if ((i - x) ** 2 + (j - z) ** 2 > r * r) continue
      const b = 4 * ((i + n) % n + (j + n) % n * n) + 2
      const road = Math.floor(rgba[b]), amount = Math.round((rgba[b] - road) / SOIL_STEP)
      if (amount > 0) rgba[b] = road + amount * SOIL_STEP + LITTER_MARK
    }
  }
}
