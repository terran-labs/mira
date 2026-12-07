/** Clipmap cutovers measured in finest-grid cells, and physical outer-cell limits in metres. */
export const TERRAIN_LOD_RADII = [32, 48, 64, 80, 96] as const
export const TERRAIN_LOD_CAPS = [0, 16, 32, 64] as const

export function terrainDetailDistance(radius: number, spacing: number): number {
  return radius * spacing
}
