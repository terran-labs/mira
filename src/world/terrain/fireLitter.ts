import type { FireSite } from './fireFlora/layout'
import type { TerrainData } from './generate'
import { CANOPY_SCALE } from './canopyCover'

// Read only an existing tree plan. Packing the terrain must never plant a forest.
export const litterSites = new WeakMap<TerrainData, readonly FireSite[]>()

// Fire soil has 255 values. The litter flag fits between adjacent codes
// even at the farthest road distance (Float32 spacing of 1/8192).
export const LITTER_MARK = 1 / 2048
export const SOIL_STEP = CANOPY_SCALE / 254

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
