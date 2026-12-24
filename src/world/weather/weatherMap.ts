/**
 * The weather map (issue #384): where on a world its low cloud stands, what kind it is and how
 * the land lifts it, generated from the world's seed, its look and its terrain. One small
 * texture laid over the wrapping tile and fixed to the ground; the cloud volume reads it at
 * every sample (src/fx/post/cloudStrata.ts, look 2), and cloud shadows on the ground can read
 * the same map.
 *
 *   R  coverage   fronts, clearings and streets of cloud, so the sky is not one even pattern
 *   G  kind       0 a flat sheet of stratus, 0.5 fair-weather cumulus, 1 towering cumulus; set
 *                 round the planet's own mix (cloudLook.ts CLOUD_STRATA)
 *   B  moisture   how much higher the tops reach here
 *   A  lift       how far the land under and upwind stands above the sea, as a share of the
 *                 world's highest ground: cap cloud on peaks, calderas and mesas
 *
 * Cloud moves through the map on the wind (the volume's noise drifts; the map does not), as
 * cloud forms on a peak and dissolves beyond it. Generated on the CPU when the terrain is built,
 * in a few milliseconds. Nothing is shipped as an image.
 */
import * as THREE from 'three/webgpu'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import { params } from '../../../shared/params'
import { strataFor } from '../../fx/post/cloudLook'
import type { Terrain } from '../Terrain'
import { seaLevel } from '../seaLevel'
import { weatherSynoptic } from '../../../shared/previewParams'
import { weatherOrographic } from './params'
import { placeSystems, sampleSystems } from './synoptic'

/** Cells per side of the map. */
export const WEATHER_MAP_CELLS = 256
/** Coarse cells per side when GPU cloud, cloud-shadow, and limb-shaft passes are all off (#151). */
export const WEATHER_MAP_COARSE_CELLS = 128
/** Cells per side the terrain is read at for the lift channel: peaks are broad, heightAt is not free. */
export const WEATHER_GROUND_CELLS = 64
/** Ground this far above the sea, at least, counts as the world's full height (m): low hills lift no cap cloud. */
export const WEATHER_MIN_RELIEF = 60

/**
 * Target WeatherMap resolution (#151): 128x128 when GPU clouds, cloud shadows, and limb shafts
 * are all off (4x fewer cells across the 7 tileNoise passes + sampleSystems), 256x256 otherwise.
 */
export function weatherMapTargetCells(clouds: number, cloudShadows: number, limbShafts: number): number {
  return clouds > 0 || cloudShadows > 0 || limbShafts > 0 ? WEATHER_MAP_CELLS : WEATHER_MAP_COARSE_CELLS
}

export interface WeatherGround {
  size: number
  heightAt(x: number, z: number): number
}

export interface WeatherMapData {
  /** coverage, kind, moisture, lift; one byte each per cell, row major (z rows). */
  data: Uint8Array
  cells: number
  /** World tile side (m), centred on the origin; the map wraps with it. */
  size: number
}

/** What Environment exposes on `clouds.weatherMap`. */
export interface WeatherMap {
  /** Active DataTexture (replaced cleanly if resolution upgrades from 128 to 256). */
  readonly texture: THREE.DataTexture
  /** World tile side (m) the texture covers, centred on the origin. */
  readonly worldSize: number
  /** The bytes behind the texture, for reading the weather on the CPU. */
  readonly map: WeatherMapData
  /** Main-thread time the last build took, milliseconds. */
  readonly buildMs: number
  /** Counts builds. After a build the bytes are the map as the ground and seed give it. */
  readonly version: number
  /** Build the map again in place (fogBridge.ts, to take back what it fed). */
  rebuild(): void
  /** Lazily upgrade to 256x256 if target resolution grew (e.g. clouds, cloud shadows, or limb shafts enabled). */
  ensureResolution(): boolean
  /** Upload the bytes again after they were changed in place. */
  refresh(): void
  /** Counts every change to the bytes, a build or a change in place. */
  readonly revision: number
  dispose(): void
}

const smooth = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }

/** Value noise on the wrapping grid, seeded: 0..1, `lx` by `lz` lattice cells across the tile. */
function tileNoise(
  cells: number, lx: number, lz: number, seed: number,
  x0: Int32Array, x1: Int32Array, wx: Float32Array,
  target: Float32Array = new Float32Array(cells * cells), scale = 1, accumulate = false,
): Float32Array {
  let s = (Math.imul(Math.abs(Math.floor(seed)) + 1, 0x9e3779b1) ^ Math.imul(lx * 131 + lz, 0x85ebca6b)) >>> 0 || 1
  const g = new Float32Array(lx * lz)
  for (let i = 0; i < g.length; i++) {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0
    g[i] = s * (1 / 4294967296)
  }
  const invCells = 1 / cells, sx = lx * invCells, sz = lz * invCells
  // Per column: the two lattice columns and the eased weight between them.
  for (let x = 0; x < cells; x++) {
    const f = (x + 0.5) * sx, i = Math.floor(f), t = f - i
    x0[x] = i % lx; x1[x] = (i + 1) % lx; wx[x] = t * t * (3 - 2 * t)
  }
  if (accumulate) {
    for (let z = 0, o = 0; z < cells; z++) {
      const f = (z + 0.5) * sz, i = Math.floor(f), t = f - i, wz = t * t * (3 - 2 * t)
      const r0 = (i % lz) * lx, r1 = ((i + 1) % lz) * lx
      for (let x = 0; x < cells; x++, o++) {
        const a = g[r0 + x0[x]], b = g[r0 + x1[x]], c = g[r1 + x0[x]], d = g[r1 + x1[x]], w = wx[x]
        const top = a + (b - a) * w
        target[o] += (top + (c + (d - c) * w - top) * wz) * scale
      }
    }
  } else if (scale !== 1) {
    for (let z = 0, o = 0; z < cells; z++) {
      const f = (z + 0.5) * sz, i = Math.floor(f), t = f - i, wz = t * t * (3 - 2 * t)
      const r0 = (i % lz) * lx, r1 = ((i + 1) % lz) * lx
      for (let x = 0; x < cells; x++, o++) {
        const a = g[r0 + x0[x]], b = g[r0 + x1[x]], c = g[r1 + x0[x]], d = g[r1 + x1[x]], w = wx[x]
        const top = a + (b - a) * w
        target[o] = (top + (c + (d - c) * w - top) * wz) * scale
      }
    }
  } else {
    for (let z = 0, o = 0; z < cells; z++) {
      const f = (z + 0.5) * sz, i = Math.floor(f), t = f - i, wz = t * t * (3 - 2 * t)
      const r0 = (i % lz) * lx, r1 = ((i + 1) % lz) * lx
      for (let x = 0; x < cells; x++, o++) {
        const a = g[r0 + x0[x]], b = g[r0 + x1[x]], c = g[r1 + x0[x]], d = g[r1 + x1[x]], w = wx[x]
        const top = a + (b - a) * w
        target[o] = top + (c + (d - c) * w - top) * wz
      }
    }
  }
  return target
}

/** Box blur, wrapping, radius `r` cells, in place (separable sliding window). */
function blurWrap(v: Float32Array, n: number, r: number): void {
  const line = new Float32Array(n), inv = 1 / (2 * r + 1)
  for (let pass = 0; pass < 2; pass++) {
    const stride = pass ? n : 1, other = pass ? 1 : n
    for (let j = 0; j < n; j++) {
      const base = j * other
      let sum = 0
      for (let k = -r; k <= r; k++) sum += v[base + ((k + n) % n) * stride]
      for (let i = 0; i < n; i++) {
        line[i] = sum * inv
        sum += v[base + ((i + r + 1) % n) * stride] - v[base + ((i - r + n) % n) * stride]
      }
      for (let i = 0; i < n; i++) v[base + i * stride] = line[i]
    }
  }
}

/** Per-cell exponential decay of upwind barrier height along +x when tracing downwind rain shadows (#614, #438). */
export const RAIN_SHADOW_DECAY = 0.92

/**
 * Coarse planet-scale 2D periodic moisture-advection and orographic condensation solver on a
 * `cells x cells` elevation grid (prevailing wind along +x with lateral diffusion across z, #614, #438).
 * Ocean/water cells (`h <= 0.5`) recharge column vapor; windward multi-scale slopes condense vapor
 * into cloud build-up and deplete moisture; leeward basins experience combined adiabatic subsidence
 * and moisture-depleted rain-shadow clearing. Strictly 0 on flat worlds (`highest < WEATHER_MIN_RELIEF`).
 */
export function computeOrographicFields(
  heights: Float32Array,
  cells: number,
  highest: number,
  outWindward = new Float32Array(cells * cells),
  outShadow = new Float32Array(cells * cells),
): { windward: Float32Array; shadow: Float32Array } {
  outWindward.fill(0)
  outShadow.fill(0)
  if (!(highest >= WEATHER_MIN_RELIEF) || cells < 2) return { windward: outWindward, shadow: outShadow }
  const invRelief = 1 / highest
  const vapor = new Float32Array(cells * cells).fill(0.85)
  const crestRow = new Float32Array(cells)
  // Two periodic wraps along +x so mountains near the eastern seam cast seamless rain shadows across x=0.
  for (let pass = 0; pass < 2; pass++) {
    for (let x = 0; x < cells; x++) {
      const xm1 = (x - 1 + cells) % cells
      const xm3 = (x - 3 + cells) % cells
      for (let z = 0; z < cells; z++) {
        const row = z * cells
        const idx = row + x
        const h = heights[idx]
        const prevCrest = crestRow[z]
        const crest = h > prevCrest * RAIN_SHADOW_DECAY ? h : prevCrest * RAIN_SHADOW_DECAY
        crestRow[z] = crest

        // Advect column moisture downwind with gentle cross-wind mixing across z-1, z, z+1.
        const zm1 = ((z - 1 + cells) % cells) * cells
        const zp1 = ((z + 1) % cells) * cells
        let q = vapor[row + xm1] * 0.72 + vapor[zm1 + xm1] * 0.14 + vapor[zp1 + xm1] * 0.14
        // Ocean/lake cells recharge column moisture briskly; low land recharges gently.
        if (h <= 0.5) q = Math.min(1, q + 0.14 * (1 - q) + 0.04)
        else if (h * invRelief < 0.25) q = Math.min(0.82, q + 0.03)

        // Multi-scale upwind climb captures both steep crags (1 cell) and broad mountain flanks (3 cells).
        const climb1 = Math.max(0, h - heights[row + xm1])
        const climb3 = Math.max(0, h - heights[row + xm3]) * 0.5
        const climb = Math.max(climb1, climb3) * invRelief
        const condense = smooth(0.025, 0.20, climb) * smooth(0.10, 0.50, h * invRelief) * (0.45 + 0.55 * q)
        // Windward precipitation rains out moisture, drying air crossing the ridge.
        q = Math.max(0.12, q - condense * 0.45)
        vapor[idx] = q

        if (pass === 1) {
          outWindward[idx] = condense
          const drop = Math.max(0, crest - h) * invRelief
          const peakShare = smooth(0.35, 0.9, h * invRelief)
          const dryness = smooth(0.10, 0.52, drop) * (0.65 + 0.35 * (1 - q))
          outShadow[idx] = dryness * (1 - peakShare * 0.72)
        }
      }
    }
  }
  blurWrap(outWindward, cells, 1)
  blurWrap(outShadow, cells, 1)
  return { windward: outWindward, shadow: outShadow }
}
/**
 * With `synoptic` the cover is laid out in weather systems (synoptic.ts, issue 438): lows, fronts
 * and storm cells draw the cloud in, highs clear it to nothing, and the old even scatter is what
 * stands between them, by the planet's own share. The four channels mean what they did.
 */
export function buildWeatherMap(ground: WeatherGround, seed: number, look: number, sea = 0, cells = WEATHER_MAP_CELLS, out?: Uint8Array, synoptic = false, orographicStrength = 1): WeatherMapData {
  const n = cells, size = ground.size
  const data = out && out.length === n * n * 4 ? out : new Uint8Array(n * n * 4)
  const strata = strataFor(look, 1)
  // Two planets on one seed keep different weather.
  seed = Math.abs(Math.floor(seed)) * 31 + Math.max(0, Math.round(look)) * 7919

  // Lift: the land's height over the sea as a share of the world's highest, read coarsely and
  // spread a little so a cap reaches past its peak.
  const gn = Math.min(WEATHER_GROUND_CELLS, n), gcell = size / gn, half = size * 0.5
  const lift = new Float32Array(gn * gn)
  let highest = 0
  for (let z = 0, i = 0; z < gn; z++) for (let x = 0; x < gn; x++, i++) {
    const h = ground.heightAt((x + 0.5) * gcell - half, (z + 0.5) * gcell - half) - sea
    const above = Number.isFinite(h) ? Math.max(0, h) : 0
    lift[i] = above
    if (above > highest) highest = above
  }
  // Where the highest ground stands, for a plume off it.
  let peakAt = 0
  if (synoptic) for (let i = 1; i < lift.length; i++) if (lift[i] > lift[peakAt]) peakAt = i
  const systems = synoptic ? placeSystems(seed, look, highest > WEATHER_MIN_RELIEF ? { x: ((peakAt % gn) + 0.5) / gn, z: (Math.floor(peakAt / gn) + 0.5) / gn } : undefined) : null
  const weather = { cover: 0, clear: 0, tower: 0, background: 0 }
  const invRelief = 1 / Math.max(highest, WEATHER_MIN_RELIEF)
  const oro = Number.isFinite(orographicStrength) ? Math.max(0, Math.min(1.5, orographicStrength)) : 1
  const orographic = synoptic && oro > 0 ? computeOrographicFields(lift, gn, highest) : null
  for (let i = 0; i < lift.length; i++) lift[i] = smooth(0.35, 0.9, lift[i] * invRelief)
  blurWrap(lift, gn, 1)

  const x0 = new Int32Array(n), x1 = new Int32Array(n), wx = new Float32Array(n)
  // Accumulate weighted noise layers directly into shared buffers to eliminate 3x 256 KB allocations.
  const fieldArr = tileNoise(n, 2, 2, seed, x0, x1, wx, new Float32Array(n * n), 0.5, false)
  tileNoise(n, 5, 5, seed + 11, x0, x1, wx, fieldArr, 0.32, true)
  tileNoise(n, 11, 11, seed + 23, x0, x1, wx, fieldArr, 0.18, true)
  // Streets: rows drawn out along x, the wind's usual set.
  const streets = tileNoise(n, 3, 14, seed + 37, x0, x1, wx)
  const kindArr = tileNoise(n, 3, 3, seed + 53, x0, x1, wx, new Float32Array(n * n), 0.7, false)
  tileNoise(n, 8, 8, seed + 71, x0, x1, wx, kindArr, 0.3, true)
  const moist = tileNoise(n, 4, 4, seed + 97, x0, x1, wx)
  // Coarse regional altitude-regime wave (2x2 periodic) so synoptic worlds exhibit distinct low-stratus,
  // mid-cumulus, and high-base regions instead of clustering cloud kind narrowly around one biome mean (#438).
  const altRegime = synoptic ? tileNoise(n, 2, 2, seed + 131, x0, x1, wx) : null

  // The planet's usual kind: a sheet where it does not heap, towers where its tops spread.
  const usual = Math.min(1, Math.max(0, 0.1 + 0.42 * Math.min(1, strata.billow) + 0.4 * strata.anvil))
  const upScale = 0.3 * Math.min(1, strata.billow + strata.anvil)
  const gscale = gn / n
  for (let x = 0; x < n; x++) {
    const fx = (x + 0.5) * gscale - 0.5, ix = Math.floor(fx)
    x0[x] = (ix + gn) % gn; x1[x] = (ix + 1 + gn) % gn; wx[x] = fx - ix
  }
  const invHeapedSpan = 1 / (0.6 - 0.2), invCoverSpan = 1 / (0.72 - 0.22)
  for (let z = 0, i = 0, o = 0; z < n; z++) {
    const fz = (z + 0.5) * gscale - 0.5, iz = Math.floor(fz), tz = fz - iz
    const r0 = ((iz + gn) % gn) * gn, r1 = ((iz + 1 + gn) % gn) * gn
    for (let x = 0; x < n; x++, i++, o += 4) {
      const c0 = x0[x], c1 = x1[x], tx = wx[x]
      const l0 = lift[r0 + c0] + (lift[r0 + c1] - lift[r0 + c0]) * tx
      const up = l0 + (lift[r1 + c0] + (lift[r1 + c1] - lift[r1 + c0]) * tx - l0) * tz

      const kind = Math.min(1, Math.max(0, usual + (kindArr[i] - 0.5) * 0.7 + up * upScale))
      // Fronts and clearings; heaped cloud breaks into streets, a sheet stays whole.
      const field = fieldArr[i]
      const ht = Math.min(1, Math.max(0, (kind - 0.2) * invHeapedSpan))
      const heaped = ht * ht * (3 - 2 * ht)
      const ct = Math.min(1, Math.max(0, (field + (streets[i] - 0.5) * 0.3 * heaped - 0.22) * invCoverSpan))
      const cover = ct * ct * (3 - 2 * ct)
      if (systems) {
        sampleSystems(systems, (x + 0.5) / n, (z + 0.5) / n, weather)
        let ww = 0
        let rs = 0
        if (orographic) {
          const wwGrid = orographic.windward
          const rsGrid = orographic.shadow
          const w0 = wwGrid[r0 + c0] + (wwGrid[r0 + c1] - wwGrid[r0 + c0]) * tx
          ww = Math.min(1, (w0 + (wwGrid[r1 + c0] + (wwGrid[r1 + c1] - wwGrid[r1 + c0]) * tx - w0) * tz) * oro)
          const s0 = rsGrid[r0 + c0] + (rsGrid[r0 + c1] - rsGrid[r0 + c0]) * tx
          rs = Math.min(1, (s0 + (rsGrid[r1 + c0] + (rsGrid[r1 + c1] - rsGrid[r1 + c0]) * tx - s0) * tz) * oro)
        }
        // Between the systems, the old scatter by the planet's share; in them, their own cloud, broken a
        // little by the same scatter so an arm or a front is cloud and not a painted band.
        const inSystem = weather.cover * (0.7 + 0.3 * field * 2)
        const between = cover * weather.background
        const open = 1 - weather.clear
        // Windward slopes force moist air up into richer, lower-base cloud banks; leeward valleys dry out
        // cleanly in a rain shadow (#614, #438). Volcanic ash plumes keep their downwind banner across leeward slopes.
        const plumeProtect = systems.plume ? Math.min(1, weather.cover * systems.plume.strength) : 0
        const dryFactor = Math.max(0.08, 1 - rs * 0.82 * (1 - plumeProtect * 0.75))
        const liftOut = Math.min(1, up + ww * 0.55)
        // A cap on high ground survives a high, thinner: clear sunlit ridges with banners on the peaks.
        const laid = Math.min(
          1,
          (Math.max(inSystem, between) * dryFactor) * (1 - 0.35 * up)
            + up * 0.6 * (1 - 0.6 * weather.clear)
            + ww * 0.50 * (1 - 0.45 * weather.clear),
        )
        data[o] = Math.round(255 * Math.min(1, laid * (up > 0.02 ? Math.max(open, 0.4 * up) : open)))
        // Spread regional cloud morphology across low sheets, elevated dry cumulus, and storm towers (#438).
        const regimeShift = altRegime ? (altRegime[i] - 0.5) * 0.48 : 0
        const regionalKind = Math.min(1, Math.max(0, kind + regimeShift - rs * 0.08))
        const kindOut = Math.min(1, Math.max(regionalKind * (1 - 0.45 * weather.cover), weather.tower * 0.95, regionalKind * 0.5 + weather.tower * 0.5) + ww * 0.24)
        data[o + 1] = Math.round(255 * kindOut)
        const moistOut = Math.min(1, Math.max(0, (moist[i] * 0.45 + weather.tower * 0.45 + up * 0.42 + ww * 0.40) * Math.max(0.12, 1 - rs * 0.72)))
        data[o + 2] = Math.round(255 * moistOut)
        data[o + 3] = Math.round(255 * liftOut)
        continue
      }
      data[o] = Math.round(255 * Math.min(1, cover * (1 - 0.35 * up) + up * 0.6))
      data[o + 1] = Math.round(255 * kind)
      data[o + 2] = Math.round(255 * Math.min(1, moist[i] * 0.7 + up * 0.45))
      data[o + 3] = Math.round(255 * up)
    }
  }
  return { data, cells: n, size }
}

export interface WeatherSample { coverage: number; kind: number; moisture: number; lift: number }

/** The map at a world position, bilinear and wrapping, each channel 0..1. Pass `out` to reuse an object each frame. */
export function sampleWeatherMap(map: WeatherMapData, x: number, z: number, out: WeatherSample = { coverage: 0, kind: 0, moisture: 0, lift: 0 }): WeatherSample {
  if (!Number.isFinite(x) || !Number.isFinite(z) || !(map.size > 0) || !(map.cells > 0)) {
    out.coverage = 0; out.kind = 0; out.moisture = 0; out.lift = 0
    return out
  }
  const n = map.cells, fx = (x / map.size + 0.5) * n - 0.5, fz = (z / map.size + 0.5) * n - 0.5
  const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz
  let x0: number, x1: number, z0: number, z1: number
  if ((n & (n - 1)) === 0) {
    const mask = n - 1
    x0 = ix & mask; x1 = (x0 + 1) & mask
    z0 = (iz & mask) * n; z1 = ((iz + 1) & mask) * n
  } else {
    x0 = ((ix % n) + n) % n; x1 = x0 + 1 < n ? x0 + 1 : 0
    z0 = (((iz % n) + n) % n) * n; z1 = z0 + n < n * n ? z0 + n : 0
  }
  const i00 = (z0 + x0) * 4, i10 = (z0 + x1) * 4, i01 = (z1 + x0) * 4, i11 = (z1 + x1) * 4
  const d = map.data
  const inv255 = 1 / 255
  const w00 = (1 - tx) * (1 - tz) * inv255
  const w10 = tx * (1 - tz) * inv255
  const w01 = (1 - tx) * tz * inv255
  const w11 = tx * tz * inv255
  out.coverage = d[i00] * w00 + d[i10] * w10 + d[i01] * w01 + d[i11] * w11
  out.kind = d[i00 + 1] * w00 + d[i10 + 1] * w10 + d[i01 + 1] * w01 + d[i11 + 1] * w11
  out.moisture = d[i00 + 2] * w00 + d[i10 + 2] * w10 + d[i01 + 2] * w01 + d[i11 + 2] * w11
  out.lift = d[i00 + 3] * w00 + d[i10 + 3] * w10 + d[i01 + 3] * w01 + d[i11 + 3] * w11
  return out
}

function mapTexture(data: Uint8Array, cells: number, name: string): THREE.DataTexture {
  const t = new THREE.DataTexture(data, cells, cells, THREE.RGBAFormat, THREE.UnsignedByteType)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.minFilter = t.magFilter = THREE.LinearFilter
  t.generateMipmaps = false
  t.colorSpace = THREE.NoColorSpace
  t.name = name
  return stampSwappableTexture(t)
}

let neutral: THREE.DataTexture | null = null
/**
 * A map of even weather (half cover, fair-weather cumulus, no lift), for a cloud source with no
 * terrain behind it: a fixture or a test.
 */
export function neutralWeatherTexture(): THREE.DataTexture {
  return neutral ??= mapTexture(new Uint8Array([128, 128, 128, 0]), 1, 'Weather map, even')
}

/** The weather map at run time: built for the terrain, rebuilt in place when it regenerates. */
export function createWeatherMap(
  terrain: Pick<Terrain, 'size' | 'heightAt' | 'onRegenerate'>,
  wantCells?: () => number,
): WeatherMap {
  const resolveCells = (): number => {
    const n = wantCells ? wantCells() : WEATHER_MAP_CELLS
    return n === WEATHER_MAP_COARSE_CELLS ? WEATHER_MAP_COARSE_CELLS : WEATHER_MAP_CELLS
  }
  let cells = resolveCells()
  let data = new Uint8Array(cells * cells * 4)
  let texture = mapTexture(data, cells, 'Weather map')
  let map: WeatherMapData = { data, cells, size: Math.max(1, terrain.size) }
  let buildMs = 0, version = 0, revision = 0, disposed = false
  const build = (targetCells = resolveCells()) => {
    if (disposed || !(terrain.size > 0)) return
    if (targetCells !== cells) {
      // WebGPU DataTexture dimensions are immutable once uploaded: swap to a fresh uniquely-versioned
      // DataTexture and defer disposal of the previous one so promotion from 128 -> 256 never submits
      // a destroyed texture before consumers rebind.
      const prev = texture
      cells = targetCells
      data = new Uint8Array(cells * cells * 4)
      texture = mapTexture(data, cells, 'Weather map')
      deferTextureDispose(prev)
    }
    version++; revision++
    const from = performance.now()
    const seed = Number(params.get('world.seed')?.value ?? 0), look = Math.round(Number(params.get('terrain.look')?.value ?? 2))
    map = buildWeatherMap(terrain, seed, look, seaLevel(), cells, data, weatherSynoptic.value > 0, weatherOrographic.value)
    texture.needsUpdate = true
    buildMs = performance.now() - from
    try { performance.measure('weather-map-build', { start: from, duration: buildMs }) } catch { /* an engine without User Timing */ }
  }
  const ensureResolution = (): boolean => {
    if (disposed) return false
    const want = resolveCells()
    if (want <= cells) return false
    build(want)
    return true
  }
  build(cells)
  const unsubscribeTerrain = terrain.onRegenerate?.(() => build(), true) ?? (() => {})
  // The settings lay the same world's weather out again, in place.
  const unsubscribeSetting = params.onChange(id => {
    if (id === weatherSynoptic.def.id || id === weatherOrographic.def.id) build()
  })
  const unsubscribe = () => { unsubscribeTerrain(); unsubscribeSetting() }
  return {
    get texture() { return texture },
    get worldSize() { return map.size },
    get map() { return map },
    get buildMs() { return buildMs },
    get version() { return version },
    rebuild: () => build(),
    ensureResolution,
    refresh() { if (disposed) return; revision++; texture.needsUpdate = true },
    get revision() { return revision },
    dispose() { if (disposed) return; disposed = true; unsubscribe(); deferTextureDispose(texture) },
  }
}
