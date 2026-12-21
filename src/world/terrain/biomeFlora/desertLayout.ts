/**
 * Deterministic Desert Biome Vegetation Grove Layout (#802).
 *
 * Places lush, sculptural multi-species groves of the 3 approved Desert species:
 *  - Colossal Cathedral Agave (`desert-giant-agave`)
 *  - Towering Sculpted Candelabra / Organ-Pipe Cactus (`desert-colossal-cactus`)
 *  - Socotra Dragon-Blood / Desert Canopy Tree (`desert-dragon-tree`)
 *
 * Design principles:
 *  1. Strictly Desert (`look === LOOK_DESERT`, i.e. 1): zero plants on any other biome.
 *  2. Breathable open sweeping dunes (#763): clusters vegetation into memorable groves tucked
 *     along oasis rims, sandstone rock-margin benches, dune valleys, and one scenic sightline
 *     grove near arrival rather than scattering clutter uniformly across open dunes.
 *  3. Large swaths of non-collider drivable forested corridors (owner requirement, Dec 20):
 *     each grove opens a wide (>= 14 m) curved driving swath through its center, and ~88-92% of
 *     all grove plants (every Cathedral Agave and dense grove flora) carry `solid: false` so any
 *     vehicle drives smoothly through lush groves without snagging. Only rare, widely spaced
 *     landmark trunks (>= 26 m apart, >= 22 m clear of roads/corridors) carry slender colliders.
 *  4. Full structural & water clearances: respects spawn pads, arrival pad, roads, Space Bases
 *     and Desert Sanctuaries + approach ramps (#542), monuments, caves, caverns, arch piers,
 *     rivers, pools, and oasis/sea waterlines.
 */
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { archPierPositions } from '../archLayout'
import { nearCavern } from '../caves/cavernLayout'
import { SPAWN_BLEND_RADIUS, type TerrainData } from '../generate'
import { hash2, smoothstep, subSeed } from '../noise'
import { distanceToPolylineCapped } from '../raster'
import { PAD_VEGETATION_CLEAR, ROAD_FLAT_HALF } from '../roadConstants'
import type { HeightSampler } from '../sampler'
import { structuralOccupancy } from '../sceneryOccupancy'
import { materializationPointOf } from '../spawn'
import type { DesertSpeciesId } from './desertSpecies'

/** Desert biome look index (`terrain.look === 1`, `palettes.ts`). */
export const LOOK_DESERT = 1

/** Variant indices matching `buildDesertVariants()` in `BiomeFloraSystem.ts`. */
export const DESERT_VARIANT = {
  agaveBloom: 0,
  agaveRosette: 1,
  cactusA: 2,
  cactusB: 3,
  dragonA: 4,
  dragonB: 5,
} as const

export interface DesertFloraSite {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly yaw: number
  readonly girth: number
  readonly height: number
  readonly tint: number
  readonly variant: number
  readonly species: DesertSpeciesId
  readonly groveId: number
  /** True only for rare, widely spaced landmark trunks outside driving swaths. */
  readonly solid: boolean
  readonly trunkRadius: number
  readonly trunkHeight: number
}

export interface DesertGroveCenter {
  readonly x: number
  readonly z: number
  readonly radius: number
  readonly corridorAngle: number
  readonly kind: 'arrival' | 'oasis' | 'bench'
}

export interface DesertFloraLayout {
  readonly sites: readonly DesertFloraSite[]
  readonly groves: readonly DesertGroveCenter[]
  readonly solidCount: number
  readonly nonColliderCount: number
}

const EMPTY_LAYOUT: DesertFloraLayout = { sites: [], groves: [], solidCount: 0, nonColliderCount: 0 }

const ROAD_CLEAR = ROAD_FLAT_HALF + 8.5
const PAD_CLEAR = Math.max(SPAWN_BLEND_RADIUS * 0.65, PAD_VEGETATION_CLEAR + 10)
const GROVE_MIN_SEP = 130
const SOLID_TRUNK_SEP = 26
const CORRIDOR_HALF_WIDTH = 7.5 // >= 15 m wide open drivable swath through every grove!
const MIN_DRY_Y = 2.2

const unit = (h: number, shift = 0): number => ((h >>> shift) & 1023) / 1023

function riverEdgeDistance(data: TerrainData, x: number, z: number, within: number): number {
  let best = Infinity
  const rivers = data.lava.rivers
  for (let i = 0; i < rivers.length; i++) {
    const r = rivers[i]
    const b = r.bounds
    if (x < b.minX - within || x > b.maxX + within || z < b.minZ - within || z > b.maxZ + within) continue
    const halfW = r.width * 0.5
    const cap = (best < within ? best : within) + halfW
    const d = distanceToPolylineCapped(r.points, false, x, z, cap) - halfW
    if (d < best) best = d
  }
  return best
}

/**
 * Compute deterministic Desert vegetation groves and drivable-corridor plant sites.
 * Returns an empty layout immediately for any non-Desert biome (`look !== LOOK_DESERT`).
 */
export function buildDesertFloraLayout(
  data: TerrainData,
  sampler: HeightSampler,
  liquidTop?: (x: number, z: number) => number,
  wet?: (x: number, z: number) => boolean,
): DesertFloraLayout {
  if (Math.round(data.settings.look) !== LOOK_DESERT) return EMPTY_LAYOUT

  const size = data.size
  const half = size * 0.5
  const invCell = 1 / data.cell
  const seed = subSeed(data.seed, 802)
  const occupancy = structuralOccupancy(data)
  const islandReach = data.layout.islandRadius * 1.05
  const islandReachSq = islandReach * islandReach

  const spawns: { x: number; z: number }[] = [...data.layout.spawns]
  const arrival = materializationPointOf(sampler)
  spawns.push({ x: arrival.x, z: arrival.z })

  const exclusions: { x: number; z: number; r2: number }[] = []
  for (const sb of data.spaceBases ?? []) {
    const r = Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + 10
    exclusions.push({ x: sb.x, z: sb.z, r2: r * r })
  }
  for (const c of data.caves ?? []) {
    const r = c.clearRadius + 6
    exclusions.push({ x: c.x, z: c.z, r2: r * r })
  }
  if (data.monument) {
    const r = data.monument.radius + 10
    exclusions.push({ x: data.monument.x, z: data.monument.z, r2: r * r })
  }
  for (const a of data.arches ?? []) {
    const pr = a.pierRadius + 6
    for (const pier of archPierPositions(a)) exclusions.push({ x: pier.x, z: pier.z, r2: pr * pr })
  }

  const lake = data.lava.lake
  const pools = data.lava.pools
  const nBuf = { x: 0, y: 0, z: 0 }

  const roadDistAt = (x: number, z: number): number => {
    const row = Math.min(data.resolution - 1, Math.max(0, Math.round((z + half) * invCell)))
    const col = Math.min(data.resolution - 1, Math.max(0, Math.round((x + half) * invCell)))
    return data.roadDist[row * data.resolution + col] ?? 999
  }

  const rockMaskAt = (x: number, z: number): number => {
    const row = Math.min(data.resolution - 1, Math.max(0, Math.round((z + half) * invCell)))
    const col = Math.min(data.resolution - 1, Math.max(0, Math.round((x + half) * invCell)))
    return data.volcanic[row * data.resolution + col] ?? 0
  }

  const isDryClearSite = (x: number, z: number, extraPad = 0): { ok: boolean; y: number } => {
    if (x * x + z * z > islandReachSq) return { ok: false, y: 0 }
    const y = sampler.heightAt(x, z)
    if (!Number.isFinite(y) || y < MIN_DRY_Y) return { ok: false, y }
    if (wet?.(x, z)) return { ok: false, y }
    const liq = liquidTop ? liquidTop(x, z) : 0
    if (y < liq + 1.1) return { ok: false, y }
    if (sampler.normalAt(x, z, nBuf).y < 0.78) return { ok: false, y }
    if (roadDistAt(x, z) < ROAD_CLEAR + extraPad) return { ok: false, y }

    for (let i = 0; i < spawns.length; i++) {
      const dx = wrapDelta(x, spawns[i].x, size)
      const dz = wrapDelta(z, spawns[i].z, size)
      const r = PAD_CLEAR + extraPad
      if (dx * dx + dz * dz < r * r) return { ok: false, y }
    }
    for (let i = 0; i < exclusions.length; i++) {
      const e = exclusions[i]
      const dx = wrapDelta(x, e.x, size)
      const dz = wrapDelta(z, e.z, size)
      if (dx * dx + dz * dz < e.r2) return { ok: false, y }
    }
    if (nearCavern(data, x, z, 18)) return { ok: false, y }
    if (lake) {
      const dx = wrapDelta(x, lake.x, size)
      const dz = wrapDelta(z, lake.z, size)
      if (y < lake.surface + 1.2 && dx * dx + dz * dz < (lake.radius + 8) ** 2) return { ok: false, y }
    }
    for (let i = 0; i < pools.length; i++) {
      const p = pools[i]
      const dx = wrapDelta(x, p.x, size)
      const dz = wrapDelta(z, p.z, size)
      if (dx * dx + dz * dz < (p.radius + 5) ** 2) return { ok: false, y }
    }
    if (riverEdgeDistance(data, x, z, 6) < 5) return { ok: false, y }
    if (occupancy.overlaps(x, z, 2.2 + extraPad, 1.5)) return { ok: false, y }
    return { ok: true, y }
  }

  const groves: DesertGroveCenter[] = []
  const groveClearOfOthers = (x: number, z: number, minSep: number): boolean => {
    for (let i = 0; i < groves.length; i++) {
      const dx = wrapDelta(x, groves[i].x, size)
      const dz = wrapDelta(z, groves[i].z, size)
      if (dx * dx + dz * dz < minSep * minSep) return false
    }
    return true
  }

  // 1. Scenic Arrival Sightline Grove (~58 to 96 m from arrival pad, clear of pad & roads)
  for (let attempt = 0; attempt < 48; attempt++) {
    const h = hash2(attempt, 11, seed)
    const ang = arrival.heading + (attempt % 2 === 0 ? 1 : -1) * (0.28 + unit(h) * 1.45)
    const dist = 58 + unit(h, 10) * 38
    const gx = wrapCoord(arrival.x + Math.sin(ang) * dist, size)
    const gz = wrapCoord(arrival.z + Math.cos(ang) * dist, size)
    const check = isDryClearSite(gx, gz, 2)
    if (!check.ok) continue
    groves.push({
      x: gx,
      z: gz,
      radius: 34,
      corridorAngle: Math.atan2(gz - arrival.z, gx - arrival.x),
      kind: 'arrival',
    })
    break
  }

  // 2. Summit Oasis & Water-Pool Groves (lush Dragon-Blood + Cathedral Agave + Candelabra rims)
  if (lake) {
    for (let k = 0; k < 4; k++) {
      const h = hash2(k, 23, seed)
      const ang = (k / 4) * Math.PI * 2 + unit(h) * 0.9
      const dist = lake.radius + 16 + unit(h, 10) * 18
      const gx = wrapCoord(lake.x + Math.cos(ang) * dist, size)
      const gz = wrapCoord(lake.z + Math.sin(ang) * dist, size)
      if (!groveClearOfOthers(gx, gz, 65)) continue
      if (!isDryClearSite(gx, gz).ok) continue
      groves.push({
        x: gx,
        z: gz,
        radius: 32,
        corridorAngle: ang + Math.PI * 0.5,
        kind: 'oasis',
      })
    }
  }
  for (let pi = 0; pi < pools.length && groves.length < 9; pi++) {
    const pool = pools[pi]
    for (let k = 0; k < 10; k++) {
      const h = hash2(pi, 37 + k, seed)
      const ang = unit(h) * Math.PI * 2
      const dist = pool.radius + 16 + unit(h, 10) * 16
      const gx = wrapCoord(pool.x + Math.cos(ang) * dist, size)
      const gz = wrapCoord(pool.z + Math.sin(ang) * dist, size)
      if (!groveClearOfOthers(gx, gz, 90)) continue
      if (!isDryClearSite(gx, gz).ok) continue
      groves.push({
        x: gx,
        z: gz,
        radius: 30,
        corridorAngle: ang + Math.PI * 0.5,
        kind: 'oasis',
      })
      break
    }
  }

  // 3. Sandstone-Bench / Rock-Margin & Dune-Valley Groves (respecting #763 open dune spaces)
  const targetGroves = 18
  const candidates: { x: number; z: number; score: number; angle: number }[] = []
  const ringSteps = 180
  for (let i = 0; i < ringSteps; i++) {
    const h = hash2(i, 71, seed)
    const h2 = hash2(i, 73, seed)
    const ang = unit(h) * Math.PI * 2
    const r = Math.sqrt(0.06 + unit(h, 10) * 0.88) * data.layout.islandRadius * 0.96
    const gx = wrapCoord(Math.cos(ang) * r, size)
    const gz = wrapCoord(Math.sin(ang) * r, size)
    const check = isDryClearSite(gx, gz)
    if (!check.ok) continue
    // Prefer stone-meets-sand margins and dune valleys (keeping vast flat open dunes breathable per #763)
    const rock = rockMaskAt(gx, gz)
    const benchScore = smoothstep(0.12, 0.42, rock) * (1 - 0.65 * smoothstep(0.65, 0.92, rock))
    const roadProximity = roadDistAt(gx, gz) < 95 ? 0.45 : 0.1
    const score = benchScore * 1.4 + roadProximity + unit(h2) * 0.45
    candidates.push({ x: gx, z: gz, score, angle: unit(h2, 10) * Math.PI * 2 })
  }
  candidates.sort((a, b) => b.score - a.score)

  for (let i = 0; i < candidates.length && groves.length < targetGroves; i++) {
    const c = candidates[i]
    if (!groveClearOfOthers(c.x, c.z, GROVE_MIN_SEP)) continue
    groves.push({
      x: c.x,
      z: c.z,
      radius: 28 + (i % 3) * 5,
      corridorAngle: c.angle,
      kind: 'bench',
    })
  }

  // Populate each grove with dramatic multi-species clusters + wide open non-collider drivable swaths!
  const sites: DesertFloraSite[] = []
  const solidPositions: { x: number; z: number }[] = []
  let solidCount = 0
  let nonColliderCount = 0

  for (let gIdx = 0; gIdx < groves.length; gIdx++) {
    const g = groves[gIdx]
    const cosC = Math.cos(g.corridorAngle)
    const sinC = Math.sin(g.corridorAngle)
    const targetPlants = g.kind === 'arrival' ? 28 : g.kind === 'oasis' ? 24 : 20
    const placedInGrove: { x: number; z: number; minR: number }[] = []

    for (let attempt = 0; attempt < targetPlants * 6 && placedInGrove.length < targetPlants; attempt++) {
      const h = hash2(gIdx * 257 + attempt, 101, seed)
      const h2 = hash2(gIdx * 257 + attempt, 109, seed)
      const a = unit(h) * Math.PI * 2
      const dist = Math.sqrt(0.05 + unit(h, 10) * 0.95) * g.radius
      const lx = Math.cos(a) * dist
      const lz = Math.sin(a) * dist

      // Project onto the grove's curved drive-through corridor: keep a wide >= 15 m drivable swath!
      const along = lx * cosC + lz * sinC
      const curveShift = Math.sin(along * 0.065) * 4.5
      const across = Math.abs(-lx * sinC + lz * cosC - curveShift)
      if (across < CORRIDOR_HALF_WIDTH) continue

      const x = wrapCoord(g.x + lx, size)
      const z = wrapCoord(g.z + lz, size)
      const check = isDryClearSite(x, z)
      if (!check.ok) continue

      // Species mix: lush flanking Dragon-Blood canopies, monumental Cathedral Agaves, towering Candelabra Cacti
      const role = unit(h2)
      let species: DesertSpeciesId
      let variant: number
      let scale: number
      let minSpacing: number
      let trunkRadius = 0
      let trunkHeight = 0

      if (role < 0.42) {
        // Colossal Cathedral Agave (3.5 to 6 m wide architectural rosettes + blooming star-flower spires)
        species = 'desert-giant-agave'
        variant = unit(h2, 10) < 0.58 ? DESERT_VARIANT.agaveBloom : DESERT_VARIANT.agaveRosette
        scale = 0.78 + unit(h2, 20) * 0.36
        minSpacing = 4.6 * scale
      } else if (role < 0.72) {
        // Towering Sculpted Candelabra / Organ-Pipe Cactus (6 to 10 m colossi)
        species = 'desert-colossal-cactus'
        variant = unit(h2, 10) < 0.5 ? DESERT_VARIANT.cactusA : DESERT_VARIANT.cactusB
        scale = 0.76 + unit(h2, 20) * 0.34
        minSpacing = 4.8 * scale
        trunkRadius = 0.44 * scale
        trunkHeight = 5.4 * scale
      } else {
        // Socotra Dragon-Blood / Desert Canopy Tree (dramatic dichotomous umbrella canopies)
        species = 'desert-dragon-tree'
        variant = unit(h2, 10) < 0.5 ? DESERT_VARIANT.dragonA : DESERT_VARIANT.dragonB
        scale = 0.84 + unit(h2, 20) * 0.32
        minSpacing = 6.2 * scale
        trunkRadius = 0.42 * scale
        trunkHeight = 4.2 * scale
      }

      // Avoid crowding within the grove so every architectural silhouette breathes
      let tooClose = false
      for (let k = 0; k < placedInGrove.length; k++) {
        const other = placedInGrove[k]
        const dx = wrapDelta(x, other.x, size)
        const dz = wrapDelta(z, other.z, size)
        const sep = Math.max(minSpacing, other.minR)
        if (dx * dx + dz * dz < sep * sep) {
          tooClose = true
          break
        }
      }
      if (tooClose) continue

      // Non-collider drivable corridor philosophy:
      // All Cathedral Agaves and all dense grove flora stay non-collider (`solid = false`).
      // Only rare, widely spaced landmark Dragon-Blood or Candelabra trunks far off corridors/roads are solid.
      let solid = false
      if (
        species !== 'desert-giant-agave' &&
        across >= CORRIDOR_HALF_WIDTH + 9.5 &&
        roadDistAt(x, z) >= ROAD_CLEAR + 14 &&
        scale >= 0.96
      ) {
        let farFromSolids = true
        for (let k = 0; k < solidPositions.length; k++) {
          const dx = wrapDelta(x, solidPositions[k].x, size)
          const dz = wrapDelta(z, solidPositions[k].z, size)
          if (dx * dx + dz * dz < SOLID_TRUNK_SEP * SOLID_TRUNK_SEP) {
            farFromSolids = false
            break
          }
        }
        if (farFromSolids) {
          solid = true
          solidPositions.push({ x, z })
        }
      }

      const yaw = unit(h, 20) * Math.PI * 2
      const girth = scale * (0.9 + 0.2 * unit(hash2(gIdx, attempt + 503, seed)))
      const tint = 0.88 + 0.22 * unit(hash2(gIdx, attempt + 701, seed))
      const sink = species === 'desert-giant-agave' ? 0.12 : 0.26

      sites.push({
        x,
        y: check.y - sink * scale,
        z,
        yaw,
        girth,
        height: scale,
        tint,
        variant,
        species,
        groveId: gIdx,
        solid,
        trunkRadius,
        trunkHeight,
      })
      placedInGrove.push({ x, z, minR: minSpacing })
      if (solid) solidCount++
      else nonColliderCount++
    }
  }

  return { sites, groves, solidCount, nonColliderCount }
}
