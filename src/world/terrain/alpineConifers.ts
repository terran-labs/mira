import { alpineValleyActive } from './alpineValley'
import type { TerrainData } from './generate'
import { smoothstep } from './noise'

export type AlpineConiferForm = 'sheltered' | 'wind-shaped' | 'treeline'

export function alpineTreeStudyDensity(data: TerrainData): number {
  return alpineValleyActive(data) ? (data.settings.alpineTreeStudy ?? 0) : 0
}

// Separate groves leave the valley axis and the first view of the switchbacks open.
const GROVES = [
  { x: 202, z: 118, radius: 45 },
  { x: 133, z: 32, radius: 54 },
  { x: 86, z: -102, radius: 68 },
  { x: 331, z: -194, radius: 82 },
  { x: 424, z: -350, radius: 78 },
]

export function alpineConiferChance(x: number, y: number, z: number, treeline: number, density: number): number {
  let grove = 0
  for (const { x: cx, z: cz, radius } of GROVES) {
    grove = Math.max(grove, smoothstep(radius, radius * 0.4, Math.hypot(x - cx, z - cz)))
  }
  const spacing = density === 2 ? 1 : 0.37
  return grove * spacing * (1 - 0.62 * smoothstep(treeline * 0.72, treeline, y))
}

export function alpineConiferForm(x: number, y: number, z: number, treeline: number): AlpineConiferForm {
  if (y > treeline * 0.75) return 'treeline'
  return y > treeline * 0.45 || Math.hypot(x - 202, z - 118) > 58 ? 'wind-shaped' : 'sheltered'
}
