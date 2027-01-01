/** A volume of sea, not just a deep point under the nose (#1089). */
import { wrapCoord, wrapDistance } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import type { TerrainData } from '../../terrain/generate'
import { HeightSampler } from '../../terrain/sampler'
import { materializationPointOf } from '../../terrain/spawn'
import { rng, subSeed } from '../../terrain/noise'
import type { WhaleSharkWorld } from '../../water/whaleSharks/plan'

type SwimSea = Pick<WhaleSharkWorld, 'sea' | 'oceanDepthAt'>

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
  return drain(whaleSiteSteps(data, sea, length, x, z))
}

function* whaleSiteSteps(data: TerrainData, sea: SwimSea, length: number, x: number, z: number): Generator<SliceStep, WhaleSite | null> {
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
  let rows = 0
  for (let a = first(x); a <= x + edge; a += step) {
    if (++rows % 8 === 0) yield
    for (let b = first(z); b <= z + edge; b += step) {
      if ((a - x) ** 2 + (b - z) ** 2 > edge ** 2) continue
      const d = sea.oceanDepthAt(a, b)
      if (!(d >= needed)) return null
      depth = Math.min(depth, d)
    }
  }
  return { x, z, depth, scale, bearing: rng(subSeed(data.seed, 1089))() * Math.PI * 2 }
}

/** Search the preferred band first. Within each ring start straight
 * ahead, alternating left and right. The seed breaks mirror ties. */
export function findWhaleSite(data: TerrainData, sea: SwimSea, length: number): WhaleSite | null {
  return drain(findWhaleSiteSteps(data, sea, length))
}

export function* findWhaleSiteSteps(data: TerrainData, sea: SwimSea, length: number): Generator<SliceStep, WhaleSite | null> {
  if (!data.layout.spawns.length || !Number.isFinite(sea.sea) || !(length > 0)) return null
  const start = materializationPointOf(new HeightSampler(data))
  // Worked out where it is read: once, so that a sea that moves during the search turns nothing halfway.
  const { heading } = start
  const side = rng(subSeed(data.seed, 10890))() < .5 ? -1 : 1
  const half = data.size / 2
  function* ring(r: number) {
    const n = Math.max(1, Math.ceil(2 * Math.PI * r / 16))
    for (let i = 0; i < n; i++) {
      if (i % 32 === 0) yield
      const step = (i % 2 === 1 ? 1 : -1) * Math.ceil(i / 2) * side
      const angle = heading + step * 2 * Math.PI / n
      const dx = -r * Math.sin(angle), dz = -r * Math.cos(angle)
      if (Math.abs(dx) > half || Math.abs(dz) > half) continue
      const x = wrapCoord(start.x + dx, data.size), z = wrapCoord(start.z + dz, data.size)
      const site = yield* whaleSiteSteps(data, sea, length, x, z)
      if (site) return site
    }
    return null
  }
  for (let r = 250; r <= 450; r += 10) {
    const site = yield* ring(r)
    if (site) return site
  }
  // A small cove can be closer, or the only suitable channel further out.
  for (let r = 0; r <= half * Math.SQRT2; r += 10) {
    if (r >= 250 && r <= 450) continue
    const site = yield* ring(r)
    if (site) return site
  }
  return null
}
