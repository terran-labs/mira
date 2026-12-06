import type { TerrainData } from './generate'
import { MORPH_START } from './clipmapGrid'
import { PAD_SURFACE_RADIUS } from './roadConstants'

// The bicubic correction can add another centimetre at the same vertex.
export const MICRO_HEIGHT = 0.045
export const MICRO_FADE_START = MORPH_START - 8
export const MICRO_FLAG = 2 ** 21

// Broad windward slopes on sand, crossed waves on scree and regolith,
// and a stronger folded second harmonic on the broken rock biomes.
export function reliefHarmonics(look: number): [number, number] {
  if (look === 1 || look === 3) return [0.16, 0.04]
  if (look === 2 || look === 4) return [0.06, 0.32]
  if (look === 7) return [0.12, 0.45]
  return [0.36, 0.14]
}

/** Crest direction and cross-wind bending frequency in radians per metre.
 * Whole cycles per tile keep the relief continuous through world wraps. */
export function reliefProfile(look: number, size: number) {
  const profile = look === 1 || look === 3 ? [1.8, 0.48, -0.24, 0.37] // sand
    : look === 2 || look === 4 ? [0.63, 0.91, 0.62, -0.39] // snow and scree
    : look === 7 ? [0.78, -0.54, 0.63, 0.69] // regolith
    : [1.22, -0.82, 0.32, 0.93] // folded rock strata
  const cycle = 2 * Math.PI / size
  return profile.map(k => Math.round(k / cycle) * cycle)
}

export function reliefExclusions(data: TerrainData) {
  const n = data.resolution - 1, cell = data.cell
  const excluded = new Uint8Array(n * n)
  function disk(x: number, z: number, radius: number) {
    const cx = x / cell + n / 2, cz = z / cell + n / 2
    // Cover every corner whose interpolation footprint overlaps the feature.
    const r = radius / cell + 2
    for (let j = Math.ceil(cz-r); j <= cz+r; j++) for (let i = Math.ceil(cx-r); i <= cx+r; i++) {
      if ((i-cx)**2 + (j-cz)**2 <= r*r) excluded[((j%n+n)%n)*n+(i%n+n)%n] = 1
    }
  }
  for (const p of data.layout?.spawns ?? []) disk(p.x, p.z, PAD_SURFACE_RADIUS + 12)
  for (const c of data.caves ?? []) disk(c.x, c.z, c.clearRadius)
  const lake = data.lava?.lake
  if (lake) disk(lake.x, lake.z, lake.radius)
  for (const p of data.lava?.pools ?? []) disk(p.x, p.z, p.radius)
  for (const river of data.lava?.rivers ?? []) {
    for (let i = 1; i < river.points.length; i++) {
      const a = river.points[i-1], b = river.points[i]
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x-a.x, b.z-a.z) / cell))
      for (let j = 0; j <= steps; j++) disk(a.x+(b.x-a.x)*j/steps, a.z+(b.z-a.z)*j/steps, river.width/2 + cell)
    }
  }
  return excluded
}
