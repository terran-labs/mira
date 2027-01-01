/**
 * Deterministic Martian basalt float rock and crater boulder field placement (issue 486).
 *
 * Pure numbers with zero Three.js or Rapier imports so tests can verify every rock's seating,
 * clearance, collider tagging, and zero-flora invariants without a GPU.
 *
 * Applies strictly to Mars (`look === 9`, recipe `ares`). Rocks concentrate along crater ejecta
 * rims, canyon/mesa talus aprons, and clustered rocky plains, leaving open aeolian megaripple
 * corridors and strictly clearing roads, pads, monuments, arches, caves, and caverns.
 */
import { clearsWater } from './rockWater'
import { wrapCoord } from '../../../shared/wrap'
import { nearCavern } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import { inArchClearing } from '../arch/archClearing'
import { laidOnce, madeGround, settled, someOf } from './madeGround'
import { fbm, hash2, subSeed } from './noise'
import { PAD_SURFACE_RADIUS, ROAD_FLAT_HALF } from './roadConstants'
import { baselineTerrainOf } from './roads'
import { HeightSampler } from './sampler'
import { SceneryOccupancy, structuralOccupancy } from './sceneryOccupancy'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'

export interface MarsRock {
  x: number
  y: number
  z: number
  yaw: number
  pitch: number
  roll: number
  sx: number
  sy: number
  sz: number
  /** Horizontal footprint radius in metres (for clearance and collision). */
  radius: number
  /** 0: fractured angular basalt block/slab, 1: sharp wind-faceted ventifact ridge. */
  variant: 0 | 1
  /** Large boulders carry solid Rapier static colliders and bot obstacle entries. */
  solid: boolean
  /** Lowest terrain height under this rock's perimeter footprint (for zero-floating checks). */
  footMinY: number
}

/** Minimum horizontal radius (m) for a Martian boulder to carry a solid physics collider. */
export const MARS_ROCK_SOLID_MIN_RADIUS = 0.85
/** Maximum total rock instances per Mars world (keeps draw/tri/memory budgets tight). */
export const MARS_ROCK_MAX_COUNT = 2600
/** Maximum solid physics boulder colliders per Mars world. */
export const MARS_ROCK_MAX_SOLID = 380
/** Clearance from road/track centrelines and spawn pads (metres). */
export const MARS_ROCK_ROAD_CLEAR = ROAD_FLAT_HALF + 3.5
export const MARS_ROCK_PAD_CLEAR = PAD_SURFACE_RADIUS + 8

/** Underside skirt reach of rock geometry in local -Y units (`MarsRocks.ts`). */
export const MARS_ROCK_SKIRT_DEPTH = 0.55

const GRID_STEP = 15
const MAX_SLOPE = 0.50
const CAVERN_CLEAR = 18

const unit = (h: number, shift: number): number => ((h >>> shift) & 1023) / 1023

function gridIndex(data: TerrainData, x: number, z: number): number {
  const half = data.size * 0.5
  const invCell = 1 / data.cell
  const n = data.resolution
  const wx = x >= -half && x < half ? x : wrapCoord(x, data.size)
  const wz = z >= -half && z < half ? z : wrapCoord(z, data.size)
  let ix = Math.round((wx + half) * invCell)
  let iz = Math.round((wz + half) * invCell)
  if (ix < 0) ix = 0; else if (ix >= n) ix = n - 1
  if (iz < 0) iz = 0; else if (iz >= n) iz = n - 1
  return iz * n + ix
}

function filterMarsRocksForFinalRoads(
  data: TerrainData,
  sampler: HeightSampler,
  rocks: MarsRock[],
): MarsRock[] {
  return rocks.filter(r => {
    if (data.roadDist[gridIndex(data, r.x, r.z)] < MARS_ROCK_ROAD_CLEAR + r.radius) return false
    const hNow = sampler.heightAt(r.x, r.z)
    if (r.y + r.sy * 0.92 < hNow + 0.06) return false
    const minFootNow = Math.min(
      hNow,
      sampler.heightAt(r.x + r.radius, r.z),
      sampler.heightAt(r.x - r.radius, r.z),
      sampler.heightAt(r.x, r.z + r.radius),
      sampler.heightAt(r.x, r.z - r.radius),
    )
    if (r.y - MARS_ROCK_SKIRT_DEPTH * r.sy >= minFootNow) return false
    return true
  })
}

/** A Mars world's loose rocks, on its ground as it now is (madeGround.ts). `unfiltered` keeps those a finished road runs into. */
export function plantMarsRocks(data: TerrainData, now: HeightSampler, options?: { unfiltered?: boolean }): MarsRock[] {
  const laid = laidOnce(now, options?.unfiltered ? 'mars rocks, all' : 'mars rocks', () => layMarsRocks(data.made ?? data, madeGround(now), options))
  const rocks = settled(now, 'mars rocks', laid, MARS_ROCK_ROAD_CLEAR)
  // The cave pass can have planted these before the ring had a site. Clear them
  // here so the solids and the visible rocks follow a ring that moves as well.
  const site = data.worldArch
  if (!site) return rocks
  const [x, , z] = site.pose.p
  return someOf(rocks, r => !inArchClearing(site, wrapCoord(r.x - x, data.size), wrapCoord(r.z - z, data.size), r.radius))
}

/**
 * Plant all fractured dark basaltic float rocks and crater boulders for a Mars world.
 * Returns an empty array for any non-Mars planet (`look !== 9`).
 */
function layMarsRocks(
  data: TerrainData,
  sampler: HeightSampler,
  options?: { unfiltered?: boolean },
): MarsRock[] {
  if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'geology:mars-rocks')) return []
  if (data.marsRocks) {
    if (options?.unfiltered || !baselineTerrainOf(data)?.roadDist) return data.marsRocks
    return filterMarsRocksForFinalRoads(data, sampler, data.marsRocks)
  }

  const worldSize = data.size
  const half = worldSize * 0.5
  const reach = data.layout.islandRadius * 1.15
  const reachSq = reach * reach
  const seed = subSeed(data.seed, 486)
  const fieldSeed = subSeed(data.seed, 487)

  // Place rocks against the pre-finalization road/terrain snapshot so saved Mars worlds
  // keep every rock at its exact saved position, rotation, and size; then filter out only
  // rocks that would stand on a newly connected road (#1325, #830).
  const baseline = baselineTerrainOf(data)
  const baseRoadDist = baseline?.roadDist ?? data.roadDist
  const placeData = baseline?.heights
    ? { ...data, heights: baseline.heights, roadDist: baseRoadDist }
    : data
  const placeSampler = baseline?.heights ? new HeightSampler(placeData) : sampler

  const occupancy = structuralOccupancy(placeData)
  const solidOccupancy = new SceneryOccupancy(worldSize)
  const spawns = data.layout.spawns
  const padClearSq = MARS_ROCK_PAD_CLEAR * MARS_ROCK_PAD_CLEAR
  const caves = (data.caves ?? []).map(c => ({ x: c.x, z: c.z, r2: (c.clearRadius + 2) * (c.clearRadius + 2) }))
  const normal = { x: 0, y: 1, z: 0 }

  const out: MarsRock[] = []
  let solidCount = 0

  const isClear = (x: number, z: number, radius: number): boolean => {
    if (x * x + z * z > reachSq) return false
    for (let i = 0; i < spawns.length; i++) {
      const sp = spawns[i]
      let dx = x - sp.x
      if (dx > half) dx -= worldSize; else if (dx < -half) dx += worldSize
      let dz = z - sp.z
      if (dz > half) dz -= worldSize; else if (dz < -half) dz += worldSize
      const minR = MARS_ROCK_PAD_CLEAR + radius
      if (dx * dx + dz * dz < minR * minR) return false
    }
    const gi = gridIndex(data, x, z)
    if (baseRoadDist[gi] < MARS_ROCK_ROAD_CLEAR + radius) return false
    if (nearCavern(data, x, z, CAVERN_CLEAR + radius)) return false
    for (let i = 0; i < caves.length; i++) {
      const c = caves[i]
      let dx = x - c.x
      if (dx > half) dx -= worldSize; else if (dx < -half) dx += worldSize
      let dz = z - c.z
      if (dz > half) dz -= worldSize; else if (dz < -half) dz += worldSize
      if (dx * dx + dz * dz < c.r2) return false
    }
    if (occupancy.overlaps(x, z, radius, 1.5)) return false
    return true
  }

  const tryPlace = (
    x: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    h: number,
    allowSolid: boolean,
  ): boolean => {
    if (out.length >= MARS_ROCK_MAX_COUNT) return false
    const radius = Math.max(sx, sz) * 0.88
    if (!isClear(x, z, radius) || !clearsWater(data, x, z, 1.4 * Math.max(sx, sy, sz))) return false

    const hC = placeSampler.heightAndNormalAt(x, z, normal)
    if (!Number.isFinite(hC) || hC < 1.5) return false
    const slope = 1 - normal.y
    if (slope > MAX_SLOPE) return false

    // Sample 4 perimeter corners so the rock's base seats strictly below the lowest ground point
    // underneath its footprint (guarantees zero floating rocks even on steep talus slopes).
    const hN = placeSampler.heightAt(x, z - radius)
    const hS = placeSampler.heightAt(x, z + radius)
    const hE = placeSampler.heightAt(x + radius, z)
    const hW = placeSampler.heightAt(x - radius, z)
    const footMinY = Math.min(hC, hN, hS, hE, hW)
    const embed = Math.max(0.08, sy * 0.24)
    const y = footMinY - embed

    // Ensure the upper crown still rises cleanly above the centre ground (never buried invisible).
    if (y + sy * 0.92 < hC + 0.06) return false

    const wantSolid = allowSolid && radius >= MARS_ROCK_SOLID_MIN_RADIUS && solidCount < MARS_ROCK_MAX_SOLID
    if (wantSolid) {
      if (solidOccupancy.overlaps(x, z, radius, 0.8)) return false
      solidOccupancy.register({ x, z, radius, clearance: 0.8, category: 'mars-boulder' })
      solidCount++
    }

    // Align gentle tilt with terrain slope while preserving angular geological randomness.
    const slopeTiltX = Math.max(-0.32, Math.min(0.32, normal.z * 0.55))
    const slopeTiltZ = Math.max(-0.32, Math.min(0.32, -normal.x * 0.55))
    const yaw = unit(h, 0) * Math.PI * 2
    const pitch = slopeTiltX + (unit(h, 10) - 0.5) * 0.28
    const roll = slopeTiltZ + (unit(h, 20) - 0.5) * 0.28
    const variant: 0 | 1 = ((h >>> 30) & 1) === 0 ? 0 : 1

    out.push({
      x, y, z, yaw, pitch, roll,
      sx, sy, sz, radius, variant,
      solid: wantSolid,
      footMinY,
    })
    return true
  }

  const cells = Math.floor(worldSize / GRID_STEP)
  for (let cz = 0; cz < cells && out.length < MARS_ROCK_MAX_COUNT; cz++) {
    for (let cx = 0; cx < cells && out.length < MARS_ROCK_MAX_COUNT; cx++) {
      const h = hash2(cx, cz, seed)
      const x = -half + (cx + 0.12 + 0.76 * unit(h, 0)) * GRID_STEP
      const z = -half + (cz + 0.12 + 0.76 * unit(h, 10)) * GRID_STEP
      if (x * x + z * z > reachSq) continue

      // Quick spawn pad distance reject before sampling terrain.
      let nearPad = false
      for (let i = 0; i < spawns.length; i++) {
        const sp = spawns[i]
        const dx = x - sp.x
        const dz = z - sp.z
        if (dx * dx + dz * dz < padClearSq) { nearPad = true; break }
      }
      if (nearPad) continue

      const hC = placeSampler.heightAndNormalAt(x, z, normal)
      if (hC < 2) continue
      const slope = 1 - normal.y
      if (slope > MAX_SLOPE) continue

      // Local curvature: positive on crater ejecta rims and sharp ridges.
      const hAvg = 0.25 * (
        placeSampler.heightAt(x + 10, z) + placeSampler.heightAt(x - 10, z)
        + placeSampler.heightAt(x, z + 10) + placeSampler.heightAt(x, z - 10)
      )
      const curv = hC - hAvg
      const gi = gridIndex(data, x, z)
      const volcanic = data.volcanic[gi]
      const patch = fbm(x * 0.011, z * 0.011, fieldSeed, 2)

      const isRim = curv > 0.32
      const isTalus = slope > 0.08 && slope < 0.44
      const isRockyZone = isRim || isTalus || volcanic > 0.35

      const roll = unit(h, 20)
      const h2 = hash2(cx, cz, seed + 17)

      if (isRockyZone) {
        // Crater ejecta rims & talus slopes: angular basalt boulders + fractured scree apron.
        const chance = isRim ? 0.44 : isTalus ? 0.34 : 0.24
        if (roll > chance + Math.max(0, patch) * 0.16) continue

        const sizeU = unit(h2, 0)
        const big = sizeU > 0.46
        const base = big ? (1.05 + (sizeU - 0.46) * 2.8) : (0.42 + sizeU * 0.85)
        const sx = base * (0.85 + 0.52 * unit(h2, 10))
        const sy = base * (0.58 + 0.40 * unit(h2, 20))
        const sz = base * (0.82 + 0.54 * unit(h, 5))
        if (!tryPlace(x, z, sx, sy, sz, h2, true)) continue

        // Companion fractured float rocks & cobbles scattered loosely around the parent boulder.
        const satellites = 2 + Math.floor(unit(h2, 14) * 2.6)
        for (let k = 0; k < satellites && out.length < MARS_ROCK_MAX_COUNT; k++) {
          const hs = hash2(cx * 7 + k, cz * 7 - k, seed + 91)
          const ang = unit(hs, 0) * Math.PI * 2
          const dist = sx + 1.5 + unit(hs, 10) * 6.0
          const rx = x + Math.cos(ang) * dist
          const rz = z + Math.sin(ang) * dist
          const cBase = 0.24 + 0.56 * unit(hs, 20) * unit(hs, 6)
          tryPlace(
            rx, rz,
            cBase * (0.85 + 0.45 * unit(hs, 12)),
            cBase * (0.52 + 0.36 * unit(hs, 2)),
            cBase * (0.85 + 0.48 * unit(hs, 16)),
            hs,
            false,
          )
        }
      } else {
        // Open regolith plains: clustered ventifact float rocks separated by clean megaripple basins.
        if (patch < -0.06) continue
        if (roll > 0.18 + (patch + 0.06) * 0.22) continue

        const sizeU = unit(h2, 0)
        const erratic = sizeU > 0.76
        const base = erratic ? (0.98 + (sizeU - 0.76) * 2.9) : (0.28 + sizeU * 0.68)
        const sx = base * (0.85 + 0.46 * unit(h2, 10))
        const sy = base * (0.50 + 0.36 * unit(h2, 20))
        const sz = base * (0.82 + 0.48 * unit(h, 7))
        if (!tryPlace(x, z, sx, sy, sz, h2, erratic)) continue

        // Companion angular cobbles beside plains float rocks.
        if (unit(h2, 16) > 0.34 && out.length < MARS_ROCK_MAX_COUNT) {
          const hs = hash2(cx * 5 + 3, cz * 5 + 9, seed + 131)
          const ang = unit(hs, 0) * Math.PI * 2
          const dist = sx + 1.1 + unit(hs, 10) * 3.8
          const cBase = 0.20 + 0.38 * unit(hs, 20)
          tryPlace(
            x + Math.cos(ang) * dist,
            z + Math.sin(ang) * dist,
            cBase * (0.9 + 0.35 * unit(hs, 8)),
            cBase * (0.50 + 0.32 * unit(hs, 14)),
            cBase * (0.88 + 0.38 * unit(hs, 4)),
            hs,
            false,
          )
        }
      }
    }
  }

  if (baseline?.roadDist && !options?.unfiltered) {
    return filterMarsRocksForFinalRoads(data, sampler, out)
  }
  return out
}
