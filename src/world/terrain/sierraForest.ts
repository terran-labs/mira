import type { TerrainData } from './generate'
import { alpineLandscapeEnabled } from './alpineValley'
import { hash2, perlin, pperlin, smoothstep } from './noise'

export const SIERRA_PAD = { x: 0, z: 24, radius: 26 }
export const SIERRA_TREE_LINE = 510
/** The rendered lake crests 0.075 m above its zero datum. */
export const SIERRA_PLANT_HEIGHT = 0.42
export const SIERRA_ROOT_DRY_HEIGHT = 0.21

export function sierraForestActive(data: Pick<TerrainData, 'settings'>): boolean {
  return data.settings.alpineRelief === 3 && alpineLandscapeEnabled(data)
}

// Separate patches on the inlet points, then dry pockets across the lake and behind launch.
// Terrain and the existing scenery clearances decide which parts of each patch can grow.
const POCKETS = [
  [-21, -22, 15, 13], [23, -20, 16, 14], [-52, -58, 24, 32], [65, -65, 25, 34],
  [-107, -130, 28, 44], [128, -151, 37, 51], [-151, -249, 42, 50], [144, -267, 40, 49],
  [-41, -305, 12, 13], [-60, -379, 51, 29], [65, -420, 50, 34], [201, -427, 45, 49],
  [-49, 54, 22, 26], [53, 56, 28, 25], [-113, 141, 48, 37], [158, 149, 44, 35],
  [-245, -364, 45, 54], [218, 83, 51, 40], [-196, 250, 51, 50], [141, 295, 51, 48],
] as const

export function sierraStandField(size: number, seed: number) {
  const pockets = POCKETS.map(([x, z, rx, rz], i) => {
    const hash = hash2(i, 31, seed)
    const drift = i < 9 ? 1.4 : 5.5
    return { x: x + ((hash & 255) / 255 - 0.5) * drift, z: z + (((hash >>> 8) & 255) / 255 - 0.5) * drift, rx, rz }
  })
  const period = Math.max(1, Math.round(size / 138))
  const frequency = period / size
  return (x: number, y: number, z: number): number => {
    if (y > 265) {
      const shelter = 0.5 + 0.5 * pperlin(x * frequency, z * frequency, seed + 48, period, period)
      const line = 345 + 165 * shelter
      return 0.061 * smoothstep(0.40, 0.77, shelter) * smoothstep(265, 323, y) * (1 - smoothstep(line - 74, line, y))
    }
    let footprint = 0
    for (const pocket of pockets) {
      const dx = (x - pocket.x) / pocket.rx, dz = (z - pocket.z) / pocket.rz
      const r2 = dx * dx + dz * dz
      if (r2 < 1.34) footprint = Math.max(footprint, 1.34 - r2)
    }
    if (!footprint) return 0
    const ragged = perlin(x / 28, z / 24, seed + 16) * 0.32
    return 0.94 * smoothstep(0.18, 0.58, footprint + ragged) * (1 - 0.82 * smoothstep(170, 265, y))
  }
}

export function sierraLaunchClear(x: number, z: number, crown: number): boolean {
  if (Math.hypot(x - SIERRA_PAD.x, z - SIERRA_PAD.z) < SIERRA_PAD.radius + 2 + crown) return false
  return z < -42 - crown || z > 12 || Math.abs(x) > 3.8 + crown * 0.65
}

/** The low bank is sampled on the real visible land, above the layer's existing wet mask. */
export function sierraBankCover(x: number, y: number, z: number): number {
  if (y > 20 || Math.abs(x) > 167 || z > 13 || z < -397) return 0
  return smoothstep(0.37, 2.6, y) * (1 - smoothstep(9, 20, y))
}
