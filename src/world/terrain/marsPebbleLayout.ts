/**
 * Close-range Martian pebbles and cobbles (issue 486, Phase 2): where they lie, how large, what
 * shape, and how each sits in the ground. Pure numbers with no renderer imports, so tests check
 * every stone's seat on the CPU with the same transform the vertex shader applies.
 *
 * Mars only (`look === LOOK_MARS`, the test Phase 1 uses). The world is cut into square cells
 * that tile it exactly; a cell's stones are a function of the world seed and the cell's own
 * wrapped coordinates, so they are the same on every visit and for every player.
 *
 * Density follows the ground signals Phase 1's boulder layout reads (`marsRockLayout.ts`):
 * slope, ten-metre curvature (crater rims up, hollows down), the volcanic grid and the same
 * seeded patch field, plus nearness to Phase 1's own boulders. So the pebbles gather where the
 * boulders already say "rocky": thick round boulders and along rims and talus, a gravel lag on
 * flat pans, thin in the sand corridors between megaripple trains, in hollows and on steep
 * slopes, and none on roads, pads, caves or structures.
 */
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { onRaceCourse } from '../riftTraffic/raceCrater'
import { nearCavern } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import { LOOK_MARS } from './marsRegolith'
import type { MarsRock } from './marsRockLayout'
import { MICRO_FLAG } from './clipmapMicro'
import { fbm, hash2, subSeed } from './noise'
import { PAD_SURFACE_RADIUS, ROAD_FLAT_HALF } from './roadConstants'
import type { HeightSampler } from './sampler'
import { structuralOccupancy } from './sceneryOccupancy'

/** Target cell edge, metres; the real edge divides the world exactly (`PebbleField.cell`). */
export const PEBBLE_CELL_TARGET = 8
/** Stratified candidates a cell side: one per square metre or so at the target edge. */
export const PEBBLE_GRID = 8
/** The largest share of candidates a cell keeps: its densest ground. */
export const PEBBLE_MAX_PER_CELL = PEBBLE_GRID * PEBBLE_GRID
/** Horizontal half sizes, metres: stones 8 to 35 cm across. */
export const PEBBLE_MIN_RADIUS = 0.04
export const PEBBLE_MAX_RADIUS = 0.175
/** Floats per stone in a cell's array and in the instance buffers (four vec4). */
export const PEBBLE_FLOATS = 16
/** The shallowest a stone is set into the ground, metres: about the drawn ground's own wobble (1 cm). */
export const PEBBLE_MIN_EMBED = 0.008
/** Share of a stone's height set into the ground. */
export const PEBBLE_EMBED_SHARE = 0.2
/** A stone whose crown would stand less than this share of its height clear of the ground is not placed. */
export const PEBBLE_MIN_SHOW = 0.6
/** Horizontal reach of the shapes' base ring, in local units (`marsPebbleShapes.ts`). */
export const PEBBLE_BASE_REACH = 1.12

/*
 * Layout of one stone's sixteen floats:
 *  0..3   x, y, z (the seat: base plane centre, world metres on the canonical tile), radius r
 *  4..7   yaw, block weight, wedge weight, plate weight (round is what is left)
 *  8..11  ground normal x and z (y is implied), tint 0..1, height ratio (height / r)
 *  12..15 elongation, micro relief weight, rank 0..1 (thinning order), birth time (set when shown)
 */

export interface PebbleOptions {
  /** World density multiplier (`terrain.marsPebbleDensity`). */
  density: number
  /** World size multiplier (`terrain.marsPebbleSize`). */
  size: number
}

/** Everything a world's cells read, built once per world. */
export interface PebbleField {
  data: TerrainData
  sampler: HeightSampler
  seed: number
  patchSeed: number
  cellsPerSide: number
  cell: number
  reachSq: number
  occupancy: ReturnType<typeof structuralOccupancy>
  /** Phase 1 boulders bucketed by 16 m square (toroidally wrapped): their x, z, radius. */
  boulders: Map<number, number[]>
  /** Number of 16 m boulder buckets per world side for toroidal wrap lookups. */
  boulderBuckets: number
  /** The clipmap's packed flags (RGBA floats, alpha carries MICRO_FLAG) and its side, if any. */
  atlas: { data: ArrayLike<number>; n: number } | null
}

const BOULDER_BUCKET = 16
const modBucket = (b: number, n: number): number => ((b % n) + n) % n
const bucketKey = (bx: number, bz: number, n: number): number => modBucket(bx, n) * n + modBucket(bz, n)
const unit = (h: number, shift: number): number => ((h >>> shift) & 1023) / 1023
const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)
const smooth = (lo: number, hi: number, x: number): number => {
  const t = clamp01((x - lo) / (hi - lo))
  return t * t * (3 - 2 * t)
}

/** True on Mars with the setting on: the same world test Phase 1 uses. */
export function marsPebblesActive(look: number, setting: number): boolean {
  return Math.round(look) === LOOK_MARS && Number(setting) > 0.5
}

/** A world's pebble field, or null on any world but Mars. */
export function createPebbleField(
  data: TerrainData, sampler: HeightSampler, rocks: readonly MarsRock[],
  atlas: PebbleField['atlas'] = null,
): PebbleField | null {
  if (Math.round(data.settings.look) !== LOOK_MARS) return null
  const cellsPerSide = Math.max(1, Math.round(data.size / PEBBLE_CELL_TARGET))
  const boulderBuckets = Math.max(1, Math.round(data.size / BOULDER_BUCKET))
  const boulderStep = data.size / boulderBuckets
  const boulders = new Map<number, number[]>()
  for (const r of rocks) {
    const key = bucketKey(Math.floor(r.x / boulderStep), Math.floor(r.z / boulderStep), boulderBuckets)
    let list = boulders.get(key)
    if (!list) boulders.set(key, list = [])
    list.push(r.x, r.z, r.radius)
  }
  const reach = data.layout.islandRadius * 1.15
  return {
    data, sampler,
    seed: subSeed(data.seed, 4861),
    // Phase 1's own patch field, so pans and corridors fall where its plains clusters do.
    patchSeed: subSeed(data.seed, 487),
    cellsPerSide,
    cell: data.size / cellsPerSide,
    reachSq: reach * reach,
    occupancy: structuralOccupancy(data),
    boulders,
    boulderBuckets,
    atlas,
  }
}

/** The ground signals at a point that the density reads. */
export interface PebbleSignals {
  /** 1 - normal.y. */
  slope: number
  /** Height above the mean of the ground 10 m away: positive on rims and ridges, negative in hollows. */
  curv: number
  /** The volcanic grid, 0..1. */
  volcanic: number
  /** Phase 1's seeded patch field, about -1..1. */
  patch: number
  /** Nearness to a Phase 1 boulder: 1 at its foot, 0 a few of its radii away. */
  boulder: number
  /**
   * Phase 1's rocks within 20 m, as 0..1. Ten-metre curvature alone cannot tell a crater rim
   * from the rounded top of a dune; ground Phase 1 found rocky enough to strew rocks on can.
   */
  cluster: number
}

/**
 * Stones per square metre at full density. Flat ground that is not rocky is the rippled sand,
 * which the wind keeps swept: near none there. Stones gather round Phase 1's boulders and on
 * rims, talus and volcanic ground, with a sparse lag on gravel pans; none on steep slopes.
 */
export function pebbleDensity(s: PebbleSignals): number {
  if (!Number.isFinite(s.slope + s.curv + s.volcanic + s.patch + s.boulder + s.cluster)) return 0
  const rim = smooth(0.12, 0.45, s.curv)
  const talus = smooth(0.06, 0.12, s.slope) * (1 - smooth(0.38, 0.46, s.slope))
  const volc = smooth(0.25, 0.5, s.volcanic)
  const rocky = Math.max(rim, talus, volc) * clamp01(s.cluster)
  const boulder = clamp01(s.boulder)
  const flat = 1 - smooth(0.06, 0.16, s.slope)
  const pan = flat * smooth(0.04, 0.15, s.patch)
  const sand = flat * (1 - rocky) * (1 - pan)
  const steep = 1 - smooth(0.40, 0.52, s.slope)
  const hollow = smooth(0.15, 0.5, -s.curv)
  let d = PEBBLE_BASE_DENSITY + 0.5 * rocky + 1.1 * boulder + 0.06 * pan
  d *= steep * (1 - 0.8 * hollow) * (1 - 0.97 * sand * (1 - boulder))
  return Math.max(0, d)
}

/** The thinnest scatter anywhere, stones per square metre. */
const PEBBLE_BASE_DENSITY = 0.004
/** The most `pebbleDensity` can give at a boulder nearness, for the cheap reject. */
const densityBound = (near: number, cluster: number): number => PEBBLE_BASE_DENSITY + 0.5 * cluster + 0.06 + 1.1 * near

/** Phase 1's rocks within 20 m of a point, as `PebbleSignals.cluster`: 0 with none, 1 with three or more. */
export function rockCluster(field: PebbleField, x: number, z: number): number {
  const size = field.data.size, bn = field.boulderBuckets, step = size / bn
  const bx = Math.floor(x / step), bz = Math.floor(z / step)
  let n = 0
  for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) {
    const list = field.boulders.get(bucketKey(bx + a, bz + b, bn))
    if (!list) continue
    for (let i = 0; i < list.length; i += 3) {
      if (Math.hypot(wrapDelta(x, list[i], size), wrapDelta(z, list[i + 1], size)) < 20) n++
    }
  }
  return smooth(0.5, 3, n)
}

/** How near a point is to Phase 1's boulders (`PebbleSignals.boulder`), or -1 inside one. */
export function boulderNearness(field: PebbleField, x: number, z: number): number {
  const size = field.data.size, bn = field.boulderBuckets, step = size / bn
  const bx = Math.floor(x / step), bz = Math.floor(z / step)
  let near = 0
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
    const list = field.boulders.get(bucketKey(bx + a, bz + b, bn))
    if (!list) continue
    for (let i = 0; i < list.length; i += 3) {
      const d = Math.hypot(wrapDelta(x, list[i], size), wrapDelta(z, list[i + 1], size)), r = list[i + 2]
      if (d < r * 0.95) return -1
      near = Math.max(near, 1 - smooth(r, r * 3 + 2.5, d))
    }
  }
  return near
}

/** The clipmap's micro relief weight at a point (as `clipmap.ts` interpolates MICRO_FLAG). */
export function microWeightAt(field: PebbleField, x: number, z: number): number {
  const atlas = field.atlas
  if (!atlas) return 0
  const data = field.data, n = atlas.n
  const half = data.size * 0.5, invCell = 1 / data.cell
  const gx = (x + half) * invCell, gz = (z + half) * invCell
  const i = Math.floor(gx), j = Math.floor(gz), u = gx - i, v = gz - j
  const i0 = ((i % n) + n) % n, i1 = i0 + 1 < n ? i0 + 1 : 0
  const j0 = ((j % n) + n) % n, j1 = j0 + 1 < n ? j0 + 1 : 0
  const a = atlas.data
  const flag = (ii: number, jj: number) => ((a[4 * (jj * n + ii) + 3] | 0) & MICRO_FLAG) ? 1 : 0
  const lowTri = u + v <= 1
  return lowTri
    ? flag(i0, j0) * (1 - u - v) + flag(i1, j0) * u + flag(i0, j1) * v
    : flag(i1, j1) * (u + v - 1) + flag(i0, j1) * (1 - u) + flag(i1, j0) * (1 - v)
}

const cellRoadIndex = (data: TerrainData, x: number, z: number): number => {
  const half = data.size * 0.5, invCell = 1 / data.cell, n = data.resolution
  const wx = x >= -half && x < half ? x : wrapCoord(x, data.size)
  const wz = z >= -half && z < half ? z : wrapCoord(z, data.size)
  let ix = Math.round((wx + half) * invCell), iz = Math.round((wz + half) * invCell)
  if (ix < 0) ix = 0; else if (ix >= n) ix = n - 1
  if (iz < 0) iz = 0; else if (iz >= n) iz = n - 1
  return iz * n + ix
}

/**
 * Rotate a local vector into the world: elongation and scale first (x by r e, y by r k,
 * z by r / e), then the yaw about local up, then the tilt that takes up onto the ground normal
 * (nx, ny, nz). The vertex shader (`MarsPebbles.ts`) does exactly this.
 */
export function pebbleToWorld(
  lx: number, ly: number, lz: number,
  r: number, k: number, e: number, yaw: number, nx: number, nz: number,
  out: [number, number, number],
): [number, number, number] {
  let x = lx * r * e, y = ly * r * k, z = lz * r / e
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const tx = x * c + z * s
  z = -x * s + z * c
  x = tx
  const ny = Math.sqrt(Math.max(0, 1 - nx * nx - nz * nz))
  // Rodrigues about axis up x n = (nz, 0, -nx) / |.|, by the angle whose cosine is ny.
  const sn = Math.hypot(nx, nz)
  if (sn > 1e-6) {
    const ax = nz / sn, az = -nx / sn
    const dot = ax * x + az * z
    // k x v with k = (ax, 0, az): (0*z - az*y, az*x - ax*z, ax*y - 0*x)
    const cx = -az * y, cy = az * x - ax * z, cz = ax * y
    const omc = 1 - ny
    x = x * ny + cx * sn + ax * dot * omc
    y = y * ny + cy * sn
    z = z * ny + cz * sn + az * dot * omc
  }
  out[0] = x; out[1] = y; out[2] = z
  return out
}

const v3: [number, number, number] = [0, 0, 0]
const normal = { x: 0, y: 1, z: 0 }

/**
 * Plant one cell (wrapped indices `ci`, `cj`) into `out` from `offset`; returns how many stones.
 * Positions are on the canonical tile. A pure function of the world, the cell and `opts`.
 */
export function plantPebbleCell(field: PebbleField, ci: number, cj: number, opts: PebbleOptions, out: Float32Array, offset = 0): number {
  const { data, sampler, cellsPerSide: N, cell } = field
  const wi = ((ci % N) + N) % N, wj = ((cj % N) + N) % N
  const half = data.size * 0.5
  const x0 = -half + wi * cell, z0 = -half + wj * cell
  const cx = x0 + cell * 0.5, cz = z0 + cell * 0.5
  if (cx * cx + cz * cz > field.reachSq) return 0
  const density = Math.max(0, opts.density), sizeMul = Math.max(0.1, opts.size)
  if (density <= 0) return 0

  // Ten-metre signals once a cell, as Phase 1 reads them once a grid point.
  const hC0 = sampler.heightAt(cx, cz)
  const hAvg = 0.25 * (sampler.heightAt(cx + 10, cz) + sampler.heightAt(cx - 10, cz) + sampler.heightAt(cx, cz + 10) + sampler.heightAt(cx, cz - 10))
  const curv = hC0 - hAvg
  const volcanic = data.volcanic[cellRoadIndex(data, cx, cz)] ?? 0
  const patch = fbm(cx * 0.011, cz * 0.011, field.patchSeed, 2)
  const cluster = rockCluster(field, cx, cz)
  const spawns = data.layout.spawns
  const padClear = PAD_SURFACE_RADIUS + 2
  const step = cell / PEBBLE_GRID, area = step * step
  const caves = data.caves ?? []

  let count = 0
  for (let gz = 0; gz < PEBBLE_GRID; gz++) {
    for (let gx = 0; gx < PEBBLE_GRID; gx++) {
      const h = hash2(wi * PEBBLE_GRID + gx, wj * PEBBLE_GRID + gz, field.seed)
      const x = x0 + (gx + unit(h, 0)) * step
      const z = z0 + (gz + unit(h, 10)) * step
      const near = boulderNearness(field, x, z)
      if (near < 0) continue
      // Cheap reject before the ground is sampled: the most this candidate could keep.
      const accept = unit(h, 20)
      const bound = density * area * densityBound(near, cluster)
      if (accept > bound) continue

      const hC = sampler.heightAndNormalAt(x, z, normal)
      if (!Number.isFinite(hC) || hC < 1.5) continue
      const slope = 1 - normal.y
      const d = pebbleDensity({ slope, curv, volcanic, patch, boulder: near, cluster }) * density
      if (accept > d * area) continue

      const ri = cellRoadIndex(data, x, z)
      if (data.roadDist[ri] < ROAD_FLAT_HALF + 0.5) continue
      if (data.raceCrater && onRaceCourse(data.raceCrater, data.size, x, z)) continue
      let blocked = false
      for (let i = 0; i < spawns.length && !blocked; i++) {
        let dx = x - spawns[i].x, dz = z - spawns[i].z
        if (dx > half) dx -= data.size; else if (dx < -half) dx += data.size
        if (dz > half) dz -= data.size; else if (dz < -half) dz += data.size
        blocked = dx * dx + dz * dz < padClear * padClear
      }
      for (let i = 0; i < caves.length && !blocked; i++) {
        const c = caves[i]
        let dx = x - c.x, dz = z - c.z
        if (dx > half) dx -= data.size; else if (dx < -half) dx += data.size
        if (dz > half) dz -= data.size; else if (dz < -half) dz += data.size
        blocked = Math.hypot(dx, dz) < c.clearRadius + 1
      }
      if (blocked || nearCavern(data, x, z, 2) || field.occupancy.overlaps(x, z, 0.3, 0.5)) continue

      // Size and form: many small, few large; rocky ground and boulder aprons run larger and blockier.
      const h2 = hash2(wi * PEBBLE_GRID + gx + 7919, wj * PEBBLE_GRID + gz - 7907, field.seed)
      const rocky = Math.max(Math.max(smooth(0.12, 0.45, curv), smooth(0.06, 0.12, slope), smooth(0.25, 0.5, volcanic)) * cluster, near)
      const sizeU = Math.pow(unit(h2, 0), 2.4 - 1.1 * rocky)
      const r = Math.min(PEBBLE_MAX_RADIUS, (PEBBLE_MIN_RADIUS + (PEBBLE_MAX_RADIUS - PEBBLE_MIN_RADIUS) * sizeU) * sizeMul)
      // Blocks and wedges stand up; plates are few and thick enough to read as stones.
      const pick = unit(h2, 10)
      let wBlock = 0, wWedge = 0, wPlate = 0, k: number
      if (pick < 0.4 + 0.3 * rocky) { wBlock = 0.65 + 0.35 * unit(h2, 20); k = 0.75 + 0.25 * unit(h, 5) }
      else if (pick < 0.78 + 0.12 * rocky) { wWedge = 0.65 + 0.35 * unit(h2, 20); k = 0.7 + 0.25 * unit(h, 5) }
      else if (pick < 0.92) { k = 0.65 + 0.25 * unit(h, 5) } // wind-polished round pebble
      else { wPlate = 0.6 + 0.3 * unit(h2, 20); k = 0.42 + 0.14 * unit(h, 5) }
      const e = 1 + 0.45 * unit(h2, 5)
      const yaw = unit(h, 15) * Math.PI * 2
      const tint = unit(h2, 15)
      // Below 1, so a share of 1 keeps every stone.
      const rank = (hash2(wi * 131 + gx, wj * 137 + gz, field.seed + 3) & 1023) / 1024

      // Seat: the base plane is tangent to the ground at the centre, lowered until no point of
      // the base ring stands over the ground, then set in by the embed.
      const nx = normal.x, nz = normal.z
      const reachR = r * e * PEBBLE_BASE_REACH
      let lift = 0
      for (let q = 0; q < 8; q++) {
        const a = (q / 8) * Math.PI * 2
        const px = Math.cos(a) * reachR, pz = Math.sin(a) * reachR
        const plane = hC - (nx * px + nz * pz) / Math.max(0.2, normal.y)
        const g = sampler.heightAt(x + px, z + pz)
        if (plane - g > lift) lift = plane - g
      }
      const height = r * k
      const embed = Math.max(PEBBLE_MIN_EMBED, PEBBLE_EMBED_SHARE * height)
      const y = hC - lift - embed
      const crown = pebbleToWorld(0, 1, 0, r, k, e, yaw, nx, nz, v3)[1] + y
      if (crown < hC + PEBBLE_MIN_SHOW * height) continue

      const o = offset + count * PEBBLE_FLOATS
      out[o] = x; out[o + 1] = y; out[o + 2] = z; out[o + 3] = r
      out[o + 4] = yaw; out[o + 5] = wBlock; out[o + 6] = wWedge; out[o + 7] = wPlate
      out[o + 8] = nx; out[o + 9] = nz; out[o + 10] = tint; out[o + 11] = k
      out[o + 12] = e; out[o + 13] = microWeightAt(field, x, z); out[o + 14] = rank; out[o + 15] = 0
      count++
    }
  }
  return count
}
