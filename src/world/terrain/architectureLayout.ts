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
import { SEA_LEVEL, SPAWN_BLEND_RADIUS, type TerrainData, type TerrainPass } from './generate'
import type { MonumentPlacement } from "./monumentLayout"
import { hash2, rng, smoothstep, subSeed } from './noise'
import { distanceToPolylineCapped, sq, withinPolyline } from './raster'
import { MAX_GRADE, ROAD_FLAT_HALF, ROAD_SHOULDER, ROAD_WIDTH } from './roadConstants'
import { ROAD_CLEARANCE as RIVER_ROAD_CLEARANCE } from './lava'
import { archPierPositions } from './archLayout'
import { PLANET_ROAD_SURFACES } from './routeSurface'
import { PALETTES } from './palettes'
import { gradeMonumentRoad } from './monumentRoad'
import { roadArrivalsOn } from './roadArrivals'
import { BARRIER_BACK, pocketFlood } from './roadEnds'
import type { Road } from './roads'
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

/**
 * Where a monument's approach leaves the road network (#1060). The approach used to keep the
 * network road's own bank across its mouth: gradeRampRoad spares ground near an existing road in
 * proportion to its distance from it, and the 12 m beside a road is where that road's cutting
 * climbs back to the natural ground. On four of twelve shipped Alpine seeds a driver turning onto
 * the monument road met a step of 29 to 77 degrees within 26 m (24 December 2026).
 *
 * Now, in the 12 m beside a network road's flat, the approach eases from that road's own height
 * (not from its bank) to its own profile, by distance from that road, and its sides there lie
 * back as faces and banks. The network road's flat is never moved, so where the two flats overlap
 * the approach can only be as smooth as the two roads are close in height: a junction that leaves
 * a road on a grade at a shallow angle has the two surfaces metres apart while they still share
 * ground. So the planner works out the surface each junction would leave and takes the cheapest
 * one a wheeled vehicle can drive (MOUTH_STEP_PLAN_DEG) at which the network road stands no more
 * than MOUTH_CUT_MOST from the ground the approach sets out across: opening a 22 m cutting would
 * trade a hump for a slot.
 */
export const MOUTH_CUT_MOST = 9
/** Rise over run of a cut face beside the mouth (about 50 degrees) and of a fill bank (about 38). */
const MOUTH_BATTER = 1.19
const MOUTH_BANK = 0.78
/**
 * The steepest 4 m step a wheeled vehicle is asked to take on a road, degrees: the Buggy's tested
 * climb, 0.249 rise over run. No vehicle module holds this figure today; this is its one home for
 * the road tests until one does.
 */
export const ROAD_STEP_MOST_DEG = 14
/**
 * The steepest 4 m step the planner accepts in the surface it works out for a junction, degrees.
 * Under the limit above by what a 4 m grid of triangles does to a surface worked out on lines.
 */
const MOUTH_STEP_PLAN_DEG = ROAD_STEP_MOST_DEG - 3

/** The junction a monument approach was given, for tools and the test. */
export interface MonumentJoin {
  /** Where the approach leaves the network road, and that road's height there. */
  x: number
  y: number
  z: number
  /** Index of the approach in data.roads. */
  road: number
  /** How far the ground the approach sets out across stood from the network road's height, metres. */
  depth: number
  /** The steepest 4 m step the planner worked out for the approach beside network roads, degrees. */
  step: number
  /** The tallest cut face and deepest fill left beside the mouth, metres against the approach. */
  face: number
  fill: number
  /**
   * Where the nearest, cheapest junction (the one always chosen before #1060) was passed over for
   * its step or its cutting: that junction's depth and step, how far from it the chosen one is,
   * and how much longer the approach became, metres. Absent where the first choice stood.
   */
  passed?: { depth: number; step: number; moved: number; longer: number }
  /** True where every drivable junction in reach stood in a cutting deeper than MOUTH_CUT_MOST. */
  deep: boolean
  /** True where no junction in reach was drivable as worked out and the nearest, cheapest was kept. */
  steep: boolean
}

declare module './generate' {
  interface TerrainData {
    /** The junction the monument's approach was given (architectureLayout.ts, #1060). */
    monumentJoin?: MonumentJoin
  }
}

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

  const pools = data.lava.pools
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

/**
 * The height of the network road beside a point in that road's shoulder (#1060): the ground just
 * inside the road's flat, found by stepping down the road distances. `ground` and `net` are the
 * heights and road distances as they stood before anything was graded against that road.
 */
function networkFlatHeight(data: TerrainData, ground: Float32Array, net: Float32Array, x: number, z: number): number {
  const { size, cell, resolution } = data
  const half = size / 2, period = resolution - 1
  const wx = wrapCoord(x, size), wz = wrapCoord(z, size)
  const col = Math.max(0, Math.min(period, Math.round((wx + half) / cell)))
  const row = Math.max(0, Math.min(period, Math.round((wz + half) / cell)))
  const i = row * resolution + col
  const e = net[row * resolution + Math.min(period, col + 1)] - net[row * resolution + Math.max(0, col - 1)]
  const n = net[Math.min(period, row + 1) * resolution + col] - net[Math.max(0, row - 1) * resolution + col]
  const len = Math.sqrt(e * e + n * n)
  if (len < 1e-6) return ground[i]
  // Down the distance field to a point 2 m inside the flat.
  const back = net[i] - ROAD_FLAT_HALF + 2
  const fx = Math.max(0, Math.min(period - 1e-3, (wx - e / len * back + half) / cell))
  const fz = Math.max(0, Math.min(period - 1e-3, (wz - n / len * back + half) / cell))
  const ix = Math.floor(fx), iz = Math.floor(fz), u = fx - ix, w = fz - iz, k = iz * resolution + ix
  return (ground[k] * (1 - u) + ground[k + 1] * u) * (1 - w) + (ground[k + resolution] * (1 - u) + ground[k + resolution + 1] * u) * w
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
  const pools = data.lava.pools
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

function shapeApron(data: TerrainData, site: ArchitecturePlacement | MonumentPlacement): void {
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
        ? 1 - smoothstep(site.radius * 0.6, reach, Math.sqrt(dx * dx + dz * dz))
        : (1 - smoothstep(site.radius, reach, along)) * (1 - smoothstep(5, 13, across))
      const period = resolution - 1
      const row = (iz + period) % period, col = (ix + period) % period
      const i = row * resolution + col
      // Round cross slopes without filling coastal water or cutting through a nearby road.
      if (heights[i] > 2 && data.roadDist[i] > ROAD_FLAT_HALF) {
        heights[i] += blend * Math.max(-2, Math.min(2, site.y - heights[i]))
        if (row === 0) heights[period * resolution + col] = heights[i]
        if (col === 0) heights[row * resolution + period] = heights[i]
        if (row === 0 && col === 0) heights[heights.length - 1] = heights[i]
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

function gradeRampRoad(data: TerrainData, sampler: HeightSampler, plan: NonNullable<ReturnType<typeof planRampRoad>>, surface?: Road['surface']): { face: number; fill: number } {
  const { ox, oz, dx, dz, start, end, flatEnd, y0, y1, landing } = plan
  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
  const profile = (dist: number) => y0 + (y1 - y0) * smoothstep(flatEnd, end, dist)
  const ax = ox + dx * start, az = oz + dz * start
  const bx = ox + dx * end, bz = oz + dz * end
  const { size, cell, resolution, heights, roadDist } = data
  const half = size / 2, period = resolution - 1
  // A surfaced approach meets the network (#1060). The ground and the road distances as they
  // stood before it, to read the network road's own height and bank from.
  const was = surface ? heights.slice() : null
  const net = surface ? roadDist.slice() : null
  let mouthFace = 0, mouthFill = 0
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
      const near = net ? net[i] : Infinity
      if (near > ROAD_FLAT_HALF && near < reach) {
        // Beside a network road, off its flat: its shoulder, where the weights below would keep
        // that road's bank. The approach meets the road here: from the network road's own height
        // at the edge of its flat to the approach's profile 12 m out, by distance from that road.
        // On the approach's flat the ground is that; beside it the ground blends to what stood, no
        // higher than a face and no lower than a bank from the flat's edge.
        const road = networkFlatHeight(data, was!, net!, x + ox, z + oz)
        const meet = road + (profile(along) - road) * smoothstep(ROAD_FLAT_HALF, reach, near)
        if (distance <= ROAD_FLAT_HALF) {
          heights[i] = meet
        } else {
          const out = distance - ROAD_FLAT_HALF
          const blended = heights[i] + (meet - heights[i]) * edge
          heights[i] = Math.max(meet - out * MOUTH_BANK, Math.min(meet + out * MOUTH_BATTER, blended))
          if (heights[i] - meet > mouthFace) mouthFace = heights[i] - meet
          if (meet - heights[i] > mouthFill) mouthFill = meet - heights[i]
        }
      } else {
        heights[i] += (profile(along) - heights[i]) * edge * join * ends
      }
      roadDist[i] = Math.min(roadDist[i], distance)
      // The last row and column duplicate the first in Rapier's wrapped heightfield.
      if (row === 0 || col === 0) {
        const copy = (to: number) => {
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
  if (surface && (end - start) % 4 !== 0) {
    points.push({ x: bx, y: sampler.heightAt(bx, bz), z: bz })
  }
  data.roads.push({ ...(surface && { surface }), kind: surface ? 'plain' : 'ramp', width: ROAD_WIDTH, closed: false, points, fords: [] })
  return { face: mouthFace, fill: mouthFill }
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
  type Plan = NonNullable<ReturnType<typeof planRampRoad>>
  /** A junction with what the planner read of it: its cost, its cutting and its steepest step. */
  interface Junction { plan: Plan; cost: number; depth: number; step: number }
  // Three junctions are kept, each the cheapest of its kind: one that is drivable and stands in
  // no deep cutting (taken where there is one), one that is drivable in whatever cutting, and the
  // cheapest of all, which is what was always chosen before #1060 and is kept where nothing
  // drivable is in reach, so a monument that had an approach still has one.
  let best: Junction | undefined, sound: Junction | undefined, first: Junction | undefined
  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
  const { heights, roadDist } = data
  const { size, cell, resolution } = data
  const half = size / 2, period = resolution - 1
  /**
   * The height gradeRampRoad will leave at one cell of the grid, worked out as it works it out: a
   * network road's flat stays as it is, the 12 m beside it eases from that road's height to the
   * profile, and the approach's own shoulder blends back to what stood. The ground as it stands
   * will not do: beside a road in a cutting the next cell out is the foot of the wall the grader
   * is about to cut away, and every junction there read as a wall (seed 2024, 24 December 2026).
   */
  const graded = (p: { x: number; z: number }, dx: number, dz: number, y0: number, y1: number, end: number, col: number, row: number) => {
    const i = row * resolution + col
    const was = heights[i], near = roadDist[i]
    if (near <= ROAD_FLAT_HALF || (!data.settings.dry && was < 1)) return was
    const x = col * cell - half - p.x, z = row * cell - half - p.z
    const along = Math.max(0, Math.min(end, x * dx + z * dz))
    const distance = Math.hypot(x - along * dx, z - along * dz)
    if (distance >= reach) return was
    const target = y0 + (y1 - y0) * smoothstep(0, end, along)
    let meet = target
    if (near < reach) {
      const road = networkFlatHeight(data, heights, roadDist, x + p.x, z + p.z)
      meet = road + (target - road) * smoothstep(ROAD_FLAT_HALF, reach, near)
    }
    if (distance <= ROAD_FLAT_HALF) return meet
    const blended = was + (meet - was) * (1 - smoothstep(ROAD_FLAT_HALF, reach, distance))
    if (near >= reach) return blended
    const out = distance - ROAD_FLAT_HALF
    return Math.max(meet - out * MOUTH_BANK, Math.min(meet + out * MOUTH_BATTER, blended))
  }
  /** That surface on a line `side` metres off the centre, `d` metres up the approach: between the four cells round the point. */
  const surface = (p: { x: number; z: number }, dx: number, dz: number, y0: number, y1: number, end: number, d: number, side: number) => {
    const fx = Math.max(0, Math.min(period - 1e-3, (p.x + dx * d - dz * side + half) / cell))
    const fz = Math.max(0, Math.min(period - 1e-3, (p.z + dz * d + dx * side + half) / cell))
    const col = Math.floor(fx), row = Math.floor(fz), u = fx - col, w = fz - row
    const at = (c: number, r: number) => graded(p, dx, dz, y0, y1, end, c, r)
    return (at(col, row) * (1 - u) + at(col + 1, row) * u) * (1 - w) + (at(col, row + 1) * (1 - u) + at(col + 1, row + 1) * u) * w
  }
  /** The steepest 4 m step on that surface, on the centre line and both wheel lines, wherever a network road is near: degrees. */
  const mouthStep = (p: { x: number; z: number }, dx: number, dz: number, y0: number, y1: number, end: number) => {
    let most = 0
    for (let d = 0; d + 4 <= end; d += 2) {
      // Far from every network road the surface is the profile, whose grade is already capped.
      if (sampleRoadDist(data, p.x + dx * (d + 2), p.z + dz * (d + 2)) > reach + 12) continue
      for (const side of [0, 6, -6]) {
        const rise = surface(p, dx, dz, y0, y1, end, d + 4, side) - surface(p, dx, dz, y0, y1, end, d, side)
        most = Math.max(most, Math.abs(rise) / 4)
      }
    }
    return Math.atan(most) * 180 / Math.PI
  }
  /** How far the ground the approach sets out across, off the network road's flat, stands from the approach: the cutting or fill its mouth opens, metres. */
  const mouthDepth = (p: { x: number; z: number }, dx: number, dz: number, y0: number, y1: number, end: number) => {
    let most = 0
    for (let d = 12; d <= 24 && d < end; d += 4) for (const side of [0, 6, -6]) {
      const x = p.x + dx * d - dz * side, z = p.z + dz * d + dx * side
      if (sampleRoadDist(data, x, z) <= ROAD_FLAT_HALF) continue
      most = Math.max(most, Math.abs(sampler.heightAt(x, z) - (y0 + (y1 - y0) * smoothstep(0, end, d))))
    }
    return most
  }
  for (const { p, length } of joins) {
    const end = length
    if (end < 4) continue
    // No junction further off can be cheaper than the one that will be taken.
    const beat = best ? best.cost : Infinity
    if (end >= beat) break
    // A better junction is looked for near the first choice, not across the world: an approach
    // at most twice as long and 150 m. The search for the cheapest of all runs as far as it
    // always did, until no approach that long could cost less.
    if (first && !best && end > first.plan.end * 2 + 150 && end >= first.cost) break
    const dx = (mon.x - p.x) / length, dz = (mon.z - p.z) / length
    const y0 = sampler.heightAt(p.x, p.z), y1 = mon.y
    if (1.5 * Math.abs(y1 - y0) > MAX_GRADE * end) continue
    let cost = end
    for (let d = 4; d < end && cost < beat; d += 4) {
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
    if (cost >= beat) continue
    const junction: Junction = {
      plan: { ox: p.x, oz: p.z, dx, dz, start: 0, flatEnd: 0, end, y0, y1, landing: false }, cost,
      depth: mouthDepth(p, dx, dz, y0, y1, end), step: mouthStep(p, dx, dz, y0, y1, end),
    }
    if (!first || cost < first.cost) first = junction
    if (junction.step > MOUTH_STEP_PLAN_DEG) continue
    if (!sound || cost < sound.cost) sound = junction
    if (junction.depth <= MOUTH_CUT_MOST) best = junction
  }
  const taken = best ?? sound ?? first
  if (!taken || !first) return undefined
  const moved = Math.sqrt((first.plan.ox - taken.plan.ox) ** 2 + (first.plan.oz - taken.plan.oz) ** 2)
  return {
    ...taken.plan, depth: taken.depth, step: taken.step,
    deep: taken.depth > MOUTH_CUT_MOST, steep: taken.step > MOUTH_STEP_PLAN_DEG,
    passed: (taken !== first ? { depth: first.depth, step: first.step, moved, longer: taken.plan.end - first.plan.end } : undefined) as MonumentJoin['passed'],
  }
}

/**
 * Where a monument's road may go at all: off liquid by a road's half width and off the landing
 * pads, the tests the straight approach above puts to its line. For the routed road of
 * monumentRoad.ts, which adds the limits of grade, side slope and earthwork itself.
 */
export function monumentRoadGround(data: TerrainData): (x: number, z: number) => boolean {
  const liquidGrid = buildLiquidGrid(data)
  const pads = data.layout.spawns, clear = sq(SPAWN_BLEND_RADIUS + 18)
  return (x, z) => liquidClear(data, x, z, ROAD_FLAT_HALF, liquidGrid) &&
    !pads.some(pad => sq(x - pad.x) + sq(z - pad.z) < clear)
}

/**
 * Reserve the approach before arches, ramps, caves and forest choose their sites. `routed` is the
 * routed monument road of monumentRoad.ts, laid in place of the straight `approach` where roads
 * that arrive are on (#1009).
 */
export function applyRouteSurfaces(data: TerrainData, sampler: HeightSampler, approach?: ReturnType<typeof planMonumentApproach>, routed?: Road | null): void {
  const palette = data.settings.planetRouteStyles && PLANET_ROAD_SURFACES[data.settings.look]
  if (!palette) return
  for (const road of data.roads) road.surface = palette.routes?.[road.kind] ?? palette.network
  if (routed && palette.monument) {
    gradeMonumentRoad(data, sampler, routed)
    data.roads.push({ ...routed, surface: palette.monument })
  } else if (approach && palette.monument) {
    const { face, fill } = gradeRampRoad(data, sampler, approach, palette.monument)
    data.monumentJoin = {
      x: approach.ox, y: approach.y0, z: approach.oz, road: data.roads.length - 1, depth: approach.depth, step: approach.step, face, fill,
      deep: approach.deep, steep: approach.steep,
      ...(approach.passed ? { passed: approach.passed } : {}),
    }
  }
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
    const placed: ArchitecturePlacement[] = []
    const plans = new Map<ArchitecturePlacement, NonNullable<ReturnType<typeof planRampRoad>>[]>()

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

    // The road end classifier's flood, on the ground as it stands when ramps are placed.
    const mouths = roadArrivalsOn(data) ? pocketFlood(data, dry ? null : SEA_LEVEL) : null
    const stripWalled = (plan: NonNullable<ReturnType<typeof planRampRoad>>): boolean => {
      const { ox, oz, dx, dz, start, end } = plan
      const back = Math.min(BARRIER_BACK, (end - start) / 2)
      // The far end is the open one; the near end stands at the ramp.
      return mouths!.walled({ x: ox + dx * end, z: oz + dz * end }, dx, dz, back)
    }
    /** Candidate sites struck off for a kind of ramp, and the candidate the last search chose. */
    const struck = new Set<string>()
    let bestIndex = -1
    const siteIndex = new Map<ArchitecturePlacement, number>()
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
      let best: ArchitecturePlacement | null = null

      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i]
        if (c.ny < minNy || c.relief > maxRelief) continue
        if (struck.size && struck.has(`${kind}:${i}`)) continue

        const discoverBonus = slotIdx === 0 ? c.discoverBonus : 0
        const flatBonus = (c.ny - minNy) * 18
        const jitter = unit(hash2(i, seed, 919 + slotIdx)) * 3.0
        const clusterPenalty = c.clusterPenalty
        // Exact upper-bound prune: skip clearsDynamic, orientationClear, and clearLaunchLane when
        // even the maximum possible orientation score cannot beat bestScore.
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
          // Evaluate clearLaunchLane strictly in descending score order (tie-breaking by smallest k),
          // stopping as soon as the highest surviving direction passes or no remaining direction can beat bestScore.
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
            const entry = planRampRoad(data, s, site, placed, -1, -offset, false, poolGrid, archPiers)
            if (!entry || entry.end - entry.start < 32) continue
            roads.push(entry)
            if (kind === 'spine-ramp' || kind === 'split-kickers') {
              const reverse = planRampRoad(data, s, site, placed, 1, offset, false, poolGrid, archPiers)
              if (!reverse || reverse.end - reverse.start < 32) continue
              roads.push(reverse)
            } else if (kind === 'launch-ramp') {
              const landing = planRampRoad(data, s, site, placed, 1, 0, true, poolGrid, archPiers)
              // With roads that arrive, a landing strip is a strip or nothing: a stub under 32 m
              // (the shortest run-in a ramp may have) is four road points ending wherever the
              // ground stopped it, and two of the last three walled aprons were such stubs.
              if (landing && (!mouths || landing.end - landing.start >= 32)) roads.push(landing)
            }
          }
          if (best) plans.delete(best)
          plans.set(site, roads)
          bestScore = score
          best = site
          bestIndex = i
          siteIndex.set(site, i)
        }
      }
      return best
    }
    /**
     * Roads that arrive (#1009): the best site whose strips do not end in a walled pocket. A
     * run-in or landing strip whose open end is shut in by ground no wheeled vehicle climbs is a
     * road into a box canyon, so that site is struck off and the next best takes the ramp. Only
     * the winner of each search is tested (about one flood a ramp): testing every candidate that
     * led for a moment cost a Badlands world a hundred milliseconds.
     */
    const findOpen = (kind: ArchitectureKind, slotIdx: number, strict: boolean): ArchitecturePlacement | null => {
      for (let tries = 0; tries < 16; tries++) {
        const pick = findBest(kind, slotIdx, strict)
        if (!pick || !mouths || !(plans.get(pick) ?? []).some(stripWalled)) return pick
        plans.delete(pick)
        struck.add(`${kind}:${bestIndex}`)
      }
      return null
    }

    const fallbackKinds: readonly ArchitectureKind[] = [
      'launch-ramp',
      'sky-overlook',
      'spine-ramp',
      'split-kickers',
    ]
    // Grading a strip along a hillside cuts a bench, and the bench's own cut faces can shut the
    // strip's end in where the ungraded slope did not (obsidian seed 271828: a run-in on the flank
    // of an islet's crater). So with roads that arrive the strips are tested again once graded; a
    // site that fails is struck off and the ramps are placed afresh on the ground as it was.
    const before = mouths ? { heights: data.heights.slice(), roadDist: data.roadDist.slice(), roads: data.roads.length } : null
    for (let attempt = 0; ; attempt++) {
    for (let slot = 0; slot < targetCount; slot++) {
      const kind = PLAN_SEQUENCE[slot % PLAN_SEQUENCE.length]
      let pick = findOpen(kind, slot, true) ?? findOpen(kind, slot, false)
      if (!pick) {
        for (const alt of fallbackKinds) {
          if (alt === kind) continue
          pick = findOpen(alt, slot, true) ?? findOpen(alt, slot, false)
          if (pick) break
        }
      }
      if (pick) {
        placed.push(pick)
        invalidateNear(pick.x, pick.z)
      }
    }

    if (mon) shapeApron(data, mon)
    for (const site of placed) shapeApron(data, site)
    for (const site of placed) {
      for (const plan of plans.get(site) ?? []) gradeRampRoad(data, s, plan)
    }
    if (!before) break
    // One flood a strip: the verdicts serve both the retry and the record.
    const verdicts = placed.map(site => (plans.get(site) ?? []).map(plan => ({ plan, walled: stripWalled(plan) })))
    const shut = placed.filter((_, i) => verdicts[i].some(verdict => verdict.walled))
    if (!shut.length || attempt >= 3) {
      // What this check made of every strip left standing, for the census to set beside the
      // classifier's reading of the finished world.
      data.roadApronChecks = verdicts.flat().map(({ plan, walled }) => ({
        x: plan.ox + plan.dx * plan.end, z: plan.oz + plan.dz * plan.end, dx: plan.dx, dz: plan.dz,
        back: Math.min(BARRIER_BACK, (plan.end - plan.start) / 2), walled, rounds: attempt,
      }))
      break
    }
    for (const site of shut) struck.add(`${site.kind}:${siteIndex.get(site)}`)
    data.heights.set(before.heights)
    data.roadDist.set(before.roadDist)
    data.roads.length = before.roads
    placed.length = 0
    plans.clear()
    placedSpawnMask = 0
    for (const cache of orientCaches) cache.clear()
    }
    data.architectures = placed
  },
}
