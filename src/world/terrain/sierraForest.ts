import type { TerrainData } from './generate'
import { isSierra } from './sierraBasin'
import { hash2, perlin, pperlin, smoothstep } from './noise'

export const SIERRA_PAD = { x: 0, z: 24, radius: 26 }
export const SIERRA_TREE_LINE = 510
/** Root to tip in metres at unit scale, shared with the lake's reflection trace. */
export const SIERRA_CROWN_HEIGHT = { fir: 19.4, hemlock: 16.8, krum: 9.3 } as const
/** The rendered lake crests 0.075 m above its zero datum. */
export const SIERRA_PLANT_HEIGHT = 0.42
export const SIERRA_ROOT_DRY_HEIGHT = 0.21

export function sierraForestActive(data: Pick<TerrainData, 'settings'>): boolean {
  return isSierra(data)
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

export function sierraStandField(size: number, seed: number, glacial = false) {
  const pockets = POCKETS.map(([x, z, rx, rz], i) => {
    const hash = hash2(i, 31, seed)
    const drift = i < 9 ? 1.4 : 5.5
    return { x: x + ((hash & 255) / 255 - 0.5) * drift, z: z + (((hash >>> 8) & 255) / 255 - 0.5) * drift, rx, rz }
  })
  const period = Math.max(1, Math.round(size / 138))
  const frequency = period / size
  const edgePeriod = period * 4
  const edgeFrequency = edgePeriod / size
  return (x: number, y: number, z: number): number => {
    // Keep the lake's open sightlines. Outside the surveyed groves, let a
    // broad shelter field collect trees on broken, seed-specific shoulders.
    // Both frequencies repeat across the edges of the world.
    let wood = 0
    if (glacial && (y > 235 || Math.abs(x) > 150 || z > 80 || z < -380)) {
      const shelter = pperlin(x * frequency, z * frequency, seed + 48, period, period)
      const ragged = pperlin(x * edgeFrequency, z * edgeFrequency, seed + 52, edgePeriod, edgePeriod)
      const pocket = smoothstep(0.23, 0.43, shelter + 0.23 * ragged)
      const outer = smoothstep(0, 94, Math.max(Math.abs(x) - 150, z - 80, -z - 380))
      const line = 362 + 110 * shelter + 42 * ragged
      const altitude = smoothstep(165, 295, y)
      // Fewer, smaller stands on ledges above the main belt. Steep faces
      // and wet ground are rejected separately by the forest pass.
      wood = pocket * Math.max(outer, altitude) * (0.66 - 0.40 * altitude) * (1 - smoothstep(line - 65, line, y))
    }
    if (y > 265) {
      if (glacial) return wood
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
    if (!footprint) return wood
    const ragged = perlin(x / 28, z / 24, seed + 16) * 0.32
    const shore = 0.94 * smoothstep(0.18, 0.58, footprint + ragged) * (1 - 0.82 * smoothstep(170, 265, y))
    return Math.max(wood, shore)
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
