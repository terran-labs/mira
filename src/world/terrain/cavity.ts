/**
 * Baked cavity light for the land (issue 428, terrain.cavityAO).
 *
 * The terrain set no ambient occlusion of its own: beyond the short reach of the screen-space
 * pass, and everywhere that pass is off (Minimal to High, every phone), a canyon floor took the
 * same sky light as the plain above it and the land read flat.
 *
 * This is a bake from the heights alone, once per terrain: how far each cell lies below the
 * mean of the ground round it, at three radii (a gully, a canyon, a basin), each as a slope so
 * a deep narrow cut counts for more than a broad shallow one. From it:
 *  - `ao`, 1 on open ground down to AO_LEAST in the deepest hollows: never black;
 *  - `cavity`, signed, from the two finer radii: above 0 in a crevice, below 0 on a crest.
 *
 * It travels in the terrain atlas the vertex shader already reads (clipmapField.ts), as the
 * whole-number part of the volcanic channel: no new texture and no new sample. That channel
 * holds a mask from 0 to 1, so its whole numbers were free; the mask is halved into the
 * fraction, exact to about one part in 8000. The other three channels are not touched.
 *
 * The land beyond the widest of those radii is weather/skyReach.ts's (weather.lightMap, issue 954): `cachedShade` is this
 * bake with that joined to it, for whatever reads `ao`.
 *
 * Plain numbers: no renderer.
 */
import { finishWideSky, mixSteps, skySteps, wideSkyOn, withWideSky, withWideSkyAt } from '../weather/skyReach'
import type { TerrainData } from './generate'

/** The darkest the baked occlusion goes. */
export const AO_LEAST = 0.35
/** Radii of the three means, in cells, with each one's share of the occlusion. */
export const CAVITY_RADII: readonly [number, number][] = [[2, 0.3], [5, 0.4], [12, 0.3]]
/** A hollow whose surroundings rise this steeply round it (rise over radius) is fully occluded at that radius. */
export const CAVITY_FULL_SLOPE = 0.45
/** The signed cavity is whole at this slope, from the two finer radii. */
export const CREVICE_FULL_SLOPE = 0.3
/** Levels each value is stored at. Five bits each: with the mask's half that is exact in a 32 bit float. */
export const CAVITY_LEVELS = 32
/** The signed cavity's zero is stored exactly, at this level. */
const CAVITY_ZERO = 15

export interface CavityField {
  /** Cells along a side: the terrain's resolution less its repeated edge. */
  n: number
  /** AO_LEAST to 1 per cell (local multi-scale cavity occlusion). */
  ao: Float32Array
  /** -1 (a crest) to 1 (a crevice) per cell. */
  cavity: Float32Array
}

/** Baked 8-direction heightfield horizon sky visibility & bent normal (lazy when light.atmosphericGI > 0). */
export interface HorizonField {
  /** Cells along a side: the terrain's resolution less its repeated edge. */
  n: number
  /** AO_LEAST to 1 per cell (8-direction heightfield horizon-angle solid-angle sky visibility). */
  skyVis: Float32Array
  /** -1 to 1 horizontal X tilt toward open sky (bent normal XZ offset). */
  bentX: Float32Array
  /** -1 to 1 horizontal Z tilt toward open sky (bent normal XZ offset). */
  bentZ: Float32Array
  /** 0 to 1 surrounding valley/canyon wall enclosure factor for opposite-wall bounce light. */
  enclosure: Float32Array
}

/** 8 compass directions: (dx, dz, unitX, unitZ, stepScale). */
const HORIZON_DIRS: readonly (readonly [number, number, number, number, number])[] = [
  [1, 0, 1, 0, 1],
  [-1, 0, -1, 0, 1],
  [0, 1, 0, 1, 1],
  [0, -1, 0, -1, 1],
  [1, 1, Math.SQRT1_2, Math.SQRT1_2, Math.SQRT2],
  [-1, 1, -Math.SQRT1_2, Math.SQRT1_2, Math.SQRT2],
  [1, -1, Math.SQRT1_2, -Math.SQRT1_2, Math.SQRT2],
  [-1, -1, -Math.SQRT1_2, -Math.SQRT1_2, Math.SQRT2],
]

/** Geometric step radii in cells (4 m..384 m on a 512x512 island). */
const HORIZON_NEAR_STEPS = [1, 2, 4, 7, 12, 20, 32] as const
const HORIZON_FAR_STEPS = [48, 72, 96] as const

/**
 * 8-direction wrapping heightfield horizon-angle sweep.
 *
 * Computes exact excess horizon elevation above each cell's local tangent plane so flat plains,
 * uniform slopes, and ridge crests keep skyVis = 1 and bentXZ = (0, 0), while canyons, craters,
 * cliff bases, and glacial cirques darken smoothly (floored at AO_LEAST) and tilt their bent
 * normal toward the open sky quadrant. Uses a 4x max-height mip for far steps so narrow peaks
 * are never skipped between samples.
 */
function bakeHorizonSweep(
  h: Float32Array,
  n: number,
  cell: number,
  skyVis: Float32Array,
  bentX: Float32Array,
  bentZ: Float32Array,
  enclosure: Float32Array,
): void {
  const count = n * n
  if (n < 4 || !(cell > 0)) {
    skyVis.fill(1)
    bentX.fill(0)
    bentZ.fill(0)
    enclosure.fill(0)
    return
  }

  const isPow2 = (n & (n - 1)) === 0
  const mask = n - 1
  const maxReach = Math.min(96, n >> 2)
  const nearSteps: number[] = []
  for (let i = 0; i < HORIZON_NEAR_STEPS.length; i++) {
    if (HORIZON_NEAR_STEPS[i] <= maxReach) nearSteps.push(HORIZON_NEAR_STEPS[i])
  }
  const farSteps: number[] = []
  for (let i = 0; i < HORIZON_FAR_STEPS.length; i++) {
    if (HORIZON_FAR_STEPS[i] <= maxReach) farSteps.push(HORIZON_FAR_STEPS[i])
  }

  // Optional 4x max-height mip for far steps (covers 192..384 m without missing narrow ridges).
  let maxMip: Float32Array | null = null
  const n4 = n >> 2
  const mipMask = n4 - 1
  if (farSteps.length > 0 && n >= 32 && (n & 3) === 0 && (n4 & (n4 - 1)) === 0) {
    maxMip = new Float32Array(n4 * n4)
    for (let mz = 0; mz < n4; mz++) {
      const z0 = mz << 2
      const mRow = mz * n4
      for (let mx = 0; mx < n4; mx++) {
        const x0 = mx << 2
        let hi = -Infinity
        for (let dz = 0; dz < 4; dz++) {
          const row = (z0 + dz) * n + x0
          const v0 = h[row], v1 = h[row + 1], v2 = h[row + 2], v3 = h[row + 3]
          const a = v0 > v1 ? v0 : v1
          const b = v2 > v3 ? v2 : v3
          const m = a > b ? a : b
          if (m > hi) hi = m
        }
        maxMip[mRow + mx] = hi
      }
    }
  } else if (farSteps.length > 0) {
    for (let i = 0; i < farSteps.length; i++) nearSteps.push(farSteps[i])
    farSteps.length = 0
  }

  const nearLen = nearSteps.length
  const farLen = farSteps.length
  const invCell = 1 / cell
  const invTwoCell = 0.5 * invCell
  const invNearCard = new Float32Array(nearLen)
  const invNearDiag = new Float32Array(nearLen)
  for (let i = 0; i < nearLen; i++) {
    invNearCard[i] = invCell / nearSteps[i]
    invNearDiag[i] = invCell / (nearSteps[i] * Math.SQRT2)
  }
  const invFarCard = new Float32Array(farLen)
  const invFarDiag = new Float32Array(farLen)
  for (let i = 0; i < farLen; i++) {
    invFarCard[i] = invCell / farSteps[i]
    invFarDiag[i] = invCell / (farSteps[i] * Math.SQRT2)
  }

  // Precompute finite-difference tangent gradients once per cell.
  const gxArr = new Float32Array(count)
  const gzArr = new Float32Array(count)
  for (let z = 0; z < n; z++) {
    const row = z * n
    const zm = (z === 0 ? n - 1 : z - 1) * n
    const zp = (z === n - 1 ? 0 : z + 1) * n
    for (let x = 0; x < n; x++) {
      const xm = x === 0 ? n - 1 : x - 1
      const xp = x === n - 1 ? 0 : x + 1
      gxArr[row + x] = (h[row + xp] - h[row + xm]) * invTwoCell
      gzArr[row + x] = (h[zp + x] - h[zm + x]) * invTwoCell
    }
  }

  const inv8 = 1 / 8
  const invBentNorm = 1 / 2.2

  for (let z = 0; z < n; z++) {
    const row = z * n
    for (let x = 0; x < n; x++) {
      const idx = row + x
      const h0 = h[idx]
      const gx = gxArr[idx]
      const gz = gzArr[idx]
      let occSum = 0
      let bx = 0
      let bz = 0

      for (let d = 0; d < 8; d++) {
        const dir = HORIZON_DIRS[d]
        const dx = dir[0], dz = dir[1], ux = dir[2], uz = dir[3]
        const isDiag = d >= 4
        const invNear = isDiag ? invNearDiag : invNearCard
        let maxSlope = 0

        if (isPow2) {
          for (let s = 0; s < nearLen; s++) {
            const r = nearSteps[s]
            const sx = (x + dx * r) & mask
            const sz = (z + dz * r) & mask
            const slope = (h[sz * n + sx] - h0) * invNear[s]
            if (slope > maxSlope) maxSlope = slope
          }
          if (maxMip) {
            const invFar = isDiag ? invFarDiag : invFarCard
            for (let s = 0; s < farLen; s++) {
              const r = farSteps[s]
              const sx = ((x + dx * r) & mask) >> 2
              const sz = ((z + dz * r) & mask) >> 2
              const slope = (maxMip[sz * n4 + sx] - h0) * invFar[s]
              if (slope > maxSlope) maxSlope = slope
            }
          }
        } else {
          for (let s = 0; s < nearLen; s++) {
            const r = nearSteps[s]
            let sx = (x + dx * r) % n; if (sx < 0) sx += n
            let sz = (z + dz * r) % n; if (sz < 0) sz += n
            const slope = (h[sz * n + sx] - h0) * invNear[s]
            if (slope > maxSlope) maxSlope = slope
          }
        }

        // Excess horizon elevation above local surface tangent plane along this azimuth.
        const tanSlope = gx * ux + gz * uz
        let occ = 0
        if (maxSlope > 1e-4) {
          const sT = tanSlope > 0 ? tanSlope : 0
          if (maxSlope > sT + 1e-4) {
            const h2 = maxSlope * maxSlope
            const sin2H = h2 / (1 + h2)
            const t2 = sT * sT
            const sin2T = t2 / (1 + t2)
            const denom = 1 - sin2T
            occ = (sin2H - sin2T) / (denom > 0.15 ? denom : 0.15)
            if (occ > 1) occ = 1
          }
        }
        occSum += occ
        const open = 1 - occ
        bx += ux * open
        bz += uz * open
      }

      const meanOcc = occSum * inv8
      // Smoothly map horizon occlusion into [AO_LEAST, 1] so deep cirques never crush to black (#1156).
      const vis = 1 - (1 - AO_LEAST) * meanOcc
      skyVis[idx] = vis < AO_LEAST ? AO_LEAST : vis > 1 ? 1 : vis
      // Bent normal horizontal tilt points toward the unoccluded open-sky side.
      let bvx = bx * invBentNorm
      let bvz = bz * invBentNorm
      const bLen2 = bvx * bvx + bvz * bvz
      if (bLen2 > 0.92 * 0.92) {
        const sc = 0.92 / Math.sqrt(bLen2)
        bvx *= sc
        bvz *= sc
      }
      bentX[idx] = bvx
      bentZ[idx] = bvz
      // Enclosure measures surrounding canyon/valley wall solid angle for opposite-wall bounce.
      const enc = meanOcc * 1.45
      enclosure[idx] = enc > 1 ? 1 : enc < 0 ? 0 : enc
    }
  }
}

/**
 * Pack baked horizon sky visibility & bent normal into an RGBA8 vertex texture buffer
 * (exact neutral [128,128,255,0]). When `omitSkyVis` is true (e.g. weather.lightMap already
 * folded wide-sky occlusion into atlas.G), channel B is held at 255 (1.0) so sky visibility
 * is never double-darkened while bentXZ and valley enclosure stay active.
 */
export function packHorizonRgba(
  field: Pick<HorizonField, 'n' | 'skyVis' | 'bentX' | 'bentZ' | 'enclosure'>,
  omitSkyVis = false,
): Uint8Array {
  const count = field.n * field.n
  const out = new Uint8Array(count * 4)
  const { skyVis, bentX, bentZ, enclosure } = field
  for (let i = 0, k = 0; i < count; i++, k += 4) {
    const bx = Number.isFinite(bentX[i]) ? Math.max(-1, Math.min(1, bentX[i])) : 0
    const bz = Number.isFinite(bentZ[i]) ? Math.max(-1, Math.min(1, bentZ[i])) : 0
    const sv = omitSkyVis ? 1 : (Number.isFinite(skyVis[i]) ? Math.max(0, Math.min(1, skyVis[i])) : 1)
    const en = Number.isFinite(enclosure[i]) ? Math.max(0, Math.min(1, enclosure[i])) : 0
    out[k] = 128 + Math.round(bx * 127)
    out[k + 1] = 128 + Math.round(bz * 127)
    out[k + 2] = Math.round(sv * 255)
    out[k + 3] = Math.round(en * 255)
  }
  return out
}

/** The mean of `src` over a square of side 2 r + 1 round each cell of an n by n grid that wraps, into `out`. `tmp` and `colSum` are scratch. */
function boxMean(src: Float32Array, n: number, r: number, tmp: Float32Array, out: Float32Array, colSum: Float64Array): void {
  const span = 2 * r + 1, inv = 1 / span
  for (let z = 0; z < n; z++) {
    const row = z * n
    let sum = 0
    for (let k = -r; k <= r; k++) sum += src[row + ((k % n) + n) % n]
    for (let x = 0; x < n; x++) {
      tmp[row + x] = sum * inv
      let add = x + r + 1, drop = x - r
      if (add >= n) add -= n
      if (drop < 0) drop += n
      sum += src[row + add] - src[row + drop]
    }
  }
  // Row-major vertical sliding window: L1-contiguous memory walks with bit-identical Float64 column sums.
  colSum.fill(0)
  for (let k = -r; k <= r; k++) {
    const row = (((k % n) + n) % n) * n
    for (let x = 0; x < n; x++) colSum[x] += tmp[row + x]
  }
  for (let z = 0; z < n; z++) {
    const outRow = z * n
    let add = z + r + 1, drop = z - r
    if (add >= n) add -= n
    if (drop < 0) drop += n
    const addRow = add * n, dropRow = drop * n
    for (let x = 0; x < n; x++) {
      const sum = colSum[x]
      out[outRow + x] = sum * inv
      colSum[x] = sum + (tmp[addRow + x] - tmp[dropRow + x])
    }
  }
}

/** Bake the 8-direction horizon sky visibility, bent normal, and valley enclosure of a terrain's heights. */
export function bakeHorizon(data: Pick<TerrainData, 'resolution' | 'heights' | 'cell'>): HorizonField {
  const row = data.resolution, n = row - 1, count = n * n
  const h = new Float32Array(count)
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) { const v = data.heights[z * row + x]; h[z * n + x] = Number.isFinite(v) ? v : 0 }
  const skyVis = new Float32Array(count), bentX = new Float32Array(count), bentZ = new Float32Array(count), enclosure = new Float32Array(count)
  bakeHorizonSweep(h, n, data.cell, skyVis, bentX, bentZ, enclosure)
  return { n, skyVis, bentX, bentZ, enclosure }
}

const HORIZON_CACHE = new WeakMap<object, HorizonField>()

/** Lazily bake and cache horizon visibility + bent normal per height array (zero cost when atmosphericGI is OFF). */
export function cachedHorizon(data: Pick<TerrainData, 'resolution' | 'heights' | 'cell'>): HorizonField {
  let field = HORIZON_CACHE.get(data.heights)
  if (!field) {
    field = bakeHorizon(data)
    HORIZON_CACHE.set(data.heights, field)
  }
  return field
}

/** Bake the occlusion and the signed cavity of a terrain's heights. 9 ms for the default 512 by 512 island on an M2 Max at a load of 12 (best of five, 8 December 2026). */
export function bakeCavity(data: Pick<TerrainData, 'resolution' | 'heights' | 'cell'>): CavityField {
  const row = data.resolution, n = row - 1, count = n * n
  const h = new Float32Array(count), tmp = new Float32Array(count), mean = new Float32Array(count), colSum = new Float64Array(n)
  const ao = new Float32Array(count), cavity = new Float32Array(count)
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) { const v = data.heights[z * row + x]; h[z * n + x] = Number.isFinite(v) ? v : 0 }
  let fine = 0
  for (const [r, share] of CAVITY_RADII) fine += r <= 5 ? share : 0
  for (const [r, share] of CAVITY_RADII) {
    const radius = Math.min(r, (n - 1) >> 1)
    if (radius < 1) continue
    boxMean(h, n, radius, tmp, mean, colSum)
    const perSlope = 1 / (radius * data.cell), sign = r <= 5 ? share / fine : 0
    for (let i = 0; i < count; i++) {
      // How steeply the ground round this cell rises above it, on average: above 0 in a hollow.
      const slope = (mean[i] - h[i]) * perSlope
      const t = slope * (1 / CAVITY_FULL_SLOPE)
      ao[i] += share * (t <= 0 ? 0 : t >= 1 ? 1 : t)
      if (sign > 0) { const c = slope * (1 / CREVICE_FULL_SLOPE); cavity[i] += sign * (c <= -1 ? -1 : c >= 1 ? 1 : c) }
    }
  }
  for (let i = 0; i < count; i++) {
    const o = ao[i] > 1 ? 1 : ao[i]
    // Eased, so shallow ground keeps its light and only real hollows go dark.
    ao[i] = 1 - (1 - AO_LEAST) * o * o * (3 - 2 * o)
  }
  return { n, ao, cavity }
}

const CAVITY_CACHE = new WeakMap<object, CavityField>()

/** Bake once per height array and reuse across the clipmap atlas and CPU surface queries (#727). */
export function cachedCavity(data: Pick<TerrainData, 'resolution' | 'heights' | 'cell'>): CavityField {
  let field = CAVITY_CACHE.get(data.heights)
  if (!field) {
    field = bakeCavity(data)
    CAVITY_CACHE.set(data.heights, field)
  }
  return field
}

/**
 * The bake with the sky that the land beyond its reach hides (weather/skyReach.ts), for whatever reads `ao`: `cavity` is
 * the bake's own. With weather.lightMap 0 it is cachedCavity's field itself, and so it is until the wider sky is worked
 * out. `now` works it out if need be.
 */
export function cachedShade(data: Pick<TerrainData, 'resolution' | 'heights' | 'cell'>, now = false): CavityField {
  if (now && wideSkyOn()) finishWideSky(data)
  return withWideSky(cachedCavity(data), data, AO_LEAST, CAVITY_LEVELS)
}
/** Get `cachedShade` ready for this land a little a step, for a change in play. Nothing to do with weather.lightMap 0. */
export function* shadeSteps(data: Pick<TerrainData, 'resolution' | 'heights' | 'cell'>): Generator<void> {
  if (!wideSkyOn()) return
  yield* skySteps(data)
  yield* mixSteps(cachedCavity(data), data, AO_LEAST, CAVITY_LEVELS)
}
/**
 * The same for one place that keeps its own copy of the bake: `ao` is that copy at world (x, z). It is `ao` itself with
 * weather.lightMap 0, and it never works the wider sky out: that is done with the world, before anything that would
 * call this is built. A switch in play leaves a copy behind until it is baked again, which ProceduralTerrain.ts
 * `landLight` is the place for. The answer is not rounded to a stored level, so it can differ from the ground beside it
 * by one, about 2 percent.
 */
export function shadeWithSky(ao: number, data: Pick<TerrainData, 'resolution' | 'heights' | 'cell'>, x: number, z: number): number {
  return withWideSkyAt(ao, data, x, z)
}

/** Bilinear read of the baked signed cavity (-1 crest .. 1 crevice) at wrapped world (x, z). */
export function sampleCavity(field: CavityField, size: number, cell: number, x: number, z: number): number {
  const n = field.n
  if (!Number.isFinite(x) || !Number.isFinite(z) || !(size > 0) || !(cell > 0) || !(n > 0)) return 0
  const half = size * 0.5
  let wx = x
  if (wx < -half || wx >= half) { wx = ((wx + half) % size + size) % size - half }
  let wz = z
  if (wz < -half || wz >= half) { wz = ((wz + half) % size + size) % size - half }
  const gx = (wx + half) / cell
  const gz = (wz + half) / cell
  const ix0 = Math.floor(gx)
  const iz0 = Math.floor(gz)
  const fx = gx - ix0
  const fz = gz - iz0
  const x0 = ((ix0 % n) + n) % n
  const z0 = ((iz0 % n) + n) % n
  const x1 = x0 + 1 < n ? x0 + 1 : 0
  const z1 = z0 + 1 < n ? z0 + 1 : 0
  const c = field.cavity
  const row0 = z0 * n
  const row1 = z1 * n
  const top = c[row0 + x0] + (c[row0 + x1] - c[row0 + x0]) * fx
  const bot = c[row1 + x0] + (c[row1 + x1] - c[row1 + x0]) * fx
  return top + (bot - top) * fz
}

/** The atlas value that carries a volcanic mask with a cell's occlusion and cavity. */
export function packCavity(volcanic: number, ao: number, cavity: number): number {
  const top = CAVITY_LEVELS - 1
  const v = Number.isFinite(volcanic) ? (volcanic <= 0 ? 0 : volcanic >= 1 ? 1 : volcanic) : 0
  const a = Math.round((Math.min(1, Math.max(AO_LEAST, Number.isFinite(ao) ? ao : 1)) - AO_LEAST) / (1 - AO_LEAST) * top)
  const c = CAVITY_ZERO + Math.round(Math.min(1, Math.max(-1, Number.isFinite(cavity) ? cavity : 0)) * CAVITY_ZERO)
  return a + CAVITY_LEVELS * c + v * 0.5
}

/** What the shader reads back from a packed value: the same sums, in the same order. */
export function unpackCavity(packed: number): { volcanic: number; ao: number; cavity: number } {
  if (!Number.isFinite(packed)) return { volcanic: 0, ao: 1, cavity: 0 }
  const code = Math.floor(packed)
  const hi = Math.floor(code * (1 / CAVITY_LEVELS)), lo = code - hi * CAVITY_LEVELS
  return { volcanic: (packed - code) * 2, ao: AO_LEAST + lo * ((1 - AO_LEAST) / (CAVITY_LEVELS - 1)), cavity: hi * (1 / CAVITY_ZERO) - 1 }
}
/** The shader's constants for that, shared so the two cannot drift. */
export const CAVITY_UNPACK = { levels: CAVITY_LEVELS, aoStep: (1 - AO_LEAST) / (CAVITY_LEVELS - 1), cavityStep: 1 / CAVITY_ZERO }
