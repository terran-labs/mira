/**
 * Deterministic procedural placement of explorable secondary monolith architecture (#168, #175):
 * multi-stage angular launch ramps, twin-ended spine bridges, cantilevered sky overlooks,
 * chevron drive-through arcades, and dual staggered kickers.
 *
 * Pure TypeScript with zero Three.js, DOM, or Rapier imports so terrain generation matches
 * identically across Web Workers, headless tests, and clients.
 */
import { defineParam } from '../../../shared/params'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { SPAWN_BLEND_RADIUS, type TerrainData, type TerrainPass } from './generate'
import type { MonumentPlacement } from "./monumentLayout"
import { hash2, rng, smoothstep, subSeed } from './noise'
import { distanceToPolyline } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER, ROAD_WIDTH } from './roadConstants'
import { ROAD_CLEARANCE as RIVER_ROAD_CLEARANCE } from './lava'
import { archPierPositions } from './archLayout'
import { FAST_RAMP_ENTRY_BLEND, FAST_RAMP_EXIT_BLEND, fitFastRampLanding } from './fastRampLanding'
import { HeightSampler } from './sampler'

export const worldArchitecture = defineParam({
  id: 'world.architecture',
  label: 'Procedural monolith architecture and ramps',
  group: 'World',
  scope: 'world',
  default: true as boolean,
})

/** Furthest distance ahead of a launch ramp that may belong to its landing strip. */
export const RAMP_LANDING_LIMIT = 100
/** Longitudinal blend back into the natural ground at the far end of a ramp road. */
export const RAMP_ROAD_END_BLEND = 10

export type ArchitectureKind =
  | 'launch-ramp'
  | 'spine-ramp'
  | 'sky-overlook'
  | 'chevron-arcade'
  | 'split-kickers'

export interface ArchitecturePlacement {
  x: number
  y: number
  z: number
  /** Unit facing direction in XZ (+Z local in architectureShapes.ts). */
  dirX: number
  dirZ: number
  kind: ArchitectureKind
  /** World `terrain.look` index (0..8) for biome rock/obsidian/inlay palette. */
  look: number
  /** Approximate horizontal clearing radius (metres before `scale`). */
  radius: number
  scale: number
  seed: number
}

export const ARCH_FOOTPRINT_RADIUS: Record<ArchitectureKind, number> = {
  'launch-ramp': 20,
  'spine-ramp': 22,
  'sky-overlook': 22,
  'chevron-arcade': 24,
  'split-kickers': 24,
}

const PLAN_SEQUENCE: readonly ArchitectureKind[] = [
  'launch-ramp',
  'spine-ramp',
  'launch-ramp',
  'sky-overlook',
  'split-kickers',
  'launch-ramp',
]

const unit = (bits: number): number => (bits >>> 0) / 4294967296

// 16 evenly spaced unit directions (22.5 degree steps) so coastal ramps aim cleanly across straits.
const DIRS_16: readonly [number, number][] = Array.from({ length: 16 }, (_, k) => {
  const a = (k / 16) * Math.PI * 2
  return [Math.cos(a), Math.sin(a)]
})

const LAUNCH_RUNWAY_BACK = [10, 18, 28, 40, 54, 70] as const
const LAUNCH_CORRIDOR_FWD = [22, 32, 44, 58, 74, 92, 112, 134, 158, 184, 210] as const
const TWO_WAY_RUNWAY = [12, 24, 38, 56, 78] as const

const nScratch = { x: 0, y: 0, z: 0 }

interface PoolCandidate {
  cx: number
  cz: number
  y: number
  ny: number
  relief: number
  roadDist: number
}

function sampleRoadDist(data: TerrainData, x: number, z: number): number {
  const half = data.size / 2
  const wx = wrapCoord(x, data.size)
  const wz = wrapCoord(z, data.size)
  const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((wx + half) / data.cell)))
  const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((wz + half) / data.cell)))
  return data.roadDist[iz * data.resolution + ix]
}

function liquidClear(data: TerrainData, x: number, z: number, pad: number): boolean {
  const v = data.layout.volcano
  const lake = data.lava.lake
  if (lake && Math.hypot(wrapDelta(x, lake.x, data.size), wrapDelta(z, lake.z, data.size)) < lake.radius + pad + 18) return false
  if (Math.hypot(wrapDelta(x, v.x, data.size), wrapDelta(z, v.z, data.size)) < v.calderaRadius * 1.45 + pad + 12) return false
  for (const p of data.lava.pools) {
    if (Math.hypot(wrapDelta(x, p.x, data.size), wrapDelta(z, p.z, data.size)) < p.radius + pad) return false
  }
  for (const r of data.lava.rivers) {
    const b = r.bounds
    if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) continue
    if (distanceToPolyline(r.points, false, x, z) - r.width * 0.5 < pad) return false
  }
  return true
}

function poolOrCalderaBlocked(data: TerrainData, x: number, z: number, pad: number): boolean {
  const v = data.layout.volcano
  const lake = data.lava.lake
  if (lake && Math.hypot(wrapDelta(x, lake.x, data.size), wrapDelta(z, lake.z, data.size)) < lake.radius + pad) return true
  if (Math.hypot(wrapDelta(x, v.x, data.size), wrapDelta(z, v.z, data.size)) < v.calderaRadius * 1.35 + pad) return true
  for (const p of data.lava.pools) {
    if (Math.hypot(wrapDelta(x, p.x, data.size), wrapDelta(z, p.z, data.size)) < p.radius + pad) return true
  }
  return false
}

function obstacleInCorridor(
  data: TerrainData,
  placed: readonly ArchitecturePlacement[],
  px: number,
  pz: number,
  margin: number,
): boolean {
  const size = data.size
  if (data.monument) {
    const mr = data.monument.radius + margin
    if (Math.hypot(wrapDelta(px, data.monument.x, size), wrapDelta(pz, data.monument.z, size)) < mr) return true
  }
  if (data.caves) {
    for (const c of data.caves) {
      const cr = c.clearRadius + margin
      if (Math.hypot(wrapDelta(px, c.x, size), wrapDelta(pz, c.z, size)) < cr) return true
    }
  }
  for (const prev of placed) {
    const pr = prev.radius + margin
    if (Math.hypot(wrapDelta(px, prev.x, size), wrapDelta(pz, prev.z, size)) < pr) return true
  }
  return false
}

function footprintRelief(s: HeightSampler, x: number, z: number, y: number, r: number, wet: boolean): number {
  let worst = 0
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2
    const h = s.heightAt(x + Math.cos(a) * r, z + Math.sin(a) * r)
    if (wet && h < 1.2) return Infinity
    worst = Math.max(worst, Math.abs(h - y))
  }
  return worst
}

/** Check a straight drivable approach runway behind `(x, z)` along `(-dx, -dz)`. */
function scoreApproachRunway(
  s: HeightSampler,
  data: TerrainData,
  placed: readonly ArchitecturePlacement[],
  x: number,
  y: number,
  z: number,
  dx: number,
  dz: number,
  wet: boolean,
  strict: boolean,
): number {
  const rx = -dz
  const rz = dx
  const maxStepGrade = strict ? 0.22 : 0.27
  let prevD = 0
  let prevH = y
  let sumDev = 0
  let count = 0
  const heights = new Float64Array(LAUNCH_RUNWAY_BACK.length)

  // Fast height & grade pass before touching normals or lateral checks.
  for (let i = 0; i < LAUNCH_RUNWAY_BACK.length; i++) {
    const d = LAUNCH_RUNWAY_BACK[i]
    if (!strict && d > 54) break
    const bx = x - dx * d
    const bz = z - dz * d
    const bh = s.heightAt(bx, bz)
    if (wet && bh < (d <= 28 ? 1.6 : 1.1)) return -Infinity
    if (d <= 20 && (Math.abs(bh - y) > 2.2 || bh > y + 1.6)) return -Infinity
    if (bh < y - 8.5 || bh > y + 6.0) return -Infinity
    if (Math.abs(bh - prevH) / (d - prevD) > maxStepGrade) return -Infinity
    heights[i] = bh
    sumDev += Math.abs(bh - y)
    count++
    prevD = d
    prevH = bh
  }

  for (let i = 0; i < count; i++) {
    const d = LAUNCH_RUNWAY_BACK[i]
    const bx = x - dx * d
    const bz = z - dz * d
    const bh = heights[i]
    if (s.normalAt(bx, bz, nScratch).y < 0.84) return -Infinity
    if (!liquidClear(data, bx, bz, 10)) return -Infinity
    if (d >= 18 && obstacleInCorridor(data, placed, bx, bz, 10)) return -Infinity
    if (d === 18 || d === 40 || d === 70) {
      for (const lat of [-6, 6]) {
        const lh = s.heightAt(bx + rx * lat, bz + rz * lat)
        if (wet && lh < 1.1) return -Infinity
        if (Math.abs(lh - bh) > 2.4) return -Infinity
      }
    }
  }

  const avgDev = count > 0 ? sumDev / count : 0
  return Math.max(0, 14 - avgDev * 2.2)
}

/** Check ballistic flight corridor and score meaningful launch targets/gaps (never into cliffs). */
function evaluateLaunchForward(
  s: HeightSampler,
  data: TerrainData,
  placed: readonly ArchitecturePlacement[],
  x: number,
  y: number,
  z: number,
  dx: number,
  dz: number,
  wet: boolean,
  strict: boolean,
): number {
  const rx = -dz
  const rz = dx

  // 1. Centerline pass first: immediate reject on any close cliff wall before touching lateral samples.
  let minGapH = Infinity
  let waterMidCount = 0
  let waterAllCount = 0
  let farDryCount = 0
  let landFarSum = 0
  let landFarN = 0
  const centerHeights = new Float64Array(LAUNCH_CORRIDOR_FWD.length)

  for (let i = 0; i < LAUNCH_CORRIDOR_FWD.length; i++) {
    const d = LAUNCH_CORRIDOR_FWD[i]
    const fx = x + dx * d
    const fz = z + dz * d
    const fh = s.heightAt(fx, fz)
    centerHeights[i] = fh
    if (d <= 74) {
      if (fh > y + 2.8) return -Infinity
      if (fh > y + 1.2 && s.normalAt(fx, fz, nScratch).y < 0.84) return -Infinity
    } else if (d <= 158) {
      const dLip = d - 17
      const arcY = y + 6.5 + dLip * 0.45 - (9.81 * dLip * dLip) / (2 * 38 * 38 * 0.82)
      const gapNow = (y - minGapH) >= 3.0
      if (fh > (gapNow ? Math.min(y + 8.5, arcY - 3.5) : y + 5.2)) return -Infinity
      if (fh > y + 2.0 && s.normalAt(fx, fz, nScratch).y < 0.80) return -Infinity
    } else {
      const gapNow = (y - minGapH) >= 3.0
      if (fh > (gapNow ? y + 11.0 : y + 9.0)) return -Infinity
      if (fh > y + 4.0 && s.normalAt(fx, fz, nScratch).y < 0.78) return -Infinity
    }

    if (d <= 150 && poolOrCalderaBlocked(data, fx, fz, 8)) return -Infinity
    if (d <= 120 && obstacleInCorridor(data, placed, fx, fz, 12)) return -Infinity

    if (d <= 80 && fh < minGapH) minGapH = fh
    if (wet && d >= 24 && d <= 120 && fh < 0.1) waterMidCount++
    if (wet && d >= 24 && d <= 170 && fh < 0.1) waterAllCount++
    if (d >= 65 && d <= 185 && (!wet || fh >= 1.5)) {
      if (s.normalAt(fx, fz, nScratch).y >= 0.85) farDryCount++
    }
    if (d >= 112 && d <= 184) {
      landFarSum += fh
      landFarN++
    }
  }

  // 2. Lateral corridor clearance (+/-11 m mid, +/-14 m far).
  const gapDrop = Math.max(0, y - minGapH)
  const hasGap = gapDrop >= 3.0
  const latMid = strict ? [-11, 11] : [-9, 9]
  const latFar = strict ? [-14, 14] : [-11, 11]

  for (let i = 0; i < LAUNCH_CORRIDOR_FWD.length; i++) {
    const d = LAUNCH_CORRIDOR_FWD[i]
    const lats = d >= 158 ? latFar : latMid
    for (const lat of lats) {
      const px = x + dx * d + rx * lat
      const pz = z + dz * d + rz * lat
      const fh = s.heightAt(px, pz)
      if (d <= 74) {
        if (fh > y + 2.8) return -Infinity
        if (fh > y + 1.2 && s.normalAt(px, pz, nScratch).y < 0.84) return -Infinity
      } else if (d <= 158) {
        const dLip = d - 17
        const arcY = y + 6.5 + dLip * 0.45 - (9.81 * dLip * dLip) / (2 * 38 * 38 * 0.82)
        if (fh > Math.min(y + 8.5, arcY - 3.5)) return -Infinity
        if (fh > y + 5.2 && (!hasGap || s.normalAt(px, pz, nScratch).y < 0.88)) return -Infinity
        if (fh > y + 2.0 && s.normalAt(px, pz, nScratch).y < 0.80) return -Infinity
      } else {
        if (fh > (hasGap ? y + 11.0 : y + 9.0)) return -Infinity
        if (fh > y + 4.0 && s.normalAt(px, pz, nScratch).y < 0.78) return -Infinity
      }
    }
  }

  let targetBonus = 0
  if (wet && waterMidCount >= 2 && farDryCount >= 2) {
    targetBonus = 48 + Math.min(10, waterMidCount * 2)
  } else if (gapDrop >= 3.5 && farDryCount >= 2) {
    targetBonus = 34 + Math.min(8, (gapDrop - 3.5) * 0.8)
  } else if (wet && waterAllCount >= 3) {
    targetBonus = 22
  } else if (landFarN > 0 && y - landFarSum / landFarN >= 4.0) {
    targetBonus = 20
  }

  return targetBonus > 0 && farDryCount > 0 ? targetBonus : -Infinity
}

function clearLaunchLane(s: HeightSampler, x: number, y: number, z: number, dx: number, dz: number): boolean {
  for (let d = 22; d <= 210; d += 2) {
    for (const offset of [-9, -4.5, 0, 4.5, 9]) {
      const px = x + dx * d - dz * offset
      const pz = z + dz * d + dx * offset
      const rise = s.heightAt(px, pz) - y
      if (rise > (d <= 74 ? 2.8 : d <= 158 ? 8.5 : 11)) return false
      if (rise > 2 && s.normalAt(px, pz, nScratch).y < 0.80) return false
    }
  }
  return true
}

function orientationClear(
  s: HeightSampler,
  data: TerrainData,
  placed: readonly ArchitecturePlacement[],
  x: number,
  y: number,
  z: number,
  dx: number,
  dz: number,
  kind: ArchitectureKind,
  wet: boolean,
  strict: boolean,
): number {
  if (kind === 'launch-ramp') {
    const approach = scoreApproachRunway(s, data, placed, x, y, z, dx, dz, wet, strict)
    if (!Number.isFinite(approach)) return -Infinity
    const forward = evaluateLaunchForward(s, data, placed, x, y, z, dx, dz, wet, strict)
    if (!Number.isFinite(forward)) return -Infinity
    return approach + forward
  }

  if (kind === 'sky-overlook') {
    const approach = scoreApproachRunway(s, data, placed, x, y, z, dx, dz, wet, strict)
    if (!Number.isFinite(approach)) return -Infinity
    const rx = -dz
    const rz = dx
    let dropSum = 0
    let dropN = 0
    for (const d of [28, 48, 74, 106, 144, 184]) {
      for (const lat of [-10, 0, 10]) {
        const fx = x + dx * d + rx * lat
        const fz = z + dz * d + rz * lat
        const fh = s.heightAt(fx, fz)
        if (fh > y + 6.0) return -Infinity
        if (fh > y + 2.5 && s.normalAt(fx, fz, nScratch).y < 0.80) return -Infinity
        if (lat === 0) {
          dropSum += y - fh
          dropN++
        }
      }
    }
    return approach + (dropN > 0 ? (dropSum / dropN) * 0.9 : 0)
  }

  // Two-way structures: spine-ramp, chevron-arcade, split-kickers.
  const rx = -dz
  const rz = dx
  let devSum = 0
  let devN = 0
  for (const sign of [-1, 1]) {
    let prevD = 0
    let prevH = y
    for (const d of TWO_WAY_RUNWAY) {
      if (!strict && d > 56) break
      const px = x + sign * dx * d
      const pz = z + sign * dz * d
      const ph = s.heightAt(px, pz)
      if (wet && ph < (d <= 24 ? 1.5 : 1.0)) return -Infinity
      if (d <= 24 && Math.abs(ph - y) > 3.2) return -Infinity
      if (d <= 56 && Math.abs(ph - y) > 5.0) return -Infinity
      if (ph > y + 6.8 || ph < y - 9.0) return -Infinity
      if (Math.abs(ph - prevH) / (d - prevD) > 0.25) return -Infinity
      if (s.normalAt(px, pz, nScratch).y < 0.84) return -Infinity
      if (!liquidClear(data, px, pz, 10)) return -Infinity
      if (d >= 24 && obstacleInCorridor(data, placed, px, pz, 10)) return -Infinity
      for (const lat of [-7, 7]) {
        const lh = s.heightAt(px + rx * lat, pz + rz * lat)
        if (Math.abs(lh - ph) > 2.8) return -Infinity
      }
      devSum += Math.abs(ph - y)
      devN++
      prevD = d
      prevH = ph
    }
    for (const d of [96, 132]) {
      const fx = x + sign * dx * d
      const fz = z + sign * dz * d
      const fh = s.heightAt(fx, fz)
      if (fh > y + 8.5) return -Infinity
      if (fh > y + 3.0 && s.normalAt(fx, fz, nScratch).y < 0.80) return -Infinity
    }
  }
  return 12 - (devN > 0 ? (devSum / devN) * 1.4 : 0)
}

function shapeApron(data: TerrainData, site: ArchitecturePlacement | MonumentPlacement,
  beforeWrite?: (index: number) => void): void {
  const { cell, size, resolution, heights } = data
  const reach = site.radius + 10
  const half = size / 2
  const low = (v: number) => Math.floor((v + half - reach) / cell)
  const high = (v: number) => Math.ceil((v + half + reach) / cell)
  for (let iz = low(site.z); iz <= high(site.z); iz++) {
    for (let ix = low(site.x); ix <= high(site.x); ix++) {
      const dx = ix * cell - half - site.x, dz = iz * cell - half - site.z
      const along = Math.abs(dx * site.dirX + dz * site.dirZ)
      const across = Math.abs(dx * site.dirZ - dz * site.dirX)
      const blend = typeof site.kind === "number"
        ? 1 - smoothstep(site.radius * 0.6, reach, Math.hypot(dx, dz))
        : (1 - smoothstep(site.radius, reach, along)) * (1 - smoothstep(5, 13, across))
      const period = resolution - 1
      const row = (iz + period) % period, col = (ix + period) % period
      const i = row * resolution + col
      // Round cross slopes without filling coastal water or cutting through a nearby road.
      if (heights[i] > 2 && data.roadDist[i] > ROAD_FLAT_HALF) {
        beforeWrite?.(i)
        heights[i] += blend * Math.max(-2, Math.min(2, site.y - heights[i]))
        const copy = (to: number) => {
          beforeWrite?.(to)
          heights[to] = heights[i]
        }
        if (row === 0) copy(period * resolution + col)
        if (col === 0) copy(row * resolution + period)
        if (row === 0 && col === 0) copy(heights.length - 1)
      }
    }
  }
}

/** Grade a straight run on the existing heightfield. Its road centreline also
 * feeds paint, surface grip, map rendering and the vegetation exclusion mask. */
function planRampRoad(data: TerrainData, sampler: HeightSampler, site: ArchitecturePlacement,
  others: ArchitecturePlacement[], direction: number, lane: number, landing: boolean) {
  const dx = site.dirX * direction, dz = site.dirZ * direction
  const ox = site.x + site.dirZ * lane, oz = site.z - site.dirX * lane
  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
  const inner = landing ? 32 : 12
  const limit = landing ? RAMP_LANDING_LIMIT : 80
  const piers = (data.arches ?? []).flatMap(arch => archPierPositions(arch).map(p => ({ ...p, radius: arch.pierRadius })))
  const clear = (dist: number) => {
    const x = ox + dx * dist, z = oz + dz * dist
    return (data.settings.dry || sampler.heightAt(x, z) > 1.5) &&
      liquidClear(data, x, z, ROAD_FLAT_HALF) &&
      !data.lava.rivers.some(r => {
        const pad = RIVER_ROAD_CLEARANCE + 2
        const b = r.bounds
        return x >= b.minX - pad && x <= b.maxX + pad && z >= b.minZ - pad && z <= b.maxZ + pad &&
          distanceToPolyline(r.points, false, x, z) < pad
      }) &&
      !obstacleInCorridor(data, others, x, z, reach) &&
      !piers.some(p => Math.hypot(wrapDelta(x, p.x, data.size), wrapDelta(z, p.z, data.size)) < p.radius + ROAD_FLAT_HALF) &&
      !data.layout.spawns.some(p => Math.hypot(wrapDelta(x, p.x, data.size), wrapDelta(z, p.z, data.size)) < SPAWN_BLEND_RADIUS + reach)
  }
  // A launch over water keeps its gap. Begin its landing strip on the far bank.
  let start = inner
  if (landing) while (start < limit && !clear(start)) start += 4
  if (!clear(start)) return
  const height = (dist: number) => sampler.heightAt(ox + dx * dist, oz + dz * dist)
  const y0 = landing ? height(start) : site.y
  const flatEnd = start + (landing ? 0 : 8)
  let end = start
  while (end + 4 <= limit && clear(end + 4)) {
    // Do not carry a runway past a cliff and then grade it down to the cliff bed.
    if (Math.abs(height(end + 4) - height(end)) > 1.4) break
    end += 4
  }
  // The maximum slope of smoothstep is 1.5 times the endpoint grade.
  while (end > flatEnd && Math.abs(height(end) - y0) > (end - flatEnd) * 0.13) end -= 4
  if (end <= flatEnd) return
  const y1 = height(end)
  return { ox, oz, dx, dz, start, end, flatEnd, y0, y1, landing }
}

type RampRoad = NonNullable<ReturnType<typeof planRampRoad>> & { slopeCatch?: boolean }

function shortCatchCrossesRoad(data: TerrainData, road: RampRoad | undefined): boolean {
  if (!road) return false
  const middle = (road.start + road.end) / 2
  return sampleRoadDist(data, road.ox + road.dx * middle, road.oz + road.dz * middle) < ROAD_FLAT_HALF + ROAD_SHOULDER
}

function distanceToRampRoad(size: number, road: RampRoad, px: number, pz: number): number {
  const x = wrapDelta(px, road.ox, size), z = wrapDelta(pz, road.oz, size)
  const along = Math.max(road.start, Math.min(road.end, x * road.dx + z * road.dz))
  return Math.hypot(x - along * road.dx, z - along * road.dz)
}

function gradeRampRoad(data: TerrainData, sampler: HeightSampler,
  plan: RampRoad & { profile?: (along: number) => number }, beforeWrite?: (index: number) => void): void {
  const { ox, oz, dx, dz, start, end, flatEnd, y0, y1, landing } = plan
  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
  // A full-speed buggy can drift across the landing bed. Paint its full graded
  // width. The existing short landing and approach keep their normal road width.
  const width = plan.profile ? ROAD_FLAT_HALF * 2 : ROAD_WIDTH
  // Start the descent before the first wheels touch. On a naturally steep
  // apron a second steepening directly under the front axle pitches the buggy forward.
  const nativeGrade = (y1 - y0) / (end - start)
  const middle = (start + end) / 2 - (nativeGrade < -0.1 ? 4 : 0)
  const tilt = plan.slopeCatch ? Math.min(2.25, nativeGrade < -0.1 ? 1.5 : Infinity, (end - start) / 12, data.settings.dry ? Infinity : Math.max(0, Math.min(y0, y1) - 1.5)) : 0
  const profile = plan.profile ?? ((dist: number) => y0 + (y1 - y0) * smoothstep(flatEnd, end, dist))
  const exitBlend = plan.profile ? FAST_RAMP_EXIT_BLEND : RAMP_ROAD_END_BLEND
  const entryBlend = plan.profile ? FAST_RAMP_ENTRY_BLEND : 10
  const ax = ox + dx * start, az = oz + dz * start
  const bx = ox + dx * end, bz = oz + dz * end
  const { size, cell, resolution, heights, roadDist } = data
  const halfTile = size / 2, period = resolution - 1
  const first = (a: number, b: number) => Math.floor((Math.min(a, b) - reach + halfTile) / cell)
  const last = (a: number, b: number) => Math.ceil((Math.max(a, b) + reach + halfTile) / cell)
  for (let iz = first(az, bz); iz <= last(az, bz); iz++) {
    for (let ix = first(ax, bx); ix <= last(ax, bx); ix++) {
      const x = ix * cell - halfTile - ox, z = iz * cell - halfTile - oz
      const along = Math.max(start, Math.min(end, x * dx + z * dz))
      const distance = Math.hypot(x - along * dx, z - along * dz)
      if (distance >= reach) continue
      const row = (iz + period) % period, col = (ix + period) % period
      const i = row * resolution + col
      if (!data.settings.dry && heights[i] < 1) continue
      const edge = 1 - smoothstep(ROAD_FLAT_HALF, reach, distance)
      const join = smoothstep(ROAD_FLAT_HALF, reach, roadDist[i])
      const ends = (1 - smoothstep(end - exitBlend, end, along)) * (landing ? smoothstep(start, start + entryBlend, along) : 1)
      beforeWrite?.(i)
      heights[i] += (profile(along) - heights[i]) * edge * join * ends
      // The common terrain material paints up to ROAD_WIDTH / 2. Return to true
      // distance over the shoulder so the clearance outside the bed is unchanged.
      const paintDistance = plan.profile ? distance * (1 - edge * (1 - ROAD_WIDTH / width)) : distance
      // A crossing road preserves its existing bed through the ordinary join.
      // Shape the shared junction as one surface. Its crown and toe stay within
      // the painted length and the offset vanishes across both shoulders.
      if (tilt) heights[i] += tilt * (1 - 2 * smoothstep(middle - 6, middle + 6, along)) * edge * ends * smoothstep(0, ROAD_FLAT_HALF, roadDist[i])
      roadDist[i] = Math.min(roadDist[i], paintDistance)
      // The last row and column duplicate the first in Rapier's wrapped heightfield.
      if (row === 0 || col === 0) {
        const copy = (to: number) => {
          beforeWrite?.(to)
          heights[to] = heights[i]
          roadDist[to] = roadDist[i]
        }
        if (row === 0) copy(period * resolution + col)
        if (col === 0) copy(row * resolution + period)
        if (row === 0 && col === 0) copy(heights.length - 1)
      }
    }
  }
  const points = []
  for (let dist = start; dist <= end; dist += 4) {
    points.push({ x: ox + dx * dist, y: sampler.heightAt(ox + dx * dist, oz + dz * dist), z: oz + dz * dist })
  }
  data.roads.push({ kind: 'ramp', width, closed: false, points, fords: [] })
}

function fastLanding(data: TerrainData, sampler: HeightSampler, site: ArchitecturePlacement,
  others: ArchitecturePlacement[], roads: RampRoad[], nearbyRoads: RampRoad[] = []) {
  const [entry, slow] = roads
  if (!entry) return
  const { x, z, dirX, dirZ } = site
  const dry = data.settings.dry > 0
  const height = (along: number, cross: number) =>
    sampler.heightAt(x + dirX * along + dirZ * cross, z + dirZ * along - dirX * cross)
  const piers = (data.arches ?? []).flatMap(arch => archPierPositions(arch).map(p => ({ ...p, radius: arch.pierRadius })))
  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
  const clearPlannedRoad = (px: number, pz: number) =>
    nearbyRoads.every(road => distanceToRampRoad(data.size, road, px, pz) >= reach + data.cell)
  const clear = (along: number, pastPaint = false) => {
    const px = x + dirX * along, pz = z + dirZ * along
    const roadDistance = sampleRoadDist(data, px, pz)
    const pastSlow = slow ? along - slow.end : Infinity
    // The existing road raster has a rounded cap. Let both roads feather into
    // that cap without sharing their painted centrelines or grading the slow road.
    const clearRoad = pastPaint || roadDistance >= reach ||
      (pastSlow >= 8 && pastSlow < reach + data.cell && roadDistance >= pastSlow - data.cell)
    return clearRoad && (pastPaint || clearPlannedRoad(px, pz)) &&
      liquidClear(data, px, pz, reach) &&
      !obstacleInCorridor(data, others, px, pz, reach) &&
      !piers.some(p => Math.hypot(wrapDelta(px, p.x, data.size), wrapDelta(pz, p.z, data.size)) < p.radius + reach) &&
      !data.layout.spawns.some(p => Math.hypot(wrapDelta(px, p.x, data.size), wrapDelta(pz, p.z, data.size)) < SPAWN_BLEND_RADIUS + reach)
  }
  const fit = fitFastRampLanding(site, entry.end, slow ? slow.end + 8 : 32, height, clear, dry, data.settings.gravity)
  if (!fit) return
  const road = { ...fit, ox: x, oz: z, dx: dirX, dz: dirZ,
    flatEnd: fit.start, y0: 0, y1: 0, landing: true }
  return { ...road, extend() {
    // Only search the exit for a selected landing. Stop before roads, water,
    // structures or a hillside the graded bed would have to cut through.
    const catchEnd = fit.start + 36
    const arrivalSpeed = Math.sqrt(12 * (entry.end - 12) + 2 * data.settings.gravity * Math.max(0, site.y - height(catchEnd, 0)))
    const blendLength = Math.max(32, 2 * arrivalSpeed)
    let end = fit.end
    for (let a = fit.end + 4; a <= fit.end + 3 * blendLength; a += 4) {
      if (!clear(a) || [-ROAD_FLAT_HALF, 0, ROAD_FLAT_HALF].some(c => {
        const h = height(a, c)
        return (!dry && h < 1.5) || Math.abs(h - height(a - 4, c)) > 1.6 ||
          Math.abs(h - height(a, 0)) > 5
      })) break
      end = a
    }
    // Sample before grading. Look ahead and behind to follow the natural fall
    // line without copying every crest into a high-speed surface.
    const samples: number[] = []
    for (let a = catchEnd; a <= end + 4; a += 4) {
      const radius = Math.min(blendLength / 3, Math.max(0, end - a))
      let average = 0
      for (let i = -2; i <= 2; i++) average += (3 - Math.abs(i)) * height(a + radius * i / 2, 0)
      const mix = smoothstep(catchEnd, Math.min(end, catchEnd + blendLength), a)
      const fitted = fit.profile(a)
      samples.push(fitted + mix * (average / 9 - fitted))
    }
    return { ...road, end, profile(a: number) {
      if (a <= catchEnd) return fit.profile(a)
      const position = (Math.min(a, end) - catchEnd) / 4
      const idx = Math.floor(position)
      return samples[idx] + (samples[idx + 1] - samples[idx]) * (position - idx)
    } }
  } }
}

/** Check the fast fit against the same apron and roads that set the actual launch angle. */
function fitAfterApproach(data: TerrainData, sampler: HeightSampler, site: ArchitecturePlacement,
  others: ArchitecturePlacement[], roads: RampRoad[], nearbyRoads: RampRoad[]) {
  if (!fastLanding(data, sampler, site, others, roads, nearbyRoads)) return
  const roadCount = data.roads.length
  const previous = new Map<number, [height: number, roadDistance: number]>()
  const remember = (i: number) => {
    if (!previous.has(i)) previous.set(i, [data.heights[i], data.roadDist[i]])
  }
  try {
    shapeApron(data, site, remember)
    for (const road of roads) gradeRampRoad(data, sampler, road, remember)
    return fastLanding(data, sampler, site, others, roads, nearbyRoads)
  } finally {
    data.roads.length = roadCount
    for (const [i, [height, roadDistance]] of previous) {
      data.heights[i] = height
      data.roadDist[i] = roadDistance
    }
  }
}

export const architecturePass: TerrainPass = {
  name: 'architecture',
  run(data) {
    const s = new HeightSampler(data)
    const L = data.layout
    const look = Math.max(0, Math.min(8, Math.round(data.settings.look)))
    const seed = subSeed(data.seed, 87)
    const next = rng(seed)
    const dry = data.settings.dry > 0
    const size = data.size
    const half = size / 2
    const targetCount = size < 1400 ? 4 : size > 3000 ? 8 : 6
    const placed: ArchitecturePlacement[] = []
    const plans = new Map<ArchitecturePlacement, NonNullable<ReturnType<typeof planRampRoad>>[]>()

    const n = { x: 0, y: 0, z: 0 }

    const rawPool: [number, number][] = []
    // Alpine ridges leave fewer level runways between the spawn clearings.
    const grid = look === 2 ? 64 : 40
    for (let gx = 0; gx < grid; gx++) {
      for (let gz = 0; gz < grid; gz++) {
        const cx = -half + ((gx + next()) / grid) * size
        const cz = -half + ((gz + next()) / grid) * size
        rawPool.push([wrapCoord(cx, size), wrapCoord(cz, size)])
      }
    }
    if (!dry) {
      for (const isle of L.isles) {
        for (let k = 0; k < 20; k++) {
          const a = (k / 20) * Math.PI * 2 + next() * 0.25
          const rr = isle.radius * (0.52 + next() * 0.42)
          rawPool.push([wrapCoord(isle.x + Math.cos(a) * rr, size), wrapCoord(isle.z + Math.sin(a) * rr, size)])
        }
      }
      for (let k = 0; k < 32; k++) {
        const a = (k / 32) * Math.PI * 2 + next() * 0.12
        const ux = Math.cos(a)
        const uz = Math.sin(a)
        let added = 0
        for (let r = L.islandRadius * 0.58; r <= L.islandRadius * 1.15 && added < 4; r += 26) {
          const cx = wrapCoord(L.volcano.x + ux * r, size)
          const cz = wrapCoord(L.volcano.z + uz * r, size)
          const h = s.heightAt(cx, cz)
          if (h < 2.2 || h > 22) continue
          const outH = s.heightAt(cx + ux * 45, cz + uz * 45)
          if (outH < 0.6) {
            rawPool.push([cx, cz])
            added++
          }
        }
      }
    }
    for (const pk of L.peaks) {
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2 + next() * 0.3
        const rr = pk.radius * (0.85 + next() * 0.5)
        rawPool.push([wrapCoord(pk.x + Math.cos(a) * rr, size), wrapCoord(pk.z + Math.sin(a) * rr, size)])
      }
    }
    const v = L.volcano
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2 + next() * 0.15
      const rr = v.radius * (1 + v.gentleStretch * 0.5) + 45 + next() * 85
      rawPool.push([wrapCoord(v.x + Math.cos(a) * rr, size), wrapCoord(v.z + Math.sin(a) * rr, size)])
    }

    const mon = data.monument
    const caves = data.caves ?? []
    const arches = data.arches ?? []
    const pad0 = L.spawns[0]
    const spawnPadMargin = size < 1400 ? 55 : 110
    const spawnClusterRadius = size < 1400 ? 270 : 425
    const minBaseRadius = 19

    const roadBoxes = data.roads.map((road) => {
      let minX = Infinity
      let maxX = -Infinity
      let minZ = Infinity
      let maxZ = -Infinity
      for (const p of road.points) {
        if (p.x < minX) minX = p.x
        if (p.x > maxX) maxX = p.x
        if (p.z < minZ) minZ = p.z
        if (p.z > maxZ) maxZ = p.z
      }
      return { road, minX, maxX, minZ, maxZ }
    })

    const exactRoadDist = (cx: number, cz: number, cap: number): number => {
      const rd = sampleRoadDist(data, cx, cz)
      if (rd < 22) return rd
      let best = Infinity
      for (let r = 0; r < roadBoxes.length; r++) {
        const rb = roadBoxes[r]
        if (cx < rb.minX - cap || cx > rb.maxX + cap || cz < rb.minZ - cap || cz > rb.maxZ + cap) continue
        const d = distanceToPolyline(rb.road.points, rb.road.closed, cx, cz)
        if (d < best) best = d
      }
      return best
    }

    // Pre-filter candidates once so slots only inspect valid land footprints.
    const candidates: PoolCandidate[] = []
    const preRoadMin = ROAD_FLAT_HALF + minBaseRadius + 6
    for (let i = 0; i < rawPool.length; i++) {
      const [cx, cz] = rawPool[i]
      if (sampleRoadDist(data, cx, cz) < 22) continue
      const y = s.heightAt(cx, cz)
      if (!dry && y < 2.2) continue
      const ny = s.normalAt(cx, cz, n).y
      if (ny < 0.85) continue
      let blocked = false
      for (const sp of L.spawns) {
        const minR = SPAWN_BLEND_RADIUS + minBaseRadius + spawnPadMargin
        const dx = wrapDelta(cx, sp.x, size), dz = wrapDelta(cz, sp.z, size)
        if (dx * dx + dz * dz < minR * minR) { blocked = true; break }
      }
      if (blocked) continue
      if (!liquidClear(data, cx, cz, minBaseRadius + 14)) continue
      if (mon) {
        const mr = mon.radius + minBaseRadius + 34
        const dx = wrapDelta(cx, mon.x, size), dz = wrapDelta(cz, mon.z, size)
        if (dx * dx + dz * dz < mr * mr) continue
      }
      for (const c of caves) {
        const cr = c.clearRadius + minBaseRadius + 22
        const dx = wrapDelta(cx, c.x, size), dz = wrapDelta(cz, c.z, size)
        if (dx * dx + dz * dz < cr * cr) { blocked = true; break }
      }
      if (blocked) continue
      for (const a of arches) {
        const ar = a.halfSpan + a.pierRadius + minBaseRadius + 24
        const dx = wrapDelta(cx, a.x, size), dz = wrapDelta(cz, a.z, size)
        if (dx * dx + dz * dz < ar * ar) { blocked = true; break }
      }
      if (blocked) continue
      const relief = footprintRelief(s, cx, cz, y, 15.5, !dry)
      if (relief > 4.8) continue
      const roadDist = exactRoadDist(cx, cz, 56)
      if (roadDist < preRoadMin) continue
      candidates.push({ cx, cz, y, ny, relief, roadDist })
    }

    const clearsDynamic = (
      cand: PoolCandidate,
      radius: number,
      roadMargin: number,
      spacing: number,
      ignore?: ArchitecturePlacement,
    ): boolean => {
      const { cx, cz, roadDist } = cand
      const roadMin = ROAD_FLAT_HALF + radius + roadMargin
      if (roadDist < roadMin) return false
      for (const sp of L.spawns) {
        const minR = SPAWN_BLEND_RADIUS + radius + spawnPadMargin
        const dx = wrapDelta(cx, sp.x, size), dz = wrapDelta(cz, sp.z, size)
        const d2 = dx * dx + dz * dz
        if (d2 < minR * minR) return false
        if (d2 < spawnClusterRadius * spawnClusterRadius) {
          for (const prev of placed) {
            if (prev === ignore) continue
            const pdx = wrapDelta(prev.x, sp.x, size), pdz = wrapDelta(prev.z, sp.z, size)
            if (pdx * pdx + pdz * pdz < spawnClusterRadius * spawnClusterRadius) return false
          }
        }
      }
      if (!liquidClear(data, cx, cz, radius + 14)) return false
      if (mon) {
        const mr = mon.radius + radius + 34
        const dx = wrapDelta(cx, mon.x, size), dz = wrapDelta(cz, mon.z, size)
        if (dx * dx + dz * dz < mr * mr) return false
      }
      for (const prev of placed) {
        if (prev === ignore) continue
        const dx = wrapDelta(cx, prev.x, size), dz = wrapDelta(cz, prev.z, size)
        if (dx * dx + dz * dz < spacing * spacing) return false
      }
      return true
    }

    const findBest = (
      kind: ArchitectureKind,
      slotIdx: number,
      strict: boolean,
    ): ArchitecturePlacement | null => {
      const baseR = ARCH_FOOTPRINT_RADIUS[kind]
      const scale = 0.94 + unit(hash2(slotIdx, seed, 907)) * 0.14
      const radius = Math.round(baseR * scale)
      const minNy = strict ? 0.90 : 0.85
      const maxRelief = kind === 'sky-overlook' ? (strict ? 3.8 : 4.8) : (strict ? 2.5 : 3.4)
      const roadMargin = strict ? 10 : 6
      const spacing = strict ? (size < 1400 ? 150 : 240) : (size < 1400 ? 115 : 150)

      let bestScore = -Infinity
      let best: ArchitecturePlacement | null = null

      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i]
        if (c.ny < minNy || c.relief > maxRelief) continue
        if (!clearsDynamic(c, radius, roadMargin, spacing)) continue

        let bestDir: [number, number] | null = null
        let bestOrient = -Infinity
        const rotOffset = hash2(i, slotIdx, seed) & 15
        for (let k = 0; k < DIRS_16.length; k++) {
          const d = DIRS_16[(k + rotOffset) & 15]
          const sc = orientationClear(s, data, placed, c.cx, c.y, c.cz, d[0], d[1], kind, !dry, strict)
          if (sc > bestOrient && (kind !== 'launch-ramp' || clearLaunchLane(s, c.cx, c.y, c.cz, d[0], d[1]))) {
            bestOrient = sc
            bestDir = d
          }
        }
        if (!bestDir || !Number.isFinite(bestOrient)) continue

        const d0 = Math.hypot(wrapDelta(c.cx, pad0.x, size), wrapDelta(c.cz, pad0.z, size))
        const discoverBonus = slotIdx === 0 ? smoothstep(750, 280, d0) * 4 : 0
        const flatBonus = (c.ny - minNy) * 18
        const jitter = unit(hash2(i, seed, 919 + slotIdx)) * 3.0
        let spawnDisks = 0
        for (const sp of L.spawns) {
          const sdx = wrapDelta(c.cx, sp.x, size), sdz = wrapDelta(c.cz, sp.z, size)
          if (sdx * sdx + sdz * sdz < spawnClusterRadius * spawnClusterRadius) spawnDisks++
        }
        const clusterPenalty = spawnDisks > 1 ? (spawnDisks - 1) * 4 : 0
        const score = bestOrient + discoverBonus + flatBonus + jitter - clusterPenalty
        if (score > bestScore) {
          const site: ArchitecturePlacement = {
            x: c.cx,
            y: c.y,
            z: c.cz,
            dirX: bestDir[0],
            dirZ: bestDir[1],
            kind,
            look,
            radius,
            scale,
            seed: (subSeed(data.seed, 250 + slotIdx * 17) ^ hash2(i, slotIdx, 0x9e3779b9)) >>> 0,
          }
          // Pick a site only if its actual road fits. The natural candidate score
          // alone cannot guarantee room for grading beside a river or cliff.
          const offset = kind === 'split-kickers' ? 5.8 * scale : 0
          const roads = []
          if (kind !== 'chevron-arcade') {
            const entry = planRampRoad(data, s, site, placed, -1, -offset, false)
            if (!entry || entry.end - entry.start < 32) continue
            roads.push(entry)
            if (kind === 'spine-ramp' || kind === 'split-kickers') {
              const reverse = planRampRoad(data, s, site, placed, 1, offset, false)
              if (!reverse || reverse.end - reverse.start < 32) continue
              roads.push(reverse)
            } else if (kind === 'launch-ramp') {
              const landing = planRampRoad(data, s, site, placed, 1, 0, true)
              if (landing) roads.push(landing)
            }
          }
          if (best) plans.delete(best)
          plans.set(site, roads)
          bestScore = score
          best = site
        }
      }
      return best
    }

    const fallbackKinds: readonly ArchitectureKind[] = [
      'launch-ramp',
      'sky-overlook',
      'spine-ramp',
      'split-kickers',
    ]
    for (let slot = 0; slot < targetCount; slot++) {
      const kind = PLAN_SEQUENCE[slot % PLAN_SEQUENCE.length]
      let pick = findBest(kind, slot, true) ?? findBest(kind, slot, false)
      if (!pick) {
        for (const alt of fallbackKinds) {
          if (alt === kind) continue
          pick = findBest(alt, slot, true) ?? findBest(alt, slot, false)
          if (pick) break
        }
      }
      if (pick) placed.push(pick)
    }

    if (mon) shapeApron(data, mon)
    const graded = new Set<ArchitecturePlacement>()
    const gradeSite = (site: ArchitecturePlacement, roads: RampRoad[]) => {
      shapeApron(data, site)
      for (const road of roads) {
        const slopeCatch = road.landing && !('profile' in road) && (shortCatchCrossesRoad(data, road) || road.end - road.start >= 48)
        gradeRampRoad(data, s, slopeCatch ? { ...road, slopeCatch } : road)
      }
      graded.add(site)
    }
    if (data.settings.rampStrips > 0) {
      // Give established landing sites first choice of terrain. A newly marked
      // coastal alternative cannot displace one of the existing two-road ramps.
      const landingSites = placed.filter(site => site.kind === 'launch-ramp')
        .sort((a, b) => (plans.get(b)?.length ?? 0) - (plans.get(a)?.length ?? 0))
      const reserved = new Map<ArchitecturePlacement, RampRoad>()
      for (const site of landingSites) {
        const roads = plans.get(site)
        if (!roads) continue
        const others = placed.filter(other => other !== site)
        const reservedRoads = [...reserved.values()]
        const nearbyRoads = [...others.flatMap(other => plans.get(other) ?? []), ...reservedRoads]
        const current = fitAfterApproach(data, s, site, others, roads, nearbyRoads)
        if (current) {
          const strip = current.extend()
          gradeSite(site, [...roads, strip])
          reserved.set(site, strip)
          continue
        }
        const baselineSlow = roads[1]
        const slowLength = baselineSlow ? baselineSlow.end - baselineSlow.start : 0
        let best = -Infinity
        let selected: { site: ArchitecturePlacement; roads: RampRoad[]; strip: NonNullable<ReturnType<typeof fastLanding>> } | undefined
        const tryFit = (trial: ArchitecturePlacement, penalty: number, requireSlow = false) => {
          const { x, y, z, dirX, dirZ } = trial
          if (!Number.isFinite(scoreApproachRunway(s, data, others, x, y, z, dirX, dirZ, !dry, false))) return
          const entry = planRampRoad(data, s, trial, others, -1, 0, false)
          if (!entry || entry.end - entry.start < 32) return
          const slow = planRampRoad(data, s, trial, others, 1, 0, true)
          if (requireSlow && !slow) return
          if (baselineSlow && (!slow || slow.start > baselineSlow.start || slow.end - slow.start < slowLength)) return
          const trialRoads = slow ? [entry, slow] : [entry]
          for (const road of trialRoads) {
            for (let a = road.start; a <= road.end; a += 4) {
              if (reservedRoads.some(r => distanceToRampRoad(size, r, road.ox + road.dx * a, road.oz + road.dz * a) <
                ROAD_FLAT_HALF + ROAD_SHOULDER + data.cell)) return
            }
          }
          const strip = fitAfterApproach(data, s, trial, others, trialRoads, nearbyRoads)
          if (strip && strip.score - penalty > best) {
            best = strip.score - penalty
            selected = { site: trial, roads: trialRoads, strip }
          }
        }
        const heading = Math.atan2(site.dirZ, site.dirX)
        for (let turn = 1; turn < 64; turn++) {
          const angle = heading + turn * Math.PI / 32
          tryFit({ ...site, dirX: Math.cos(angle), dirZ: Math.sin(angle) }, Math.min(turn, 64 - turn) * 0.125)
        }
        // An escarpment or island can leave no safe exit at the original lip.
        // A moved ramp must offer both roads, including any established slow span.
        if (!selected && (baselineSlow || !dry)) {
          const nearby = candidates.map(c => ({
            c, distance: Math.hypot(wrapDelta(c.cx, site.x, size), wrapDelta(c.cz, site.z, size)),
          })).filter(c => c.distance <= 650).sort((a, b) => a.distance - b.distance)
          for (const { c, distance } of nearby) {
            if (c.relief > 3.4 || !clearsDynamic(c, site.radius, 6, size < 1400 ? 115 : 150, site)) continue
            for (let turn = 0; turn < 64; turn++) {
              const angle = turn * Math.PI / 32
              const dirX = Math.cos(angle), dirZ = Math.sin(angle)
              tryFit({ ...site, x: c.cx, y: c.y, z: c.cz, dirX, dirZ }, distance / 50, true)
            }
          }
        }
        if (selected) {
          Object.assign(site, selected.site)
          plans.set(site, selected.roads)
          const strip = selected.strip.extend()
          reserved.set(site, strip)
          gradeSite(site, [...selected.roads, strip])
        } else {
          gradeSite(site, roads)
        }
      }
    }
    for (const site of placed) if (!graded.has(site)) shapeApron(data, site)
    for (const site of placed) {
      if (graded.has(site)) continue
      for (const plan of plans.get(site) ?? []) gradeRampRoad(data, s, plan)
    }
    data.architectures = placed
  },
}
