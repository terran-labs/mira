import { wrapDelta } from '../../../shared/wrap'
import { RIVER_WIDEN } from './riverConstants'
import type { TerrainData } from './generate'
import { distanceToPolylineCapped } from './raster'

/** Allow for the water mesh reaching out to meet a wider carved bank. */
export const BANK_CLEARANCE = RIVER_WIDEN + 0.5
export const POOL_CLEARANCE = 0.75

/** Test the footprint after seating. A centre above the surface can still span the entire stream. */
export function clearsWater(data: TerrainData, x: number, z: number, radius: number): boolean {
  const { lava, size } = data
  const touches = (p: { x: number; z: number; radius: number }) =>
    Math.hypot(wrapDelta(x, p.x, size), wrapDelta(z, p.z, size)) < p.radius + radius + POOL_CLEARANCE
  if (lava.lake && touches(lava.lake)) return false
  for (const pool of lava.pools) if (touches(pool)) return false
  for (const river of lava.rivers) {
    if (river.source && touches(river.source)) return false
    const reach = river.width * 0.5 + radius + BANK_CLEARANCE
    // The channel is stored as an unwrapped line. Check the opposite tile too near a seam.
    const { minX, maxX, minZ, maxZ } = river.bounds
    const x0 = x + Math.ceil((minX - reach - x) / size) * size
    const z0 = z + Math.ceil((minZ - reach - z) / size) * size
    for (let px = x0; px <= maxX + reach; px += size) {
      for (let pz = z0; pz <= maxZ + reach; pz += size) {
        if (distanceToPolylineCapped(river.points, false, px, pz, reach) < reach) return false
      }
    }
  }
  return true
}
