/**
 * Lakes and tarns across a landlocked world (#762, the owner: an Alpine world "probably doesn't
 * even need an ocean. It should probably just have lakes distributed throughout").
 *
 * A core pass, for any world with terrain.landlocked. It looks over the generated ground for
 * basins, keeps a few spread across the planet (one, the primary, in view of the arrival pad)
 * and shapes each: its surface just below the lowest point of its rim, so the water stands in the
 * basin and its shore follows the ground's own contour, never a circle; and a bowl carved under
 * that surface, its outline warped, 6 to 22 m deep by its size, rising back to the surface at its
 * edge so the banks are gentle and the water stays in. The carve only ever lowers ground.
 *
 * Each lake becomes one of the world's pools (lava.ts: the liquid lookup, the water level map and
 * the still-water surface already know pools), and so one of its water bodies (water/waterBody.ts).
 * Lakes keep clear of roads (the roads pass has run), the arrival pad, the world's other water
 * and each other, so no road, pad or other lake is drowned.
 */
import type { TerrainData, TerrainPass } from './generate'
import { HeightSampler } from './sampler'
import { hash2, subSeed } from './noise'
import { wrapDelta } from '../../../shared/wrap'
import { isLandlocked } from './settings'

/** Lakes to keep, primary included (the world's own lake and pools are extra). */
export const INLAND_LAKES_MIN = 3
export const INLAND_LAKES_MAX = 4
/** Radii a lake is tried at, metres, largest first. */
const LAKE_RADII = [130, 105, 85, 65, 48]
/** Candidate centres every this many metres. */
const SCAN_STEP = 24
/** The primary lake's distance from the arrival pad, metres. */
const PRIMARY_NEAR = 160, PRIMARY_FAR = 460
/** Clearances, metres: from a road's centre line past its half width, from the pad, between lakes. */
const ROAD_CLEAR = 14, PAD_CLEAR = 70, LAKE_GAP = 140
/** Rim samples. */
const RIM_SAMPLES = 32
/** The bowl's outline as a share of the lake's radius, before its warp. */
const BOWL_SHARE = 0.8
/** Of the bowl's radius, where its bed meets the surface; beyond, its bank rises to the rim. */
const SHORE_AT = 0.86

export interface InlandLake {
  x: number
  z: number
  radius: number
  surface: number
  depth: number
  primary: boolean
}

/** Depth of a lake's bed below its surface, metres, by its radius: 6 for a tarn, 22 for the largest. */
export function lakeDepth(radius: number): number {
  return Math.min(22, Math.max(6, 6 + (radius - LAKE_RADII[LAKE_RADII.length - 1]) * (16 / (LAKE_RADII[0] - LAKE_RADII[LAKE_RADII.length - 1]))))
}

interface Candidate { x: number; z: number; radius: number; surface: number; score: number; padDistance: number }

/** Choose the lakes for `data` (pure: reads the ground, roads, pad and water; writes nothing). */
export function planInlandLakes(data: TerrainData): InlandLake[] {
  const s = new HeightSampler(data)
  const size = data.size, half = size / 2
  const pad = data.layout.spawns[0]
  const dist = (ax: number, az: number, bx: number, bz: number) => Math.hypot(wrapDelta(ax, bx, size), wrapDelta(az, bz, size))
  // Road points in 64 m buckets: a candidate looks only at the buckets its clearance reaches.
  const BUCKET = 64, buckets = Math.max(1, Math.round(size / BUCKET))
  const roadBuckets: { x: number; z: number; r: number }[][] = Array.from({ length: buckets * buckets }, () => [])
  const bucketOf = (v: number) => ((Math.floor((v + half) / BUCKET) % buckets) + buckets) % buckets
  let roadReach = 0
  for (const road of data.roads) {
    const r = road.width / 2 + ROAD_CLEAR
    if (r > roadReach) roadReach = r
    for (const p of road.points) roadBuckets[bucketOf(p.z) * buckets + bucketOf(p.x)].push({ x: p.x, z: p.z, r })
  }
  const nearRoad = (x: number, z: number, radius: number): boolean => {
    const span = Math.ceil((radius + roadReach) / BUCKET)
    const bx = bucketOf(x), bz = bucketOf(z)
    for (let j = -span; j <= span; j++) for (let i = -span; i <= span; i++) {
      const list = roadBuckets[(((bz + j) % buckets) + buckets) % buckets * buckets + (((bx + i) % buckets) + buckets) % buckets]
      for (const p of list) if (dist(x, z, p.x, p.z) < radius + p.r) return true
    }
    return false
  }
  const water: { x: number; z: number; r: number }[] = []
  if (data.lava.lake) water.push({ x: data.lava.lake.x, z: data.lava.lake.z, r: data.lava.lake.radius })
  for (const p of data.lava.pools) water.push({ x: p.x, z: p.z, r: p.radius })
  const candidates: Candidate[] = []
  for (let z = -half; z < half; z += SCAN_STEP) {
    for (let x = -half; x < half; x += SCAN_STEP) {
      const ground = s.heightAt(x, z)
      for (const radius of LAKE_RADII) {
        // Clear of the pad and the world's own water (cheap), then a basin (the rim), then of roads.
        if (pad && dist(x, z, pad.x, pad.z) < radius + PAD_CLEAR) continue
        if (water.some(w => dist(x, z, w.x, w.z) < radius + w.r + LAKE_GAP / 2)) continue
        // The rim's lowest point sets the surface; the centre must lie well under it (a basin).
        let rimMin = Infinity, rimMax = -Infinity
        for (let k = 0; k < RIM_SAMPLES; k++) {
          const a = (k / RIM_SAMPLES) * Math.PI * 2
          const h = s.heightAt(x + Math.cos(a) * radius, z + Math.sin(a) * radius)
          if (h < rimMin) rimMin = h
          if (h > rimMax) rimMax = h
        }
        const surface = rimMin - 0.8
        const basin = surface - ground
        // A lake stands in a hollow or on a valley floor, not on a mountainside.
        if (basin < 1.5 || rimMax - rimMin > radius * 1.1) continue
        if (nearRoad(x, z, radius)) continue
        const padDistance = pad ? dist(x, z, pad.x, pad.z) : Infinity
        candidates.push({ x, z, radius, surface, score: basin + radius * 0.08 - (rimMax - rimMin) * 0.05, padDistance })
        break
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score)
  const chosen: Candidate[] = []
  const fits = (c: Candidate) => chosen.every(o => dist(c.x, c.z, o.x, o.z) > c.radius + o.radius + LAKE_GAP)
  // The primary lake, in view of the pad: the best basin at the right distance.
  const primary = candidates.find(c => c.padDistance >= PRIMARY_NEAR + c.radius && c.padDistance <= PRIMARY_FAR + c.radius)
  if (primary) chosen.push(primary)
  for (const c of candidates) {
    if (chosen.length >= INLAND_LAKES_MAX) break
    if (c !== primary && fits(c)) chosen.push(c)
  }
  return chosen.map(c => ({ x: c.x, z: c.z, radius: c.radius, surface: c.surface, depth: lakeDepth(c.radius), primary: c === primary }))
}

/** Lower the ground under one lake: a warped bowl to its depth, its bank rising back to the surface. */
export function carveLake(data: TerrainData, lake: InlandLake, seed: number): void {
  const n = data.resolution, cell = data.cell, half = data.size / 2, size = data.size
  const phase1 = hash2(Math.round(lake.x), Math.round(lake.z), seed) * Math.PI * 2
  const phase2 = hash2(Math.round(lake.z), Math.round(lake.x), seed + 1) * Math.PI * 2
  const bowl = lake.radius * BOWL_SHARE
  const reach = Math.ceil(lake.radius / cell) + 1
  const ci = Math.round((lake.x + half) / cell), cj = Math.round((lake.z + half) / cell)
  const period = n - 1
  for (let dj = -reach; dj <= reach; dj++) {
    for (let di = -reach; di <= reach; di++) {
      const dx = di * cell + (ci * cell - half - lake.x), dz = dj * cell + (cj * cell - half - lake.z)
      const d = Math.hypot(dx, dz)
      if (d >= lake.radius) continue
      const angle = Math.atan2(dz, dx)
      const outline = bowl * (1 + 0.16 * Math.sin(3 * angle + phase1) + 0.09 * Math.sin(5 * angle + phase2))
      const q = d / outline
      let target: number
      if (q < SHORE_AT) {
        const t = q / SHORE_AT
        target = lake.surface - lake.depth * (1 - t * t) ** 1.4
      } else {
        // The bank: from the surface at the shore up to two metres over it at the bowl's edge and beyond.
        target = lake.surface + Math.min(2, (q - SHORE_AT) / (1 - SHORE_AT) * 2) + Math.max(0, q - 1) * 6
      }
      const i = (((cj + dj) % period) + period) % period, j = (((ci + di) % period) + period) % period
      const k = i * n + j
      if (target < data.heights[k]) data.heights[k] = target
    }
  }
  // Keep the tile's repeated last row and column in step with the first.
  for (let i = 0; i < n; i++) {
    data.heights[i * n + (n - 1)] = data.heights[i * n]
    data.heights[(n - 1) * n + i] = data.heights[i]
  }
  void size
}

/** The inland lakes pass: landlocked worlds only. */
export const inlandLakesPass: TerrainPass = {
  name: 'inlandLakes',
  run(data: TerrainData): void {
    if (!isLandlocked(data.settings)) return
    const lakes = planInlandLakes(data)
    const seed = subSeed(data.seed, 0x1a4e)
    for (const lake of lakes) {
      carveLake(data, lake, seed)
      data.lava.pools.push({ x: lake.x, z: lake.z, radius: lake.radius, surface: lake.surface })
    }
    data.inlandLakes = lakes
  },
}
