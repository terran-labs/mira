/**
 * Side-by-side bit-exact parity verification for Wave 45D / Wave 46D `architecturePass`
 * (`src/world/terrain/architectureLayout.ts`, #151).
 *
 * Compares the exact pre-45D reference implementation directly against the live optimized
 * `architecturePass.run` on identical cloned live `TerrainData` across 6 biomes plus an
 * overflow stress fixture (>16 pools and >12 rivers exercising `LIQUID_BIT_POOL_OVERFLOW`
 * and `LIQUID_BIT_RIVER_OVERFLOW`). Zero stored hashes or baseline pins.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wrapCoord, wrapDelta } from '../../shared/wrap'
import { applyPlanet } from '../../src/world/planets'
import { archPierPositions } from '../../src/world/terrain/archLayout'
import {
  ARCH_FOOTPRINT_RADIUS,
  RAMP_LANDING_LIMIT,
  RAMP_ROAD_END_BLEND,
  architecturePass,
  type ArchitectureKind,
  type ArchitecturePlacement,
} from '../../src/world/terrain/architectureLayout'
import { SPAWN_BLEND_RADIUS, defaultPasses, generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { ROAD_CLEARANCE as RIVER_ROAD_CLEARANCE, type LavaPool, type LavaRiver } from '../../src/world/terrain/lava'
import type { MonumentPlacement } from '../../src/world/terrain/monumentLayout'
import { hash2, rng, smoothstep, subSeed } from '../../src/world/terrain/noise'
import { PALETTES } from '../../src/world/terrain/palettes'
import { distanceToPolylineCapped, withinPolyline } from '../../src/world/terrain/raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER, ROAD_WIDTH } from '../../src/world/terrain/roadConstants'
import type { Road } from '../../src/world/terrain/roads'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

// --- Exact pre-45D reference implementation of architecturePass (from ff3477e0a) ---

const REF_PLAN_SEQUENCE: readonly ArchitectureKind[] = [
  'launch-ramp',
  'spine-ramp',
  'launch-ramp',
  'sky-overlook',
  'split-kickers',
  'launch-ramp',
]
const refUnit = (bits: number): number => (bits >>> 0) / 4294967296
const REF_DIRS_16: readonly [number, number][] = Array.from({ length: 16 }, (_, k) => {
  const a = (k / 16) * Math.PI * 2
  return [Math.cos(a), Math.sin(a)]
})
const REF_LAUNCH_RUNWAY_BACK = [10, 18, 28, 40, 54, 70] as const
const REF_LAUNCH_CORRIDOR_FWD = [22, 32, 44, 58, 74, 92, 112, 134, 158, 184, 210] as const
const REF_TWO_WAY_RUNWAY = [12, 24, 38, 56, 78] as const
const REF_LAT_RUNWAY = [-6, 6] as const
const REF_LAT_MID_STRICT = [-11, 11] as const
const REF_LAT_MID_LOOSE = [-9, 9] as const
const REF_LAT_FAR_STRICT = [-14, 14] as const
const REF_LAT_FAR_LOOSE = [-11, 11] as const
const REF_LAUNCH_LANE_OFFSETS = [-9, -4.5, 0, 4.5, 9] as const
const REF_OVERLOOK_D = [28, 48, 74, 106, 144, 184] as const
const REF_OVERLOOK_LAT = [-10, 0, 10] as const
const REF_TWO_WAY_SIGNS = [-1, 1] as const
const REF_TWO_WAY_LAT = [-7, 7] as const
const REF_TWO_WAY_FAR = [96, 132] as const
const REF_RELIEF8_COS = Float64Array.from({ length: 8 }, (_, k) => Math.cos((k / 8) * Math.PI * 2))
const REF_RELIEF8_SIN = Float64Array.from({ length: 8 }, (_, k) => Math.sin((k / 8) * Math.PI * 2))

interface RefPoolCandidate {
  cx: number
  cz: number
  y: number
  ny: number
  relief: number
  roadDist: number
}

function refSampleRoadDist(data: TerrainData, x: number, z: number): number {
  const half = data.size / 2
  const wx = wrapCoord(x, data.size)
  const wz = wrapCoord(z, data.size)
  const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((wx + half) / data.cell)))
  const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((wz + half) / data.cell)))
  return data.roadDist[iz * data.resolution + ix]
}

function refLiquidClear(data: TerrainData, x: number, z: number, pad: number): boolean {
  const size = data.size
  const v = data.layout.volcano
  const lake = data.lava.lake
  if (lake) {
    const dx = wrapDelta(x, lake.x, size), dz = wrapDelta(z, lake.z, size), lim = lake.radius + pad + 18
    if (dx * dx + dz * dz < lim * lim) return false
  }
  {
    const dx = wrapDelta(x, v.x, size), dz = wrapDelta(z, v.z, size), lim = v.calderaRadius * 1.45 + pad + 12
    if (dx * dx + dz * dz < lim * lim) return false
  }
  const pools = data.lava.pools
  for (let i = 0; i < pools.length; i++) {
    const p = pools[i], dx = wrapDelta(x, p.x, size), dz = wrapDelta(z, p.z, size), lim = p.radius + pad
    if (dx * dx + dz * dz < lim * lim) return false
  }
  const rivers = data.lava.rivers
  for (let i = 0; i < rivers.length; i++) {
    const r = rivers[i], b = r.bounds
    if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) continue
    if (withinPolyline(r.points, false, x, z, pad + r.width * 0.5)) return false
  }
  return true
}

function refPoolOrCalderaBlocked(data: TerrainData, x: number, z: number, pad: number): boolean {
  const size = data.size
  const v = data.layout.volcano
  const lake = data.lava.lake
  if (lake) {
    const dx = wrapDelta(x, lake.x, size), dz = wrapDelta(z, lake.z, size), lim = lake.radius + pad
    if (dx * dx + dz * dz < lim * lim) return true
  }
  {
    const dx = wrapDelta(x, v.x, size), dz = wrapDelta(z, v.z, size), lim = v.calderaRadius * 1.35 + pad
    if (dx * dx + dz * dz < lim * lim) return true
  }
  const pools = data.lava.pools
  for (let i = 0; i < pools.length; i++) {
    const p = pools[i], dx = wrapDelta(x, p.x, size), dz = wrapDelta(z, p.z, size), lim = p.radius + pad
    if (dx * dx + dz * dz < lim * lim) return true
  }
  return false
}

function refObstacleInCorridor(
  data: TerrainData,
  placed: readonly ArchitecturePlacement[],
  px: number,
  pz: number,
  margin: number,
): boolean {
  const size = data.size
  const mon = data.monument
  if (mon) {
    const mr = mon.radius + margin, dx = wrapDelta(px, mon.x, size), dz = wrapDelta(pz, mon.z, size)
    if (dx * dx + dz * dz < mr * mr) return true
  }
  const caves = data.caves
  if (caves) {
    for (let i = 0; i < caves.length; i++) {
      const c = caves[i], cr = c.clearRadius + margin, dx = wrapDelta(px, c.x, size), dz = wrapDelta(pz, c.z, size)
      if (dx * dx + dz * dz < cr * cr) return true
    }
  }
  for (let i = 0; i < placed.length; i++) {
    const prev = placed[i], pr = prev.radius + margin, dx = wrapDelta(px, prev.x, size), dz = wrapDelta(pz, prev.z, size)
    if (dx * dx + dz * dz < pr * pr) return true
  }
  return false
}

function referenceArchitecturePass(data: TerrainData): void {
  const s = new HeightSampler(data)
  const nScratch = { x: 0, y: 0, z: 0 }
  const runwayHeightsScratch = new Float64Array(REF_LAUNCH_RUNWAY_BACK.length)

  const footprintRelief = (x: number, z: number, y: number, r: number, wet: boolean): number => {
    let worst = 0
    for (let k = 0; k < 8; k++) {
      const h = s.heightAt(x + REF_RELIEF8_COS[k] * r, z + REF_RELIEF8_SIN[k] * r)
      if (wet && h < 1.2) return Infinity
      const diff = Math.abs(h - y)
      if (diff > worst) worst = diff
    }
    return worst
  }

  const scoreApproachRunway = (
    placed: readonly ArchitecturePlacement[],
    x: number, y: number, z: number, dx: number, dz: number, wet: boolean, strict: boolean,
  ): number => {
    const rx = -dz, rz = dx
    const maxStepGrade = strict ? 0.22 : 0.27
    let prevD = 0, prevH = y, sumDev = 0, count = 0
    for (let i = 0; i < REF_LAUNCH_RUNWAY_BACK.length; i++) {
      const d = REF_LAUNCH_RUNWAY_BACK[i]
      if (!strict && d > 54) break
      const bx = x - dx * d, bz = z - dz * d
      const bh = s.heightAt(bx, bz)
      if (wet && bh < (d <= 28 ? 1.6 : 1.1)) return -Infinity
      if (d <= 20 && (Math.abs(bh - y) > 2.2 || bh > y + 1.6)) return -Infinity
      if (bh < y - 8.5 || bh > y + 6.0) return -Infinity
      if (Math.abs(bh - prevH) / (d - prevD) > maxStepGrade) return -Infinity
      runwayHeightsScratch[i] = bh
      sumDev += Math.abs(bh - y)
      count++
      prevD = d
      prevH = bh
    }
    for (let i = 0; i < count; i++) {
      const d = REF_LAUNCH_RUNWAY_BACK[i]
      const bx = x - dx * d, bz = z - dz * d, bh = runwayHeightsScratch[i]
      if (s.normalAt(bx, bz, nScratch).y < 0.84) return -Infinity
      if (!refLiquidClear(data, bx, bz, 10)) return -Infinity
      if (d >= 18 && refObstacleInCorridor(data, placed, bx, bz, 10)) return -Infinity
      if (d === 18 || d === 40 || d === 70) {
        for (let li = 0; li < 2; li++) {
          const lat = REF_LAT_RUNWAY[li]
          const lh = s.heightAt(bx + rx * lat, bz + rz * lat)
          if (wet && lh < 1.1) return -Infinity
          if (Math.abs(lh - bh) > 2.4) return -Infinity
        }
      }
    }
    const avgDev = count > 0 ? sumDev / count : 0
    return Math.max(0, 14 - avgDev * 2.2)
  }

  const evaluateLaunchForward = (
    placed: readonly ArchitecturePlacement[],
    x: number, y: number, z: number, dx: number, dz: number, wet: boolean, strict: boolean,
  ): number => {
    const rx = -dz, rz = dx
    let minGapH = Infinity, waterMidCount = 0, waterAllCount = 0, farDryCount = 0, landFarSum = 0, landFarN = 0
    for (let i = 0; i < REF_LAUNCH_CORRIDOR_FWD.length; i++) {
      const d = REF_LAUNCH_CORRIDOR_FWD[i]
      const fx = x + dx * d, fz = z + dz * d
      const fh = s.heightAt(fx, fz)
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
      if (d <= 150 && refPoolOrCalderaBlocked(data, fx, fz, 8)) return -Infinity
      if (d <= 120 && refObstacleInCorridor(data, placed, fx, fz, 12)) return -Infinity
      if (d <= 80 && fh < minGapH) minGapH = fh
      if (wet && d >= 24 && d <= 120 && fh < 0.1) waterMidCount++
      if (wet && d >= 24 && d <= 170 && fh < 0.1) waterAllCount++
      if (d >= 65 && d <= 185 && (!wet || fh >= 1.5)) {
        if (s.normalAt(fx, fz, nScratch).y >= 0.85) farDryCount++
      }
      if (d >= 112 && d <= 184) { landFarSum += fh; landFarN++ }
    }
    const gapDrop = Math.max(0, y - minGapH)
    const hasGap = gapDrop >= 3.0
    const latMid = strict ? REF_LAT_MID_STRICT : REF_LAT_MID_LOOSE
    const latFar = strict ? REF_LAT_FAR_STRICT : REF_LAT_FAR_LOOSE
    for (let i = 0; i < REF_LAUNCH_CORRIDOR_FWD.length; i++) {
      const d = REF_LAUNCH_CORRIDOR_FWD[i]
      const lats = d >= 158 ? latFar : latMid
      for (let li = 0; li < 2; li++) {
        const lat = lats[li]
        const px = x + dx * d + rx * lat, pz = z + dz * d + rz * lat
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
    if (wet && waterMidCount >= 2 && farDryCount >= 2) targetBonus = 48 + Math.min(10, waterMidCount * 2)
    else if (gapDrop >= 3.5 && farDryCount >= 2) targetBonus = 34 + Math.min(8, (gapDrop - 3.5) * 0.8)
    else if (wet && waterAllCount >= 3) targetBonus = 22
    else if (landFarN > 0 && y - landFarSum / landFarN >= 4.0) targetBonus = 20
    return targetBonus > 0 && farDryCount > 0 ? targetBonus : -Infinity
  }

  const clearLaunchLane = (x: number, y: number, z: number, dx: number, dz: number): boolean => {
    for (let d = 22; d <= 210; d += 2) {
      for (let oi = 0; oi < 5; oi++) {
        const offset = REF_LAUNCH_LANE_OFFSETS[oi]
        const px = x + dx * d - dz * offset, pz = z + dz * d + dx * offset
        const rise = s.heightAt(px, pz) - y
        if (rise > (d <= 74 ? 2.8 : d <= 158 ? 8.5 : 11)) return false
        if (rise > 2 && s.normalAt(px, pz, nScratch).y < 0.80) return false
      }
    }
    return true
  }

  const orientationClear = (
    placed: readonly ArchitecturePlacement[],
    x: number, y: number, z: number, dx: number, dz: number, kind: ArchitectureKind, wet: boolean, strict: boolean,
  ): number => {
    if (kind === 'launch-ramp') {
      const approach = scoreApproachRunway(placed, x, y, z, dx, dz, wet, strict)
      if (!Number.isFinite(approach)) return -Infinity
      const forward = evaluateLaunchForward(placed, x, y, z, dx, dz, wet, strict)
      if (!Number.isFinite(forward)) return -Infinity
      return approach + forward
    }
    if (kind === 'sky-overlook') {
      const approach = scoreApproachRunway(placed, x, y, z, dx, dz, wet, strict)
      if (!Number.isFinite(approach)) return -Infinity
      const rx = -dz, rz = dx
      let dropSum = 0, dropN = 0
      for (let di = 0; di < REF_OVERLOOK_D.length; di++) {
        const d = REF_OVERLOOK_D[di]
        for (let li = 0; li < 3; li++) {
          const lat = REF_OVERLOOK_LAT[li]
          const fx = x + dx * d + rx * lat, fz = z + dz * d + rz * lat
          const fh = s.heightAt(fx, fz)
          if (fh > y + 6.0) return -Infinity
          if (fh > y + 2.5 && s.normalAt(fx, fz, nScratch).y < 0.80) return -Infinity
          if (lat === 0) { dropSum += y - fh; dropN++ }
        }
      }
      return approach + (dropN > 0 ? (dropSum / dropN) * 0.9 : 0)
    }
    const rx = -dz, rz = dx
    let devSum = 0, devN = 0
    for (let si = 0; si < 2; si++) {
      const sign = REF_TWO_WAY_SIGNS[si]
      let prevD = 0, prevH = y
      for (let di = 0; di < REF_TWO_WAY_RUNWAY.length; di++) {
        const d = REF_TWO_WAY_RUNWAY[di]
        if (!strict && d > 56) break
        const px = x + sign * dx * d, pz = z + sign * dz * d
        const ph = s.heightAt(px, pz)
        if (wet && ph < (d <= 24 ? 1.5 : 1.0)) return -Infinity
        if (d <= 24 && Math.abs(ph - y) > 3.2) return -Infinity
        if (d <= 56 && Math.abs(ph - y) > 5.0) return -Infinity
        if (ph > y + 6.8 || ph < y - 9.0) return -Infinity
        if (Math.abs(ph - prevH) / (d - prevD) > 0.25) return -Infinity
        if (s.normalAt(px, pz, nScratch).y < 0.84) return -Infinity
        if (!refLiquidClear(data, px, pz, 10)) return -Infinity
        if (d >= 24 && refObstacleInCorridor(data, placed, px, pz, 10)) return -Infinity
        for (let li = 0; li < 2; li++) {
          const lat = REF_TWO_WAY_LAT[li]
          const lh = s.heightAt(px + rx * lat, pz + rz * lat)
          if (Math.abs(lh - ph) > 2.8) return -Infinity
        }
        devSum += Math.abs(ph - y)
        devN++
        prevD = d
        prevH = ph
      }
      for (let fi = 0; fi < 2; fi++) {
        const d = REF_TWO_WAY_FAR[fi]
        const fx = x + sign * dx * d, fz = z + sign * dz * d
        const fh = s.heightAt(fx, fz)
        if (fh > y + 8.5) return -Infinity
        if (fh > y + 3.0 && s.normalAt(fx, fz, nScratch).y < 0.80) return -Infinity
      }
    }
    return 12 - (devN > 0 ? (devSum / devN) * 1.4 : 0)
  }

  const shapeApron = (site: ArchitecturePlacement | MonumentPlacement): void => {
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
        const blend = typeof site.kind === 'number'
          ? 1 - smoothstep(site.radius * 0.6, reach, Math.sqrt(dx * dx + dz * dz))
          : (1 - smoothstep(site.radius, reach, along)) * (1 - smoothstep(5, 13, across))
        const period = resolution - 1
        const row = (iz + period) % period, col = (ix + period) % period
        const i = row * resolution + col
        if (heights[i] > 2 && data.roadDist[i] > ROAD_FLAT_HALF) {
          heights[i] += blend * Math.max(-2, Math.min(2, site.y - heights[i]))
          if (row === 0) heights[period * resolution + col] = heights[i]
          if (col === 0) heights[row * resolution + period] = heights[i]
          if (row === 0 && col === 0) heights[heights.length - 1] = heights[i]
        }
      }
    }
  }

  const planRampRoad = (
    site: ArchitecturePlacement, others: ArchitecturePlacement[], direction: number, lane: number, landing: boolean,
  ) => {
    const dx = site.dirX * direction, dz = site.dirZ * direction
    const ox = site.x + site.dirZ * lane, oz = site.z - site.dirX * lane
    const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
    const inner = landing ? 32 : 12
    const limit = landing ? RAMP_LANDING_LIMIT : 80
    const piers = (data.arches ?? []).flatMap(arch => archPierPositions(arch).map(p => ({ ...p, radius: arch.pierRadius })))
    const clear = (dist: number) => {
      const x = ox + dx * dist, z = oz + dz * dist
      if (data.layout.massif && refSampleRoadDist(data, x, z) <= reach) return false
      return (data.settings.dry || s.heightAt(x, z) > 1.5) &&
        refLiquidClear(data, x, z, ROAD_FLAT_HALF) &&
        !data.lava.rivers.some(r => {
          const b = r.bounds, lim = RIVER_ROAD_CLEARANCE + 2
          if (x < b.minX - lim || x > b.maxX + lim || z < b.minZ - lim || z > b.maxZ + lim) return false
          return withinPolyline(r.points, false, x, z, lim)
        }) &&
        !refObstacleInCorridor(data, others, x, z, reach) &&
        !piers.some(p => { const wx = wrapDelta(x, p.x, data.size), wz = wrapDelta(z, p.z, data.size), lim = p.radius + ROAD_FLAT_HALF; return wx * wx + wz * wz < lim * lim }) &&
        !data.layout.spawns.some(p => { const wx = wrapDelta(x, p.x, data.size), wz = wrapDelta(z, p.z, data.size), lim = SPAWN_BLEND_RADIUS + reach; return wx * wx + wz * wz < lim * lim })
    }
    let start = inner
    if (landing) while (start < limit && !clear(start)) start += 4
    if (!clear(start)) return
    const height = (dist: number) => s.heightAt(ox + dx * dist, oz + dz * dist)
    const y0 = landing ? height(start) : site.y
    const flatEnd = start + (landing ? 0 : 8)
    let end = start
    while (end + 4 <= limit && clear(end + 4)) {
      if (Math.abs(height(end + 4) - height(end)) > 1.4) break
      end += 4
    }
    while (end > flatEnd && Math.abs(height(end) - y0) > (end - flatEnd) * 0.13) end -= 4
    if (end <= flatEnd) return
    const y1 = height(end)
    return { ox, oz, dx, dz, start, end, flatEnd, y0, y1, landing }
  }

  const gradeRampRoad = (plan: NonNullable<ReturnType<typeof planRampRoad>>, surface?: Road['surface']): void => {
    const { ox, oz, dx, dz, start, end, flatEnd, y0, y1, landing } = plan
    const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
    const profile = (dist: number) => y0 + (y1 - y0) * smoothstep(flatEnd, end, dist)
    const ax = ox + dx * start, az = oz + dz * start
    const bx = ox + dx * end, bz = oz + dz * end
    const { size, cell, resolution, heights, roadDist } = data
    const half = size / 2, period = resolution - 1
    const first = (a: number, b: number) => Math.floor((Math.min(a, b) - reach + half) / cell)
    const last = (a: number, b: number) => Math.ceil((Math.max(a, b) + reach + half) / cell)
    for (let iz = first(az, bz); iz <= last(az, bz); iz++) {
      for (let ix = first(ax, bx); ix <= last(ax, bx); ix++) {
        const x = ix * cell - half - ox, z = iz * cell - half - oz
        const along = Math.max(start, Math.min(end, x * dx + z * dz))
        const rdx = x - along * dx, rdz = z - along * dz
        const distSq = rdx * rdx + rdz * rdz
        if (distSq >= reach * reach) continue
        const distance = Math.sqrt(distSq)
        const row = (iz + period) % period, col = (ix + period) % period
        const i = row * resolution + col
        if (!data.settings.dry && heights[i] < 1) continue
        const edge = 1 - smoothstep(ROAD_FLAT_HALF, reach, distance)
        const join = smoothstep(ROAD_FLAT_HALF, reach, roadDist[i])
        const ends = surface ? 1 : (1 - smoothstep(end - RAMP_ROAD_END_BLEND, end, along)) * (landing ? smoothstep(start, start + 10, along) : 1)
        heights[i] += (profile(along) - heights[i]) * edge * join * ends
        roadDist[i] = Math.min(roadDist[i], distance)
        if (row === 0 || col === 0) {
          const copy = (to: number) => { heights[to] = heights[i]; roadDist[to] = roadDist[i] }
          if (row === 0) copy(period * resolution + col)
          if (col === 0) copy(row * resolution + period)
          if (row === 0 && col === 0) copy(heights.length - 1)
        }
      }
    }
    const points = []
    for (let dist = start; dist <= end; dist += 4) {
      points.push({ x: ox + dx * dist, y: s.heightAt(ox + dx * dist, oz + dz * dist), z: oz + dz * dist })
    }
    if (surface && (end - start) % 4 !== 0) points.push({ x: bx, y: s.heightAt(bx, bz), z: bz })
    data.roads.push({ ...(surface && { surface }), kind: surface ? 'plain' : 'ramp', width: ROAD_WIDTH, closed: false, points, fords: [] })
  }

  const L = data.layout
  const look = Math.max(0, Math.min(PALETTES.length - 1, Math.round(data.settings.look)))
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
      const ux = Math.cos(a), uz = Math.sin(a)
      let added = 0
      for (let r = L.islandRadius * 0.58; r <= L.islandRadius * 1.15 && added < 4; r += 26) {
        const cx = wrapCoord(L.volcano.x + ux * r, size)
        const cz = wrapCoord(L.volcano.z + uz * r, size)
        const h = s.heightAt(cx, cz)
        if (h < 2.2 || h > 22) continue
        const outH = s.heightAt(cx + ux * 45, cz + uz * 45)
        if (outH < 0.6) { rawPool.push([cx, cz]); added++ }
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

  const roadBoxes = data.roads.map(road => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (const p of road.points) {
      if (p.x < minX) minX = p.x
      if (p.x > maxX) maxX = p.x
      if (p.z < minZ) minZ = p.z
      if (p.z > maxZ) maxZ = p.z
    }
    return { road, minX, maxX, minZ, maxZ }
  })

  const exactRoadDist = (cx: number, cz: number, cap: number): number => {
    const rd = refSampleRoadDist(data, cx, cz)
    if (rd < 22) return rd
    let best = Infinity
    for (let r = 0; r < roadBoxes.length; r++) {
      const rb = roadBoxes[r]
      const lim = best < cap ? best : cap
      if (cx < rb.minX - lim || cx > rb.maxX + lim || cz < rb.minZ - lim || cz > rb.maxZ + lim) continue
      const d = distanceToPolylineCapped(rb.road.points, rb.road.closed, cx, cz, lim)
      if (d < best) best = d
    }
    return best
  }

  const candidates: RefPoolCandidate[] = []
  const preRoadMin = ROAD_FLAT_HALF + minBaseRadius + 6
  for (let i = 0; i < rawPool.length; i++) {
    const [cx, cz] = rawPool[i]
    if (refSampleRoadDist(data, cx, cz) < 22) continue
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
    if (!refLiquidClear(data, cx, cz, minBaseRadius + 14)) continue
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
    const relief = footprintRelief(cx, cz, y, 15.5, !dry)
    if (relief > 4.8) continue
    const roadDist = exactRoadDist(cx, cz, 56)
    if (roadDist < preRoadMin) continue
    candidates.push({ cx, cz, y, ny, relief, roadDist })
  }

  const clearsDynamic = (cand: RefPoolCandidate, radius: number, roadMargin: number, spacing: number): boolean => {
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
          const pdx = wrapDelta(prev.x, sp.x, size), pdz = wrapDelta(prev.z, sp.z, size)
          if (pdx * pdx + pdz * pdz < spawnClusterRadius * spawnClusterRadius) return false
        }
      }
    }
    if (!refLiquidClear(data, cx, cz, radius + 14)) return false
    if (mon) {
      const mr = mon.radius + radius + 34
      const dx = wrapDelta(cx, mon.x, size), dz = wrapDelta(cz, mon.z, size)
      if (dx * dx + dz * dz < mr * mr) return false
    }
    for (const prev of placed) {
      const dx = wrapDelta(cx, prev.x, size), dz = wrapDelta(cz, prev.z, size)
      if (dx * dx + dz * dz < spacing * spacing) return false
    }
    return true
  }

  const orientCaches: Map<number, Float64Array>[] = Array.from({ length: 6 }, () => new Map())
  const launchLaneCache = new Uint8Array(candidates.length * 16)
  const orientFamilyIdx = (kind: ArchitectureKind, strict: boolean): number =>
    (kind === 'launch-ramp' ? 0 : kind === 'sky-overlook' ? 2 : 4) + (strict ? 1 : 0)
  const invalidateNear = (px: number, pz: number): void => {
    const lim2 = 200 * 200
    for (let ci = 0; ci < candidates.length; ci++) {
      const c = candidates[ci]
      const dx = wrapDelta(c.cx, px, size), dz = wrapDelta(c.cz, pz, size)
      if (dx * dx + dz * dz <= lim2) {
        for (let f = 0; f < 6; f++) orientCaches[f].delete(ci)
      }
    }
  }

  const findBest = (kind: ArchitectureKind, slotIdx: number, strict: boolean): ArchitecturePlacement | null => {
    const baseR = ARCH_FOOTPRINT_RADIUS[kind]
    const scale = 0.94 + refUnit(hash2(slotIdx, seed, 907)) * 0.14
    const radius = Math.round(baseR * scale)
    const minNy = strict ? 0.90 : 0.85
    const maxRelief = kind === 'sky-overlook' ? (strict ? 3.8 : 4.8) : (strict ? 2.5 : 3.4)
    const roadMargin = strict ? 10 : 6
    const spacing = strict ? (size < 1400 ? 150 : 240) : (size < 1400 ? 115 : 150)
    const cache = orientCaches[orientFamilyIdx(kind, strict)]
    let bestScore = -Infinity
    let best: ArchitecturePlacement | null = null

    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]
      if (c.ny < minNy || c.relief > maxRelief) continue
      if (!clearsDynamic(c, radius, roadMargin, spacing)) continue
      let scores = cache.get(i)
      if (!scores) {
        scores = new Float64Array(16)
        for (let di = 0; di < 16; di++) {
          const d = REF_DIRS_16[di]
          scores[di] = orientationClear(placed, c.cx, c.y, c.cz, d[0], d[1], kind, !dry, strict)
        }
        cache.set(i, scores)
      }
      let bestDir: [number, number] | null = null
      let bestOrient = -Infinity
      const rotOffset = hash2(i, slotIdx, seed) & 15
      for (let k = 0; k < 16; k++) {
        const di = (k + rotOffset) & 15
        const sc = scores[di]
        if (sc > bestOrient) {
          const d = REF_DIRS_16[di]
          if (kind === 'launch-ramp') {
            const lk = (i << 4) | di
            let ok = launchLaneCache[lk]
            if (ok === 0) {
              ok = clearLaunchLane(c.cx, c.y, c.cz, d[0], d[1]) ? 2 : 1
              launchLaneCache[lk] = ok
            }
            if (ok !== 2) continue
          }
          bestOrient = sc
          bestDir = d
        }
      }
      if (!bestDir || !Number.isFinite(bestOrient)) continue
      const d0 = Math.hypot(wrapDelta(c.cx, pad0.x, size), wrapDelta(c.cz, pad0.z, size))
      const discoverBonus = slotIdx === 0 ? smoothstep(750, 280, d0) * 4 : 0
      const flatBonus = (c.ny - minNy) * 18
      const jitter = refUnit(hash2(i, seed, 919 + slotIdx)) * 3.0
      let spawnDisks = 0
      for (const sp of L.spawns) {
        const sdx = wrapDelta(c.cx, sp.x, size), sdz = wrapDelta(c.cz, sp.z, size)
        if (sdx * sdx + sdz * sdz < spawnClusterRadius * spawnClusterRadius) spawnDisks++
      }
      const clusterPenalty = spawnDisks > 1 ? (spawnDisks - 1) * 4 : 0
      const score = bestOrient + discoverBonus + flatBonus + jitter - clusterPenalty
      if (score > bestScore) {
        const site: ArchitecturePlacement = {
          x: c.cx, y: c.y, z: c.cz, dirX: bestDir[0], dirZ: bestDir[1], kind, look, radius, scale,
          seed: (subSeed(data.seed, 250 + slotIdx * 17) ^ hash2(i, slotIdx, 0x9e3779b9)) >>> 0,
        }
        const offset = kind === 'split-kickers' ? 5.8 * scale : 0
        const roads = []
        if (kind !== 'chevron-arcade') {
          const entry = planRampRoad(site, placed, -1, -offset, false)
          if (!entry || entry.end - entry.start < 32) continue
          roads.push(entry)
          if (kind === 'spine-ramp' || kind === 'split-kickers') {
            const reverse = planRampRoad(site, placed, 1, offset, false)
            if (!reverse || reverse.end - reverse.start < 32) continue
            roads.push(reverse)
          } else if (kind === 'launch-ramp') {
            const landing = planRampRoad(site, placed, 1, 0, true)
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

  const fallbackKinds: readonly ArchitectureKind[] = ['launch-ramp', 'sky-overlook', 'spine-ramp', 'split-kickers']
  for (let slot = 0; slot < targetCount; slot++) {
    const kind = REF_PLAN_SEQUENCE[slot % REF_PLAN_SEQUENCE.length]
    let pick = findBest(kind, slot, true) ?? findBest(kind, slot, false)
    if (!pick) {
      for (const alt of fallbackKinds) {
        if (alt === kind) continue
        pick = findBest(alt, slot, true) ?? findBest(alt, slot, false)
        if (pick) break
      }
    }
    if (pick) {
      placed.push(pick)
      invalidateNear(pick.x, pick.z)
    }
  }

  if (mon) shapeApron(mon)
  for (const site of placed) shapeApron(site)
  for (const site of placed) {
    for (const plan of plans.get(site) ?? []) gradeRampRoad(plan)
  }
  data.architectures = placed
}

function clonePreArchData(src: TerrainData): TerrainData {
  return {
    ...src,
    heights: src.heights.slice(),
    roadDist: src.roadDist.slice(),
    roads: src.roads.slice(),
    architectures: (src.architectures ?? []).slice(),
  }
}

function floatBits(arr: Float32Array): Uint32Array {
  return new Uint32Array(arr.buffer, arr.byteOffset, arr.byteLength >>> 2)
}

function assertSideBySideParity(preArch: TerrainData, label: string): void {
  const refData = clonePreArchData(preArch)
  const fastData = clonePreArchData(preArch)
  referenceArchitecturePass(refData)
  architecturePass.run(fastData)

  expect(fastData.architectures, `${label} architectures`).toEqual(refData.architectures)
  expect(fastData.roads, `${label} roads`).toEqual(refData.roads)
  expect(floatBits(fastData.heights), `${label} heights bits`).toEqual(floatBits(refData.heights))
  expect(floatBits(fastData.roadDist), `${label} roadDist bits`).toEqual(floatBits(refData.roadDist))
}

describe('Wave 45D/46D architecturePass side-by-side bit-exact parity (#151)', () => {
  const saved = params.snapshot('all')
  const allPasses = defaultPasses()
  const preArchPasses = allPasses.slice(0, allPasses.indexOf(architecturePass))

  afterEach(() => {
    params.applySnapshot(saved)
    applyPlanet('archipelago', 4)
  })

  it('matches referenceArchitecturePass bit-for-bit across 6 live biomes', () => {
    for (const biome of ['archipelago', 'swamp', 'alpine', 'ares', 'volcanic', 'obsidian'] as const) {
      applyPlanet(biome, 4)
      const preArch = generateTerrain(4, currentTerrainSettings(), { passes: preArchPasses })
      assertSideBySideParity(preArch, biome)
    }
  })

  it('matches referenceArchitecturePass bit-for-bit under LiquidGrid pool (>16) and river (>12) overflow', () => {
    applyPlanet('volcanic', 4)
    const base = generateTerrain(4, currentTerrainSettings(), { passes: preArchPasses })
    const extraPools: LavaPool[] = base.lava.pools.slice()
    for (let i = extraPools.length; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2
      const r = 240 + (i % 4) * 130
      extraPools.push({ x: Math.cos(a) * r, z: Math.sin(a) * r, radius: 18 + (i % 5) * 4, surface: 12 })
    }
    const extraRivers: LavaRiver[] = base.lava.rivers.slice()
    for (let i = extraRivers.length; i < 15; i++) {
      const a = (i / 15) * Math.PI * 2 + 0.17
      const c = Math.cos(a), sn = Math.sin(a)
      const p0 = { x: c * 180, y: 20, z: sn * 180 }
      const p1 = { x: c * 420 - sn * 60, y: 12, z: sn * 420 + c * 60 }
      const p2 = { x: c * 680 + sn * 50, y: 6, z: sn * 680 - c * 50 }
      const points = [p0, p1, p2]
      const pool: LavaPool = { x: p2.x, z: p2.z, radius: 16, surface: 6 }
      extraRivers.push({
        points,
        width: 12 + (i % 3) * 4,
        pool,
        drops: [],
        bounds: {
          minX: Math.min(p0.x, p1.x, p2.x),
          maxX: Math.max(p0.x, p1.x, p2.x),
          minZ: Math.min(p0.z, p1.z, p2.z),
          maxZ: Math.max(p0.z, p1.z, p2.z),
        },
      })
    }
    expect(extraPools.length).toBe(20)
    expect(extraRivers.length).toBe(15)
    const overflowData: TerrainData = {
      ...base,
      lava: { ...base.lava, pools: extraPools, rivers: extraRivers },
    }
    assertSideBySideParity(overflowData, 'volcanic-overflow-20pools-15rivers')
  })
})
