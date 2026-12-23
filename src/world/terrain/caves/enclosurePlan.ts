/** Shared enclosure queries for wheels, camera, atmosphere and scenery.
 * Legacy spring basins are open to the sky. Carved outlets are caverns.
 */
import type { TerrainData } from '../generate'
import { nearCavern } from './cavernLayout'

export function insideEnclosureAt(data: TerrainData, x: number, y: number, z: number): boolean {
  return Number.isFinite(x + y + z) && !!data.caverns?.length && nearCavern(data, x, z, 0, y)
}

export function nearEnclosurePlan(data: TerrainData, x: number, z: number, margin: number, groundY?: number): boolean {
  if (!Number.isFinite(x + z + margin) || (groundY !== undefined && !Number.isFinite(groundY))) return false
  return !!data.caverns?.length && nearCavern(data, x, z, margin)
}
