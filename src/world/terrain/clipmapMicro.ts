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
  // Ares IV: wind-laid dust over broken rock, between the dunes' profile and the rock's.
  if (look === 9) return [0.24, 0.2]
  return [0.36, 0.14]
}

/** Crest direction and cross-wind bending frequency in radians per metre.
 * Whole cycles per tile keep the relief continuous through world wraps. */
const TWO_PI = 2 * Math.PI
const INV_TWO_PI = 1 / TWO_PI

export function reliefProfile(look: number, size: number) {
  const cycle = TWO_PI / size
  const invCycle = size * INV_TWO_PI
  if (look === 1 || look === 3) {
    return [Math.round(1.8 * invCycle) * cycle, Math.round(0.48 * invCycle) * cycle, Math.round(-0.24 * invCycle) * cycle, Math.round(0.37 * invCycle) * cycle]
  }
  if (look === 2 || look === 4) {
    return [Math.round(0.63 * invCycle) * cycle, Math.round(0.91 * invCycle) * cycle, Math.round(0.62 * invCycle) * cycle, Math.round(-0.39 * invCycle) * cycle]
  }
  if (look === 7) {
    return [Math.round(0.78 * invCycle) * cycle, Math.round(-0.54 * invCycle) * cycle, Math.round(0.63 * invCycle) * cycle, Math.round(0.69 * invCycle) * cycle]
  }
  if (look === 9) {
    // Mars (#486): transverse aeolian megaripples aligned with MARS_WIND (0.84, 0.54) and cross-wind bifurcation.
    return [Math.round(1.62 * invCycle) * cycle, Math.round(1.04 * invCycle) * cycle, Math.round(-0.34 * invCycle) * cycle, Math.round(0.52 * invCycle) * cycle]
  }
  return [Math.round(1.22 * invCycle) * cycle, Math.round(-0.82 * invCycle) * cycle, Math.round(0.32 * invCycle) * cycle, Math.round(0.93 * invCycle) * cycle]
}

export function reliefExclusions(data: TerrainData) {
  const n = data.resolution - 1, cell = data.cell, invCell = 1 / cell, halfN = n * 0.5
  const isPow2 = (n & (n - 1)) === 0, mask = n - 1
  const excluded = new Uint8Array(n * n)
  function disk(x: number, z: number, radius: number) {
    const cx = x * invCell + halfN, cz = z * invCell + halfN
    // Cover every corner whose interpolation footprint overlaps the feature.
    const r = radius * invCell + 2, r2 = r * r
    const j0 = Math.ceil(cz - r), j1 = Math.floor(cz + r)
    if (isPow2) {
      for (let j = j0; j <= j1; j++) {
        const dz = j - cz, rem = r2 - dz * dz
        if (rem < 0) continue
        const span = Math.sqrt(rem)
        const x0 = Math.ceil(cx - span), x1 = Math.floor(cx + span)
        const row = (j & mask) * n
        for (let i = x0; i <= x1; i++) excluded[row + (i & mask)] = 1
      }
    } else {
      for (let j = j0; j <= j1; j++) {
        const dz = j - cz, rem = r2 - dz * dz
        if (rem < 0) continue
        const span = Math.sqrt(rem)
        const x0 = Math.ceil(cx - span), x1 = Math.floor(cx + span)
        let bj = j % n; if (bj < 0) bj += n
        const row = bj * n
        let bi = x0 % n; if (bi < 0) bi += n
        for (let i = x0; i <= x1; i++) {
          excluded[row + bi] = 1
          if (++bi === n) bi = 0
        }
      }
    }
  }
  for (const p of data.layout?.spawns ?? []) disk(p.x, p.z, PAD_SURFACE_RADIUS + 12)
  for (const c of data.caves ?? []) disk(c.x, c.z, c.clearRadius)
  const lake = data.lava?.lake
  if (lake) disk(lake.x, lake.z, lake.radius)
  for (const p of data.lava?.pools ?? []) disk(p.x, p.z, p.radius)
  for (const river of data.lava?.rivers ?? []) {
    const rRad = river.width * 0.5 + cell
    for (let i = 1; i < river.points.length; i++) {
      const a = river.points[i - 1], b = river.points[i]
      const rdx = b.x - a.x, rdz = b.z - a.z
      const steps = Math.max(1, Math.ceil(Math.sqrt(rdx * rdx + rdz * rdz) * invCell))
      const invSteps = 1 / steps
      for (let j = 0; j <= steps; j++) disk(a.x + rdx * (j * invSteps), a.z + rdz * (j * invSteps), rRad)
    }
  }
  return excluded
}
