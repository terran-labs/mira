/** A volume of sea, not just a deep point under the nose (#1089). */
import { wrapCoord, wrapDistance } from '../../../../shared/wrap'
import type { TerrainData } from '../../terrain/generate'
import { rng, subSeed } from '../../terrain/noise'
import type { SwimSea } from '../swim/plan'

export interface WhaleSite {
  x: number
  z: number
  /** Water over the highest part of the bed, including the reef and wreck raster. */
  depth: number
  /** Scale relative to the 28 m skeleton. */
  scale: number
  bearing: number
}

export const WHALE_ORBIT = 42
export const WHALE_DRIFT = 11
export const WHALE_REACH = 18
export const WHALE_DEPTH = 43
export const WHALE_RADIUS = WHALE_ORBIT + WHALE_DRIFT + WHALE_REACH

/** Accept a chart centre only if the same whole swimming volume fits there. */
export function whaleSiteAt(data: TerrainData, sea: SwimSea, length: number, x: number, z: number): WhaleSite | null {
  const scale = length / 28, radius = WHALE_RADIUS * scale, needed = WHALE_DEPTH * scale
  const { size, cell } = data
  if (!(scale > 0 && cell > 0 && size > radius * 2 && sea.oceanDepthAt(x, z) >= needed)) return null
  for (const base of data.spaceBases ?? []) {
    const reach = Math.max(base.footprintRadius, base.gradeRadius ?? 0, base.plinthRadius)
    if (wrapDistance(x, z, base.x, base.z, size) < reach + radius) return null
  }
  for (const ramp of data.architectures ?? []) {
    if (wrapDistance(x, z, ramp.x, ramp.z, size) < ramp.radius + radius) return null
  }
  // Discard shelves cheaply before walking the terrain grid.
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6
    if (!(sea.oceanDepthAt(x + radius * Math.cos(a), z + radius * Math.sin(a)) >= needed)) return null
  }
  // Include every corner of every triangle the animal could touch. Subdivide
  // coarse worlds to visit the 16 m obstacle cells as well as the terrain.
  const step = cell / Math.ceil(cell / 8), edge = radius + Math.SQRT2 * cell
  const first = (v: number) => Math.ceil((v - edge + size / 2) / step) * step - size / 2
  let depth = Infinity
  for (let a = first(x); a <= x + edge; a += step) {
    for (let b = first(z); b <= z + edge; b += step) {
      if ((a - x) ** 2 + (b - z) ** 2 > edge ** 2) continue
      const d = sea.oceanDepthAt(a, b)
      if (!(d >= needed)) return null
      depth = Math.min(depth, d)
    }
  }
  return { x, z, depth, scale, bearing: rng(subSeed(data.seed, 1089))() * Math.PI * 2 }
}

/** Start at the arrival. Use a seed phase so equally good channels do not all face north. */
export function findWhaleSite(data: TerrainData, sea: SwimSea, length: number): WhaleSite | null {
  const pad = data.layout.spawns[0]
  if (!pad || !Number.isFinite(sea.sea)) return null
  const offset = rng(subSeed(data.seed, 10890))()
  for (let r = 96; r <= Math.min(480, data.size / 2); r += 16) {
    const count = Math.ceil(2 * Math.PI * r / 24)
    for (let i = 0; i < count; i++) {
      const a = (i / count + offset) * Math.PI * 2
      const x = wrapCoord(pad.x + r * Math.cos(a), data.size)
      const z = wrapCoord(pad.z + r * Math.sin(a), data.size)
      const site = whaleSiteAt(data, sea, length, x, z)
      if (site) return site
    }
  }
  return null
}
