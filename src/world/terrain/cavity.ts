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
import { drain, type SliceStep } from '../../core/sliced'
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
  /** AO_LEAST to 1 per cell. */
  ao: Float32Array
  /** -1 (a crest) to 1 (a crevice) per cell. */
  cavity: Float32Array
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

/** What the bake reads. With the terrain's caverns, the ground cut into a spring's mouth is not taken for a gully. */
export type CavityLand = Pick<TerrainData, 'resolution' | 'heights' | 'cell'> & Partial<Pick<TerrainData, 'caverns'>>
/** Metres from a spring cave's door within which its hollow is eased whole, and by which the bake is its own again. */
const SPRING_NEAR = 10, SPRING_FAR = 34
/** The share of the hollow's shade, and of its crease, left at the door. */
const SPRING_SHADE = 0.3

/**
 * The hill is shaped into a spring cave's mouth (#819), and that doorstep lies far below the mean of the
 * ground round it: the bake took it for the bottom of a gully and gave it a third of the sky, in cells of 4 m.
 * It drew a dark halo with a stepped edge round every mouth, before the cave had begun. What the rock there
 * hides of the sky the cave's own mesh measures (cavernVolume.ts), so the bake's guess eases off toward the door.
 */
function easeAtSprings(field: CavityField, data: CavityLand): void {
  const { n, ao, cavity } = field, cell = data.cell, half = n * cell / 2
  for (const c of data.caverns ?? []) {
    if (!c.solved) continue
    for (const m of c.mouths ?? []) {
      const reach = m.half + SPRING_FAR
      const x0 = Math.ceil((m.x - reach + half) / cell), x1 = Math.floor((m.x + reach + half) / cell)
      const z0 = Math.ceil((m.z - reach + half) / cell), z1 = Math.floor((m.z + reach + half) / cell)
      for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
        const dx = ix * cell - half - m.x, dz = iz * cell - half - m.z
        // From the sill, which runs across the way out.
        const aside = Math.max(0, Math.abs(dz * m.outX - dx * m.outZ) - m.half), along = dx * m.outX + dz * m.outZ
        const t = Math.min(1, Math.max(0, (SPRING_FAR - Math.hypot(aside, along)) / (SPRING_FAR - SPRING_NEAR)))
        if (t <= 0) continue
        const keep = 1 - (1 - SPRING_SHADE) * t * t * (3 - 2 * t), i = ((iz % n) + n) % n * n + ((ix % n) + n) % n
        ao[i] = 1 - (1 - ao[i]) * keep
        // A crest beside the door stays a crest: only what reads as a crevice is eased.
        if (cavity[i] > 0) cavity[i] *= keep
      }
    }
  }
}

/** Bake the occlusion and the signed cavity of a terrain's heights. 9 ms for the default 512 by 512 island on an M2 Max at a load of 12 (best of five, 8 December 2026). */
export function bakeCavity(data: CavityLand): CavityField {
  return drain(cavitySteps(data))
}

/** `bakeCavity`, one radius at a time (#866). */
function* cavitySteps(data: CavityLand): Generator<SliceStep, CavityField> {
  const row = data.resolution, n = row - 1, count = n * n
  const h = new Float32Array(count), tmp = new Float32Array(count), mean = new Float32Array(count), colSum = new Float64Array(n)
  const ao = new Float32Array(count), cavity = new Float32Array(count)
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) { const v = data.heights[z * row + x]; h[z * n + x] = Number.isFinite(v) ? v : 0 }
  let fine = 0
  for (const [r, share] of CAVITY_RADII) fine += r <= 5 ? share : 0
  for (const [r, share] of CAVITY_RADII) {
    const radius = Math.min(r, (n - 1) >> 1)
    if (radius < 1) continue
    yield
    boxMean(h, n, radius, tmp, mean, colSum)
    yield
    const perSlope = 1 / (radius * data.cell), sign = r <= 5 ? share / fine : 0
    for (let i = 0; i < count; i++) {
      // How steeply the ground round this cell rises above it, on average: above 0 in a hollow.
      const slope = (mean[i] - h[i]) * perSlope
      const t = slope * (1 / CAVITY_FULL_SLOPE)
      ao[i] += share * (t <= 0 ? 0 : t >= 1 ? 1 : t)
      if (sign > 0) { const c = slope * (1 / CREVICE_FULL_SLOPE); cavity[i] += sign * (c <= -1 ? -1 : c >= 1 ? 1 : c) }
    }
  }
  yield
  for (let i = 0; i < count; i++) {
    const o = ao[i] > 1 ? 1 : ao[i]
    // Eased, so shallow ground keeps its light and only real hollows go dark.
    ao[i] = 1 - (1 - AO_LEAST) * o * o * (3 - 2 * o)
  }
  const field = { n, ao, cavity }
  easeAtSprings(field, data)
  return field
}

const CAVITY_CACHE = new WeakMap<object, CavityField>()

/** Bake once per height array and reuse across the clipmap atlas and CPU surface queries (#727). */
export function cachedCavity(data: CavityLand): CavityField {
  return drain(cachedCavitySteps(data))
}

/** `cachedCavity` for a build that can pause. */
export function* cachedCavitySteps(data: CavityLand): Generator<SliceStep, CavityField> {
  let field = CAVITY_CACHE.get(data.heights)
  if (!field) {
    field = yield* cavitySteps(data)
    CAVITY_CACHE.set(data.heights, field)
  }
  return field
}

/**
 * The bake with the sky that the land beyond its reach hides (weather/skyReach.ts), for whatever reads `ao`: `cavity` is
 * the bake's own. With weather.lightMap 0 it is cachedCavity's field itself, and so it is until the wider sky is worked
 * out. `now` works it out if need be.
 */
export function cachedShade(data: CavityLand, now = false): CavityField {
  if (now && wideSkyOn()) finishWideSky(data)
  return withWideSky(cachedCavity(data), data, AO_LEAST, CAVITY_LEVELS)
}
/** Get `cachedShade` ready for this land a little a step, for a change in play. Nothing to do with weather.lightMap 0. */
export function* shadeSteps(data: CavityLand): Generator<void> {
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
