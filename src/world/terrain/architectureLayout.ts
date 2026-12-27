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
import { TURN_GENTLE, TURN_HAIRPIN, distanceToPolylineCapped, normalize2, steer, withinPolyline } from './raster'
import { MAX_GRADE, ROAD_FLAT_HALF, ROAD_SHOULDER, ROAD_WIDTH } from './roadConstants'
import { poolLayoutDiscs, ROAD_CLEARANCE as RIVER_ROAD_CLEARANCE } from './lava'
import { archPierPositions } from './archLayout'
import { LOOK_GLACIAL, PLANET_ROAD_SURFACES } from './routeSurface'
import { PALETTES } from './palettes'
import { isLegacyAlpineSave } from './alpineValley'
import { nearCavern } from './caves/cavernLayout'
import { spaceBaseDiscs } from '../architecture/baseFootprint'
import { finalizeRoads, recordBaselineTerrain, type Road, type RoadPoint } from './roads'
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
const LAT_RUNWAY = [-6, 6] as const
const LAT_MID_STRICT = [-11, 11] as const
const LAT_MID_LOOSE = [-9, 9] as const
const LAT_FAR_STRICT = [-14, 14] as const
const LAT_FAR_LOOSE = [-11, 11] as const
const LAUNCH_LANE_OFFSETS = [-9, -4.5, 0, 4.5, 9] as const
const OVERLOOK_D = [28, 48, 74, 106, 144, 184] as const
const TWO_WAY_SIGNS = [-1, 1] as const
const TWO_WAY_LAT = [-7, 7] as const
const TWO_WAY_FAR = [96, 132] as const
const RELIEF8_COS = Float64Array.from({ length: 8 }, (_, k) => Math.cos((k / 8) * Math.PI * 2))
const RELIEF8_SIN = Float64Array.from({ length: 8 }, (_, k) => Math.sin((k / 8) * Math.PI * 2))
const runwayHeightsScratch = new Float64Array(LAUNCH_RUNWAY_BACK.length)
const corridorHeightsScratch = new Float64Array(LAUNCH_CORRIDOR_FWD.length)
const twoWayHeightsScratch = new Float64Array(TWO_WAY_RUNWAY.length * 2)
const twoWayFarScratch = new Float64Array(TWO_WAY_FAR.length * 2)
const overlookHeightsScratch = new Float64Array(OVERLOOK_D.length)

const nScratch = { x: 0, y: 0, z: 0 }

const LIQUID_GRID_DIM = 64
const LIQUID_GRID_MASK = LIQUID_GRID_DIM - 1
const LIQUID_GRID_MAX_PAD = 48
const LIQUID_BIT_LAKE = 1 << 0
const LIQUID_BIT_VOLCANO = 1 << 1
const LIQUID_BIT_POOL_OVERFLOW = 1 << 2
const LIQUID_POOL_SHIFT = 3
const LIQUID_POOL_INLINE = 16 // bits 3..18
const LIQUID_POOL_MASK = ((1 << LIQUID_POOL_INLINE) - 1) << LIQUID_POOL_SHIFT
const LIQUID_BIT_RIVER_OVERFLOW = 1 << 19
const LIQUID_RIVER_SHIFT = 20
const LIQUID_RIVER_INLINE = 12 // bits 20..31
const LIQUID_RIVER_MASK = (((1 << LIQUID_RIVER_INLINE) - 1) << LIQUID_RIVER_SHIFT) | LIQUID_BIT_RIVER_OVERFLOW
const LIQUID_NO_RIVER_MASK = LIQUID_BIT_LAKE | LIQUID_BIT_VOLCANO | LIQUID_BIT_POOL_OVERFLOW | LIQUID_POOL_MASK

interface LiquidGrid {
  readonly size: number
  readonly half: number
  readonly invCellW: number
  readonly cellMask: Uint32Array
  readonly poolX: Float64Array
  readonly poolZ: Float64Array
  readonly poolR: Float64Array
}

interface ArchPier {
  readonly x: number
  readonly z: number
  readonly radius: number
}

function markWrappedBox(
  cellMask: Uint32Array,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  half: number,
  invCellW: number,
  bit: number,
): void {
  let ix0 = Math.floor((minX + half) * invCellW)
  let ix1 = Math.floor((maxX + half) * invCellW)
  if (ix1 - ix0 >= LIQUID_GRID_DIM) { ix0 = 0; ix1 = LIQUID_GRID_DIM - 1 }
  let iz0 = Math.floor((minZ + half) * invCellW)
  let iz1 = Math.floor((maxZ + half) * invCellW)
  if (iz1 - iz0 >= LIQUID_GRID_DIM) { iz0 = 0; iz1 = LIQUID_GRID_DIM - 1 }
  for (let iz = iz0; iz <= iz1; iz++) {
    const row = (iz & LIQUID_GRID_MASK) * LIQUID_GRID_DIM
    for (let ix = ix0; ix <= ix1; ix++) {
      cellMask[row + (ix & LIQUID_GRID_MASK)] |= bit
    }
  }
}

function buildLiquidGrid(data: TerrainData): LiquidGrid {
  const size = data.size
  const half = size * 0.5
  const invCellW = LIQUID_GRID_DIM / size
  const cellMask = new Uint32Array(LIQUID_GRID_DIM * LIQUID_GRID_DIM)

  const lake = data.lava.lake
  if (lake) {
    const r = lake.radius + LIQUID_GRID_MAX_PAD + 18 + 1e-6
    const wx = wrapCoord(lake.x, size)
    const wz = wrapCoord(lake.z, size)
    markWrappedBox(cellMask, wx - r, wx + r, wz - r, wz + r, half, invCellW, LIQUID_BIT_LAKE)
  }

  const v = data.layout.volcano
  {
    const r = v.calderaRadius * 1.45 + LIQUID_GRID_MAX_PAD + 12 + 1e-6
    const wx = wrapCoord(v.x, size)
    const wz = wrapCoord(v.z, size)
    markWrappedBox(cellMask, wx - r, wx + r, wz - r, wz + r, half, invCellW, LIQUID_BIT_VOLCANO)
  }

  const pools = poolLayoutDiscs(data)
  const poolCount = pools.length
  const poolX = new Float64Array(poolCount)
  const poolZ = new Float64Array(poolCount)
  const poolR = new Float64Array(poolCount)
  for (let i = 0; i < poolCount; i++) {
    const p = pools[i]
    poolX[i] = p.x
    poolZ[i] = p.z
    poolR[i] = p.radius
    const r = p.radius + LIQUID_GRID_MAX_PAD + 1e-6
    const wx = wrapCoord(p.x, size)
    const wz = wrapCoord(p.z, size)
    const bit = i < LIQUID_POOL_INLINE ? (1 << (LIQUID_POOL_SHIFT + i)) : LIQUID_BIT_POOL_OVERFLOW
    markWrappedBox(cellMask, wx - r, wx + r, wz - r, wz + r, half, invCellW, bit)
  }

  const rivers = data.lava.rivers
  for (let i = 0; i < rivers.length; i++) {
    const r = rivers[i]
    const pts = r.points
    if (pts.length < 2) continue
    const pad = LIQUID_GRID_MAX_PAD + r.width * 0.5 + 1e-6
    const bit = i < LIQUID_RIVER_INLINE ? (1 << (LIQUID_RIVER_SHIFT + i)) : LIQUID_BIT_RIVER_OVERFLOW
    for (let s = 0; s < pts.length - 1; s++) {
      const a = pts[s]
      const b = pts[s + 1]
      const minX = (a.x < b.x ? a.x : b.x) - pad
      const maxX = (a.x > b.x ? a.x : b.x) + pad
      const minZ = (a.z < b.z ? a.z : b.z) - pad
      const maxZ = (a.z > b.z ? a.z : b.z) + pad
      markWrappedBox(cellMask, minX, maxX, minZ, maxZ, half, invCellW, bit)
    }
  }

  return { size, half, invCellW, cellMask, poolX, poolZ, poolR }
}

interface PoolCandidate {
  cx: number
  cz: number
  y: number
  ny: number
  relief: number
  roadDist: number
  discoverBonus: number
  clusterPenalty: number
  minSpawnDistSq: number
  nearSpawnMask: number
  monDistSq: number
}

function sampleRoadDist(data: TerrainData, x: number, z: number): number {
  const half = data.size / 2
  const wx = wrapCoord(x, data.size)
  const wz = wrapCoord(z, data.size)
  const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((wx + half) / data.cell)))
  const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((wz + half) / data.cell)))
  return data.roadDist[iz * data.resolution + ix]
}

function liquidClear(data: TerrainData, x: number, z: number, pad: number, grid: LiquidGrid | null = null): boolean {
  const size = data.size
  if (grid && pad <= LIQUID_GRID_MAX_PAD) {
    const half = grid.half
    const wx = x >= -half && x < half ? x : wrapCoord(x, size)
    const wz = z >= -half && z < half ? z : wrapCoord(z, size)
    const m = grid.cellMask[((Math.floor((wz + half) * grid.invCellW) & LIQUID_GRID_MASK) << 6) | (Math.floor((wx + half) * grid.invCellW) & LIQUID_GRID_MASK)]
    if (m === 0) return true
    if ((m & LIQUID_BIT_LAKE) !== 0) {
      const lake = data.lava.lake!
      const dx = wrapDelta(x, lake.x, size), dz = wrapDelta(z, lake.z, size), lim = lake.radius + pad + 18
      if (dx * dx + dz * dz < lim * lim) return false
    }
    if ((m & LIQUID_BIT_VOLCANO) !== 0) {
      const v = data.layout.volcano
      const dx = wrapDelta(x, v.x, size), dz = wrapDelta(z, v.z, size), lim = v.calderaRadius * 1.45 + pad + 12
      if (dx * dx + dz * dz < lim * lim) return false
    }
    let pm = (m & LIQUID_POOL_MASK) >>> LIQUID_POOL_SHIFT
    if (pm !== 0) {
      const poolX = grid.poolX, poolZ = grid.poolZ, poolR = grid.poolR
      while (pm !== 0) {
        const lsb = pm & -pm
        const i = 31 - Math.clz32(lsb)
        pm ^= lsb
        const dx = wrapDelta(x, poolX[i], size), dz = wrapDelta(z, poolZ[i], size), lim = poolR[i] + pad
        if (dx * dx + dz * dz < lim * lim) return false
      }
    }
    if ((m & LIQUID_BIT_POOL_OVERFLOW) !== 0) {
      const poolX = grid.poolX, poolZ = grid.poolZ, poolR = grid.poolR
      for (let i = LIQUID_POOL_INLINE; i < poolX.length; i++) {
        const dx = wrapDelta(x, poolX[i], size), dz = wrapDelta(z, poolZ[i], size), lim = poolR[i] + pad
        if (dx * dx + dz * dz < lim * lim) return false
      }
    }
    if ((m & LIQUID_RIVER_MASK) !== 0) {
      const rivers = data.lava.rivers
      let rm = m >>> LIQUID_RIVER_SHIFT
      while (rm !== 0) {
        const lsb = rm & -rm
        const i = 31 - Math.clz32(lsb)
        rm ^= lsb
        const r = rivers[i], b = r.bounds
        if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) continue
        if (withinPolyline(r.points, false, x, z, pad + r.width * 0.5)) return false
      }
      if ((m & LIQUID_BIT_RIVER_OVERFLOW) !== 0) {
        for (let i = LIQUID_RIVER_INLINE; i < rivers.length; i++) {
          const r = rivers[i], b = r.bounds
          if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) continue
          if (withinPolyline(r.points, false, x, z, pad + r.width * 0.5)) return false
        }
      }
    }
    return true
  }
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
  const pools = poolLayoutDiscs(data)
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

function poolOrCalderaBlocked(data: TerrainData, x: number, z: number, pad: number, grid: LiquidGrid | null = null): boolean {
  const size = data.size
  if (grid && pad <= LIQUID_GRID_MAX_PAD) {
    const half = grid.half
    const wx = x >= -half && x < half ? x : wrapCoord(x, size)
    const wz = z >= -half && z < half ? z : wrapCoord(z, size)
    const m = grid.cellMask[((Math.floor((wz + half) * grid.invCellW) & LIQUID_GRID_MASK) << 6) | (Math.floor((wx + half) * grid.invCellW) & LIQUID_GRID_MASK)] & LIQUID_NO_RIVER_MASK
    if (m === 0) return false
    if ((m & LIQUID_BIT_LAKE) !== 0) {
      const lake = data.lava.lake!
      const dx = wrapDelta(x, lake.x, size), dz = wrapDelta(z, lake.z, size), lim = lake.radius + pad
      if (dx * dx + dz * dz < lim * lim) return true
    }
    if ((m & LIQUID_BIT_VOLCANO) !== 0) {
      const v = data.layout.volcano
      const dx = wrapDelta(x, v.x, size), dz = wrapDelta(z, v.z, size), lim = v.calderaRadius * 1.35 + pad
      if (dx * dx + dz * dz < lim * lim) return true
    }
    let pm = (m & LIQUID_POOL_MASK) >>> LIQUID_POOL_SHIFT
    if (pm !== 0) {
      const poolX = grid.poolX, poolZ = grid.poolZ, poolR = grid.poolR
      while (pm !== 0) {
        const lsb = pm & -pm
        const i = 31 - Math.clz32(lsb)
        pm ^= lsb
        const dx = wrapDelta(x, poolX[i], size), dz = wrapDelta(z, poolZ[i], size), lim = poolR[i] + pad
        if (dx * dx + dz * dz < lim * lim) return true
      }
    }
    if ((m & LIQUID_BIT_POOL_OVERFLOW) !== 0) {
      const poolX = grid.poolX, poolZ = grid.poolZ, poolR = grid.poolR
      for (let i = LIQUID_POOL_INLINE; i < poolX.length; i++) {
        const dx = wrapDelta(x, poolX[i], size), dz = wrapDelta(z, poolZ[i], size), lim = poolR[i] + pad
        if (dx * dx + dz * dz < lim * lim) return true
      }
    }
    return false
  }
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
  const pools = poolLayoutDiscs(data)
  for (let i = 0; i < pools.length; i++) {
    const p = pools[i], dx = wrapDelta(x, p.x, size), dz = wrapDelta(z, p.z, size), lim = p.radius + pad
    if (dx * dx + dz * dz < lim * lim) return true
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

function footprintRelief(s: HeightSampler, x: number, z: number, y: number, r: number, wet: boolean): number {
  let worst = 0
  for (let k = 0; k < 8; k++) {
    const h = s.heightAt(x + RELIEF8_COS[k] * r, z + RELIEF8_SIN[k] * r)
    if (wet && h < 1.2) return Infinity
    const diff = Math.abs(h - y)
    if (diff > worst) worst = diff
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
  poolGrid: LiquidGrid | null,
): number {
  const rx = -dz
  const rz = dx
  const maxStepGrade = strict ? 0.22 : 0.27
  let prevD = 0
  let prevH = y
  let sumDev = 0
  let count = 0
  const heights = runwayHeightsScratch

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

  // Lateral height & normal checks before liquid/obstacle corridor scans.
  for (let i = 0; i < count; i++) {
    const d = LAUNCH_RUNWAY_BACK[i]
    const bx = x - dx * d
    const bz = z - dz * d
    const bh = heights[i]
    if (d === 18 || d === 40 || d === 70) {
      for (let li = 0; li < 2; li++) {
        const lat = LAT_RUNWAY[li]
        const lh = s.heightAt(bx + rx * lat, bz + rz * lat)
        if (wet && lh < 1.1) return -Infinity
        if (Math.abs(lh - bh) > 2.4) return -Infinity
      }
    }
    if (s.normalAt(bx, bz, nScratch).y < 0.84) return -Infinity
  }

  for (let i = 0; i < count; i++) {
    const d = LAUNCH_RUNWAY_BACK[i]
    const bx = x - dx * d
    const bz = z - dz * d
    if (!liquidClear(data, bx, bz, 10, poolGrid)) return -Infinity
    if (d >= 18 && obstacleInCorridor(data, placed, bx, bz, 10)) return -Infinity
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
  poolGrid: LiquidGrid | null,
): number {
  const rx = -dz
  const rz = dx

  // 1. Centerline height pass first: reject close cliff walls before normals, liquid, or lateral samples.
  let minGapH = Infinity
  let waterMidCount = 0
  let waterAllCount = 0
  let farDryCount = 0
  let landFarSum = 0
  let landFarN = 0
  const centerHeights = corridorHeightsScratch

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

    if (d <= 80 && fh < minGapH) minGapH = fh
    if (wet && d >= 24 && d <= 120 && fh < 0.1) waterMidCount++
    if (wet && d >= 24 && d <= 170 && fh < 0.1) waterAllCount++
    if (d >= 112 && d <= 184) {
      landFarSum += fh
      landFarN++
    }
  }

  // 2. Count farDryCount & evaluate targetBonus BEFORE touching lateral samples (pure centerline result).
  for (let i = 0; i < LAUNCH_CORRIDOR_FWD.length; i++) {
    const d = LAUNCH_CORRIDOR_FWD[i]
    if (d >= 65 && d <= 185 && (!wet || centerHeights[i] >= 1.5)) {
      if (s.normalAt(x + dx * d, z + dz * d, nScratch).y >= 0.85) farDryCount++
    }
  }

  const gapDrop = Math.max(0, y - minGapH)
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
  if (!(targetBonus > 0 && farDryCount > 0)) return -Infinity

  // 3. Centerline pool/caldera and obstacle clearance.
  for (let i = 0; i < LAUNCH_CORRIDOR_FWD.length; i++) {
    const d = LAUNCH_CORRIDOR_FWD[i]
    if (d > 150) break
    const fx = x + dx * d
    const fz = z + dz * d
    if (poolOrCalderaBlocked(data, fx, fz, 8, poolGrid)) return -Infinity
    if (d <= 120 && obstacleInCorridor(data, placed, fx, fz, 12)) return -Infinity
  }

  // 4. Lateral corridor clearance (+/-11 m mid, +/-14 m far).
  const hasGap = gapDrop >= 3.0
  const latMid = strict ? LAT_MID_STRICT : LAT_MID_LOOSE
  const latFar = strict ? LAT_FAR_STRICT : LAT_FAR_LOOSE

  for (let i = 0; i < LAUNCH_CORRIDOR_FWD.length; i++) {
    const d = LAUNCH_CORRIDOR_FWD[i]
    const lats = d >= 158 ? latFar : latMid
    for (let li = 0; li < 2; li++) {
      const lat = lats[li]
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

  return targetBonus
}

function clearLaunchLane(s: HeightSampler, x: number, y: number, z: number, dx: number, dz: number): boolean {
  // Coarse-first universal conjunction: check stride-12 center & outer edges first to reject blocked lanes early.
  for (let d = 22; d <= 210; d += 12) {
    const maxRise = d <= 74 ? 2.8 : d <= 158 ? 8.5 : 11
    for (let k = 0; k < 3; k++) {
      const offset = LAUNCH_LANE_OFFSETS[k === 0 ? 2 : k === 1 ? 0 : 4]
      const px = x + dx * d - dz * offset
      const pz = z + dz * d + dx * offset
      const rise = s.heightAt(px, pz) - y
      if (rise > maxRise) return false
      if (rise > 2 && s.normalAt(px, pz, nScratch).y < 0.80) return false
    }
  }
  for (let d = 22; d <= 210; d += 2) {
    const maxRise = d <= 74 ? 2.8 : d <= 158 ? 8.5 : 11
    const coarseRow = (d - 22) % 12 === 0
    for (let oi = 0; oi < 5; oi++) {
      if (coarseRow && (oi === 0 || oi === 2 || oi === 4)) continue
      const offset = LAUNCH_LANE_OFFSETS[oi]
      const px = x + dx * d - dz * offset
      const pz = z + dz * d + dx * offset
      const rise = s.heightAt(px, pz) - y
      if (rise > maxRise) return false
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
  poolGrid: LiquidGrid | null,
): number {
  if (kind === 'launch-ramp') {
    const approach = scoreApproachRunway(s, data, placed, x, y, z, dx, dz, wet, strict, poolGrid)
    if (!Number.isFinite(approach)) return -Infinity
    const forward = evaluateLaunchForward(s, data, placed, x, y, z, dx, dz, wet, strict, poolGrid)
    if (!Number.isFinite(forward)) return -Infinity
    return approach + forward
  }

  if (kind === 'sky-overlook') {
    const approach = scoreApproachRunway(s, data, placed, x, y, z, dx, dz, wet, strict, poolGrid)
    if (!Number.isFinite(approach)) return -Infinity
    const rx = -dz
    const rz = dx
    let dropSum = 0
    let dropN = 0
    // Centerline heights first before lateral checks; dropSum accumulates in exact di=0..5 order.
    for (let di = 0; di < OVERLOOK_D.length; di++) {
      const d = OVERLOOK_D[di]
      const fx = x + dx * d
      const fz = z + dz * d
      const fh = s.heightAt(fx, fz)
      if (fh > y + 6.0) return -Infinity
      if (fh > y + 2.5 && s.normalAt(fx, fz, nScratch).y < 0.80) return -Infinity
      overlookHeightsScratch[di] = fh
    }
    for (let di = 0; di < OVERLOOK_D.length; di++) {
      const d = OVERLOOK_D[di]
      for (let li = 0; li < 2; li++) {
        const lat = li === 0 ? -10 : 10
        const fx = x + dx * d + rx * lat
        const fz = z + dz * d + rz * lat
        const fh = s.heightAt(fx, fz)
        if (fh > y + 6.0) return -Infinity
        if (fh > y + 2.5 && s.normalAt(fx, fz, nScratch).y < 0.80) return -Infinity
      }
      dropSum += y - overlookHeightsScratch[di]
      dropN++
    }
    return approach + (dropN > 0 ? (dropSum / dropN) * 0.9 : 0)
  }

  // Two-way structures: spine-ramp, chevron-arcade, split-kickers.
  // Pass 1: cheap centerline heights + grades + far heights on both sides before normals/liquid/laterals.
  const rx = -dz
  const rz = dx
  const runwayLen = strict ? TWO_WAY_RUNWAY.length : 4 // TWO_WAY_RUNWAY[4] is 78 > 56
  for (let si = 0; si < 2; si++) {
    const sign = TWO_WAY_SIGNS[si]
    const base = si * TWO_WAY_RUNWAY.length
    let prevD = 0
    let prevH = y
    for (let di = 0; di < runwayLen; di++) {
      const d = TWO_WAY_RUNWAY[di]
      const ph = s.heightAt(x + sign * dx * d, z + sign * dz * d)
      if (wet && ph < (d <= 24 ? 1.5 : 1.0)) return -Infinity
      if (d <= 24 && Math.abs(ph - y) > 3.2) return -Infinity
      if (d <= 56 && Math.abs(ph - y) > 5.0) return -Infinity
      if (ph > y + 6.8 || ph < y - 9.0) return -Infinity
      if (Math.abs(ph - prevH) / (d - prevD) > 0.25) return -Infinity
      twoWayHeightsScratch[base + di] = ph
      prevD = d
      prevH = ph
    }
    const farBase = si * 2
    for (let fi = 0; fi < 2; fi++) {
      const d = TWO_WAY_FAR[fi]
      const fh = s.heightAt(x + sign * dx * d, z + sign * dz * d)
      if (fh > y + 8.5) return -Infinity
      twoWayFarScratch[farBase + fi] = fh
    }
  }

  // Pass 2: lateral heights and normals on survivors before liquid/obstacle corridor scans.
  for (let si = 0; si < 2; si++) {
    const sign = TWO_WAY_SIGNS[si]
    const base = si * TWO_WAY_RUNWAY.length
    for (let di = 0; di < runwayLen; di++) {
      const d = TWO_WAY_RUNWAY[di]
      const px = x + sign * dx * d
      const pz = z + sign * dz * d
      const ph = twoWayHeightsScratch[base + di]
      for (let li = 0; li < 2; li++) {
        const lat = TWO_WAY_LAT[li]
        const lh = s.heightAt(px + rx * lat, pz + rz * lat)
        if (Math.abs(lh - ph) > 2.8) return -Infinity
      }
      if (s.normalAt(px, pz, nScratch).y < 0.84) return -Infinity
    }
    const farBase = si * 2
    for (let fi = 0; fi < 2; fi++) {
      if (twoWayFarScratch[farBase + fi] > y + 3.0) {
        const d = TWO_WAY_FAR[fi]
        if (s.normalAt(x + sign * dx * d, z + sign * dz * d, nScratch).y < 0.80) return -Infinity
      }
    }
  }

  // Pass 3: liquid & obstacle checks + exact-order devSum accumulation.
  let devSum = 0
  let devN = 0
  for (let si = 0; si < 2; si++) {
    const sign = TWO_WAY_SIGNS[si]
    const base = si * TWO_WAY_RUNWAY.length
    for (let di = 0; di < runwayLen; di++) {
      const d = TWO_WAY_RUNWAY[di]
      const px = x + sign * dx * d
      const pz = z + sign * dz * d
      if (!liquidClear(data, px, pz, 10, poolGrid)) return -Infinity
      if (d >= 24 && obstacleInCorridor(data, placed, px, pz, 10)) return -Infinity
      devSum += Math.abs(twoWayHeightsScratch[base + di] - y)
      devN++
    }
  }
  return 12 - (devN > 0 ? (devSum / devN) * 1.4 : 0)
}

function shapeApron(
  data: TerrainData,
  site: ArchitecturePlacement | MonumentPlacement,
  snapshot?: CellSnapshot,
): void {
  const { cell, size, resolution, heights, roadDist } = data
  const reach = site.radius + 10
  const half = size / 2
  const low = (v: number) => Math.floor((v + half - reach) / cell)
  const high = (v: number) => Math.ceil((v + half + reach) / cell)
  const writeCell = (idx: number, nextH: number) => {
    if (snapshot) {
      const existing = snapshot.get(idx)
      if (!existing) snapshot.set(idx, { prevH: heights[idx], prevD: roadDist[idx], writtenH: nextH })
      else existing.writtenH = nextH
    }
    heights[idx] = nextH
  }
  for (let iz = low(site.z); iz <= high(site.z); iz++) {
    for (let ix = low(site.x); ix <= high(site.x); ix++) {
      const dx = ix * cell - half - site.x, dz = iz * cell - half - site.z
      const along = Math.abs(dx * site.dirX + dz * site.dirZ)
      const across = Math.abs(dx * site.dirZ - dz * site.dirX)
      const blend = typeof site.kind === "number"
        ? 1 - smoothstep(site.radius * 0.6, reach, Math.sqrt(dx * dx + dz * dz))
        : (1 - smoothstep(site.radius, reach, along)) * (1 - smoothstep(5, 13, across))
      const period = resolution - 1
      const row = (iz + period) % period, col = (ix + period) % period
      const i = row * resolution + col
      // Round cross slopes without filling coastal water or cutting through a nearby road.
      if (heights[i] > 2 && roadDist[i] > ROAD_FLAT_HALF) {
        const nextH = heights[i] + blend * Math.max(-2, Math.min(2, site.y - heights[i]))
        writeCell(i, nextH)
        if (row === 0) writeCell(period * resolution + col, nextH)
        if (col === 0) writeCell(row * resolution + period, nextH)
        if (row === 0 && col === 0) writeCell(heights.length - 1, nextH)
      }
    }
  }
}

/** Grade a straight run on the existing heightfield. Its road centreline also
 * feeds paint, surface grip, map rendering and the vegetation exclusion mask. */
function planRampRoad(data: TerrainData, sampler: HeightSampler, site: ArchitecturePlacement,
  others: ArchitecturePlacement[], direction: number, lane: number, landing: boolean,
  poolGrid: LiquidGrid | null = null, precomputedPiers?: readonly ArchPier[]) {
  const dx = site.dirX * direction, dz = site.dirZ * direction
  const ox = site.x + site.dirZ * lane, oz = site.z - site.dirX * lane
  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
  const inner = landing ? 32 : 12
  const limit = landing ? RAMP_LANDING_LIMIT : 80
  const piers = precomputedPiers ?? (data.arches ?? []).flatMap(arch => archPierPositions(arch).map(p => ({ ...p, radius: arch.pierRadius })))
  const clear = (dist: number) => {
    const x = ox + dx * dist, z = oz + dz * dist
    // The switchbacks cut deep benches. A runway parallel to their shoulder
    // cannot grade that same ground to a second, conflicting height.
    if (data.layout.massif && sampleRoadDist(data, x, z) <= reach) return false
    return (data.settings.dry || sampler.heightAt(x, z) > 1.5) &&
      liquidClear(data, x, z, ROAD_FLAT_HALF, poolGrid) &&
      !data.lava.rivers.some(r => {
        const b = r.bounds, lim = RIVER_ROAD_CLEARANCE + 2
        if (x < b.minX - lim || x > b.maxX + lim || z < b.minZ - lim || z > b.maxZ + lim) return false
        return withinPolyline(r.points, false, x, z, lim)
      }) &&
      !obstacleInCorridor(data, others, x, z, reach) &&
      !piers.some(p => { const wx = wrapDelta(x, p.x, data.size), wz = wrapDelta(z, p.z, data.size), lim = p.radius + ROAD_FLAT_HALF; return wx * wx + wz * wz < lim * lim }) &&
      !data.layout.spawns.some(p => { const wx = wrapDelta(x, p.x, data.size), wz = wrapDelta(z, p.z, data.size), lim = SPAWN_BLEND_RADIUS + reach; return wx * wx + wz * wz < lim * lim })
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

type CellSnapshot = Map<number, { prevH: number; prevD: number; writtenH: number }>

function gradeRampRoad(
  data: TerrainData,
  sampler: HeightSampler,
  plan: NonNullable<ReturnType<typeof planRampRoad>>,
  surface?: Road['surface'],
  connectedEnd = false,
  snapshot?: CellSnapshot,
): Road {
  const { ox, oz, dx, dz, start, end, flatEnd, y0, y1, landing } = plan
  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
  const profile = (dist: number) => y0 + (y1 - y0) * smoothstep(flatEnd, end, dist)
  const ax = ox + dx * start, az = oz + dz * start
  const bx = ox + dx * end, bz = oz + dz * end
  const { size, cell, resolution, heights, roadDist } = data
  const half = size / 2, period = resolution - 1
  const first = (a: number, b: number) => Math.floor((Math.min(a, b) - reach + half) / cell)
  const last = (a: number, b: number) => Math.ceil((Math.max(a, b) + reach + half) / cell)
  const recordWrite = (idx: number, nextH: number, nextD: number) => {
    if (snapshot) {
      let rec = snapshot.get(idx)
      if (!rec) {
        rec = { prevH: heights[idx], prevD: roadDist[idx], writtenH: nextH }
        snapshot.set(idx, rec)
      } else {
        rec.writtenH = nextH
      }
    }
    heights[idx] = nextH
    roadDist[idx] = nextD
  }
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
      const ends = surface || connectedEnd
        ? (landing ? smoothstep(start, start + 10, along) : 1)
        : (1 - smoothstep(end - RAMP_ROAD_END_BLEND, end, along)) * (landing ? smoothstep(start, start + 10, along) : 1)
      const nextH = heights[i] + (profile(along) - heights[i]) * edge * join * ends
      const nextD = Math.min(roadDist[i], distance)
      recordWrite(i, nextH, nextD)
      // The last row and column duplicate the first in Rapier's wrapped heightfield.
      if (row === 0 || col === 0) {
        if (row === 0) recordWrite(period * resolution + col, nextH, nextD)
        if (col === 0) recordWrite(row * resolution + period, nextH, nextD)
        if (row === 0 && col === 0) recordWrite(heights.length - 1, nextH, nextD)
      }
    }
  }
  const points = []
  for (let dist = start; dist <= end; dist += 4) {
    points.push({ x: ox + dx * dist, y: sampler.heightAt(ox + dx * dist, oz + dz * dist), z: oz + dz * dist })
  }
  if (surface && (end - start) % 4 !== 0) {
    points.push({ x: bx, y: sampler.heightAt(bx, bz), z: bz })
  }
  const road: Road = { ...(surface && { surface }), kind: surface ? 'plain' : 'ramp', width: ROAD_WIDTH, closed: false, points, fords: [] }
  data.roads.push(road)
  return road
}

const CONN_STEP = 4
const TURN_MEDIUM: readonly [number, number] = [0.9838436927881214, 0.17902957342582418]
const CONN_ANGLES: readonly [number, number][] = [
  [1, 0],
  [0.9135454576426009, 0.40673664307580015],
  [0.9135454576426009, -0.40673664307580015],
  [0.6691306063588582, 0.7431448254773941],
  [0.6691306063588582, -0.7431448254773941],
  [0.30901699437494745, 0.9510565162951535],
  [0.30901699437494745, -0.9510565162951535],
  [-0.10452846326765333, 0.9945218953682733],
  [-0.10452846326765333, -0.9945218953682733],
  [-0.5, 0.8660254037844386],
  [-0.5, -0.8660254037844386],
]

function profileConnector(pts: RoadPoint[], startY: number, endY: number): void {
  const n = pts.length
  if (n < 2) return
  const y = new Float64Array(n)
  const buf = new Float64Array(n)
  for (let i = 0; i < n; i++) y[i] = pts[i].y
  // Tent filter matches roads.ts profile() so connector vertical curvature stays smooth.
  const W = 6
  for (let pass = 0; pass < 3; pass++) {
    y[0] = startY
    y[n - 1] = endY
    for (let i = 0; i < n; i++) {
      if (i === 0 || i === n - 1) { buf[i] = y[i]; continue }
      let sum = 0, wSum = 0
      for (let k = -W; k <= W; k++) {
        const j = i + k < 0 ? 0 : i + k >= n ? n - 1 : i + k
        const w = W + 1 - (k < 0 ? -k : k)
        sum += y[j] * w
        wSum += w
      }
      buf[i] = sum / wSum
    }
    for (let i = 0; i < n; i++) y[i] = buf[i]
  }
  const maxConnGrade = MAX_GRADE * 0.90
  const edgeLim = new Float64Array(n - 1)
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x, dz = pts[i + 1].z - pts[i].z
    edgeLim[i] = maxConnGrade * Math.sqrt(dx * dx + dz * dz)
  }
  const enforce = () => {
    y[0] = startY
    for (let i = 1; i < n; i++) {
      const lim = edgeLim[i - 1]
      if (y[i] > y[i - 1] + lim) y[i] = y[i - 1] + lim
      else if (y[i] < y[i - 1] - lim) y[i] = y[i - 1] - lim
    }
    y[n - 1] = endY
    for (let i = n - 2; i >= 0; i--) {
      const lim = edgeLim[i]
      if (y[i] > y[i + 1] + lim) y[i] = y[i + 1] + lim
      else if (y[i] < y[i + 1] - lim) y[i] = y[i + 1] - lim
    }
    for (let i = 1; i < n; i++) {
      const lim = edgeLim[i - 1]
      if (y[i] > y[i - 1] + lim) y[i] = y[i - 1] + lim
      else if (y[i] < y[i - 1] - lim) y[i] = y[i - 1] - lim
    }
  }
  for (let outer = 0; outer < 3; outer++) {
    enforce()
    for (let pass = 0; pass < 4; pass++) {
      buf[0] = y[0]
      buf[n - 1] = y[n - 1]
      for (let i = 1; i < n - 1; i++) buf[i] = 0.25 * y[i - 1] + 0.5 * y[i] + 0.25 * y[i + 1]
      for (let i = 0; i < n; i++) y[i] = buf[i]
    }
  }
  enforce()
  for (let i = 0; i < n; i++) pts[i].y = y[i]
}

/**
 * Trace a graded terrain-following continuation from the outer end of a ramp runway
 * smoothly into the existing road network (or a specified target point for island loops),
 * so ramp runways never terminate in bare terrain or box canyons (#1325, #1324).
 */
function planRampConnector(
  data: TerrainData,
  sampler: HeightSampler,
  fromPt: RoadPoint,
  fromDirX: number,
  fromDirZ: number,
  site: ArchitecturePlacement,
  others: readonly ArchitecturePlacement[],
  poolGrid: LiquidGrid | null,
  piers: readonly ArchPier[],
  targetRoads: readonly { points: readonly RoadPoint[]; closed: boolean }[],
  explicitGoal?: RoadPoint,
): RoadPoint[] | null {
  const half = data.size * 0.5
  const dry = data.settings.dry > 0
  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
  const siteClearSq = (site.radius + ROAD_FLAT_HALF + 2) ** 2
  const spawnClearR = 125
  const spawnClearR2 = spawnClearR * spawnClearR
  // Keep dry Mars connectors above the -65 m Martian ocean basins (keeps wet & dry Mars identical).
  const minCenterY = dry ? -62.0 : 1.8
  const minEdgeY = dry ? -62.5 : 1.3
  const caves = data.caves ?? []
  const spaceBases = data.spaceBases ?? []
  const caverns = data.caverns ?? []

  const clearOfSpawns = (x: number, z: number): boolean => {
    for (let i = 0; i < data.layout.spawns.length; i++) {
      const p = data.layout.spawns[i]
      const wx = wrapDelta(x, p.x, data.size), wz = wrapDelta(z, p.z, data.size)
      if (wx * wx + wz * wz < spawnClearR2) return false
    }
    return true
  }

  const spaceBaseClearDiscs: { x: number; z: number; r2: number }[] = []
  for (let i = 0; i < spaceBases.length; i++) {
    const sb = spaceBases[i]
    for (const d of spaceBaseDiscs(sb)) {
      const lim = d.r + reach + 14
      spaceBaseClearDiscs.push({ x: d.x, z: d.z, r2: lim * lim })
    }
    if (sb.featured) {
      const flim = 32 + reach
      spaceBaseClearDiscs.push({ x: sb.featured.x, z: sb.featured.z, r2: flim * flim })
      const slim = 28 + reach
      const slim2 = slim * slim
      for (let j = 0; j < sb.featured.spots.length; j++) {
        const sp = sb.featured.spots[j]
        spaceBaseClearDiscs.push({ x: sp.x, z: sp.z, r2: slim2 })
      }
    }
  }

  const clearOfWorldLandmarks = (x: number, z: number): boolean => {
    for (let i = 0; i < spaceBaseClearDiscs.length; i++) {
      const disc = spaceBaseClearDiscs[i]
      const wx = wrapDelta(x, disc.x, data.size), wz = wrapDelta(z, disc.z, data.size)
      if (wx * wx + wz * wz < disc.r2) return false
    }
    for (let i = 0; i < caverns.length; i++) {
      const c = caverns[i]
      const cr = c.clearRadius + reach + (c.yetiSanctuary ? 36 : 20)
      const cx = wrapDelta(x, c.centreX, data.size), cz = wrapDelta(z, c.centreZ, data.size)
      if (cx * cx + cz * cz < cr * cr) {
        if (c.yetiSanctuary) return false
        if (nearCavern(data, x, z, reach + 24)) return false
      }
      // Keep clear of entry and exit cave mouth aprons so connectors never build a cliff before a mouth.
      const emx = c.x - c.dirX * c.apron, emz = c.z - c.dirZ * c.apron
      const elim = c.apron + reach + 26
      const ex = wrapDelta(x, emx, data.size), ez = wrapDelta(z, emz, data.size)
      if (ex * ex + ez * ez < elim * elim) return false
      if (c.through) {
        const ea = c.exitApron ?? c.apron
        const xmx = c.x + c.dirX * (c.length + ea), xmz = c.z + c.dirZ * (c.length + ea)
        const xlim = ea + reach + 26
        const xx = wrapDelta(x, xmx, data.size), xz = wrapDelta(z, xmz, data.size)
        if (xx * xx + xz * xz < xlim * xlim) return false
      }
      if (c.yetiSanctuary) {
        const hlim = 48 + reach
        const hx = wrapDelta(x, c.yetiSanctuary.hearthX, data.size), hz = wrapDelta(z, c.yetiSanctuary.hearthZ, data.size)
        if (hx * hx + hz * hz < hlim * hlim) return false
      }
    }
    return true
  }

  // Check if fromPt already lands within road width of a target road (clear of arrival sightline).
  if (!explicitGoal && clearOfSpawns(fromPt.x, fromPt.z) && clearOfWorldLandmarks(fromPt.x, fromPt.z)) {
    let nearD = Infinity
    let nearPt: RoadPoint | null = null
    for (const tr of targetRoads) {
      for (let i = 0; i < tr.points.length; i++) {
        const p = tr.points[i]
        if (!clearOfSpawns(p.x, p.z) || !clearOfWorldLandmarks(p.x, p.z)) continue
        const d = Math.hypot(p.x - fromPt.x, p.z - fromPt.z)
        if (d < nearD) { nearD = d; nearPt = p }
      }
    }
    if (nearPt && nearD <= ROAD_WIDTH) {
      return nearD < 1 ? [] : [fromPt, { ...nearPt }]
    }
  }

  const clearOfStreams = (x: number, z: number): boolean => {
    const cell = data.cell
    const rivers = data.lava.rivers
    for (let i = 0; i < rivers.length; i++) {
      const r = rivers[i]
      const b = r.bounds
      const lim = Math.max(RIVER_ROAD_CLEARANCE + 2, reach + r.width * 0.5 + cell + 2)
      if (x >= b.minX - lim && x <= b.maxX + lim && z >= b.minZ - lim && z <= b.maxZ + lim) {
        if (withinPolyline(r.points, false, x, z, lim)) return false
      }
      if (r.source) {
        const sLim = reach + r.source.radius + cell + 2
        const wx = wrapDelta(x, r.source.x, data.size), wz = wrapDelta(z, r.source.z, data.size)
        if (wx * wx + wz * wz < sLim * sLim) return false
      }
    }
    const pools = data.lava.pools
    for (let i = 0; i < pools.length; i++) {
      const p = pools[i]
      const pLim = reach + p.radius + cell + 2
      const wx = wrapDelta(x, p.x, data.size), wz = wrapDelta(z, p.z, data.size)
      if (wx * wx + wz * wz < pLim * pLim) return false
    }
    return true
  }

  // Gather ranked candidate goals on targetRoads (prefer valley-floor joins within 520 m).
  const goals: { pt: RoadPoint; score: number }[] = []
  if (explicitGoal) {
    goals.push({ pt: explicitGoal, score: 0 })
  } else {
    const raw: { pt: RoadPoint; dist: number; score: number }[] = []
    for (const tr of targetRoads) {
      const step = tr.points.length > 60 ? 4 : 2
      for (let i = 0; i < tr.points.length; i += step) {
        const p = tr.points[i]
        if (Math.abs(p.x) > half - 24 || Math.abs(p.z) > half - 24) continue
        if (!clearOfSpawns(p.x, p.z) || !clearOfWorldLandmarks(p.x, p.z) || !clearOfStreams(p.x, p.z)) continue
        if (p.y < minCenterY) continue
        const dx = p.x - fromPt.x, dz = p.z - fromPt.z
        const dist = Math.hypot(dx, dz)
        if (dist < 14 || dist > 860) continue
        const dy = Math.abs(p.y - fromPt.y)
        if (dy > dist * (MAX_GRADE * 0.85)) continue
        const align = (dx * fromDirX + dz * fromDirZ) / dist
        // Prefer the shortest clean join to the road network with a light forward-corridor preference.
        const score = dist * (1.08 - 0.12 * align) + dy * 2.5
        raw.push({ pt: p, dist, score })
      }
    }
    raw.sort((a, b) => a.score - b.score)
    for (const cand of raw) {
      if (goals.every(g => Math.hypot(g.pt.x - cand.pt.x, g.pt.z - cand.pt.z) > 65)) {
        goals.push({ pt: cand.pt, score: cand.score })
        if (goals.length >= 8) break
      }
    }
  }
  if (goals.length === 0) return null

  // Precompute bounding boxes for targetRoads so findEarlySnap and clearStep skip distant roads in O(1).
  const targetBoxes: {
    road: { points: readonly RoadPoint[]; closed: boolean }
    minX: number; maxX: number; minZ: number; maxZ: number
    isExtra: boolean
  }[] = []
  for (let ti = 0; ti < targetRoads.length; ti++) {
    const tr = targetRoads[ti]
    const pts = tr.points
    if (pts.length === 0) continue
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]
      if (p.x < minX) minX = p.x
      if (p.x > maxX) maxX = p.x
      if (p.z < minZ) minZ = p.z
      if (p.z > maxZ) maxZ = p.z
    }
    targetBoxes.push({ road: tr, minX, maxX, minZ, maxZ, isExtra: tr !== data.roads[ti] })
  }
  const extraTargetBoxes = targetBoxes.filter(b => b.isExtra)
  const extraTargetClear = reach + ROAD_FLAT_HALF

  const clearStep = (x: number, z: number, stepIdx: number, nearGoal: boolean): boolean => {
    if (Math.abs(x) > half - 12 || Math.abs(z) > half - 12) return false
    if (!clearOfSpawns(x, z) || !clearOfWorldLandmarks(x, z)) return false
    const h = sampler.heightAt(x, z)
    if (h < minCenterY) return false
    // Keep both sides of the flat carriageway clear of water and Martian ocean basins.
    if (sampler.heightAt(x + 6, z) < minEdgeY || sampler.heightAt(x - 6, z) < minEdgeY
        || sampler.heightAt(x, z + 6) < minEdgeY || sampler.heightAt(x, z - 6) < minEdgeY) return false
    if (!liquidClear(data, x, z, ROAD_FLAT_HALF, poolGrid)) return false
    if (!clearOfStreams(x, z)) return false
    // Keep well clear of spring caves so cavernPass can carve spring-outlet caves cleanly.
    for (let ci = 0; ci < caves.length; ci++) {
      const c = caves[ci]
      const lim = c.clearRadius + reach + 20
      const wx = wrapDelta(x, c.x, data.size), wz = wrapDelta(z, c.z, data.size)
      if (wx * wx + wz * wz < lim * lim) return false
    }
    if (stepIdx >= 4 && !nearGoal) {
      // Do not skim along an existing road's shoulder at a mismatched elevation.
      if (sampleRoadDist(data, x, z) <= reach) return false
      const sdx = x - site.x, sdz = z - site.z
      if (sdx * sdx + sdz * sdz < siteClearSq) return false
      if (obstacleInCorridor(data, others, x, z, reach)) return false
      if (piers.some(p => {
        const wx = wrapDelta(x, p.x, data.size), wz = wrapDelta(z, p.z, data.size)
        const lim = p.radius + ROAD_FLAT_HALF
        return wx * wx + wz * wz < lim * lim
      })) return false
      // Also avoid skimming earlier committed ramp connectors before snapping to them.
      for (let ti = 0; ti < extraTargetBoxes.length; ti++) {
        const tb = extraTargetBoxes[ti]
        if (x < tb.minX - extraTargetClear || x > tb.maxX + extraTargetClear
            || z < tb.minZ - extraTargetClear || z > tb.maxZ + extraTargetClear) continue
        if (withinPolyline(tb.road.points, tb.road.closed, x, z, extraTargetClear)) return false
      }
    }
    return true
  }

  const findEarlySnap = (x: number, z: number, curY: number): RoadPoint | null => {
    if (explicitGoal) return null
    let bestD = 14
    let hit: RoadPoint | null = null
    for (let ti = 0; ti < targetBoxes.length; ti++) {
      const tb = targetBoxes[ti]
      if (x < tb.minX - bestD || x > tb.maxX + bestD || z < tb.minZ - bestD || z > tb.maxZ + bestD) continue
      const pts = tb.road.points
      for (let i = 0; i < pts.length; i += 2) {
        const p = pts[i]
        const dx = p.x - x, dz = p.z - z
        if (dx * dx + dz * dz >= bestD * bestD) continue
        if (!clearOfSpawns(p.x, p.z) || !clearOfWorldLandmarks(p.x, p.z) || !clearOfStreams(p.x, p.z)) continue
        const d = Math.sqrt(dx * dx + dz * dz)
        if (d < bestD && Math.abs(p.y - curY) <= Math.min(2.0, d * 0.16)) {
          bestD = d
          hit = p
        }
      }
    }
    return hit
  }

  for (const { pt: goal } of goals) {
    const pts: RoadPoint[] = [{ ...fromPt }]
    let px = fromPt.x, pz = fromPt.z, curY = fromPt.y
    let hx = fromDirX, hz = fromDirZ
    let reached: RoadPoint | null = null
    let divSteps = 0

    for (let step = 0; step < 220; step++) {
      const toX = goal.x - px, toZ = goal.z - pz
      const distGoal = Math.hypot(toX, toZ)
      if (distGoal < 18) {
        reached = goal
        pts.push({ ...goal })
        break
      }
      if (step >= 5) {
        const snap = findEarlySnap(px, pz, curY)
        if (snap) {
          reached = snap
          pts.push({ ...snap })
          break
        }
      }

      const gx = toX / distGoal, gz = toZ / distGoal
      const behind = gx * hx + gz * hz < 0.25 && distGoal < 140
      const turn = distGoal < 56 || behind ? TURN_HAIRPIN : distGoal < 120 ? TURN_MEDIUM : TURN_GENTLE
      let bestScore = -Infinity
      let bestHx = 0, bestHz = 0, bestNx = 0, bestNz = 0

      for (let ai = 0; ai < CONN_ANGLES.length; ai++) {
        const [ca, sa] = CONN_ANGLES[ai]
        const cdx = gx * ca - gz * sa
        const cdz = gx * sa + gz * ca
        const [nhx, nhz] = steer(hx, hz, cdx, cdz, turn)
        const nx = px + nhx * CONN_STEP
        const nz = pz + nhz * CONN_STEP
        const nearGoal = Math.hypot(nx - goal.x, nz - goal.z) < 28
        if (!clearStep(nx, nz, step, nearGoal)) continue

        // Avoid self-crossing earlier segments of this connector.
        let selfHit = false
        for (let j = 0; j < pts.length - 12; j++) {
          const d2 = (nx - pts[j].x) ** 2 + (nz - pts[j].z) ** 2
          if (d2 < 24 * 24) { selfHit = true; break }
        }
        if (selfHit) continue

        const nh = sampler.heightAt(nx, nz)
        const lx = px + nhx * 16, lz = pz + nhz * 16
        const lh = Math.abs(lx) < half - 16 && Math.abs(lz) < half - 16 ? sampler.heightAt(lx, lz) : nh
        const dh = Math.abs(lh - curY)
        const excess = dh > 16 * 0.14 ? dh - 16 * 0.14 : 0
        const wallPen = dh > 20 ? 120 + (dh - 20) * 5 : 0
        const stepJump = Math.abs(nh - curY) > 4 ? 35 : 0
        const score = (cdx * gx + cdz * gz) * 10 + (nhx * hx + nhz * hz) * 3.5 - excess * 2.4 - wallPen - stepJump
        if (score > bestScore) {
          bestScore = score
          bestHx = nhx; bestHz = nhz; bestNx = nx; bestNz = nz
        }
      }

      if (bestScore === -Infinity) break
      hx = bestHx; hz = bestHz; px = bestNx; pz = bestNz
      const gHere = sampler.heightAt(px, pz)
      const stepLim = 0.17 * CONN_STEP
      const diff = gHere - curY
      curY += diff > stepLim ? stepLim : diff < -stepLim ? -stepLim : diff
      if (Math.abs(curY - gHere) > 22) {
        divSteps++
        if (divSteps > 5) break
      } else {
        divSteps = 0
      }
      pts.push({ x: px, y: gHere, z: pz })
    }

    if (!reached || pts.length < 3) continue
    // Smooth horizontal plan while keeping both endpoints pinned.
    const n = pts.length
    const nxArr = new Float64Array(n)
    const nzArr = new Float64Array(n)
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < n; i++) {
        if (i === 0 || i === n - 1) { nxArr[i] = pts[i].x; nzArr[i] = pts[i].z; continue }
        nxArr[i] = 0.2 * pts[i - 1].x + 0.6 * pts[i].x + 0.2 * pts[i + 1].x
        nzArr[i] = 0.2 * pts[i - 1].z + 0.6 * pts[i].z + 0.2 * pts[i + 1].z
      }
      for (let i = 0; i < n; i++) { pts[i].x = nxArr[i]; pts[i].z = nzArr[i] }
    }
    for (let i = 1; i < n - 1; i++) pts[i].y = sampler.heightAt(pts[i].x, pts[i].z)
    profileConnector(pts, fromPt.y, reached.y)

    // Strict geometric & curvature validation before accepting (stay on valley floors).
    let valid = true
    if (Math.abs(pts[0].y - fromPt.y) > 0.45 || Math.abs(pts[n - 1].y - reached.y) > 0.45) valid = false
    for (let i = 0; valid && i < n; i++) {
      const p = pts[i]
      if (p.y < minCenterY) { valid = false; break }
      if (i > 0 && i < n - 1) {
        if (Math.abs(p.x) > half - 12 || Math.abs(p.z) > half - 12) { valid = false; break }
        if (!clearOfSpawns(p.x, p.z) || !clearOfWorldLandmarks(p.x, p.z)) { valid = false; break }
        if (Math.abs(p.y - sampler.heightAt(p.x, p.z)) > 14.0) { valid = false; break }
        if (!liquidClear(data, p.x, p.z, ROAD_FLAT_HALF, poolGrid)) { valid = false; break }
        if (!clearOfStreams(p.x, p.z)) { valid = false; break }
      }
      if (i > 0) {
        const q = pts[i - 1]
        if (!clearOfStreams((p.x + q.x) * 0.5, (p.z + q.z) * 0.5)) { valid = false; break }
        const ds = Math.hypot(p.x - q.x, p.z - q.z)
        if (ds < 1e-4 || Math.abs(p.y - q.y) > (MAX_GRADE + 1e-3) * ds) { valid = false; break }
      }
      if (i >= 2 && i + 2 < n) {
        const d0 = Math.hypot(p.x - pts[i - 2].x, p.z - pts[i - 2].z)
        const d1 = Math.hypot(pts[i + 2].x - p.x, pts[i + 2].z - p.z)
        if (d0 >= 1 && d1 >= 1) {
          const g0 = (p.y - pts[i - 2].y) / d0
          const g1 = (pts[i + 2].y - p.y) / d1
          if (Math.abs(g1 - g0) > 0.115) { valid = false; break }
        }
      }
    }
    if (valid) return pts
  }
  return null
}

type RampRoadPlan = NonNullable<ReturnType<typeof planRampRoad>>

/** Build the centerline polyline for a straight ramp runway plan. */
function runwayPolyline(plan: RampRoadPlan): RoadPoint[] {
  const { ox, oz, dx, dz, start, end, flatEnd, y0, y1 } = plan
  const pts: RoadPoint[] = []
  for (let dist = start; dist <= end; dist += 4) {
    const y = y0 + (y1 - y0) * smoothstep(flatEnd, end, dist)
    pts.push({ x: ox + dx * dist, y, z: oz + dz * dist })
  }
  return pts
}

/**
 * Grade all straight runways and curved connectors of one architecture site together in a
 * single transactional pass (iterating segment-first over each segment's local reach box):
 * applies heights/roadDist once, validates collider grade & cross-slope, commits the emitted
 * roads on success, and restores overwritten cells on failure (#1325).
 */
function tryApplySiteRoads(
  data: TerrainData,
  sampler: HeightSampler,
  runways: readonly RampRoadPlan[],
  connectors: readonly RoadPoint[][],
): boolean {
  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
  const r2 = reach * reach
  const { size, cell, resolution, heights, roadDist } = data
  const half = size * 0.5
  const invCell = 1 / cell
  const period = resolution - 1
  const shoulderBlend = Math.min(ROAD_SHOULDER, Math.SQRT2 * cell)
  const minCellH = data.settings.dry ? -63.5 : 1

  const allPolys: { pts: RoadPoint[]; isRunway: boolean; landing: boolean; start: number }[] = [
    ...runways.map(r => ({ pts: runwayPolyline(r), isRunway: true, landing: r.landing, start: r.start })),
    ...connectors.filter(c => c.length >= 2).map(pts => ({ pts, isRunway: false, landing: false, start: 0 })),
  ]
  if (allPolys.length === 0) return true

  // Segment-first rasterization: visit only each segment's local reach rectangle (~36 cells/seg)
  // instead of scanning every segment against the site's full bounding box.
  const best = new Map<number, { row: number; col: number; d2: number; targetY: number; ends: number }>()
  for (let pi = 0; pi < allPolys.length; pi++) {
    const poly = allPolys[pi]
    const pts = poly.pts
    const isLandingRunway = poly.isRunway && poly.landing
    for (let s = 0; s < pts.length - 1; s++) {
      const a = pts[s], b = pts[s + 1]
      const ax = a.x, az = a.z, bx = b.x, bz = b.z
      const minX = ax < bx ? ax : bx, maxX = ax > bx ? ax : bx
      const minZ = az < bz ? az : bz, maxZ = az > bz ? az : bz
      const ix0 = Math.floor((minX - reach + half) * invCell)
      const ix1 = Math.ceil((maxX + reach + half) * invCell)
      const iz0 = Math.floor((minZ - reach + half) * invCell)
      const iz1 = Math.ceil((maxZ + reach + half) * invCell)
      const dx = bx - ax, dz = bz - az
      const len2 = dx * dx + dz * dz
      const invLen2 = len2 > 0 ? 1 / len2 : 0
      const dy = b.y - a.y
      for (let iz = iz0; iz <= iz1; iz++) {
        const wz = iz * cell - half
        const zDot = (wz - az) * dz
        const row = ((iz % period) + period) % period
        const rowBase = row * resolution
        for (let ix = ix0; ix <= ix1; ix++) {
          const wx = ix * cell - half
          let t = invLen2 > 0 ? ((wx - ax) * dx + zDot) * invLen2 : 0
          t = t < 0 ? 0 : t > 1 ? 1 : t
          const px = ax + dx * t - wx, pz = az + dz * t - wz
          const d2 = px * px + pz * pz
          if (d2 >= r2) continue
          const col = ((ix % period) + period) % period
          const i = rowBase + col
          if (heights[i] < minCellH) continue
          const cur = best.get(i)
          if (!cur || d2 < cur.d2) {
            const targetY = a.y + dy * t
            const ends = isLandingRunway ? smoothstep(0, 2.5, s + t) : 1
            if (cur) {
              cur.d2 = d2; cur.targetY = targetY; cur.ends = ends
            } else {
              best.set(i, { row, col, d2, targetY, ends })
            }
          }
        }
      }
    }
  }

  const savedIdx: number[] = []
  const savedH: number[] = []
  const savedD: number[] = []
  const saveAndWrite = (idx: number, nextY: number, nextD: number) => {
    savedIdx.push(idx)
    savedH.push(heights[idx])
    savedD.push(roadDist[idx])
    heights[idx] = nextY
    roadDist[idx] = nextD
  }

  const caverns = data.caverns ?? []
  const maxGrade = 0.262 // ~14.7 deg, safely below 15 deg cap
  const maxCross = 0.067 // ~3.83 deg, safely below 4 deg cap
  let valid = true

  for (const [i, rec] of best) {
    const { row, col, d2, targetY, ends } = rec
    const dist = Math.sqrt(d2)
    const oldD = roadDist[i]
    const stripWeight = smoothstep(reach, ROAD_FLAT_HALF, dist)
    const oldBlendEnd = reach - (ROAD_SHOULDER - shoulderBlend) * stripWeight
    const oldWeight = oldD > ROAD_FLAT_HALF && dist <= ROAD_FLAT_HALF ? 1 : smoothstep(ROAD_FLAT_HALF, oldBlendEnd, oldD)
    const nextY = heights[i] + (targetY - heights[i]) * stripWeight * oldWeight * ends
    const nextD = Math.min(oldD, dist)
    saveAndWrite(i, nextY, nextD)
    if (row === 0 || col === 0) {
      if (row === 0) saveAndWrite(period * resolution + col, nextY, nextD)
      if (col === 0) saveAndWrite(row * resolution + period, nextY, nextD)
      if (row === 0 && col === 0) saveAndWrite(heights.length - 1, nextY, nextD)
    }
  }

  for (let pi = 0; valid && pi < allPolys.length; pi++) {
    const pts = allPolys[pi].pts
    for (let i = 2; i < pts.length; i++) {
      const a = pts[i - 2], b = pts[i]
      const len = Math.hypot(b.x - a.x, b.z - a.z)
      if (len < 0.5) continue
      const ha = sampler.heightAt(a.x, a.z), hb = sampler.heightAt(b.x, b.z)
      if (Math.abs(hb - ha) / len > maxGrade) { valid = false; break }
      // Match roads.test.ts interior() span (a = pts[8] .. pts[pts.length - 9]) with 1-pt margin.
      if (i >= 9 && i <= pts.length - 6) {
        if (Math.abs(ha - a.y) > 0.72) { valid = false; break }
        const nx = -(b.z - a.z) / len, nz = (b.x - a.x) / len
        const cross = Math.abs(
          sampler.heightAt(a.x + nx * 3.5, a.z + nz * 3.5) - sampler.heightAt(a.x - nx * 3.5, a.z - nz * 3.5),
        ) / 7
        if (cross > maxCross) { valid = false; break }
      }
    }
  }

  if (!valid) {
    for (let k = savedIdx.length - 1; k >= 0; k--) {
      const idx = savedIdx[k]
      heights[idx] = savedH[k]
      roadDist[idx] = savedD[k]
    }
    return false
  }

  // Keep uncarved cavern pre-carve patches in sync with committed road grading.
  if (caverns.length > 0) {
    for (let k = 0; k < savedIdx.length; k++) {
      const idx = savedIdx[k]
      const prevH = savedH[k], nextH = heights[idx]
      if (Math.abs(nextH - prevH) < 1e-6) continue
      const ix = idx % resolution, iz = (idx - ix) / resolution
      for (let ci = 0; ci < caverns.length; ci++) {
        const g = caverns[ci].ground
        if (ix < g.ix0 || ix >= g.ix0 + g.nx || iz < g.iz0 || iz >= g.iz0 + g.nz) continue
        const gi = (iz - g.iz0) * g.nx + (ix - g.ix0)
        if (Math.abs(g.heights[gi] - prevH) < 1e-4) g.heights[gi] = nextH
      }
    }
  }

  // Commit: emit each straight runway and each curved connector onto data.roads.
  for (const poly of allPolys) {
    const pts = poly.pts.map((p, idx) => {
      if (!poly.isRunway && (idx === 0 || idx === poly.pts.length - 1)) return { ...p }
      const h = sampler.heightAt(p.x, p.z)
      return { x: p.x, y: poly.isRunway ? h : (Math.abs(h - p.y) < 0.7 ? p.y * 0.5 + h * 0.5 : p.y), z: p.z }
    })
    data.roads.push({ kind: 'ramp', width: ROAD_WIDTH, closed: false, points: pts, fords: [] })
  }
  return true
}

/** Choose the shortest dry avenue with the least earthwork. Stay on the
 * placed landmark's tile so an approach never cuts across the world seam. */
export function planMonumentApproach(data: TerrainData, sampler: HeightSampler, mon: Pick<MonumentPlacement, 'x' | 'y' | 'z' | 'radius'>) {
  const liquidGrid = buildLiquidGrid(data)
  const limit = 0.3 * data.size + mon.radius
  const joins = data.roads.flatMap(road => road.points.filter((_, i) => i % 4 === 0))
    .map(p => { const mdx = mon.x - p.x, mdz = mon.z - p.z; return { p, length: Math.sqrt(mdx * mdx + mdz * mdz) } })
    .filter(join => join.length <= limit)
    .sort((a, b) => a.length - b.length)
  let bestCost = Infinity
  let best: NonNullable<ReturnType<typeof planRampRoad>> | undefined
  for (const { p, length } of joins) {
    const end = length
    if (end < 4) continue
    if (end >= bestCost) break
    const dx = (mon.x - p.x) / length, dz = (mon.z - p.z) / length
    const y0 = sampler.heightAt(p.x, p.z), y1 = mon.y
    if (1.5 * Math.abs(y1 - y0) > MAX_GRADE * end) continue
    let cost = end
    for (let d = 4; d < end && cost < bestCost; d += 4) {
      const x = p.x + dx * d, z = p.z + dz * d
      const h = sampler.heightAt(x, z)
      if ((!data.settings.dry && h < 1.5) || !liquidClear(data, x, z, ROAD_FLAT_HALF, liquidGrid) ||
        data.layout.spawns.some(pad => { const sdx = x - pad.x, sdz = z - pad.z; return sdx * sdx + sdz * sdz < SPAWN_BLEND_RADIUS * SPAWN_BLEND_RADIUS }) ||
        (d > ROAD_FLAT_HALF * 3 && sampleRoadDist(data, x, z) < ROAD_FLAT_HALF)) {
        cost = Infinity
        break
      }
      cost += Math.abs(h - (y0 + (y1 - y0) * smoothstep(0, end, d)))
    }
    if (cost < bestCost) {
      bestCost = cost
      best = { ox: p.x, oz: p.z, dx, dz, start: 0, flatEnd: 0, end, y0, y1, landing: false }
    }
  }
  return best
}

/** Reserve the approach before arches, ramps, caves and forest choose their sites. */
export function applyRouteSurfaces(data: TerrainData, sampler: HeightSampler, approach?: ReturnType<typeof planMonumentApproach>): void {
  const palette = data.settings.planetRouteStyles && PLANET_ROAD_SURFACES[data.settings.look]
  if (!palette) return
  for (const road of data.roads) road.surface = palette.routes?.[road.kind] ?? palette.network
  if (approach && palette.monument) gradeRampRoad(data, sampler, approach, palette.monument)
}

export const architecturePass: TerrainPass = {
  name: 'architecture',
  run(data) {
    const s = new HeightSampler(data)
    const L = data.layout
    const look = Math.max(0, Math.min(PALETTES.length - 1, Math.round(data.settings.look)))
    const seed = subSeed(data.seed, 87)
    const next = rng(seed)
    const dry = data.settings.dry > 0
    const size = data.size
    const half = size / 2
    const targetCount = size < 1400 ? 4 : size > 3000 ? 8 : 6
    const legacySave = isLegacyAlpineSave(data)
    const placed: ArchitecturePlacement[] = []
    const plans = new Map<ArchitecturePlacement, {
      entry?: RampRoadPlan
      reverse?: RampRoadPlan
      landing?: RampRoadPlan
    }>()

    const n = { x: 0, y: 0, z: 0 }
    const poolGrid = buildLiquidGrid(data)

    // Alpine ridges leave fewer level runways between the spawn clearings.
    const grid = look === 2 ? 64 : 40
    const rawCap = grid * grid + (dry ? 0 : L.isles.length * 20 + 32 * 4) + L.peaks.length * 12 + 24
    const rawX = new Float64Array(rawCap)
    const rawZ = new Float64Array(rawCap)
    let rawCount = 0
    for (let gx = 0; gx < grid; gx++) {
      for (let gz = 0; gz < grid; gz++) {
        const cx = -half + ((gx + next()) / grid) * size
        const cz = -half + ((gz + next()) / grid) * size
        rawX[rawCount] = wrapCoord(cx, size)
        rawZ[rawCount] = wrapCoord(cz, size)
        rawCount++
      }
    }
    if (!dry) {
      for (const isle of L.isles) {
        for (let k = 0; k < 20; k++) {
          const a = (k / 20) * Math.PI * 2 + next() * 0.25
          const rr = isle.radius * (0.52 + next() * 0.42)
          rawX[rawCount] = wrapCoord(isle.x + Math.cos(a) * rr, size)
          rawZ[rawCount] = wrapCoord(isle.z + Math.sin(a) * rr, size)
          rawCount++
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
            rawX[rawCount] = cx
            rawZ[rawCount] = cz
            rawCount++
            added++
          }
        }
      }
    }
    for (const pk of L.peaks) {
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2 + next() * 0.3
        const rr = pk.radius * (0.85 + next() * 0.5)
        rawX[rawCount] = wrapCoord(pk.x + Math.cos(a) * rr, size)
        rawZ[rawCount] = wrapCoord(pk.z + Math.sin(a) * rr, size)
        rawCount++
      }
    }
    const v = L.volcano
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2 + next() * 0.15
      const rr = v.radius * (1 + v.gentleStretch * 0.5) + 45 + next() * 85
      rawX[rawCount] = wrapCoord(v.x + Math.cos(a) * rr, size)
      rawZ[rawCount] = wrapCoord(v.z + Math.sin(a) * rr, size)
      rawCount++
    }

    const mon = data.monument
    const caves = data.caves ?? []
    const arches = data.arches ?? []
    const archPiers: ArchPier[] = arches.flatMap(arch => archPierPositions(arch).map(p => ({ x: p.x, z: p.z, radius: arch.pierRadius })))
    const pad0 = L.spawns[0]
    const spawns = L.spawns
    const spawnCount = spawns.length
    const spawnPadMargin = size < 1400 ? 55 : 110
    const spawnClusterRadius = size < 1400 ? 270 : 425
    const spawnClusterR2 = spawnClusterRadius * spawnClusterRadius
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

    // Called strictly after `sampleRoadDist(data, cx, cz) < 22` was already rejected.
    const exactRoadDistPast22 = (cx: number, cz: number, cap: number): number => {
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

    // Pre-filter candidates once so slots only inspect valid land footprints.
    const candidates: PoolCandidate[] = []
    const preRoadMin = ROAD_FLAT_HALF + minBaseRadius + 6
    const preSpawnMinR = SPAWN_BLEND_RADIUS + minBaseRadius + spawnPadMargin
    const preSpawnMinR2 = preSpawnMinR * preSpawnMinR
    const preMonMinR2 = mon ? (mon.radius + minBaseRadius + 34) * (mon.radius + minBaseRadius + 34) : 0
    const caveR2 = new Float64Array(caves.length)
    for (let i = 0; i < caves.length; i++) {
      const cr = caves[i].clearRadius + minBaseRadius + 22
      caveR2[i] = cr * cr
    }
    const archR2 = new Float64Array(arches.length)
    for (let i = 0; i < arches.length; i++) {
      const ar = arches[i].halfSpan + arches[i].pierRadius + minBaseRadius + 24
      archR2[i] = ar * ar
    }
    const res = data.resolution
    const resMax = res - 1
    const cell = data.cell
    const roadDistGrid = data.roadDist

    for (let i = 0; i < rawCount; i++) {
      const cx = rawX[i]
      const cz = rawZ[i]
      const ix = Math.max(0, Math.min(resMax, Math.round((cx + half) / cell)))
      const iz = Math.max(0, Math.min(resMax, Math.round((cz + half) / cell)))
      if (roadDistGrid[iz * res + ix] < 22) continue
      const y = s.heightAt(cx, cz)
      if (!dry && y < 2.2) continue
      const ny = s.normalAt(cx, cz, n).y
      if (ny < 0.85) continue
      let blocked = false
      let minSpawnDistSq = Infinity
      let nearSpawnMask = 0
      let spawnDisks = 0
      for (let si = 0; si < spawnCount; si++) {
        const sp = spawns[si]
        const dx = wrapDelta(cx, sp.x, size), dz = wrapDelta(cz, sp.z, size)
        const d2 = dx * dx + dz * dz
        if (d2 < preSpawnMinR2) { blocked = true; break }
        if (d2 < minSpawnDistSq) minSpawnDistSq = d2
        if (d2 < spawnClusterR2) {
          spawnDisks++
          if (si < 30) nearSpawnMask |= 1 << si
        }
      }
      if (blocked) continue
      if (!liquidClear(data, cx, cz, minBaseRadius + 14, poolGrid)) continue
      let monDistSq = Infinity
      if (mon) {
        const dx = wrapDelta(cx, mon.x, size), dz = wrapDelta(cz, mon.z, size)
        monDistSq = dx * dx + dz * dz
        if (monDistSq < preMonMinR2) continue
      }
      for (let ci = 0; ci < caves.length; ci++) {
        const c = caves[ci]
        const dx = wrapDelta(cx, c.x, size), dz = wrapDelta(cz, c.z, size)
        if (dx * dx + dz * dz < caveR2[ci]) { blocked = true; break }
      }
      if (blocked) continue
      for (let ai = 0; ai < arches.length; ai++) {
        const a = arches[ai]
        const dx = wrapDelta(cx, a.x, size), dz = wrapDelta(cz, a.z, size)
        if (dx * dx + dz * dz < archR2[ai]) { blocked = true; break }
      }
      if (blocked) continue
      const relief = footprintRelief(s, cx, cz, y, 15.5, !dry)
      if (relief > 4.8) continue
      const roadDist = exactRoadDistPast22(cx, cz, 56)
      if (roadDist < preRoadMin) continue
      const d0 = Math.hypot(wrapDelta(cx, pad0.x, size), wrapDelta(cz, pad0.z, size))
      candidates.push({
        cx,
        cz,
        y,
        ny,
        relief,
        roadDist,
        discoverBonus: smoothstep(750, 280, d0) * 4,
        clusterPenalty: spawnDisks > 1 ? (spawnDisks - 1) * 4 : 0,
        minSpawnDistSq,
        nearSpawnMask,
        monDistSq,
      })
    }

    let placedSpawnMask = 0
    const spawnMaskFast = spawnCount <= 30

    const clearsDynamic = (
      cand: PoolCandidate,
      radius: number,
      roadMargin: number,
      spacing: number,
    ): boolean => {
      const roadMin = ROAD_FLAT_HALF + radius + roadMargin
      if (cand.roadDist < roadMin) return false
      const minR = SPAWN_BLEND_RADIUS + radius + spawnPadMargin
      if (cand.minSpawnDistSq < minR * minR) return false
      if (mon) {
        const mr = mon.radius + radius + 34
        if (cand.monDistSq < mr * mr) return false
      }
      const { cx, cz } = cand
      const spacing2 = spacing * spacing
      for (let pi = 0; pi < placed.length; pi++) {
        const prev = placed[pi]
        const dx = wrapDelta(cx, prev.x, size), dz = wrapDelta(cz, prev.z, size)
        if (dx * dx + dz * dz < spacing2) return false
      }
      if (placed.length > 0) {
        if (spawnMaskFast) {
          if ((cand.nearSpawnMask & placedSpawnMask) !== 0) return false
        } else {
          for (let si = 0; si < spawnCount; si++) {
            const sp = spawns[si]
            const dx = wrapDelta(cx, sp.x, size), dz = wrapDelta(cz, sp.z, size)
            if (dx * dx + dz * dz < spawnClusterR2) {
              for (let pi = 0; pi < placed.length; pi++) {
                const prev = placed[pi]
                const pdx = wrapDelta(prev.x, sp.x, size), pdz = wrapDelta(prev.z, sp.z, size)
                if (pdx * pdx + pdz * pdz < spawnClusterR2) return false
              }
            }
          }
        }
      }
      if (!liquidClear(data, cx, cz, radius + 14, poolGrid)) return false
      return true
    }

    // Cache orientationClear scores per (orientation family, strict, candidate) and clearLaunchLane
    // per (candidate, direction). orientationClear only reads `placed` within <= 165 m, so pushing
    // a new site only invalidates cached entries within 200 m (100% bit-exact across slots/fallbacks).
    const orientCaches: Map<number, Float64Array>[] = Array.from({ length: 6 }, () => new Map())
    const launchLaneCache = new Uint8Array(candidates.length * 16) // 0=unknown, 1=false, 2=true
    const orientFamilyIdx = (kind: ArchitectureKind, strict: boolean): number =>
      (kind === 'launch-ramp' ? 0 : kind === 'sky-overlook' ? 2 : 4) + (strict ? 1 : 0)
    const invalidateNear = (px: number, pz: number): void => {
      if (spawnMaskFast) {
        for (let si = 0; si < spawnCount; si++) {
          const sp = spawns[si]
          const pdx = wrapDelta(px, sp.x, size), pdz = wrapDelta(pz, sp.z, size)
          if (pdx * pdx + pdz * pdz < spawnClusterR2) placedSpawnMask |= 1 << si
        }
      }
      const lim2 = 200 * 200
      for (let ci = 0; ci < candidates.length; ci++) {
        const c = candidates[ci]
        const dx = wrapDelta(c.cx, px, size), dz = wrapDelta(c.cz, pz, size)
        if (dx * dx + dz * dz <= lim2) {
          for (let f = 0; f < 6; f++) orientCaches[f].delete(ci)
        }
      }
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
      const cache = orientCaches[orientFamilyIdx(kind, strict)]
      const maxOrient = kind === 'launch-ramp'
        ? (!dry ? 72 : 56)
        : kind === 'sky-overlook'
          ? Infinity
          : 12

      let bestScore = -Infinity
      let bestSite: ArchitecturePlacement | null = null
      let bestEntry: RampRoadPlan | undefined
      let bestReverse: RampRoadPlan | undefined
      let bestLanding: RampRoadPlan | undefined

      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i]
        if (c.ny < minNy || c.relief > maxRelief) continue

        const discoverBonus = slotIdx === 0 ? c.discoverBonus : 0
        const flatBonus = (c.ny - minNy) * 18
        const jitter = unit(hash2(i, seed, 919 + slotIdx)) * 3.0
        const clusterPenalty = c.clusterPenalty
        // Exact upper-bound prune when a better site is already found.
        if (maxOrient !== Infinity && maxOrient + discoverBonus + flatBonus + jitter - clusterPenalty + 1e-9 <= bestScore) {
          continue
        }

        if (!clearsDynamic(c, radius, roadMargin, spacing)) continue

        let scores = cache.get(i)
        if (!scores) {
          scores = new Float64Array(16)
          for (let di = 0; di < 16; di++) {
            const d = DIRS_16[di]
            scores[di] = orientationClear(s, data, placed, c.cx, c.y, c.cz, d[0], d[1], kind, !dry, strict, poolGrid)
          }
          cache.set(i, scores)
        }

        let bestDir: [number, number] | null = null
        let bestOrient = -Infinity
        const rotOffset = hash2(i, slotIdx, seed) & 15
        if (kind === 'launch-ramp') {
          const minNeeded = bestScore === -Infinity
            ? -Infinity
            : bestScore - (discoverBonus + flatBonus + jitter - clusterPenalty) - 1e-9
          let triedMask = 0
          for (;;) {
            let pickK = -1
            let pickDi = -1
            let pickSc = -Infinity
            for (let k = 0; k < 16; k++) {
              if ((triedMask & (1 << k)) !== 0) continue
              const di = (k + rotOffset) & 15
              const sc = scores[di]
              if (sc > pickSc) {
                pickSc = sc
                pickK = k
                pickDi = di
              }
            }
            if (pickK < 0 || !Number.isFinite(pickSc) || pickSc <= minNeeded) break
            triedMask |= 1 << pickK
            const lk = (i << 4) | pickDi
            let ok = launchLaneCache[lk]
            if (ok === 0) {
              const d = DIRS_16[pickDi]
              ok = clearLaunchLane(s, c.cx, c.y, c.cz, d[0], d[1]) ? 2 : 1
              launchLaneCache[lk] = ok
            }
            if (ok === 2) {
              bestOrient = pickSc
              bestDir = DIRS_16[pickDi]
              break
            }
          }
        } else {
          for (let k = 0; k < 16; k++) {
            const di = (k + rotOffset) & 15
            const sc = scores[di]
            if (sc > bestOrient) {
              bestOrient = sc
              bestDir = DIRS_16[di]
            }
          }
        }
        if (!bestDir || !Number.isFinite(bestOrient)) continue

        const score = bestOrient + discoverBonus + flatBonus + jitter - clusterPenalty
        if (score <= bestScore) continue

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
        if (kind === 'chevron-arcade') {
          bestScore = score
          bestSite = site
          bestEntry = undefined
          bestReverse = undefined
          bestLanding = undefined
          continue
        }
        const offset = kind === 'split-kickers' ? 5.8 * scale : 0
        const entry = planRampRoad(data, s, site, placed, -1, -offset, false, poolGrid, archPiers)
        if (!entry || entry.end - entry.start < 32) continue
        let reverse: RampRoadPlan | undefined
        let landing: RampRoadPlan | undefined
        if (kind === 'spine-ramp' || kind === 'split-kickers') {
          reverse = planRampRoad(data, s, site, placed, 1, offset, false, poolGrid, archPiers)
          if (!reverse || reverse.end - reverse.start < 32) continue
        } else if (kind === 'launch-ramp') {
          landing = planRampRoad(data, s, site, placed, 1, 0, true, poolGrid, archPiers)
        }
        bestScore = score
        bestSite = site
        bestEntry = entry
        bestReverse = reverse
        bestLanding = landing
      }

      if (!bestSite) return null
      plans.set(bestSite, { entry: bestEntry, reverse: bestReverse, landing: bestLanding })
      return bestSite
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
      if (pick) {
        placed.push(pick)
        invalidateNear(pick.x, pick.z)
      }
    }
    if (mon) shapeApron(data, mon)
    const apronSnapshots = new Map<ArchitecturePlacement, CellSnapshot>()
    for (const site of placed) {
      const snap: CellSnapshot | undefined = legacySave ? undefined : new Map()
      shapeApron(data, site, snap)
      if (snap) apronSnapshots.set(site, snap)
    }
    const pendingBundles: PendingSiteBundle[] = []
    for (const site of placed) {
      const p = plans.get(site)
      if (!p) continue
      const snapshot: CellSnapshot | undefined = legacySave ? undefined : new Map()
      const roads: Road[] = []
      const gradeOne = (plan?: RampRoadPlan) => {
        if (!plan) return undefined
        const road = gradeRampRoad(data, s, plan, undefined, false, snapshot)
        roads.push(road)
        return { plan, road }
      }
      const entry = gradeOne(p.entry)
      const reverse = gradeOne(p.reverse)
      const landing = gradeOne(p.landing)
      if (!legacySave && (entry || reverse || landing)) {
        pendingBundles.push({
          site, entry, reverse, landing, roads,
          snapshot: snapshot!,
          apronSnapshot: apronSnapshots.get(site)!,
        })
      }
    }
    if (!legacySave && pendingBundles.length > 0) {
      pendingRampBundles.set(data, pendingBundles)
    }
    data.architectures = placed
  },
}

interface PendingRunway {
  plan: RampRoadPlan
  road: Road
}

interface PendingSiteBundle {
  site: ArchitecturePlacement
  entry?: PendingRunway
  reverse?: PendingRunway
  landing?: PendingRunway
  roads: Road[]
  snapshot: CellSnapshot
  apronSnapshot: CellSnapshot
}

const pendingRampBundles = new WeakMap<TerrainData, PendingSiteBundle[]>()

/**
 * Connect every ramp runway placed by `architecturePass` smoothly into the road network AFTER
 * space bases, caverns (including Yeti halls and mountain tunnels), and sea caves have chosen
 * their sites (#1325). Connectors route strictly on ground that is still free so landings,
 * caves, and settlements never shift; any baseline stub that cannot leave its site without
 * violating clearance or grade caps is removed cleanly so zero dead-end roads remain.
 */
export const connectRampRoadsPass: TerrainPass = {
  name: 'connectRampRoads',
  run(data) {
    // Tag every pre-finalization road with its stable original index before splicing unused
    // dead-end approach tails; added roads use 10000+ so post-pass mountain roads never collide (#1325).
    const origCount = data.roads.length
    for (let i = 0; i < origCount; i++) {
      if (data.roads[i].origIndex === undefined) data.roads[i].origIndex = i
    }
    const tagAddedRoads = () => {
      let nextIdx = 10000
      for (let i = 0; i < data.roads.length; i++) {
        if (data.roads[i].origIndex === undefined) data.roads[i].origIndex = nextIdx++
      }
    }
    // Snapshot pre-finalization road layout (and Glacial/Mars/Alpine Sierra height/roadDist) so
    // downstream flora/rock/redwood planners keep saved-world placements bit-identical while
    // filtering final roads (#1325).
    const roadSnap = data.roads.map(r => ({ ...r, points: r.points.slice() }))
    const needPersistSnap = data.settings.look === LOOK_GLACIAL || data.settings.look === 9
    const needAlpineSnap = data.settings.look === 2
      && (data.settings.alpineRevision ?? 0) >= 1
      && (data.settings.alpineRelief ?? 0) >= 4
    if (needPersistSnap || needAlpineSnap) {
      recordBaselineTerrain(data, roadSnap, data.heights.slice(), data.roadDist.slice(), needPersistSnap)
    } else {
      recordBaselineTerrain(data, roadSnap)
    }
    const bundles = pendingRampBundles.get(data)
    if (bundles) pendingRampBundles.delete(data)

    const { heights, roadDist } = data
    // 1. Remove unblended baseline ramp stubs in reverse placement order and restore any
    //    cells untouched by later passes (spaceBases / caverns / seaCaves) BEFORE
    //    finalizeRoads so cells shared with removed dead-end approach tails also restore.
    if (bundles && bundles.length > 0) {
      const caverns = data.caverns ?? []
      const res = data.resolution
      for (let bi = bundles.length - 1; bi >= 0; bi--) {
        const { roads, snapshot } = bundles[bi]
        for (const r of roads) {
          const idx = data.roads.indexOf(r)
          if (idx >= 0) data.roads.splice(idx, 1)
        }
        for (const [cellIdx, rec] of snapshot) {
          if (Math.abs(heights[cellIdx] - rec.writtenH) < 1e-4) {
            const prevH = heights[cellIdx]
            heights[cellIdx] = rec.prevH
            roadDist[cellIdx] = rec.prevD
            if (caverns.length > 0) {
              const ix = cellIdx % res, iz = (cellIdx - ix) / res
              for (let ci = 0; ci < caverns.length; ci++) {
                const g = caverns[ci].ground
                if (ix < g.ix0 || ix >= g.ix0 + g.nx || iz < g.iz0 || iz >= g.iz0 + g.nz) continue
                const gi = (iz - g.iz0) * g.nx + (ix - g.ix0)
                if (Math.abs(g.heights[gi] - prevH) < 1e-4) g.heights[gi] = rec.prevH
              }
            }
          }
        }
      }
    }

    // 2. Trim unused dead-end approach tails and close spillway/summit loops on still-free ground.
    finalizeRoads(data)
    if (!bundles || bundles.length === 0) {
      tagAddedRoads()
      return
    }

    const s = new HeightSampler(data)
    const poolGrid = buildLiquidGrid(data)
    const arches = data.arches ?? []
    const archPiers: ArchPier[] = arches.flatMap(arch =>
      archPierPositions(arch).map(p => ({ x: p.x, z: p.z, radius: arch.pierRadius })),
    )
    const placed = data.architectures ?? []
    const endPointOf = (p: RampRoadPlan): RoadPoint => ({
      x: p.ox + p.dx * p.end,
      y: p.y1,
      z: p.oz + p.dz * p.end,
    })

    // Only connect onto finalized network roads (never onto still-unconnected ramp stubs).
    const targetRoads: { points: readonly RoadPoint[]; closed: boolean }[] =
      data.roads.filter(r => r.kind !== 'ramp')

    const tryCommit = (
      runways: RampRoadPlan[],
      connectors: RoadPoint[][],
    ): boolean => {
      if (runways.length === 0) return false
      const beforeLen = data.roads.length
      if (!tryApplySiteRoads(data, s, runways, connectors)) return false
      for (let i = beforeLen; i < data.roads.length; i++) {
        targetRoads.push(data.roads[i])
      }
      return true
    }

    for (const bundle of bundles) {
      const { site, entry, reverse, landing } = bundle
      const others = placed.filter(o => o !== site)

      if (!entry) continue
      const entryPlan = entry.plan
      const entryEnd = endPointOf(entryPlan)
      const entryConn = planRampConnector(
        data, s, entryEnd, entryPlan.dx, entryPlan.dz, site, others, poolGrid, archPiers, targetRoads,
      )

      if (entryConn !== null) {
        const entryConns = entryConn.length >= 2 ? [entryConn] : []
        const localTargets = entryConn.length >= 2
          ? [...targetRoads, { points: entryConn, closed: false }]
          : targetRoads

        if (reverse) {
          const revPlan = reverse.plan
          const revEnd = endPointOf(revPlan)
          const revConn = planRampConnector(
            data, s, revEnd, revPlan.dx, revPlan.dz, site, others, poolGrid, archPiers, localTargets,
          )
          if (revConn !== null) {
            const conns = revConn.length >= 2 ? [...entryConns, revConn] : entryConns
            if (tryCommit([entryPlan, revPlan], conns)) continue
          }
          // If reverse cannot join the network directly, try looping reverse back to entryEnd.
          const loopConn = planRampConnector(
            data, s, revEnd, revPlan.dx, revPlan.dz, site, others, poolGrid, archPiers, [], entryEnd,
          )
          if (loopConn && loopConn.length >= 2) {
            if (tryCommit([entryPlan, revPlan], [...entryConns, loopConn])) continue
          }
          // Fallback: keep the connected entry runway alone (dropping the dead-end reverse stub).
          if (tryCommit([entryPlan], entryConns)) continue
        } else if (landing) {
          const landPlan = landing.plan
          const landEnd = endPointOf(landPlan)
          const landConn = planRampConnector(
            data, s, landEnd, landPlan.dx, landPlan.dz, site, others, poolGrid, archPiers, localTargets,
          )
          if (landConn !== null) {
            const conns = landConn.length >= 2 ? [...entryConns, landConn] : entryConns
            if (tryCommit([entryPlan, landPlan], conns)) continue
          }
          if (tryCommit([entryPlan], entryConns)) continue
        } else {
          if (tryCommit([entryPlan], entryConns)) continue
        }
      }

      // If entry could not connect, try connecting reverse alone or island-looping reverse -> entry.
      if (reverse) {
        const revPlan = reverse.plan
        const revEnd = endPointOf(revPlan)
        const revConn = planRampConnector(
          data, s, revEnd, revPlan.dx, revPlan.dz, site, others, poolGrid, archPiers, targetRoads,
        )
        if (revConn !== null) {
          const conns = revConn.length >= 2 ? [revConn] : []
          if (tryCommit([revPlan], conns)) continue
        }
        const loopConn = planRampConnector(
          data, s, revEnd, revPlan.dx, revPlan.dz, site, others, poolGrid, archPiers, [], entryEnd,
        )
        if (loopConn && loopConn.length >= 2) {
          if (tryCommit([entryPlan, revPlan], [loopConn])) continue
        }
      }
      // For a launch-ramp whose full 80 m runway end could not connect (e.g. a sharp ridge
      // beyond -54 m), retry from a 54 m runway end (preserving the full -10..-54 m lead-up).
      if (site.kind === 'launch-ramp' && entryPlan.end > 54) {
        const shortEnd = 54
        const sx = entryPlan.ox + entryPlan.dx * shortEnd
        const sz = entryPlan.oz + entryPlan.dz * shortEnd
        const shortPlan: RampRoadPlan = { ...entryPlan, end: shortEnd, y1: s.heightAt(sx, sz) }
        const shortConn = planRampConnector(
          data, s, endPointOf(shortPlan), shortPlan.dx, shortPlan.dz, site, others, poolGrid, archPiers, targetRoads,
        )
        if (shortConn !== null) {
          const conns = shortConn.length >= 2 ? [shortConn] : []
          if (tryCommit([shortPlan], conns)) continue
        }
      }

      // If no runway could connect cleanly, convert stranded launch-ramps in place into a
      // drive-through chevron-arcade (which requires no runway stub) so architecture count,
      // apron footprints, and downstream forest placement stay stable with zero dead-end roads.
      if (site.kind === 'launch-ramp') {
        site.kind = 'chevron-arcade'
      }
    }

    // Guarantee every world retains at least one genuine road-connected launch-ramp even when
    // every baseline launch-ramp sat on an unreachable mesa or island (#1325, #168, #175).
    if (!placed.some(a => a.kind === 'launch-ramp')) {
      const half = data.size * 0.5
      const dry = data.settings.dry > 0
      const radius = 20
      const look = Math.max(0, Math.min(PALETTES.length - 1, Math.round(data.settings.look)))
      const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
      const mon = data.monument
      const caves = data.caves ?? []
      const caverns = data.caverns ?? []
      const spaceBases = data.spaceBases ?? []
      const sbDiscs: { x: number; z: number; r2: number }[] = []
      for (const sb of spaceBases) {
        for (const d of spaceBaseDiscs(sb)) {
          const lim = d.r + radius + 24
          sbDiscs.push({ x: d.x, z: d.z, r2: lim * lim })
        }
        if (sb.featured) {
          const flim = 40 + radius
          sbDiscs.push({ x: sb.featured.x, z: sb.featured.z, r2: flim * flim })
          for (const sp of sb.featured.spots) {
            const slim = 34 + radius
            sbDiscs.push({ x: sp.x, z: sp.z, r2: slim * slim })
          }
        }
      }
      const nonRampRoads = data.roads.filter(r => r.kind !== 'ramp')
      const roadMinClear = ROAD_FLAT_HALF + radius + 8
      const spawnMinR = Math.max(420, SPAWN_BLEND_RADIUS + radius + 105)
      const spawnMinR2 = spawnMinR * spawnMinR
      const siteOk = (x: number, z: number): number => {
        if (Math.abs(x) > half - 64 || Math.abs(z) > half - 64) return NaN
        const y = s.heightAt(x, z)
        if (!dry && y < 2.2) return NaN
        if (dry && y < -60) return NaN
        if (s.normalAt(x, z, nScratch).y < 0.88) return NaN
        if (!liquidClear(data, x, z, radius + 14, poolGrid)) return NaN
        for (const sp of data.layout.spawns) {
          const dx = wrapDelta(x, sp.x, data.size), dz = wrapDelta(z, sp.z, data.size)
          if (dx * dx + dz * dz < spawnMinR2) return NaN
        }
        if (mon) {
          const dx = wrapDelta(x, mon.x, data.size), dz = wrapDelta(z, mon.z, data.size)
          if (dx * dx + dz * dz < (mon.radius + radius + 36) ** 2) return NaN
        }
        for (const o of placed) {
          const dx = wrapDelta(x, o.x, data.size), dz = wrapDelta(z, o.z, data.size)
          if (dx * dx + dz * dz < (o.radius + radius + 80) ** 2) return NaN
        }
        for (const c of caves) {
          const dx = wrapDelta(x, c.x, data.size), dz = wrapDelta(z, c.z, data.size)
          if (dx * dx + dz * dz < (c.clearRadius + radius + 24) ** 2) return NaN
        }
        for (const a of arches) {
          const dx = wrapDelta(x, a.x, data.size), dz = wrapDelta(z, a.z, data.size)
          if (dx * dx + dz * dz < (a.halfSpan + a.pierRadius + radius + 24) ** 2) return NaN
        }
        for (const d of sbDiscs) {
          const dx = wrapDelta(x, d.x, data.size), dz = wrapDelta(z, d.z, data.size)
          if (dx * dx + dz * dz < d.r2) return NaN
        }
        for (const c of caverns) {
          const dx = wrapDelta(x, c.centreX, data.size), dz = wrapDelta(z, c.centreZ, data.size)
          if (dx * dx + dz * dz < (c.clearRadius + radius + 28) ** 2) return NaN
          if (nearCavern(data, x, z, radius + 28)) return NaN
        }
        for (const r of nonRampRoads) {
          if (distanceToPolylineCapped(r.points, r.closed, x, z, roadMinClear + 4) < roadMinClear) return NaN
        }
        return y
      }

      let added = false
      for (let ri = 0; !added && ri < nonRampRoads.length; ri++) {
        const road = nonRampRoads[ri]
        const pts = road.points
        if (pts.length < 6) continue
        const stride = Math.max(4, Math.floor(pts.length / 24))
        for (let pi = 2; !added && pi < pts.length - 2; pi += stride) {
          const a = pts[pi - 1], b = pts[pi + 1]
          const [tx, tz] = normalize2(b.x - a.x, b.z - a.z)
          const nx = -tz, nz = tx
          for (const off of [64, 96, 130]) {
            for (const side of [1, -1]) {
              const cx = pts[pi].x + nx * side * off
              const cz = pts[pi].z + nz * side * off
              const cy = siteOk(cx, cz)
              if (!Number.isFinite(cy)) continue
              const rot = hash2(ri * 97 + pi, off + side, data.seed) & 15
              for (let k = 0; k < 16; k++) {
                const d = DIRS_16[(k + rot) & 15]
                if (orientationClear(s, data, placed, cx, cy, cz, d[0], d[1], 'launch-ramp', !dry, true, poolGrid) === -Infinity) continue
                if (!clearLaunchLane(s, cx, cy, cz, d[0], d[1])) continue
                const cand: ArchitecturePlacement = {
                  x: cx, y: cy, z: cz, dirX: d[0], dirZ: d[1],
                  kind: 'launch-ramp', look, radius, scale: 1.0,
                  seed: (subSeed(data.seed, 917) ^ hash2(ri, pi, off)) >>> 0,
                }
                const entry = planRampRoad(data, s, cand, placed, -1, 0, false, poolGrid, archPiers)
                if (!entry || entry.end - entry.start < 32) continue
                const entryConn = planRampConnector(
                  data, s, endPointOf(entry), entry.dx, entry.dz, cand, placed, poolGrid, archPiers, targetRoads,
                )
                if (entryConn === null) continue
                const conns = entryConn.length >= 2 ? [entryConn] : []
                if (!tryCommit([entry], conns)) continue
                shapeApron(data, cand)
                placed.push(cand)
                added = true
                break
              }
              if (added) break
            }
            if (added) break
          }
        }
      }
      void reach
    }
    tagAddedRoads()
  },
}
