/**
 * Lossless coarse-SDF empty-space skipping, 3D curl sculpting bounds, energy-conserving
 * multi-scatter powder crevasses, and directional underside bounce (#954).
 *
 * Kept in a standalone module so `cloudLook.ts` and `cloudColumns.ts` stay untouched while
 * Atmospherics lands Shape 3, and so Look 2 can adopt lossless 3-band SDF skipping cleanly
 * without changing a single pixel when `post.cloudSdfSkip` is off.
 */
import type { RGB } from '../../world/sky/skyMath'
import type { CloudSky } from './cloudLook'

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x))

/**
 * Three strictly conservative occupancy thresholds baked into the 32^3 RGBA8 SDF texture:
 *   R: EDT to body >= 0.30 (global worst-case minimum across every weather front & max blur)
 *   G: EDT to body >= 0.50 (moderate cover skies)
 *   B: EDT to body >= 0.68 (fair/partly-cloudy skies such as Alpine)
 *   A: dilated 3x3x3 maximum `body` in the coarse cell (exact per-step shape-read early out)
 */
export const SDF_BAND_THRESHOLDS = [0.30, 0.50, 0.68] as const
/** Maximum empty-space distance encoded in the SDF channels, in shape-tile units. */
export const SDF_MAX_TILES = 0.5
/** Conservative SDF skip safety multiplier (< 1 prevents grazing overshoot). */
export const SDF_SAFETY_SCALE = 0.72
/** Half-voxel + trilinear clearance margin subtracted from the 32^3 coarse SDF (in shape tiles). */
export const SDF_VOXEL_MARGIN = 0.024
/** Maximum multi-step leap as a multiple of the local march step. */
export const SDF_MAX_STEP_MULT = 3.0
/** Backtrack fraction of the local march step when entering cloud after an empty-space skip. */
export const SDF_BACKTRACK_FRAC = 0.5

/** Look 3: shape-coordinate 3D curl displacement amplitude in tiles at curl = 1. */
export const CURL_SHAPE_AMP = 0.028
/** Look 3: detail-coordinate 3D curl displacement amplitude in detail tiles at curl = 1. */
export const CURL_DETAIL_AMP = 0.052
/** Look 3: vertical curl dampening so billows expand outward rather than stretching flat bases. */
export const CURL_VERTICAL_SCALE = 0.72

/**
 * Vertical curl envelope inside a cloud column: flat cloud bases (`h ~ 0`) stay grounded while
 * rising flanks and cauliflower tops (`h > 0.15`) receive full 3D turbulent curling.
 */
export function curlHeightEnvelope(h: number): number {
  const t = clamp01((h - 0.06) / 0.34)
  return 0.25 + 0.75 * (t * t * (3 - 2 * t))
}

/**
 * Exact periodic 3-pass separable squared-Euclidean Distance Transform on an n^3 binary occupancy
 * volume (1 = occupied, 0 = empty). Returns distance in voxels for each cell.
 */
export function periodicSdf3D(occupied: Uint8Array, n: number): Float32Array {
  const len = n * n * n, half = n >> 1, inf = 1e9
  const a = new Float32Array(len), b = new Float32Array(len)
  for (let i = 0; i < len; i++) a[i] = occupied[i] ? 0 : inf
  const slab = n * n
  // Pass X
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) {
    const row = z * slab + y * n
    for (let x = 0; x < n; x++) {
      let best = a[row + x]
      if (best > 0) {
        for (let d = 1; d <= half; d++) {
          const d2 = d * d
          if (d2 >= best) break
          const l = a[row + ((x - d + n) % n)] + d2
          if (l < best) best = l
          const r = a[row + ((x + d) % n)] + d2
          if (r < best) best = r
        }
      }
      b[row + x] = best
    }
  }
  // Pass Y
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    const zBase = z * slab + x
    for (let y = 0; y < n; y++) {
      let best = b[zBase + y * n]
      if (best > 0) {
        for (let d = 1; d <= half; d++) {
          const d2 = d * d
          if (d2 >= best) break
          const l = b[zBase + ((y - d + n) % n) * n] + d2
          if (l < best) best = l
          const r = b[zBase + ((y + d) % n) * n] + d2
          if (r < best) best = r
        }
      }
      a[zBase + y * n] = best
    }
  }
  // Pass Z
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const col = y * n + x
    for (let z = 0; z < n; z++) {
      let best = a[z * slab + col]
      if (best > 0) {
        for (let d = 1; d <= half; d++) {
          const d2 = d * d
          if (d2 >= best) break
          const l = a[((z - d + n) % n) * slab + col] + d2
          if (l < best) best = l
          const r = a[((z + d) % n) * slab + col] + d2
          if (r < best) best = r
        }
      }
      b[z * slab + col] = best < inf * 0.5 ? Math.sqrt(best) : half
    }
  }
  return b
}

/**
 * Lossless conservative empty-space skip distance (world metres) from a 3-band coarse SDF sample
 * `(sdfLow, sdfMid, sdfHigh)` in `[0, 1]` encoding `[0, SDF_MAX_TILES]` shape tiles.
 *
 * Uses Band 0 (`T = 0.30`, valid across ALL weather states globally) for multi-step leaps across
 * weather boundaries, and uses higher bands (`T = 0.50`, `0.68`) conservatively within bounded
 * single-cell hops when `need` clears their threshold. Returns 0 whenever inputs are invalid or
 * clearance does not exceed the voxel + curl margin.
 */
export function conservativeSdfSkip(
  sdfNormR: number,
  need: number,
  tileScale: number,
  upward: number,
  stepHere: number,
  curlAmount = 0,
  sdfMaxTiles = SDF_MAX_TILES,
  sdfThreshold = SDF_BAND_THRESHOLDS[0],
): number {
  if (
    !Number.isFinite(sdfNormR) || !Number.isFinite(need) || !Number.isFinite(tileScale)
    || !Number.isFinite(upward) || !Number.isFinite(stepHere) || !Number.isFinite(curlAmount)
  ) return 0
  if (need < sdfThreshold || !(sdfNormR > 0) || !(tileScale > 0) || !(stepHere > 0)) return 0
  const curlMargin = CURL_SHAPE_AMP * Math.max(0, Math.min(2, curlAmount))
  const safeTiles = sdfNormR * sdfMaxTiles - SDF_VOXEL_MARGIN - curlMargin
  if (!(safeTiles > 0)) return 0
  const metricScale = tileScale * Math.max(1, upward)
  const worldClearance = (safeTiles * SDF_SAFETY_SCALE) / metricScale
  if (worldClearance <= stepHere * 1.15) return 0
  return Math.min(worldClearance, stepHere * SDF_MAX_STEP_MULT)
}

/**
 * Exact per-step shape-read skip predicate from the dilated 3x3x3 max-body channel (`sdf.a`).
 * Strictly lossless whenever `curlAmount === 0` (Look 2 / Shape 3): if every voxel in the 3x3x3
 * neighborhood of the coarse cell has `body < need`, the 64^3/128^3 shape read is guaranteed 0.
 */
export function sdfCellGuaranteedEmpty(cellMaxBody: number, need: number, curlAmount = 0): boolean {
  if (!Number.isFinite(cellMaxBody) || !Number.isFinite(need)) return false
  // 2/255 quantization safety margin; disable when curl displacement can reach beyond 1 coarse cell.
  if (curlAmount > 1.2) return false
  return cellMaxBody + (2 / 255) < need
}

/**
 * Energy-conserving multi-scatter powder and cauliflower crevasse shading (Look 3, #954).
 * Strictly bounded in `[POWDER_FLOOR * (1 - POWDER_CREVASSE_DEPTH), 1.0]` — never amplifies energy
 * above 1.0 while darkening concave Worley creases between sunlit cauliflower heads.
 */
export const POWDER_FLOOR = 0.18
export const POWDER_CREVASSE_DEPTH = 0.28

export function powderCrevasse(tau: number, local: number, crevasse: number, powder: number): number {
  const p = clamp01(Number.isFinite(powder) ? powder : 0)
  if (p <= 0) return 1
  const t = Math.max(0, Number.isFinite(tau) ? tau : 0)
  const d = t + Math.max(0, Number.isFinite(local) ? local : 0) * 0.65
  const env = 1 - (1 - POWDER_FLOOR) * Math.exp(-2.2 * d)
  const c = clamp01(Number.isFinite(crevasse) ? crevasse : 0)
  const fold = 1 - POWDER_CREVASSE_DEPTH * c * (1 - Math.exp(-1.6 * d))
  return 1 + (env * fold - 1) * p
}

/** Per-biome diffuse ground-albedo reflectance (linear RGB) indexed by `terrain.look` (`RECIPE_IDS`). */
export const BIOME_GROUND_ALBEDO: readonly (readonly [number, number, number])[] = [
  [0.28, 0.16, 0.12], // 0 volcanic
  [0.86, 0.62, 0.36], // 1 desert
  [0.52, 0.62, 0.72], // 2 alpine
  [0.16, 0.44, 0.58], // 3 archipelago
  [0.64, 0.80, 0.94], // 4 ice moon
  [0.24, 0.14, 0.16], // 5 obsidian
  [0.72, 0.34, 0.20], // 6 badlands
  [0.00, 0.00, 0.00], // 7 moon
  [0.24, 0.42, 0.22], // 8 mire
  [0.74, 0.38, 0.22], // 9 mars
]

/** Emissive molten lava underside radiance (linear RGB) indexed by `terrain.look`. */
export const BIOME_LAVA_BOUNCE: readonly (readonly [number, number, number])[] = [
  [1.45, 0.34, 0.06], // 0 volcanic
  [0.00, 0.00, 0.00], // 1 desert
  [0.00, 0.00, 0.00], // 2 alpine
  [0.00, 0.00, 0.00], // 3 archipelago
  [0.00, 0.00, 0.00], // 4 ice moon
  [1.22, 0.20, 0.08], // 5 obsidian
  [0.00, 0.00, 0.00], // 6 badlands
  [0.00, 0.00, 0.00], // 7 moon
  [0.00, 0.00, 0.00], // 8 mire
  [0.00, 0.00, 0.00], // 9 mars
]

/**
 * Directional underside bounce radiance (linear RGB) for Look 3 cloud bellies:
 * sunlit biome ground albedo + volcanic/obsidian molten lava upglow + live aurora sky bounce.
 */
export function cloudUndersideBounce(
  look: unknown,
  sky: CloudSky | undefined,
  sunY: number,
  sunColor: readonly [number, number, number],
  night: number,
  cover: number,
  strength = 1,
  out: RGB = [0, 0, 0],
): RGB {
  const k = Number.isFinite(strength) ? Math.max(0, Math.min(2, strength)) : 0
  if (!(k > 0)) {
    out[0] = 0; out[1] = 0; out[2] = 0
    return out
  }
  const idx = typeof look === 'number' && Number.isInteger(look) && look >= 0 && look < BIOME_GROUND_ALBEDO.length ? look : 2
  const alb = BIOME_GROUND_ALBEDO[idx]
  const lava = BIOME_LAVA_BOUNCE[idx]
  const sy = Number.isFinite(sunY) ? clamp01(sunY) : 0
  const n = Number.isFinite(night) ? clamp01(night) : 0
  const c = Number.isFinite(cover) ? clamp01(cover) : 0
  const sunBounce = sy * (1 - 0.45 * c) * 0.22
  const lavaWeight = (0.35 + 0.65 * Math.max(n, 1 - Math.min(1, sy * 3))) * 0.28
  const aur = sky?.aurora
  const aurWeight = 0.52
  for (let i = 0; i < 3; i++) {
    const s = Number.isFinite(sunColor[i]) ? Math.max(0, sunColor[i]) : 0
    const a = aur && Number.isFinite(aur[i]) ? Math.max(0, aur[i]) : 0
    out[i] = (alb[i] * s * sunBounce + lava[i] * lavaWeight + a * aurWeight) * k
  }
  return out
}
