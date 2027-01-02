import * as T from 'three/webgpu'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { Fn, If, attribute, cameraViewMatrix, clamp, float, mix, modelWorldMatrix, positionGeometry, renderGroup, select, smoothstep, texture, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { nearWeldedRock } from './caves/cavernLayout'
import { CAVERN_REACH } from './caves/cavernShape'
import { BICUBIC_DRIVABLE_CLAMP, BICUBIC_STEEP_CLAMP, BICUBIC_STEEP_FULL, BICUBIC_STEEP_START } from './bicubic'
import type { TerrainData } from './generate'
import type { GroundNode } from './material'
import { MORPH_START, MORPH_END } from './clipmapGrid'
import { curveInverseRadius, limbEaseUniform } from '../curve'
import { iceLight } from '../sky/glacialOrbitNodes'
import { AO_LEAST, CAVITY_UNPACK, type CavityField, cachedCavitySteps, cachedShade, packCavity, shadeSteps } from './cavity'
import { wideSkyOn } from '../weather/skyReach'
import { CANOPY_SCALE, ROAD_STEPS, canopyCoverSteps, packRoadCanopy } from './canopyCover'
import { MICRO_FLAG, MICRO_HEIGHT, MICRO_FADE_START, reliefExclusions, reliefProfile, reliefHarmonics } from './clipmapMicro'
import { realHoleState } from './caves/realHoles'
import { insetHoleCellsSteps, insetSinkLevels } from './terrainInsets'
import { ROAD_DIST_CAP } from './generate'
import { MAX_GRADE, ROAD_FLAT_HALF, ROAD_SHOULDER, ROAD_WIDTH } from './roadConstants'
import { crownReach, hasGlassCrown } from './massif'
import { drain, type SliceStep } from '../../core/sliced'
import { snowDeformCompiled, snowDeformVertexDispNode } from './snowDeform'
import { StrokeSketch, type CellBox } from './strokeSketch'
import type { SculptStamp } from './sculpt'

// Two 10-bit octahedral normal coordinates and one smoothing flag fit exactly in a float.
const NORMAL_RANGE = 1024
export const SMOOTH_FLAG = NORMAL_RANGE * NORMAL_RANGE
/**
 * Terrain insets (#762): the top two bits of the alpha channel (2^22 and 2^23, above MICRO_FLAG) carry
 * a lattice point's sink level, 0 to 3 (terrainInsets.ts insetSinkLevels): how many cells round the
 * point an inset draws itself. The whole word stays below 2^24, exact in a float.
 */
export const HOLE_FLAG = 2 ** 22
/**
 * How far a hidden vertex is sunk (m). Its cells are drawn by the inset over it, and the rim cells
 * keep their outer corners, so this only has to put the hidden grid below anything seen through the
 * inset's own surface: under the pit's floor and the rock's lowest wall.
 */
export const HOLE_SINK = 40
interface PackedClipmap { rgba: Float32Array; relief: number; cells: Uint8Array | null }

// Fit the normal used for lighting across the
// whole bank beside a deep cut, including the lip just beyond the excavation.
// Run before adding the micro and inset bits. Welded vertices, flat ledges
// and the road itself have no smoothing flag inside the road exclusion.
function shadeCuts(data: TerrainData, rgba: Float32Array, cuts: Uint32Array) {
  const { heights, resolution: row, roadDist } = data
  const n = row - 1
  const wrap = (i: number) => (i + n) % n
  const banks = new Set<number>()
  // A raised road can reach an immovable rock or cave edge, leaving
  // a steep face on the downhill side with no excavation above it.
  // Share lighting across the lip without changing the height flags.
  for (let z=0; z<n; z++) for (let x=0; x<n; x++) {
    const k = z*row+x
    if (roadDist[k]>20) continue
    const rise = Math.max(Math.abs(heights[z*row+wrap(x-1)]-heights[z*row+x+1]),
      Math.abs(heights[wrap(z-1)*row+x]-heights[k+row]))
    if (rise<2*data.cell) continue
    for (let j=-1; j<=1; j++) for (let i=-1; i<=1; i++) {
      const a=wrap(x+i), b=wrap(z+j)
      if (roadDist[b*row+a]>ROAD_WIDTH/2) banks.add(b*n+a)
    }
  }
  for (const index of cuts) {
    const cx = index % row, cz = Math.floor(index / row)
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
      const x = wrap(cx + i), z = wrap(cz + j)
      if (roadDist[z * row + x] <= 20 && rgba[4 * (z * n + x) + 3] >= SMOOTH_FLAG) banks.add(z * n + x)
    }
  }
  // Separable derivative of a binomial blur. A linear ramp reproduces
  // the original two-cell difference exactly, even across the tile seam.
  const weights = [1, 4, 6, 4, 1]
  for (const k of banks) {
    const x = k % n, z = Math.floor(k / n)
    let dx = 0, dz = 0
    for (let i = -2; i <= 2; i++) {
      const r = wrap(z + i) * row, c = wrap(x + i)
      dx += weights[i + 2] * (heights[r + wrap(x - 2)] - heights[r + wrap(x + 2)]
        + 2 * (heights[r + wrap(x - 1)] - heights[r + wrap(x + 1)]))
      dz += weights[i + 2] * (heights[wrap(z - 2) * row + c] - heights[wrap(z + 2) * row + c]
        + 2 * (heights[wrap(z - 1) * row + c] - heights[wrap(z + 1) * row + c]))
    }
    const half = (NORMAL_RANGE - 1) / 2
    const scale = half / (Math.abs(dx) + 128 * data.cell + Math.abs(dz))
    const flag = rgba[4*k+3] & SMOOTH_FLAG
    rgba[4 * k + 3] = flag + Math.round(half + dx * scale) + NORMAL_RANGE * Math.round(half + dz * scale)
  }
}

// A diagonal cut can have level triangles halfway up its face. Grow the
// exposed bed from the excavated floor, independent of the lighting normals.
// Treeless Rift uses the spare canopy fraction. Leave road steps untouched.
function packCutCover(data: TerrainData, rgba: Float32Array, cuts: Uint32Array) {
  const { heights, resolution: row, roadDist, cell } = data
  const n = row - 1
  const ease = (x: number) => x * x * (3 - 2 * x)
  const reach = Math.ceil(28 / cell)
  const kernel = []
  for (let dz = -reach; dz <= reach; dz++) for (let dx = -reach; dx <= reach; dx++) {
    const d = Math.hypot(dx, dz) * cell
    if (d < 28) kernel.push({ dx, dz, weight: CANOPY_SCALE * ease(Math.min(1, (28 - d) / 6)) })
  }
  for (const k of cuts) {
    if (roadDist[k] > 4) continue
    const x = k % row, z = Math.floor(k / row)
    for (const { dx, dz, weight } of kernel) {
      const i = (x + dx + n) % n, j = (z + dz + n) % n
      const b = 4 * (i + j * n) + 2
      const rise = heights[i + j * row] - heights[k]
      if (rise <= -2) continue
      const fraction = rise >= 0 ? weight : weight * ease(1 + rise / 2)
      rgba[b] = Math.max(rgba[b], Math.floor(rgba[b]) + fraction)
    }
  }
}

function packClipmapWithRelief(data: TerrainData, cavity = false, holes = false): PackedClipmap {
  return drain(packClipmapSteps(data, cavity, holes))
}

function* packClipmapSteps(data: TerrainData, cavity: boolean, holes: boolean): Generator<SliceStep, PackedClipmap> {
  const row = data.resolution
  const n = row - 1
  const isPow2 = (n & (n - 1)) === 0, mask = n - 1
  const rgba = new Float32Array(n * n * 4)
  const excluded = reliefExclusions(data)
  // Sierra forest canopy, 0..1 per cell, carried in the road channel's fraction (null elsewhere: 0).
  const canopy = yield* canopyCoverSteps(data)
  yield
  const heights = data.heights, volcanic = data.volcanic, roadDist = data.roadDist
  const cell = data.cell, twoCell = 2 * cell, halfSize = data.size * 0.5
  const rangeM1 = NORMAL_RANGE - 1, halfOffset = 0.5 * rangeM1
  // Each Rift lane has its own distance field. Keep the 2.5 m packed half
  // strip and a 3 m shoulder linear. Let the steep cut beyond it use the
  // normal bicubic path, without enabling micro displacement beside roads.
  const bankStart = data.riftTraffic ? ROAD_WIDTH / 2 : 20
  const gentle = (MAX_GRADE * twoCell) ** 2
  const smoothRoadBank = (rd: number, nx: number, nz: number) =>
    rd > 20 || (rd > bankStart && nx * nx + nz * nz > gentle)
  // Pre-mark grid cells inside cavern/cave rings, under Space Base avenues/plinths, on glass
  // crowns, and along waterways so bicubic smoothing and micro-displacement never poke through
  // paved surfaces (#542) or bend steep riverbanks away from linear water ribbons (#1352, #816).
  let weldedMask: Uint8Array | null = null
  const invCell = 1 / cell
  const hasCaves = Boolean(data.settings?.caves && ((data.caverns && data.caverns.length > 0) || (data.caves && data.caves.length > 0)))
  const hasBases = Boolean(data.spaceBases && data.spaceBases.length > 0)
  const crown = data.layout && data.settings && hasGlassCrown(data.layout, data.settings)
  const hasWater = Boolean(
    (data.lava?.rivers && data.lava.rivers.length > 0)
    || (data.lava?.lake && data.lava.lake.radius > 0)
    || (data.lava?.pools && data.lava.pools.length > 0)
    || (data.inlandLakes && data.inlandLakes.length > 0),
  )
  const arrival = data.riftTraffic && (data.riftStart ?? data.layout?.spawns?.[0])
  if (hasCaves || hasBases || crown || hasWater || arrival || data.fireShelves) {
    weldedMask = new Uint8Array(n * n)
    // Glass ridges share the collision planes right up to the lip.
    if (data.fireShelves) {
      for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
        if (volcanic[z * row + x] > .5) weldedMask[z * n + x] = 1
      }
    }
    const stampWeldedDisk = (wx: number, wz: number, radius: number, bankOnly = false) => {
      const cx = (wx + halfSize) * invCell, cz = (wz + halfSize) * invCell
      const r = radius * invCell, r2 = r * r
      const iz0 = Math.floor(cz - r), iz1 = Math.ceil(cz + r)
      const ix0 = Math.floor(cx - r), ix1 = Math.ceil(cx + r)
      for (let iz = iz0; iz <= iz1; iz++) {
        const dz = iz - cz, dz2 = dz * dz
        if (dz2 > r2) continue
        const z = isPow2 ? (iz & mask) : (((iz % n) + n) % n)
        const zRow = z * n
        for (let ix = ix0; ix <= ix1; ix++) {
          const dx = ix - cx
          if (dx * dx + dz2 <= r2) {
            const x = isPow2 ? (ix & mask) : (((ix % n) + n) % n)
            if (!bankOnly || roadDist[z * row + x] <= 20) weldedMask![zRow + x] = 1
          }
        }
      }
    }
    const stampWeldedSegment = (ax: number, az: number, bx: number, bz: number, radius: number) => {
      const gax = (ax + halfSize) * invCell, gaz = (az + halfSize) * invCell
      const gbx = (bx + halfSize) * invCell, gbz = (bz + halfSize) * invCell
      const r = radius * invCell, r2 = r * r
      const dx = gbx - gax, dz = gbz - gaz
      const len2 = dx * dx + dz * dz
      const invLen2 = len2 > 1e-9 ? 1 / len2 : 0
      const iz0 = Math.floor(Math.min(gaz, gbz) - r), iz1 = Math.ceil(Math.max(gaz, gbz) + r)
      const ix0 = Math.floor(Math.min(gax, gbx) - r), ix1 = Math.ceil(Math.max(gax, gbx) + r)
      for (let iz = iz0; iz <= iz1; iz++) {
        const z = isPow2 ? (iz & mask) : (((iz % n) + n) % n)
        const zRow = z * n
        const pz = iz - gaz
        for (let ix = ix0; ix <= ix1; ix++) {
          const x = isPow2 ? (ix & mask) : (((ix % n) + n) % n)
          const idx = zRow + x
          if (weldedMask![idx]) continue
          const px = ix - gax
          let t = invLen2 > 0 ? (px * dx + pz * dz) * invLen2 : 0
          if (t < 0) t = 0
          else if (t > 1) t = 1
          const qx = px - dx * t, qz = pz - dz * t
          if (qx * qx + qz * qz <= r2) weldedMask![idx] = 1
        }
      }
    }
    if (arrival) {
      // Cover every triangle touching a car's 3 m footprint, including across
      // the seam. Beyond the old road exclusion keep the original smoothing.
      const radius = 3 + Math.SQRT2 * cell
      stampWeldedDisk(arrival.x, arrival.z, radius, true)
      for (const seat of data.riftStart?.beside ?? []) stampWeldedDisk(seat.x, seat.z, radius, true)
    }
    if (crown) {
      // Keep the sharp breaks on Rapier's triangles, without bicubic or micro offsets.
      const v = data.layout.volcano
      stampWeldedDisk(v.x, v.z, crownReach(v) + 2 * cell)
    }
    if (hasCaves) {
      const stampBox = (cx: number, cz: number, reach: number) => {
        const ix0 = Math.floor((cx - reach + halfSize) * invCell)
        const ix1 = Math.ceil((cx + reach + halfSize) * invCell)
        const iz0 = Math.floor((cz - reach + halfSize) * invCell)
        const iz1 = Math.ceil((cz + reach + halfSize) * invCell)
        for (let iz = iz0; iz <= iz1; iz++) {
          const z = isPow2 ? (iz & mask) : (((iz % n) + n) % n)
          const wz = z * cell - halfSize
          const zRow = z * n
          for (let ix = ix0; ix <= ix1; ix++) {
            const x = isPow2 ? (ix & mask) : (((ix % n) + n) % n)
            const idx = zRow + x
            if (!weldedMask![idx] && nearWeldedRock(data, x * cell - halfSize, wz)) weldedMask![idx] = 1
          }
        }
      }
      for (const c of data.caverns ?? []) {
        stampBox(c.centreX, c.centreZ, c.clearRadius + CAVERN_REACH + cell)
        yield
      }
      for (const c of data.caves ?? []) stampBox(c.x, c.z, c.clearRadius + 10)
      yield
    }
    if (hasWater) {
      const maxSpan = data.size * 0.25
      for (const rv of data.lava?.rivers ?? []) {
        const rw = rv.width * 0.5 + 8
        const pts = rv.points
        if (pts.length === 1) {
          stampWeldedDisk(pts[0].x, pts[0].z, rw)
        } else {
          for (let i = 1; i < pts.length; i++) {
            const a = pts[i - 1], b = pts[i]
            if (Math.abs(b.x - a.x) > maxSpan || Math.abs(b.z - a.z) > maxSpan) {
              stampWeldedDisk(a.x, a.z, rw)
              stampWeldedDisk(b.x, b.z, rw)
            } else {
              stampWeldedSegment(a.x, a.z, b.x, b.z, rw)
            }
          }
        }
        if (rv.pool && rv.pool.radius > 0) stampWeldedDisk(rv.pool.x, rv.pool.z, rv.pool.radius + 8)
        if (rv.source && rv.source.radius > 0) stampWeldedDisk(rv.source.x, rv.source.z, rv.source.radius + 8)
      }
      for (const l of data.inlandLakes ?? []) {
        if (l.radius > 0) stampWeldedDisk(l.x, l.z, l.radius + 10)
      }
      const lake = data.lava?.lake
      if (lake && lake.radius > 0) stampWeldedDisk(lake.x, lake.z, lake.radius + 10)
      for (const p of data.lava?.pools ?? []) {
        if (p.radius > 0) stampWeldedDisk(p.x, p.z, p.radius + 8)
      }
      yield
    }
    if (hasBases) {
      const margin = cell * 1.5
      for (const sb of data.spaceBases ?? []) {
        const cos = Math.cos(sb.yaw), sin = Math.sin(sb.yaw)
        if (sb.plinthRadius > 0) stampWeldedDisk(sb.x, sb.z, sb.plinthRadius + margin)
        // Weld a shore-view landing terrace that stands apart from the base (#1251).
        if (sb.featured?.terrace) stampWeldedDisk(sb.featured.terrace.x, sb.featured.terrace.z, sb.featured.terrace.r + margin)
        const disc = sb.plan?.arrivalDisc
        if (disc) {
          stampWeldedDisk(sb.x + disc.x * cos + disc.z * sin, sb.z - disc.x * sin + disc.z * cos, disc.radius + margin)
        }
        for (const prim of sb.plan?.primitives ?? []) {
          if (prim.kind === 'avenue') {
            const pts = prim.points
            const reach = prim.halfWidth + margin
            for (let i = 1; i < pts.length; i++) {
              const a = pts[i - 1], b = pts[i]
              stampWeldedSegment(
                sb.x + a[0] * cos + a[2] * sin, sb.z - a[0] * sin + a[2] * cos,
                sb.x + b[0] * cos + b[2] * sin, sb.z - b[0] * sin + b[2] * cos,
                reach,
              )
            }
          } else if (prim.kind === 'ramp' && (prim.groundEntry || prim.terrainSeated)) {
            const pts = prim.points
            const reach = prim.halfWidth + margin
            for (let i = 1; i < pts.length; i++) {
              const a = pts[i - 1], b = pts[i]
              if (Math.min(a[1], b[1]) <= 2.5) {
                stampWeldedSegment(
                  sb.x + a[0] * cos + a[2] * sin, sb.z - a[0] * sin + a[2] * cos,
                  sb.x + b[0] * cos + b[2] * sin, sb.z - b[0] * sin + b[2] * cos,
                  reach,
                )
              }
            }
          }
        }
      }
    }
  }
  yield
  let top = 0
  const nM1 = n - 1
  for (let z = 0; z < n; z++) {
    if ((z & 31) === 31) yield
    const zRow = z * row
    const zm = z === 0 ? nM1 : z - 1
    const zp = z === nM1 ? 0 : z + 1
    const zmRow = zm * row
    const zpRow = zp * row
    const zN = z * n
    const zmN = zm * n
    const zpN = zp * n
    // Border x = 0
    {
      const x = 0, xm = nM1, xp = n > 1 ? 1 : 0
      const i = zRow, k = zN * 4
      const h = heights[i]
      if (h > top) top = h
      rgba[k] = h
      rgba[k + 1] = volcanic[i]
      const rd = roadDist[i]
      rgba[k + 2] = packRoadCanopy(rd, canopy ? canopy[zN] : 0)
      const nx = heights[zRow + xm] - heights[zRow + xp]
      const nz = heights[zmRow] - heights[zpRow]
      const norm = (nx < 0 ? -nx : nx) + twoCell + (nz < 0 ? -nz : nz)
      const halfScale = (0.5 / norm) * rangeM1
      const smooth = smoothRoadBank(rd, nx, nz) && (!weldedMask || weldedMask[zN] === 0)
      rgba[k + 3] = (((halfOffset + nx * halfScale) + 0.5) | 0) + NORMAL_RANGE * (((halfOffset + nz * halfScale) + 0.5) | 0) + (smooth ? SMOOTH_FLAG : 0)
      if (rd <= 20 || !smooth) {
        excluded[zmN + xm] = 1; excluded[zmN + x] = 1; excluded[zmN + xp] = 1
        excluded[zN + xm] = 1; excluded[zN + x] = 1; excluded[zN + xp] = 1
        excluded[zpN + xm] = 1; excluded[zpN + x] = 1; excluded[zpN + xp] = 1
      }
    }
    // Interior x = 1..n-2 (zero boundary branches, direct 3x3 dilation writes)
    for (let x = 1, i = zRow + 1, cellIdx = zN + 1, k = (zN + 1) * 4; x < nM1; x++, i++, cellIdx++, k += 4) {
      const h = heights[i]
      if (h > top) top = h
      rgba[k] = h
      rgba[k + 1] = volcanic[i]
      const rd = roadDist[i]
      rgba[k + 2] = packRoadCanopy(rd, canopy ? canopy[cellIdx] : 0)
      const nx = heights[i - 1] - heights[i + 1]
      const nz = heights[zmRow + x] - heights[zpRow + x]
      const norm = (nx < 0 ? -nx : nx) + twoCell + (nz < 0 ? -nz : nz)
      const halfScale = (0.5 / norm) * rangeM1
      const smooth = smoothRoadBank(rd, nx, nz) && (!weldedMask || weldedMask[cellIdx] === 0)
      rgba[k + 3] = (((halfOffset + nx * halfScale) + 0.5) | 0) + NORMAL_RANGE * (((halfOffset + nz * halfScale) + 0.5) | 0) + (smooth ? SMOOTH_FLAG : 0)
      if (rd <= 20 || !smooth) {
        const xm = x - 1, xp = x + 1
        excluded[zmN + xm] = 1; excluded[zmN + x] = 1; excluded[zmN + xp] = 1
        excluded[zN + xm] = 1; excluded[zN + x] = 1; excluded[zN + xp] = 1
        excluded[zpN + xm] = 1; excluded[zpN + x] = 1; excluded[zpN + xp] = 1
      }
    }
    // Border x = n - 1
    if (n > 1) {
      const x = nM1, xm = nM1 - 1, xp = 0
      const i = zRow + x, cellIdx = zN + x, k = cellIdx * 4
      const h = heights[i]
      if (h > top) top = h
      rgba[k] = h
      rgba[k + 1] = volcanic[i]
      const rd = roadDist[i]
      rgba[k + 2] = packRoadCanopy(rd, canopy ? canopy[cellIdx] : 0)
      const nx = heights[i - 1] - heights[zRow]
      const nz = heights[zmRow + x] - heights[zpRow + x]
      const norm = (nx < 0 ? -nx : nx) + twoCell + (nz < 0 ? -nz : nz)
      const halfScale = (0.5 / norm) * rangeM1
      const smooth = smoothRoadBank(rd, nx, nz) && (!weldedMask || weldedMask[cellIdx] === 0)
      rgba[k + 3] = (((halfOffset + nx * halfScale) + 0.5) | 0) + NORMAL_RANGE * (((halfOffset + nz * halfScale) + 0.5) | 0) + (smooth ? SMOOTH_FLAG : 0)
      if (rd <= 20 || !smooth) {
        excluded[zmN + xm] = 1; excluded[zmN + x] = 1; excluded[zmN + xp] = 1
        excluded[zN + xm] = 1; excluded[zN + x] = 1; excluded[zN + xp] = 1
        excluded[zpN + xm] = 1; excluded[zpN + x] = 1; excluded[zpN + xp] = 1
      }
    }
    // Include seam column x = n so relief stays exact even on unsealed grids.
    const seamColH = heights[zRow + n]
    if (seamColH > top) top = seamColH
  }
  // Include seam row z = n (row samples) so relief matches scanning all of data.heights.
  for (let i = n * row, end = heights.length; i < end; i++) {
    if (heights[i] > top) top = heights[i]
  }
  if (data.riftTraffic?.deepCuts) {
    shadeCuts(data, rgba, data.riftTraffic.deepCuts)
    if (!canopy) packCutCover(data, rgba, data.riftTraffic.deepCuts)
  }
  for (let i = 0, k = 3, len = excluded.length; i < len; i++, k += 4) if (!excluded[i]) rgba[k] += MICRO_FLAG
  yield
  const cells = holes ? yield* insetHoleCellsSteps(data) : null
  if (cells) yield
  const sink = cells ? insetSinkLevels(data, cells) : null
  if (sink) for (let i = 0, k = 3, len = sink.length; i < len; i++, k += 4) if (sink[i]) rgba[k] += sink[i] * HOLE_FLAG
  if (cavity) {
    const baked = cachedShade(data, true)
    for (let i = 0; i < baked.ao.length; i++) {
      if (i % (64 * n) === 0) yield
      rgba[4 * i + 1] = packShade(data, baked, i, rgba[4 * i + 1])
    }
  }
  return { rgba, relief: top, cells }
}

// Fire keeps one edge bit in the low end of the baked mask. G is below
// 1024, so Float32 preserves multiples of 1/16384. The decoded rock
// fraction changes by at most 1/8192. Neither height nor normal changes.
const FOLD_SCALE = 8192
function packShade(data: TerrainData, shade: CavityField, i: number, rock: number) {
  const packed = packCavity(rock, shade.ao[i], shade.cavity[i])
  if (!data.fireRegions) return packed
  const { n } = shade, row = n + 1, h = data.heights
  const z = Math.floor(i / n), x = i - z * n, k = i + z
  // Opposite grades on the finished lattice agree on a plane, even on
  // steep flanks. Their change picks up lips and terrace feet after carving.
  const twice = 2 * h[k]
  const dx = twice - h[x ? k - 1 : k + n - 1] - h[k + 1]
  const dz = twice - h[z ? k - row : k + (n - 1) * row] - h[k + row]
  const edge = Math.max(Math.abs(dx), Math.abs(dz)) > .21 * data.cell
  const units = packed * FOLD_SCALE
  if (!edge) return Math.round(units) / FOLD_SCALE
  // Midpoint of the occupied interval, including the last one for solid rock.
  return (Math.floor(units) + (rock >= 1 ? -.5 : .5)) / FOLD_SCALE
}

/**
 * The terrain atlas, one RGBA32F texel per cell. This table is the one place the layout is written
 * down (owner: the terrain architect); change it with the packing and the shader's decode.
 *
 * | Ch | Whole-number part                                   | Fraction                          |
 * |----|-----------------------------------------------------|-----------------------------------|
 * | R  | height (metres, a plain float)                      |                                   |
 * | G  | cavity code (cavity.ts; 0 with `cavity` off)        | volcanic rock mask × 0.5, low bit for folds on baked Fire          |
 * | B  | road distance × 16 (1/16 m steps, capped at 64 m)   | forest canopy or exposed Rift cut × 0.999 |
 * | A  | octahedral normal nx + 1024·nz (below 2^20), smooth 2^20, micro 2^21, hole level 2^22 and 2^23 (0 to 3); no spare bit | none |
 *
 * Every packed channel is decoded per triangle corner before interpolation. With `cavity` the
 * second channel carries the baked occlusion and cavity; the shader is told by ClipmapField.cavity.
 */
export function packClipmap(data: TerrainData, cavity = false, holes = false): Float32Array {
  return packClipmapWithRelief(data, cavity, holes).rgba
}

/** The normal's part of the alpha channel, from the falls of height across the sample: as the loops of packClipmapSteps have it. */
function packNormal(nx: number, nz: number, twoCell: number): number {
  const halfScale = (0.5 / (Math.abs(nx) + twoCell + Math.abs(nz))) * (NORMAL_RANGE - 1), halfOffset = 0.5 * (NORMAL_RANGE - 1)
  return (((halfOffset + nx * halfScale) + 0.5) | 0) + NORMAL_RANGE * (((halfOffset + nz * halfScale) + 0.5) | 0)
}

/** The packed normal of one atlas texel, its flags taken off. */
// Shared WGSL/GLSL helper functions so Catmull-Rom elevation and derivatives emit once
// instead of inline-expanding 10 polynomial copies into the terrain vertex shader (#1352).
const clipmapCubicFn: GroundNode = Fn(([ca, cb, cc, cd, t]: [GroundNode, GroundNode, GroundNode, GroundNode, GroundNode]) => {
  return cb.add(t.mul(0.5).mul(cc.sub(ca).add(t.mul(ca.mul(2).sub(cb.mul(5)).add(cc.mul(4)).sub(cd)
    .add(t.mul(cb.sub(cc).mul(3).add(cd).sub(ca)))))))
}).setLayout({
  name: 'clipmapCubic',
  type: 'float',
  inputs: [
    { name: 'ca', type: 'float' },
    { name: 'cb', type: 'float' },
    { name: 'cc', type: 'float' },
    { name: 'cd', type: 'float' },
    { name: 't', type: 'float' },
  ],
})

const clipmapCubicDerivFn: GroundNode = Fn(([ca, cb, cc, cd, t]: [GroundNode, GroundNode, GroundNode, GroundNode, GroundNode]) => {
  const c1 = cc.sub(ca)
  const c2 = ca.mul(2).sub(cb.mul(5)).add(cc.mul(4)).sub(cd)
  const c3 = cb.sub(cc).mul(3).add(cd).sub(ca)
  return float(0.5).mul(c1.add(t.mul(c2.mul(2).add(t.mul(c3.mul(3))))))
}).setLayout({
  name: 'clipmapCubicDeriv',
  type: 'float',
  inputs: [
    { name: 'ca', type: 'float' },
    { name: 'cb', type: 'float' },
    { name: 'cc', type: 'float' },
    { name: 'cd', type: 'float' },
    { name: 't', type: 'float' },
  ],
})

const unpackBits = (p: GroundNode) => p.w.sub(p.w.mul(1 / SMOOTH_FLAG).floor().mul(SMOOTH_FLAG)).toVar()
const unpackOct = (bits: GroundNode) => {
  const hi = bits.mul(1 / NORMAL_RANGE).floor().toVar()
  const lo = bits.sub(hi.mul(NORMAL_RANGE))
  const xz = vec2(lo, hi).mul(2 / (NORMAL_RANGE - 1)).sub(1).toVar()
  return vec3(xz.x, float(1).sub(xz.x.abs()).sub(xz.y.abs()).max(0), xz.y)
}
const unpackNormal = (bits: GroundNode) => unpackOct(bits).normalize()

// The atlas already carries the central differences of height in its normals.
// Use them as Hermite tangents at the four corners, with zero mixed partial
// at every knot. Neighbouring patches agree in height and both derivatives
// along the entire edge, without fetching a 4 by 4 neighbourhood per pixel.
const heightGradient = (f: GroundNode, h: GroundNode, dx: GroundNode, dz: GroundNode): GroundNode => {
  // Components are ordered 00, 10, 01, 11. h is in cell units.
  const r = vec2(1).sub(f).toVar()
  const s = f.mul(f).mul(vec2(3).sub(f.mul(2))).toVar()
  const u = vec2(1).sub(s).toVar()
  const ds = f.mul(r).mul(6).toVar()
  const t0 = f.mul(r).mul(r).toVar(), t1 = f.mul(f).mul(r).negate().toVar()
  const dt0 = r.mul(vec2(1).sub(f.mul(3))).toVar(), dt1 = f.mul(f.mul(3).sub(2)).toVar()
  const alongX = vec4(u.y, u.y, s.y, s.y), alongZ = vec4(u.x, s.x, u.x, s.x)
  const sx = vec4(-1, 1, -1, 1).mul(ds.x), sz = vec4(-1, -1, 1, 1).mul(ds.y)
  const x = h.mul(sx).add(dx.mul(vec4(dt0.x, dt1.x, dt0.x, dt1.x)))
  const z = h.mul(sz).add(dz.mul(vec4(dt0.y, dt0.y, dt1.y, dt1.y)))
  // The transverse tangent basis already contains the endpoint weights.
  return vec2(
    alongX.dot(x).add(sx.dot(dz.mul(vec4(t0.y, t0.y, t1.y, t1.y)))),
    alongZ.dot(z).add(sz.dot(dx.mul(vec4(t0.x, t1.x, t0.x, t1.x)))),
  )
}
/** Forest canopy or Rift cut cover in the fractional part of the road channel. */
const unpackCanopy = (p: GroundNode) => p.z.sub(p.z.floor()).mul(1 / CANOPY_SCALE)
const foldBit = (p: GroundNode) => p.y.fract().mul(FOLD_SCALE).fract().mul(2)
/** (volcanic share, occlusion, signed cavity) of one atlas texel, while the cavity bake is in it. */
const unpackCavity = (p: GroundNode) => {
  const code = p.y.floor().toVar()
  const hi = code.mul(1 / CAVITY_UNPACK.levels).floor().toVar()
  return vec3(p.y.sub(code).mul(2), code.sub(hi.mul(CAVITY_UNPACK.levels)).mul(CAVITY_UNPACK.aoStep).add(AO_LEAST), hi.mul(CAVITY_UNPACK.cavityStep).sub(1))
}

export interface ClipmapUpdateOptions {
  /** Defer `bakeCavity(data)` into `warmCavity()` / `ensureCavityBuilt()` (#151). Default `false`. */
  deferCavity?: boolean
}

export class ClipmapField {
  readonly atlas = new T.DataTexture(new Float32Array(4), 1, 1, T.RGBAFormat, T.FloatType)
  /** The camera's ground position, set once a frame by the clipmap update; one shared copy per pass, not one per ring. */
  readonly eye = uniform(new T.Vector2()).setGroup(renderGroup)
  readonly period = uniform(1)
  readonly invPeriod = uniform(1)
  readonly halfPeriod = uniform(0.5)
  readonly cell = uniform(4)
  readonly invCell = uniform(0.25)
  readonly halfTile = uniform(2)
  readonly smooth = uniform(0)
  readonly microGain = uniform(0)
  readonly finest = uniform(1)
  readonly morphBand = uniform(new T.Vector2(MORPH_START, MORPH_END))
  private readonly invMorphSpan = uniform(1 / (MORPH_END - MORPH_START)).setGroup(renderGroup).onRenderUpdate(() => 1 / Math.max(1e-4, this.morphBand.value.y - this.morphBand.value.x))
  readonly maxMorphStep = uniform(1e10)
  /**
   * Far terrain (#762, rtin/): the square half-width round the eye the clipmap's exact near rings
   * cover, metres, and 1 while far RTIN chunks draw beyond it. A far chunk's vertices sink deep below
   * the near rings inside this reach and sit just below them across the handoff, so the two never
   * fight for the same pixels.
   */
  readonly farReach = uniform(0).setGroup(renderGroup)
  readonly farOn = uniform(0).setGroup(renderGroup)
  /** Exact world-space outer rectangle (minX, minZ, maxX, maxZ) covered by the terminal clipmap ring. */
  readonly farBox = uniform(new T.Vector4()).setGroup(renderGroup)
  /** Gentle sink (m) across the 16 m overlap collar inside farBox (finest RTIN bound + 0.35 m). */
  readonly farCollar = uniform(1.35).setGroup(renderGroup)
  readonly sea = uniform(0)
  readonly profile = uniform(new T.Vector4())
  readonly harmonics = uniform(new T.Vector2())
  /** The world's highest relief over the sphere, metres, from the last update: the ease's floor needs it. */
  relief = 0
  /**
   * 1 while the atlas carries inset sink levels (#762): set by whoever also draws the insets' own
   * surfaces (ProceduralTerrain, with the Caverns system), through setInsetHoles. A field with no
   * cavern meshes over it never sinks anything.
   */
  readonly holes = uniform(0)
  /** Only real openings expose the sides of the sunk grid. Retain its ownership map for index cuts. */
  cutCells: Uint8Array | null = null
  /** 1 while the atlas carries the baked cavity light (terrain.cavityAO): set only through setCavity, with the atlas. */
  readonly cavity = uniform(0)
  private readonly fireFolds = uniform(0)
  /** One-way compile-time latch: stays false on Minimal..High (microGain === 0) to omit vertex micro-relief WGSL. */
  private microInGraph = false
  private readonly microListeners = new Set<() => void>()
  private data: TerrainData | null = null
  private _cavityPending = false
  /** The baked shade the atlas holds now, null without it. */
  private shade: CavityField | null = null
  private revision = 0
  private disposed = false
  /** An atlas packed ahead by `prepareSteps`, for the next `update` of the same ground. */
  private prepared: { data: TerrainData; cavity: boolean; holes: boolean; packed: PackedClipmap } | null = null
  /**
   * The strokes made since a ground was asked for (#1822): asked whenever the atlas is packed, so a ground that
   * arrives in the middle of a drag takes its place without the newest strokes leaving the screen.
   */
  strokesAhead: ((data: TerrainData) => readonly SculptStamp[]) | null = null
  /** Copies part of one texture into another (the renderer's `copyTextureToTexture`). Without it the whole atlas goes up again. */
  copyPart: ((from: T.Texture, to: T.Texture, part: T.Box2, at: T.Vector3) => void) | null = null
  private drawn: StrokeSketch | null = null
  private patch: T.DataTexture | null = null
  private readonly part = new T.Box2()
  private readonly partAt = new T.Vector3()
  constructor() {
    this.atlas.wrapS = this.atlas.wrapT = T.RepeatWrapping
    this.atlas.minFilter = this.atlas.magFilter = T.NearestFilter
  }

  /** True while cavity AO is wanted and deferred awaiting `warmCavity()` or `ensureCavityBuilt()`. */
  get cavityPending(): boolean {
    return this._cavityPending
  }

  /**
   * Pack `data` a piece at a time ahead of `update`, which then only hands it over: the first world behind the
   * lobby (#866), and the ground a stroke has shaped before it is the ground (#542). `light` false leaves the
   * land's own shade out, for a start that bakes it later.
   */
  *prepareSteps(data: TerrainData, light = true): Generator<SliceStep, void> {
    const cavity = light && (this.cavity.value > 0.5 || this._cavityPending), holes = this.holes.value > 0.5
    yield* canopyCoverSteps(data)
    yield
    if (cavity) { yield* cachedCavitySteps(data); yield }
    if (cavity || (light && wideSkyOn())) yield* shadeSteps(data)
    this.prepared = { data, cavity, holes, packed: yield* packClipmapSteps(data, cavity, holes) }
  }

  update(data: TerrainData, options?: ClipmapUpdateOptions) {
    if (this.disposed) return
    const n = data.resolution - 1
    if (this.atlas.image.width !== n) this.atlas.dispose()
    this.data = data
    this.fireFolds.value = data.fireRegions ? 1 : 0
    this.revision++
    const deferCavity = Boolean(options?.deferCavity)
    const wantCavity = deferCavity ? false : (this.cavity.value > 0.5 || this._cavityPending)
    this._cavityPending = deferCavity
    this.cavity.value = wantCavity ? 1 : 0
    const holes = this.holes.value > 0.5, ready = this.prepared
    this.prepared = null
    const packed = ready && ready.data === data && ready.cavity === wantCavity && ready.holes === holes
      ? ready.packed : packClipmapWithRelief(data, wantCavity, holes)
    this.shade = wantCavity ? cachedShade(data) : null
    this.cutCells = realHoleState(data) ? packed.cells : null
    this.atlas.image = { data: packed.rgba, width: n, height: n }
    this.atlas.needsUpdate = true
    this.period.value = n
    this.invPeriod.value = 1 / n
    this.halfPeriod.value = n * 0.5
    this.cell.value = data.cell
    this.invCell.value = 1 / data.cell
    this.halfTile.value = data.cell * n * 0.5
    this.relief = packed.relief
    this.profile.value.fromArray(reliefProfile(data.settings?.look ?? 0, data.size))
    this.harmonics.value.fromArray(reliefHarmonics(data.settings?.look ?? 0))
    this.drawn = null
    const ahead = this.strokesAhead?.(data)
    if (ahead?.length) this.sketch(ahead, true)
  }

  /**
   * Draw strokes on the ground as it stands, in the frame they are made (#1822): heights and the normals that light
   * them, nothing else. Roads, plants, water and what is driven on follow with the ground itself.
   */
  sketch(stamps: readonly SculptStamp[], whole = false): void {
    const data = this.data
    if (this.disposed || !data || (!stamps.length && !this.drawn)) return
    const drawn = this.drawn ??= new StrokeSketch(data), moved = drawn.draw(stamps)
    for (const box of moved) this.packHeights(box, drawn.heights)
    if (!stamps.length) this.drawn = null
    // An atlas still to go up takes them along.
    if (!whole && !(moved.length <= 4 && moved.every(box => this.copyBox(box)))) this.atlas.needsUpdate = true
  }

  /** Draw what is ahead of the ground now, after the strokes have changed. */
  drawStrokes(): void { if (this.data && this.strokesAhead) this.sketch(this.strokesAhead(this.data)) }

  /** The ground as drawn while strokes are ahead of it, null once it has caught up. */
  get sketched(): StrokeSketch['sampler'] | null { return this.drawn?.sampler ?? null }

  /** Heights and normals of a box and the samples round it, whose normals it bends. The flags beside the normal stay. */
  private packHeights({ x0, z0, w, h }: CellBox, heights: Float32Array): void {
    const data = this.data!, n = data.resolution - 1, row = n + 1, twoCell = 2 * data.cell
    const rgba = this.atlas.image.data as Float32Array, wrap = (i: number) => ((i % n) + n) % n
    for (let z = z0 - 1; z <= z0 + h; z++) {
      const at = wrap(z), above = wrap(z - 1) * row, below = wrap(z + 1) * row
      for (let x = x0 - 1; x <= x0 + w; x++) {
        const ix = wrap(x), k = 4 * (at * n + ix), height = heights[at * row + ix]
        rgba[k] = height
        if (height > this.relief) this.relief = height
        rgba[k + 3] = Math.floor(rgba[k + 3] / SMOOTH_FLAG) * SMOOTH_FLAG
          + packNormal(heights[at * row + wrap(x - 1)] - heights[at * row + wrap(x + 1)], heights[above + ix] - heights[below + ix], twoCell)
      }
    }
  }

  /** Send only a box of the atlas up, over the tile's edge in up to four parts. False where that cannot be done. */
  private copyBox(box: CellBox): boolean {
    const n = this.atlas.image.width, w = box.w + 2, h = box.h + 2
    if (!this.copyPart || w > n || h > n) return false
    const side = Math.max(w, h)
    if (!this.patch || this.patch.image.width < side) {
      this.patch?.dispose()
      this.patch = new T.DataTexture(new Float32Array(4 * side * side), side, side, T.RGBAFormat, T.FloatType)
    }
    const from = this.atlas.image.data as Float32Array, { data, width } = this.patch.image as { data: Float32Array; width: number }
    const x0 = (((box.x0 - 1) % n) + n) % n, z0 = (((box.z0 - 1) % n) + n) % n
    const first = Math.min(w, n - x0), top = Math.min(h, n - z0)
    for (let z = 0; z < h; z++) {
      const row = ((z0 + z) % n) * n
      data.set(from.subarray(4 * (row + x0), 4 * (row + x0 + first)), 4 * z * width)
      if (first < w) data.set(from.subarray(4 * row, 4 * (row + w - first)), 4 * (z * width + first))
    }
    this.patch.needsUpdate = true
    for (const [px, pw, ax] of [[0, first, x0], [first, w - first, 0]]) for (const [pz, ph, az] of [[0, top, z0], [top, h - top, 0]]) {
      if (!pw || !ph) continue
      this.part.min.set(px, pz)
      this.part.max.set(px + pw, pz + ph)
      this.copyPart(this.patch, this.atlas, this.part, this.partAt.set(ax, az, 0))
    }
    return true
  }

  private applyCavityInPlace(): void {
    const data = this.data
    const rgba = this.atlas.image.data as Float32Array | null | undefined
    if (this.disposed || !data || !rgba || this.cavity.value > 0.5) return
    const baked = this.shade = cachedShade(data, true)
    for (let i = 0; i < baked.ao.length; i++) {
      rgba[4 * i + 1] = packShade(data, baked, i, rgba[4 * i + 1])
    }
    this._cavityPending = false
    this.cavity.value = 1
    this.revision++
    this.atlas.needsUpdate = true
  }

  /** Synchronously bake and patch deferred cavity into the existing atlas if still pending. */
  ensureCavityBuilt(): void {
    if (!this._cavityPending || this.disposed) return
    this.applyCavityInPlace()
  }

  /** Bake deferred cavity asynchronously during covered pipeline compilation and patch the atlas in place (#151). */
  async warmCavity(yieldFrame?: (label: string) => Promise<void>): Promise<void> {
    if (!this._cavityPending || this.disposed) return
    const rev = this.revision
    if (yieldFrame) await yieldFrame('Baking terrain cavity')
    if (this.disposed || !this._cavityPending || this.revision !== rev) return
    this.applyCavityInPlace()
  }

  /**
   * Work out the shade of `data` for the atlas, if that is no longer the one it holds (weather/skyReach.ts): to one side,
   * 16 rows a step. Nothing drawn changes until the returned commit puts it in. A texture upload, never a shader build.
   */
  *relight(data: TerrainData): Generator<void, (() => void) | undefined> {
    const rev = this.revision
    if (this.disposed || this.data !== data || !this.shade) return
    const shade = cachedShade(data, true), { n } = shade
    if (shade === this.shade) return
    const shades = new Float32Array(n * n)
    for (let z = 0, o = 0; z < n; z++) {
      if (z && z % 16 === 0) yield
      for (let x = 0; x < n; x++, o++) shades[o] = packShade(data, shade, o, data.volcanic[z * data.resolution + x])
    }
    return () => {
      // Packed whole meanwhile, for another reason: that took the same settings.
      if (this.disposed || this.revision !== rev) return
      // The shade alone, into the atlas as it now stands: strokes may have been drawn or taken back since (#1822).
      const rgba = this.atlas.image.data as Float32Array
      for (let o = 0; o < shades.length; o++) rgba[4 * o + 1] = shades[o]
      this.shade = shade
      this.atlas.needsUpdate = true
    }
  }

  /**
   * Turn the baked cavity light on or off: the atlas is packed again and the shader told in the
   * same call, so no frame reads one layout as the other. A texture upload, never a shader build.
   */
  setCavity(on: boolean): void {
    if (this.disposed) return
    if (!on) {
      if (!this._cavityPending && this.cavity.value <= 0.5) return
      if (this._cavityPending) {
        this._cavityPending = false
        this.cavity.value = 0
        this.revision++
        return
      }
      this._cavityPending = false
      this.cavity.value = 0
      this.revision++
      if (this.data) this.update(this.data)
      return
    }
    if (this.cavity.value > 0.5 && !this._cavityPending) return
    if (this.data) {
      this.applyCavityInPlace()
      return
    }
    this._cavityPending = false
    this.cavity.value = 1
    this.revision++
  }

  /**
   * Sink the grid under cells the terrain's insets draw themselves (#762). Call before update(),
   * or the atlas is packed again now. Only for a field whose insets are drawn (the Caverns system).
   */
  setInsetHoles(on: boolean): void {
    if (this.disposed || (this.holes.value > 0.5) === on) return
    this.holes.value = on ? 1 : 0
    if (this.data) this.update(this.data)
  }

  dispose(): void {
    this.disposed = true
    this._cavityPending = false
    this.revision++
    this.data = null
    this.microListeners.clear()
    this.drawn = null
    this.patch?.dispose()
    deferTextureDispose(this.atlas)
  }

  /** Whether vertex micro-displacement is latched into the compiled clipmap vertex graph. */
  hasMicro(): boolean {
    return this.microInGraph || this.microGain.value > 0
  }

  /** Subscribe to one-way micro-displacement activation (e.g. player switches up to Ultra). */
  onMicroEnable(listener: () => void): () => void {
    this.microListeners.add(listener)
    return () => { this.microListeners.delete(listener) }
  }

  /**
   * Update vertex micro-displacement gain. When gain rises above 0 for the first time, latches
   * micro-relief into the vertex graph and notifies attached terrain materials to rebuild once.
   */
  setMicroGain(gain: number): void {
    const safeGain = Number.isFinite(gain) && gain > 0 ? gain : 0
    this.microGain.value = safeGain
    if (safeGain > 0 && !this.microInGraph) {
      this.microInGraph = true
      for (const fn of this.microListeners) fn()
    }
  }

  nodes(snowDeformOn = snowDeformCompiled()) {
    const model: GroundNode = modelWorldMatrix
    const step = model.element(0).x.toVar()
    const invStep = float(1).div(step).toVar()
    const origin = model.element(3).xz.toVar()
    const grid = positionGeometry.xz.toVar()
    const initial = grid.mul(step).add(origin).toVar()
    const delta = initial.sub(this.eye).abs().mul(invStep).toVar()
    const deltaMax = delta.x.max(delta.y).toVar()
    const hermite = (x: GroundNode, lo: GroundNode | number, invSpan: GroundNode | number): T.Node<'float'> => {
      const s = (lo === 0 ? x : x.sub(lo)).mul(invSpan).clamp(0, 1).toVar()
      return s.mul(s).mul(float(3).sub(s.mul(2)))
    }
    const invHermite = (x: GroundNode, hi: GroundNode | number, invSpan: number): T.Node<'float'> => {
      const s = float(hi).sub(x).mul(invSpan).clamp(0, 1).toVar()
      return s.mul(s).mul(float(3).sub(s.mul(2)))
    }
    // Both rows removed by a two-cell snap have already collapsed to the parent lattice.
    // Skip morph Hermite, odd-parity floor, and collapse projection inside the non-morphing interior (~70%+ of vertices).
    // Inset meshes (a cave's hill surface and outer rock, #762) wear this same material, so they
    // are the slope's own ground with no second terrain program to compile. They are marked by
    // `userData.clipmapInset` and carry `insetFrame`: their geometric normal (xyz) and, in w, how
    // much of the atlas's volcanic, cavity and road to take there (0 over a carved pit, whose atlas
    // values describe the pit, not the hill drawn over it) plus their own occlusion for that case. The rings carry a zero frame, so both
    // have one vertex layout and one pipeline. An inset vertex keeps its own position: no morph,
    // no clamp, no atlas height. Its world x and z read the atlas exactly as a ring vertex's do.
    // 1: a cave's piece of its hill; 2: a far RTIN chunk (rtin/), which also sinks under the near rings; 3: a cave's lip.
    const inset = uniform(0).onObjectUpdate(({ object }) => Number(object?.userData.clipmapInset ?? 0))
    const insetFrame = attribute('insetFrame', 'vec4')
    const isInset = inset.greaterThan(0.5)
    const world: GroundNode = Fn(() => {
      const w = initial.toVar()
      If(step.lessThanEqual(this.maxMorphStep).and(deltaMax.greaterThan(this.morphBand.x)).and(isInset.not()), () => {
        const morph = float(1).toVar()
        If(deltaMax.lessThan(this.morphBand.y), () => {
          morph.assign(hermite(deltaMax, this.morphBand.x, this.invMorphSpan))
        })
        const odd = grid.sub(grid.mul(0.5).floor().mul(2)).toVar()
        // The odd/odd vertex lies on the parent's anti-diagonal. Move along that edge.
        const collapse = vec2(odd.x.mul(float(1).sub(odd.y.mul(2))), odd.y)
        w.assign(grid.sub(collapse.mul(morph)).mul(step).add(origin))
      })
      return w
    })().toVar()
    const clampedWorld = world.clamp(this.eye.sub(this.halfTile), this.eye.add(this.halfTile)).toVar()
    const local = clampedWorld.sub(origin).mul(invStep).toVar()
    const at = clampedWorld.mul(this.invCell).add(this.halfPeriod).toVar()
    const ij = at.floor().toVar(), f = at.fract().toVar()
    const oneMinusFx = float(1).sub(f.x).toVar(), oneMinusFy = float(1).sub(f.y).toVar()
    const uvBase = ij.add(0.5).mul(this.invPeriod).toVar()
    const read = (x: number, z: number) => texture(this.atlas, x === 0 && z === 0 ? uvBase : uvBase.add(vec2(this.invPeriod.mul(x), this.invPeriod.mul(z)))).level(float(0))
    // Each cell triangle uses (a, b, c) when f.x+f.y <= 1 or (d, c, b) otherwise: fetch only the 3 active
    // corners per vertex (-25% atlas texture fetches on all outer rings and non-bicubic vertices).
    // Use branchless algebraic weights instead of `low.select(...)` because Three.js r187 compiles
    // `.select()` into an `if/else` that re-emits upstream texture loads in both branches across every caller.
    const lowF = f.x.add(f.y).lessThanEqual(1).toFloat().toVar()
    const wB = mix(oneMinusFy, f.x, lowF).toVar()
    const wC = mix(oneMinusFx, f.y, lowF).toVar()
    const wCorner = float(1).sub(wB).sub(wC).toVar()
    const b = read(1, 0).toVar(), c = read(0, 1).toVar()
    const cornerUv = uvBase.add(this.invPeriod.mul(float(1).sub(lowF))).toVar()
    const corner = texture(this.atlas, cornerUv).level(float(0)).toVar()
    const interpolateTri = (pCorner: GroundNode, pB: GroundNode, pC: GroundNode): GroundNode =>
      pCorner.mul(wCorner).add(pB.mul(wB)).add(pC.mul(wC))
    const sample = interpolateTri(corner, b, c).toVar()
    const unpackRoad = (p: GroundNode) => p.z.floor().mul(1 / ROAD_STEPS)
    const roadMetres = interpolateTri(unpackRoad(corner), unpackRoad(b), unpackRoad(c))
    // Unpack flags lazily inside their active LOD branches so outer clipmap rings skip smooth/micro
    // unpacking completely, and normal decoding only strips flags on the 3 active triangle corners.
    const unpackMicro = (p: GroundNode) => {
      const m = p.w.mul(1 / MICRO_FLAG).floor()
      return m.sub(m.mul(0.5).floor().mul(2))
    }
    const unpackSink = (p: GroundNode) => p.w.mul(1 / HOLE_FLAG).floor()
    const unpackSmooth = (p: GroundNode) => {
      const m = p.w.mul(1 / MICRO_FLAG).floor()
      return p.w.sub(m.mul(MICRO_FLAG)).mul(1 / SMOOTH_FLAG).floor()
    }
    const cubic = (aIn: GroundNode, bIn: GroundNode, cIn: GroundNode, dIn: GroundNode, t: GroundNode): GroundNode =>
      clipmapCubicFn({ ca: aIn, cb: bIn, cc: cIn, cd: dIn, t })
    const cubicDeriv = (aIn: GroundNode, bIn: GroundNode, cIn: GroundNode, dIn: GroundNode, t: GroundNode): GroundNode =>
      clipmapCubicDerivFn({ ca: aIn, cb: bIn, cc: cIn, cd: dIn, t })
    // Unpack only the 3 octahedral triangle corners used by the active diagonal (saves 1 normalize per vertex).
    const nCorner = unpackNormal(unpackBits(corner)).toVar()
    const nB = unpackNormal(unpackBits(b)).toVar()
    const nC = unpackNormal(unpackBits(c)).toVar()
    const baseNormal = interpolateTri(nCorner, nB, nC).toVar()
    const holeHidden = Fn(() => {
      const out = float(0).toVar()
      If(this.holes.greaterThan(0.5).and(isInset.not()), () => {
        // Non-morphing terminal rings (step > maxMorphStep, e.g. 4 m ring in farMode before RTIN)
        // stay on their own spacing without morphing to 2*step, so their triangle reach is step.
        const span = select(step.lessThanEqual(this.maxMorphStep), step.mul(2), step)
        const reach = span.mul(this.invCell).sub(1e-3).ceil().max(1).toVar()
        out.assign(interpolateTri(unpackSink(corner).greaterThanEqual(reach).toFloat(),
          unpackSink(b).greaterThanEqual(reach).toFloat(), unpackSink(c).greaterThanEqual(reach).toFloat()))
      })
      return out
    })().toVar()
    // Phase 2 (#1352): evaluate C1 bicubic elevation and analytic normal in one pass with zero extra
    // texture fetches. Drivable ground (<= 32 deg, roads, pads, caves, space bases) stays strictly
    // within +/-1 cm of the Rapier collider triangle; steep non-drivable ridges/cliffs (> 35 deg)
    // open smoothly to full C1 bicubic curvature (bounded by the 4-corner [min, max] envelope) and
    // diagonal-free bicubic shading normals.
    const surfaceEval = Fn(() => {
      const y = sample.x.toVar()
      const n = baseNormal.toVar()
      If(this.smooth.greaterThan(0).and(step.lessThan(this.cell)).and(isInset.not()), () => {
        const smoothMask = interpolateTri(unpackSmooth(corner), unpackSmooth(b), unpackSmooth(c))
        If(smoothMask.greaterThan(0.999), () => {
          // Load only the one opposite corner missing from the active triangle (12 bicubic fetches total).
          const oppUv = uvBase.add(this.invPeriod.mul(lowF)).toVar()
          const oppR = texture(this.atlas, oppUv).level(float(0)).r.toVar()
          const aR = mix(oppR, corner.r, lowF).toVar()
          const dR = mix(corner.r, oppR, lowF).toVar()
          const hM1M1 = read(-1, -1).r.toVar(), h0M1 = read(0, -1).r.toVar(), h1M1 = read(1, -1).r.toVar(), h2M1 = read(2, -1).r.toVar()
          const hM10 = read(-1, 0).r.toVar(), h20 = read(2, 0).r.toVar()
          const hM11 = read(-1, 1).r.toVar(), h21 = read(2, 1).r.toVar()
          const hM12 = read(-1, 2).r.toVar(), h02 = read(0, 2).r.toVar(), h12 = read(1, 2).r.toVar(), h22 = read(2, 2).r.toVar()
          const rM1 = cubic(hM1M1, h0M1, h1M1, h2M1, f.x).toVar()
          const r0 = cubic(hM10, aR, b.r, h20, f.x).toVar()
          const r1 = cubic(hM11, c.r, dR, h21, f.x).toVar()
          const r2 = cubic(hM12, h02, h12, h22, f.x).toVar()
          const surface = cubic(rM1, r0, r1, r2, f.y)
            .clamp(aR.min(b.r).min(c.r).min(dR), aR.max(b.r).max(c.r).max(dR))
          // Exact collider triangle gradients from the already-loaded cell + immediate boundary neighbors
          // (zero extra texture fetches): use the minimum slope across any triangle touching this vertex
          // so drivable triangles (<= 32 deg) stay strictly within +/-1 cm even at cliff edges, while
          // symmetric steep ridge crests (> 35 deg on both sides) get full C1 curvature.
          const gLow = b.r.sub(aR).mul(b.r.sub(aR)).add(c.r.sub(aR).mul(c.r.sub(aR))).sqrt().mul(this.invCell)
          const gHigh = dR.sub(c.r).mul(dR.sub(c.r)).add(dR.sub(b.r).mul(dR.sub(b.r))).sqrt().mul(this.invCell)
          const gCell = gLow.min(gHigh).toVar()
          // Across u = 0 sits cell (i-1, j)'s high triangle [(0,1),(-1,1),(0,0)]; across v = 0 sits cell (i, j-1)'s high triangle [(1,0),(0,0),(1,-1)].
          const gLeft = c.r.sub(hM11).mul(c.r.sub(hM11)).add(c.r.sub(aR).mul(c.r.sub(aR))).sqrt().mul(this.invCell)
          const gDown = b.r.sub(aR).mul(b.r.sub(aR)).add(b.r.sub(h1M1).mul(b.r.sub(h1M1))).sqrt().mul(this.invCell)
          const effGrad = select(f.x.lessThan(0.001), gCell.min(gLeft), gCell)
          const triGrad = select(f.y.lessThan(0.001), effGrad.min(gDown), effGrad)
          const steep = hermite(triGrad, BICUBIC_STEEP_START, 1 / (BICUBIC_STEEP_FULL - BICUBIC_STEEP_START)).toVar()
          const maxDelta = mix(float(BICUBIC_DRIVABLE_CLAMP), float(BICUBIC_STEEP_CLAMP), steep)
          y.addAssign(clamp(surface.sub(sample.x), maxDelta.negate(), maxDelta))
          If(steep.greaterThan(0.001), () => {
            const drM1 = cubicDeriv(hM1M1, h0M1, h1M1, h2M1, f.x)
            const dr0 = cubicDeriv(hM10, aR, b.r, h20, f.x)
            const dr1 = cubicDeriv(hM11, c.r, dR, h21, f.x)
            const dr2 = cubicDeriv(hM12, h02, h12, h22, f.x)
            const dSdx = cubic(drM1, dr0, dr1, dr2, f.y).mul(this.invCell)
            const dSdz = cubicDeriv(rM1, r0, r1, r2, f.y).mul(this.invCell)
            const bicubicN: GroundNode = vec3(float(dSdx).negate(), float(1), float(dSdz).negate()).normalize()
            // Only Rift permits smoothing within 20 m. Retain the bank
            // normal there instead of reintroducing each triangle's slope.
            const natural = hermite(roadMetres, 14, 1 / 5)
            n.assign(mix(n.normalize(), bicubicN, steep.mul(natural)))
          })
        })
      })
      // Terrain insets (#762): a vertex under cells an inset draws itself is sunk out of the way, so
      // the hidden grid neither doubles the inset's surface nor casts its shadow. Level-0 corners
      // never move, so the rim cells keep their outer edges and no sunk triangle crosses visible ground.
      y.subAssign(holeHidden.mul(HOLE_SINK))
      return vec4(y, n.x, n.y, n.z)
    })().toVar()
    const elevation = surfaceEval.x.toVar()
    const smoothNormal = surfaceEval.yzw.toVar()
    // Height and its two analytic slopes share the same phase and envelope.
    const micro = Fn(() => {
      const relief = vec3(0).toVar()
      If(this.microGain.greaterThan(0).and(step.equal(this.finest)), () => {
        const aboveSea = sample.x.sub(this.sea).toVar()
        If(deltaMax.lessThan(this.morphBand.x).and(aboveSea.greaterThan(1)), () => {
          const mask = interpolateTri(unpackMicro(corner), unpackMicro(b), unpackMicro(c)).toVar()
          If(mask.greaterThan(1e-5), () => {
            const range = float(1).toVar()
            If(deltaMax.greaterThan(this.morphBand.x.sub(MORPH_START - MICRO_FADE_START)), () => {
              range.assign(invHermite(deltaMax, this.morphBand.x, 1 / (MORPH_START - MICRO_FADE_START)))
            })
            const seaFade = float(1).toVar()
            If(aboveSea.lessThan(4), () => {
              seaFade.assign(hermite(aboveSea, 1, 1 / 3))
            })
            const strength = mask.mul(range).mul(seaFade).mul(this.microGain).mul(MICRO_HEIGHT).toVar()
            // Skip all micro-relief trig on underwater, excluded, and outer-ring vertices.
            If(strength.greaterThan(1e-5), () => {
              const bend = clampedWorld.dot(this.profile.zw).toVar()
              const sinBend = bend.sin().toVar(), cosBend = bend.cos().toVar()
              const phase = clampedWorld.dot(this.profile.xy).add(sinBend.mul(1.5)).toVar()
              const sinPhase = phase.sin().toVar(), cosPhase = phase.cos().toVar()
              // Exact double-angle identities replace sin(2*phase) and cos(2*phase) (-2 trig calls).
              const sin2Phase = sinPhase.mul(cosPhase).mul(2)
              const cos2Phase = cosPhase.mul(cosPhase).sub(sinPhase.mul(sinPhase))
              const second = this.harmonics.x, cross = this.harmonics.y
              const main = float(1).sub(second).sub(cross).toVar()
              const height = sinPhase.mul(main).add(sin2Phase.mul(second)).add(sinBend.mul(cross))
              const derivative = cosPhase.mul(main).add(cos2Phase.mul(second).mul(2))
              const slope = this.profile.xy.add(this.profile.zw.mul(cosBend.mul(1.5))).mul(derivative)
                .add(this.profile.zw.mul(cosBend.mul(cross))).toVar()
              relief.assign(vec3(float(height), slope.x, slope.y).mul(strength))
            })
          })
        })
      })
      return relief
    })().toVar()
    const raw = Fn((_: unknown[], _builder: unknown) => {
      let baseY: GroundNode = elevation
      if (this.microInGraph || this.microGain.value > 0) {
        this.microInGraph = true
        baseY = elevation.add(micro.x)
      }
      if (snowDeformOn && snowDeformCompiled()) {
        const roadAt = interpolateTri(unpackRoad(corner), unpackRoad(b), unpackRoad(c))
        const snowDisp = snowDeformVertexDispNode(clampedWorld, step, baseNormal.y, sample.x.sub(this.sea), roadAt)
        return baseY.add(snowDisp)
      }
      return baseY
    })().toVar()
    const shaded = Fn((_: unknown[], _builder: unknown) => {
      if (!this.microInGraph && this.microGain.value <= 0) return smoothNormal.normalize()
      this.microInGraph = true
      return smoothNormal.sub(vec3(micro.y, 0, micro.z).mul(smoothNormal.y)).normalize()
    })().toVar()
    // A land cave's lip leaves the hill along the outline of its own cells. It starts with the very slope the hill is drawn
    // with and turns to its own within a metre under it: with its own from the edge on, each of those cells showed as the
    // tooth of a saw (#1364). The depth counts across the slope: straight down, a corner on the outline of a steep hill lay
    // half a metre deep already, and the lip began part turned along a dead straight edge.
    const insetNormal = (): GroundNode => {
      const own = insetFrame.xyz.normalize()
      // Its floor goes under the hill level: with the slope overhead it took the shade of a cliff before the sill.
      const turned = smoothstep(0.2, 1.2, elevation.sub(positionGeometry.y).mul(shaded.y)).max(smoothstep(0.75, 0.95, own.y))
      return select(insetFrame.w.lessThan(0), mix(shaded, own, turned).normalize(), own)
    }
    const normal = Fn(() => {
      const n = shaded.toVar()
      If(isInset, () => { n.assign(insetNormal()) })
      // In orbit the bend lowers distant RTIN and cave insets along with the
      // grid. Leaving their normals upright stamps a rectangle across a slope.
      const height = select(isInset, positionGeometry.y, raw)
      If(limbEaseUniform.x.greaterThan(0).and(height.greaterThan(0)).and(isInset.not().or(iceLight.x.greaterThan(0))), () => {
        const t = select(isInset, initial, clampedWorld).sub(this.eye).length().mul(curveInverseRadius)
        const w = smoothstep(limbEaseUniform.y, limbEaseUniform.z, t).mul(limbEaseUniform.x)
        const k = float(1).sub(w.mul(smoothstep(0, 2, height))).max(1e-5).toVar()
        n.assign(vec3(n.x.mul(k), n.y, n.z.mul(k)).normalize())
      })
      return n
    })().toVarying('vClipNormal')
    // The baked cavity light rides the volcanic channel's whole-number part (cavity.ts). Each corner
    // is taken apart before the three are mixed: a mix of packed values means nothing. Off, the
    // channel is the plain mask, read exactly as it always was.
    // Pack (volcanic, ao, cavity, road) into one vec4 varying so Three.js builds ONE VaryingNode
    // stack instead of four separate stacks that each re-emit the triangle fetches.
    // B carries road distance in whole 1/16 m steps and the forest canopy as its fraction: take each
    // corner apart before interpolating, as with the cavity code (a mix of packed values means nothing).
    const clipAttrs = Fn(() => {
      const out = vec4(sample.y, 1, 0, roadMetres).toVar()
      If(this.cavity.greaterThan(0.5), () => {
        const cav = interpolateTri(unpackCavity(corner), unpackCavity(b), unpackCavity(c))
        out.xyz.assign(cav)
      })
      // insetFrame.w = share + 2 * round(ao * 255) + 512 * round(volcanic * 15) + 8192 * round(turned * 7): where the inset stands over a carved pit its own
      // pre-carve occlusion stands in for the atlas's, which describes the pit. Below zero the atlas
      // holds the hill itself, over a land cave: there only the light is the inset's own, and its ash,
      // cavity and road stay the hill's (#1383).
      If(isInset, () => {
        const w = insetFrame.w.abs()
        const code = w.mul(0.5).floor()
        const share = w.sub(code.mul(2)).clamp(0, 1)
        const hot = code.mul(1 / 256).floor()
        const own = code.sub(hot.mul(256)).mul(1 / 255)
        out.assign(mix(select(insetFrame.w.lessThan(0), vec4(out.x, own, out.zw), vec4(hot.mod(16).mul(1 / 15), own, 0, ROAD_DIST_CAP)), out, share))
      })
      return out
    })().toVarying('vClipAttrs')
    // Anchor the 3 shared triangle fetches at top-level of positionNode so elevation, micro,
    // vClipNormal, and vClipAttrs all reuse one evaluation instead of re-fetching the atlas.
    const fetchAnchor = corner.x.add(b.x).add(c.x).add(sample.x).mul(0)
    // A far RTIN chunk's vertex sinks below the near rings using the clipmap's exact snapped outer
    // box (farBox). Because finest-level RTIN triangles are capped at 16 m span (MAX_FINEST_CELLS),
    // no triangle with a vertex >= 16 m inside farBox can reach outside farBox, so the deep 500 m
    // hide sink applies strictly past 16 m inside and NEVER pulls uncovered exterior cliff faces.
    // Across the 0..16 m overlap collar inside farBox, a gentle ramp keeps RTIN below the near
    // rings without Z-fighting while limiting any boundary-straddling drop to sub-pixel height.
    const farSink = Fn(() => {
      const out = float(0).toVar()
      If(inset.greaterThan(1.5).and(inset.lessThan(2.5)).and(this.farOn.greaterThan(0.5)), () => {
        const insideX = initial.x.sub(this.farBox.x).min(this.farBox.z.sub(initial.x))
        const insideZ = initial.y.sub(this.farBox.y).min(this.farBox.w.sub(initial.y))
        const inside = insideX.min(insideZ).toVar()
        const collar = float(16)
        If(inside.greaterThan(collar), () => {
          out.assign(mix(this.farCollar, float(500), smoothstep(collar, collar.add(8), inside)))
        }).ElseIf(inside.greaterThan(0), () => {
          out.assign(mix(float(0.12), this.farCollar, smoothstep(float(0), float(12), inside)))
        }).Else(() => {
          out.assign(float(0.12).mul(float(1).sub(smoothstep(float(0), float(8), inside.negate()))))
        })
      })
      return out
    })()
    /**
     * What a surface over a cave's mouth still is of its hill, as one varying: the atlas's share, how open to the sky, how
     * much steeper it stands, and how far it lies under the hill. All other land carries (1, 1, 0, 0). A land cave's lip has no
     * share and carries below zero how far it has turned into the cave's own stone, -1 where that stone begins.
     */
    const lip = Fn(() => {
      const out = vec4(1, 1, 0, 0).toVar()
      If(isInset, () => {
        const share = insetFrame.w.sub(insetFrame.w.mul(0.5).floor().mul(2)).clamp(0, 1).toVar()
        const under = elevation.sub(positionGeometry.y).max(0).toVar()
        const steeper = shaded.y.sub(insetNormal().y).max(0).toVar()
        // The cave's piece of hill too: its cut edge turns in behind the lip, and what shows of it holds the hill's snow.
        out.assign(select(insetFrame.w.lessThan(0), vec4(share.sub(1), float(1).sub(smoothstep(0.2, 1, under.mul(shaded.y))), steeper, under),
          vec4(share, float(1).sub(insetFrame.w.mul(1 / 8192).floor().mul(1 / 7)), inset.lessThan(1.5).select(steeper.mul(share), float(0)), under)))
      })
      return out
    })().toVarying('vClipNative')
    // Sample the native heightfield at the fragment, without the ring's vertex spacing or morph.
    // The atlas stores the carved terrain, so this still reads the floor in a real excavation.
    const nativeHeight = (xz: GroundNode): GroundNode => {
      const at = xz.mul(this.invCell).add(this.halfPeriod).toVar()
      const ij = at.floor().toVar(), f = at.fract().toVar()
      const low = f.x.add(f.y).lessThanEqual(1).toFloat().toVar()
      const b = mix(float(1).sub(f.y), f.x, low).toVar()
      const c = mix(float(1).sub(f.x), f.y, low).toVar()
      const readHeight = (offset: GroundNode) =>
        texture(this.atlas, ij.add(offset).add(0.5).mul(this.invPeriod)).level(float(0)).r
      const corner = readHeight(float(1).sub(low))
      return corner.mul(float(1).sub(b).sub(c))
        .add(readHeight(vec2(1, 0)).mul(b)).add(readHeight(vec2(0, 1)).mul(c))
    }
    return {
      position: select(isInset, positionGeometry.sub(vec3(0, farSink, 0)), vec3(local.x, fetchAnchor.add(raw), local.y)),
      volcanic: clipAttrs.x,
      /** Baked occlusion, AO_LEAST to 1; 1 with terrain.cavityAO off. */
      ao: clipAttrs.y,
      /** Baked signed cavity, -1 a crest to 1 a crevice; 0 with terrain.cavityAO off. */
      cavity: clipAttrs.z,
      road: clipAttrs.w,
      // Fire only. The edge bit locates the break, signed cavity distinguishes
      // exposed rims (+) from hollows (-). Reuse the three native vertex reads.
      fold: interpolateTri(foldBit(corner), foldBit(b), foldBit(c)).mul(this.cavity).mul(this.fireFolds)
        .toVarying('vClipFold').mul(select(clipAttrs.z.greaterThan(0), float(-1), float(1))),
      /**
       * Forest canopy over the ground or exposed rock on Rift, 0..1. Its own
       * varying, emitted only by a material that reads it, so treeless shaders keep lean slots.
       */
      canopy: Fn(() => interpolateTri(unpackCanopy(corner), unpackCanopy(b), unpackCanopy(c)))().toVarying('vClipCanopy'),
      normal,
      // normal is already unit-length and cameraViewMatrix is orthonormal: skip transformDirection's normalize().
      viewNormal: cameraViewMatrix.mul(vec4(normal, 0)).xyz,
      // Shading only (#1839). Keep the position, cave supports and shadows on
      // the existing surface. Inset meshes have their own normals and roads.
      pixelSurface: (p: GroundNode, distance: GroundNode, detail: GroundNode): GroundNode => {
        const out = vec4(normal, clipAttrs.w).toVar()
        If(isInset.not().and(detail.greaterThan(0)).and(distance.lessThan(500)), () => {
          const grid = p.xz.mul(this.invCell).add(this.halfPeriod).toVar()
          const cell = grid.floor().add(0.5).toVar(), f = grid.fract().toVar()
          const tap = (x: number, z: number) =>
            texture(this.atlas, cell.add(vec2(x, z)).mul(this.invPeriod)).level(float(0)).toVar()
          const a = tap(0, 0), b = tap(1, 0), c = tap(0, 1), d = tap(1, 1)
          // Strip canopy bits before filtering. The rolling road field takes
          // over up close, fading onto this same distance on both diagonals.
          const ra = unpackRoad(a).toVar(), rb = unpackRoad(b).toVar()
          const rc = unpackRoad(c).toVar(), rd = unpackRoad(d).toVar()
          const road = mix(mix(ra, rb, f.x), mix(rc, rd, f.x), f.y).toVar()
          out.w.assign(road)
          If(distance.lessThan(220), () => {
            const slope = (texel: GroundNode) => {
              const n = unpackOct(unpackBits(texel)).toVar()
              return n.xz.div(n.y.max(1 / NORMAL_RANGE)).negate().toVar()
            }
            const sa = slope(a), sb = slope(b), sc = slope(c), sd = slope(d)
            const heights = vec4(a.r, b.r, c.r, d.r).sub(a.r).mul(this.invCell)
            const grad = heightGradient(f, heights, vec4(sa.x, sb.x, sc.x, sd.x), vec4(sa.y, sb.y, sc.y, sd.y)).toVar()
            // On a diagonal cut the same horizontal distance can fall on the
            // flat verge or metres up the wall. Measure rise from the nearest
            // point on the road so rock starts at a consistent height.
            const edge = ROAD_WIDTH / 2
            const width = ROAD_SHOULDER - ROAD_FLAT_HALF
            If(road.greaterThan(edge).and(road.lessThan(ROAD_SHOULDER + width)), () => {
              const across = vec2(mix(rb.sub(ra), rd.sub(rc), f.y), mix(rc.sub(ra), rd.sub(rb), f.x)).mul(this.invCell).toVar()
              const scale = across.length().toVar()
              const side = across.div(scale.max(0.001)).toVar()
              const rise = p.y.sub(nativeHeight(p.xz.sub(side.mul(road)))).toVar()
              // Ignore ambiguous directions at junctions. Return to the
              // bicubic slope beyond the shoulder and higher up the cliff.
              const weight = smoothstep(edge, edge + width, road)
                .mul(float(1).sub(smoothstep(ROAD_SHOULDER, ROAD_SHOULDER + width, road)))
                .mul(float(1).sub(smoothstep(width, 2 * width, rise.abs())))
                .mul(float(1).sub(smoothstep(0.08, 0.35, scale.sub(1).abs())))
              // A fixed run keeps a falling bank from turning grassy again
              // when the horizontal distance grows faster than its drop.
              const grade = rise.mul(1 / (width * 0.65))
              grad.assign(mix(grad, side.mul(grade), weight))
            })
            if (this.microInGraph || this.microGain.value > 0) grad.addAssign(micro.yz.toVarying())
            const n = vec3(grad.x.negate(), 1, grad.y.negate()).normalize()
            out.xyz.assign(mix(n, normal, smoothstep(140, 220, distance)).normalize())
          })
        })
        return out
      },
      nativeHeight,
      // One minus the land's normal y at the fragment, blended across the native cell's four corners. The normal
      // the rings carry is mixed over their own triangles, which grow with distance: an edge drawn at a slope
      // follows them and comes out as a row of teeth along a cliff's foot (#1441).
      nativeSlope: (xz: GroundNode): GroundNode => {
        const at = xz.mul(this.invCell).add(this.halfPeriod).toVar()
        const ij = at.floor().toVar(), f = at.fract().toVar()
        const up = (x: number, z: number) =>
          unpackNormal(unpackBits(texture(this.atlas, ij.add(vec2(x, z)).add(0.5).mul(this.invPeriod)).level(float(0)).toVar()))
        return float(1).sub(mix(mix(up(0, 0), up(1, 0), f.x), mix(up(0, 1), up(1, 1), f.x), f.y).normalize().y)
      },
      /**
       * How far the atlas describes the surface being drawn: 1, but 0 on a cave's hill surface over the pit carved under it,
       * and on a land cave's lip, which turns down into its mouth with a slope of its own (#1383).
       */
      native: lip.x.max(0),
      /** How far a land cave's lip has turned into the cave's own stone: 0 on all other land, 1 where that stone begins. */
      stone: lip.x.negate().max(0),
      /** How much of its hill a cave's lip still is: 1 on all other land, near and far, and 0 where the lip has turned into the mouth. */
      open: lip.y,
      /** On a land cave's lip and the cut edge of its hill: how much steeper they stand than the hill, one minus the normal's y. */
      steeper: lip.z,
      /** How far a cave's surface lies under its uncut hill, metres. */
      under: lip.w,
      hasMicro: () => this.hasMicro(),
      onMicroEnable: (listener: () => void) => this.onMicroEnable(listener),
    }
  }
}

/** The ground at a place, as the atlas holds it. */
export interface GroundReading {
  height: GroundNode
  normal: GroundNode
  /** Volcanic rock's share, 0 to 1 (the terrain's `volcanic`). */
  rock: GroundNode
  /** How much of the sky's light the land round about lets in, AO_LEAST to 1 (cavity.ts); 1 with terrain.cavityAO off. */
  occlusion: GroundNode
  /** Signed cavity, -1 a crest to 1 a crevice; 0 with terrain.cavityAO off. */
  cavity: GroundNode
  /** Tree crowns over the ground, 0 to 1 (canopyCover.ts). Worked out only where it is used. */
  canopy: GroundNode
}

/**
 * The drawn ground at any place, for a material that outlives the terrain's meshes: a plant's foot
 * (#1067). It reads the same atlas and the same cell triangles as the ground, three texels a reading,
 * and works in the vertex stage. The field it follows may be replaced (`follow`) with no shader built.
 * With no field (terrain.clipmap off) `on` is 0 and a reading is level, bare ground at height 0.
 */
export class GroundReader {
  private field: ClipmapField | null = null
  private readonly none = new T.DataTexture(new Float32Array(4), 1, 1, T.RGBAFormat, T.FloatType)
  private readonly atlas = texture(this.none)
  /** x: cells a metre, y: half the atlas in cells, z: one over the atlas in cells, w: 1 while the cavity bake is packed in. */
  private readonly grid = uniform(new T.Vector4(1, 0, 1, 0)).setGroup(renderGroup).onRenderUpdate(() => {
    const f = this.field
    if (f) this.scratch.set(f.invCell.value, f.halfPeriod.value, f.invPeriod.value, f.cavity.value)
    return this.scratch
  })
  private readonly scratch = new T.Vector4(1, 0, 1, 0)
  readonly on = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (this.field ? 1 : 0))

  constructor() {
    this.none.wrapS = this.none.wrapT = T.RepeatWrapping
    this.none.needsUpdate = true
  }

  follow(field: ClipmapField | null): void {
    this.field = field
    this.atlas.value = field?.atlas ?? this.none
  }

  /** Call inside a `Fn`: it leaves variables in the caller's block. */
  read(xz: GroundNode): GroundReading {
    const at = xz.mul(this.grid.x).add(this.grid.y).toVar()
    const ij = at.floor().toVar(), f = at.fract().toVar()
    const low = f.x.add(f.y).lessThanEqual(1).toFloat().toVar()
    const wB = mix(float(1).sub(f.y), f.x, low).toVar()
    const wC = mix(float(1).sub(f.x), f.y, low).toVar()
    const texel = (offset: GroundNode): GroundNode =>
      (this.atlas as GroundNode).sample(ij.add(offset).add(0.5).mul(this.grid.z)).level(float(0)).toVar()
    const corner = texel(vec2(float(1).sub(low))), b = texel(vec2(1, 0)), c = texel(vec2(0, 1))
    const across = (pCorner: GroundNode, pB: GroundNode, pC: GroundNode): GroundNode =>
      pCorner.mul(float(1).sub(wB).sub(wC)).add(pB.mul(wB)).add(pC.mul(wC))
    const mean = across(corner, b, c).toVar()
    // A mix of packed values means nothing: each corner is taken apart first, as the ground's own are.
    const made = vec3(mean.y, 1, 0).toVar()
    If(this.grid.w.greaterThan(0.5), () => {
      made.assign(across(unpackCavity(corner), unpackCavity(b), unpackCavity(c)))
    })
    const normal = across(unpackNormal(unpackBits(corner)), unpackNormal(unpackBits(b)), unpackNormal(unpackBits(c))).toVar()
    return {
      height: mean.x,
      normal: mix(vec3(0, 1, 0), normal, this.on).normalize().toVar(),
      rock: made.x,
      occlusion: made.y,
      cavity: made.z,
      canopy: across(unpackCanopy(corner), unpackCanopy(b), unpackCanopy(c)),
    }
  }

  dispose(): void {
    this.follow(null)
    this.none.dispose()
  }
}
