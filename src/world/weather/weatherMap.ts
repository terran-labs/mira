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
 *                 world's highest ground: cap cloud on peaks, calderas and mesas. Travelling storms
 *                 may have some of their own (weather.stormCloud)
 *
 * Cloud moves through the map on the wind (the volume's noise drifts; the map does not), as
 * cloud forms on a peak and dissolves beyond it. Generated on the CPU when the terrain is built, in a few
 * milliseconds. Nothing is shipped as an image. With `weather.systemSpeed` the lows, fronts and storm cells
 * travel over the land as well (movingWeather.ts), and a small pass draws the map as they go (weatherPass.ts).
 */
import * as THREE from 'three/webgpu'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import { params } from '../../../shared/params'
import { liftShare, strataFor } from '../../fx/post/cloudLook'
import type { Terrain } from '../Terrain'
import { seaLevel } from '../seaLevel'
import { weatherSynoptic } from '../../../shared/previewParams'
import { atmosphereValue, sharedWeather, systemSpeed, weatherCapCloud, weatherDrying, weatherOrographic, weatherPictureSteps, weatherStormCloud, weatherWetting, weatherWindTerrain } from './params'
import { type SynopticSystems, placeSystems, sampleSystems } from './synoptic'
import { WIND_PARAM_IDS, prevailingWindBaseHeading, weatherTime } from './wind'
import { type MovingWeather, SOAK_CELLS, type WeatherTrack, movingSteps } from './movingWeather'
import type { RainRule } from './weatherState'
import { SLICE_ROWS, runSteps, workFor } from './steps'
import type { WeatherFields } from './weatherMix'
import { type MapTexture, type WeatherPass, createWeatherPass } from './weatherPass'
import type { WeatherMapData } from './weatherSample'

export { type WeatherMapData, type WeatherSample, sampleWeatherMap } from './weatherSample'

/** Cells per side of the map. */
export const WEATHER_MAP_CELLS = 256
/** Coarse cells per side when GPU cloud, cloud-shadow, and limb-shaft passes are all off (#151). */
export const WEATHER_MAP_COARSE_CELLS = 128
/** Cells per side at every level with `weather.shared`: what High draws today, so its sky does not change. */
export const WEATHER_SHARED_CELLS = WEATHER_MAP_CELLS
/** Cells per side the terrain is read at for the lift channel: peaks are broad, heightAt is not free. */
export const WEATHER_GROUND_CELLS = 64
/** Ground this far above the sea, at least, counts as the world's full height (m): low hills lift no cap cloud. */
export const WEATHER_MIN_RELIEF = 60

/**
 * Everything on the GPU that reads the map's picture, by the setting that turns it on. Whoever starts to read
 * `WeatherMap.texture` adds a line here and nowhere else: the map's size and travelling weather's pass both ask
 * weatherPictureRead(), and a reader left out of it would be shown a sky from some time ago.
 */
export const WEATHER_PICTURE_READERS: readonly string[] = [
  'post.clouds', // the clouds themselves, marched (src/fx/post/cloudStrata.ts)
  'weather.cloudShadows', // their shade on land and sea (cloudShadow.ts)
  'sky.limbShafts', // shafts in the planet's air (src/world/sky/atmoNodes.ts)
]
/** Whether anything on the GPU reads the map's picture. Mist, falling weather and wet ground do not: they come from the CPU. */
export const weatherPictureRead = (): boolean => WEATHER_PICTURE_READERS.some(id => Number(params.get(id)?.value ?? 0) > 0)

/**
 * Target WeatherMap resolution (#151): 128x128 when nothing on the GPU reads the map (4x fewer
 * cells across the 7 tileNoise passes + sampleSystems), 256x256 otherwise.
 */
export const weatherMapTargetCells = (): number => weatherPictureRead() ? WEATHER_MAP_CELLS : WEATHER_MAP_COARSE_CELLS

export interface WeatherGround {
  size: number
  heightAt(x: number, z: number): number
}

/** What Environment exposes on `clouds.weatherMap`. */
export interface WeatherMap {
  /**
   * The map as shaders read it. Another object when the resolution goes from 128 to 256 (replaced cleanly), and when
   * systems start or stop travelling: then it is the pass's target, and has no bytes. Read it afresh each frame.
   */
  readonly texture: MapTexture
  /** World tile side (m) the texture covers, centred on the origin. */
  readonly worldSize: number
  /**
   * The bytes behind the texture, for reading the weather on the CPU. Of travelling weather this is the sky as it
   * was up to KEY_METRES ago: ask weatherState.ts for the weather at a place.
   */
  readonly map: WeatherMapData
  /** Main-thread time the last build took, milliseconds. */
  readonly buildMs: number
  /** Counts builds. Bytes put back and refresh() move only `revision`: whoever holds something made from the bytes keys to that too. */
  readonly version: number
  /** Counts the builds that laid out other weather: every build but one that only changed the map's size. */
  readonly layout: number
  /** Put back the bytes the last build gave (fogBridge.ts, to take back what it fed). A new build only if what that one read has moved. */
  rebuild(): void
  /** What the fog gives the cloud (fogBridge.ts): the last step of a build done over several frames. */
  feeder: WeatherFeeder | null
  /** The bytes came with the feeder's work already in them, and this is the mist it made of them. Undefined: not made yet, leave what is there. */
  readonly fed: boolean
  readonly mist: Float32Array | null | undefined
  /**
   * Work at a build asked for in play, for about `budgetMs`. The map in use is untouched until the new one
   * is whole. True on the call that puts it in place. Costs nothing with no build waiting.
   */
  step(budgetMs?: number): boolean
  /** A build asked for in play is not in place yet. */
  readonly building: boolean
  /** Weather whose systems travel (`weather.systemSpeed`), or null while they stand still. */
  readonly moving: MovingWeather | null
  /** Counts the changes of moving weather's mist and soak. */
  readonly mistRevision: number
  /**
   * The ground's memory of rain as a texture, laid over the tile as the map is: its red channel. All 0 while systems stand
   * still. It is most of the work of laying travelling weather out, so nobody does it until the first call of this, which
   * has it made a slice a frame. Take it where a graph is built. weatherAt's wetness is right without it, and then dear.
   */
  soak(): THREE.DataTexture
  /**
   * Once a frame: carry moving weather to room second `now`, and take up a speed the world has adopted
   * (params.ts systemSpeed). `hold` leaves the mist's next layout alone this frame, and `budgetMs`
   * is the most it may take of any other: mostly less, for the work is spread over the way there. Nothing while systems stand still.
   */
  move(now: number, hold?: boolean, budgetMs?: number): void
  /**
   * Before the world is drawn: draw moving weather where move() carried it. Nothing while systems stand still, or while
   * nothing reads the picture (weatherPictureRead). On the frame something starts to, this is where it catches up.
   */
  draw(renderer: THREE.WebGPURenderer): void
  /** Behind a cover: build the shader draw() needs, if this world's systems travel or are about to. */
  discover(renderer: THREE.WebGPURenderer): void
  /** Lay moving weather out again because the fog under it changed: at once, or a slice a frame. */
  refeed(atOnce: boolean): void
  /** Lazily upgrade to 256x256 if target resolution grew (e.g. clouds, cloud shadows, or limb shafts enabled). */
  ensureResolution(): boolean
  /** Upload the bytes again after they were changed in place. */
  refresh(): void
  /** Counts every change to the bytes, a build or a change in place. */
  readonly revision: number
  dispose(): void
}

/** Gives a map nobody reads yet its share of the fog. */
export interface WeatherFeeder {
  /** The whole map in place, a slice at a time. The mist over the fog's cells that comes of it, or null with no fog to give. */
  map(map: WeatherMapData): Generator<void, Float32Array | null>
  /** The moist air at world (x, z), 0 to 1, for weather that puts it in as it goes (weatherMix.ts LandHere.feed). */
  feed(x: number, z: number): number
}

/** A world's weather with all that stands still worked out. What is left to say is how far the systems have been carried. */
export interface WeatherLayers {
  readonly cells: number
  readonly size: number
  /** Write cells `x0` up to `x1` of row `z`, four bytes each from out[o], with the systems carried (ox, oz) tile shares on. */
  compose(z: number, x0: number, x1: number, ox: number, oz: number, out: Uint8Array, o: number): void
  /** What weather that travels over this land is made of, worked out once. Null where no systems are. */
  fields: (() => Generator<void, WeatherFields>) | null
}

const smooth = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }

/** Rows worked between two chances to stop: of plain noise, and of the land's heights, the dearest thing a build reads. */
const NOISE_ROWS = 8, GROUND_ROWS = 2

/** Value noise on the wrapping grid, seeded: 0..1, `lx` by `lz` lattice cells across the tile. A few rows at a time. */
function* tileNoise(
  cells: number, lx: number, lz: number, seed: number,
  x0: Int32Array, x1: Int32Array, wx: Float32Array,
  target: Float32Array = new Float32Array(cells * cells), scale = 1, accumulate = false,
): Generator<void, Float32Array> {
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
      if (z % NOISE_ROWS === NOISE_ROWS - 1) yield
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
      if (z % NOISE_ROWS === NOISE_ROWS - 1) yield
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
      if (z % NOISE_ROWS === NOISE_ROWS - 1) yield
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

/** Cells looked upwind from each place: past this a ridge's shadow is under a seventh of its height. */
export const UPWIND_CELLS = 24

/**
 * computeOrographicFields for wind from any side (`heading` radians, 0 toward +x, pi / 2 toward +z).
 * The rows of a grid only run along one wind, so each place follows its own line upwind and works back
 * down it: the same recharge over water, rain on the climb and drying in the lee, in the same numbers.
 */
function* windTerrainSteps(
  heights: Float32Array, cells: number, highest: number, heading: number,
): Generator<void, { windward: Float32Array; shadow: Float32Array }> {
  const windward = new Float32Array(cells * cells), shadow = new Float32Array(cells * cells)
  if (!(highest >= WEATHER_MIN_RELIEF) || cells < 2 || !Number.isFinite(heading)) return { windward, shadow }
  const invRelief = 1 / highest, last = UPWIND_CELLS + 3
  const path = new Float32Array(last + 1)
  // Each step upwind as whole cells and the share between them: the same for every place.
  const sx = new Int32Array(last + 1), sz = new Int32Array(last + 1), tx = new Float32Array(last + 1), tz = new Float32Array(last + 1)
  for (let k = 0; k <= last; k++) {
    const dx = -Math.cos(heading) * k, dz = -Math.sin(heading) * k, ix = Math.floor(dx), iz = Math.floor(dz)
    sx[k] = ((ix % cells) + cells) % cells; sz[k] = ((iz % cells) + cells) % cells; tx[k] = dx - ix; tz[k] = dz - iz
  }
  for (let z = 0; z < cells; z++) {
    for (let x = 0; x < cells; x++) {
      for (let k = 0; k <= last; k++) {
        const x0 = (x + sx[k]) % cells, z0 = ((z + sz[k]) % cells) * cells
        const x1 = x0 + 1 < cells ? x0 + 1 : 0, z1 = z0 + cells < heights.length ? z0 + cells : 0
        const near = heights[z0 + x0] + (heights[z0 + x1] - heights[z0 + x0]) * tx[k]
        path[k] = near + (heights[z1 + x0] + (heights[z1 + x1] - heights[z1 + x0]) * tx[k] - near) * tz[k]
      }
      let q = 0.85, crest = 0, condense = 0
      for (let k = UPWIND_CELLS; k >= 0; k--) {
        const h = path[k], share = h * invRelief
        crest = Math.max(h, crest * RAIN_SHADOW_DECAY)
        if (h <= 0.5) q = Math.min(1, q + 0.14 * (1 - q) + 0.04)
        else if (share < 0.25) q = Math.min(0.82, q + 0.03)
        const climb = Math.max(0, h - path[k + 1], (h - path[k + 3]) * 0.5) * invRelief
        condense = smooth(0.025, 0.20, climb) * smooth(0.10, 0.50, share) * (0.45 + 0.55 * q)
        q = Math.max(0.12, q - condense * 0.45)
      }
      const h = path[0], i = z * cells + x
      windward[i] = condense
      shadow[i] = smooth(0.10, 0.52, (crest - h) * invRelief) * (0.65 + 0.35 * (1 - q)) * (1 - smooth(0.35, 0.9, h * invRelief) * 0.72)
    }
    if (z % SLICE_ROWS === SLICE_ROWS - 1) yield
  }
  blurWrap(windward, cells, 1)
  blurWrap(shadow, cells, 1)
  return { windward, shadow }
}

/** The whole of windTerrainSteps at once. */
export function computeWindTerrain(heights: Float32Array, cells: number, highest: number, heading: number): { windward: Float32Array; shadow: Float32Array } {
  return runSteps(windTerrainSteps(heights, cells, highest, heading))
}

/** Directions a row of cloud can run and still meet itself across the wrapping tile. */
const STREET_WAYS = [[1, 0], [2, 1], [1, 1], [1, 2], [0, 1], [-1, 2], [-1, 1], [-2, 1]] as const

/** The street noise of tileNoise(3, 14), its rows turned to the nearest way the tile allows (within 14 degrees of the wind). */
function* streetsAlong(cells: number, heading: number, seed: number): Generator<void, Float32Array> {
  const c = Math.cos(heading), s = Math.sin(heading)
  let way: readonly [number, number] = STREET_WAYS[0], best = -1
  for (const w of STREET_WAYS) { const d = Math.abs(w[0] * c + w[1] * s) / Math.hypot(w[0], w[1]); if (d > best) { best = d; way = w } }
  const [p, q] = way, len = Math.hypot(p, q)
  const lx = Math.max(2, Math.round(3 / len)), lz = Math.max(2, Math.round(14 / len))
  let r = (Math.imul(Math.abs(Math.floor(seed)) + 1, 0x9e3779b1) ^ Math.imul(lx * 131 + lz, 0x85ebca6b)) >>> 0 || 1
  const g = new Float32Array(lx * lz), out = new Float32Array(cells * cells)
  for (let i = 0; i < g.length; i++) { r ^= r << 13; r >>>= 0; r ^= r >>> 17; r ^= r << 5; r >>>= 0; g[i] = r * (1 / 4294967296) }
  for (let o = 0; o < out.length; o++) {
    const x = o % cells, z = (o - x) / cells, u = (x + 0.5) / cells, v = (z + 0.5) / cells
    const a = p * u + q * v, b = p * v - q * u
    const fa = (a - Math.floor(a)) * lx, fb = (b - Math.floor(b)) * lz
    const ia = Math.floor(fa), ib = Math.floor(fb), ta = fa - ia, tb = fb - ib
    const a0 = ia % lx, a1 = (ia + 1) % lx, wa = ta * ta * (3 - 2 * ta)
    const r0 = (ib % lz) * lx, r1 = ((ib + 1) % lz) * lx
    const top = g[r0 + a0] + (g[r0 + a1] - g[r0 + a0]) * wa
    out[o] = top + (g[r1 + a0] + (g[r1 + a1] - g[r1 + a0]) * wa - top) * (tb * tb * (3 - 2 * tb))
    if (x === cells - 1 && z % SLICE_ROWS === SLICE_ROWS - 1) yield
  }
  return out
}

/**
 * With `synoptic` the cover is laid out in weather systems (synoptic.ts, issue 438): lows, fronts
 * and storm cells draw the cloud in, highs clear it to nothing, and the old even scatter is what
 * stands between them, by the planet's own share. The four channels mean what they did.
 *
 * With `heading` (radians, 0 toward +x) the land's weather, the streets and a plume follow that wind;
 * without one they run toward +x, as they always did.
 */
export function buildWeatherMap(ground: WeatherGround, seed: number, look: number, sea = 0, cells = WEATHER_MAP_CELLS, out?: Uint8Array, synoptic = false, orographicStrength = 1, heading?: number): WeatherMapData {
  return runSteps(weatherMapSteps(ground, seed, look, sea, cells, out, synoptic, orographicStrength, heading))
}

/** buildWeatherMap a slice at a time: it stops every few rows, and gives the same bytes. */
export function* weatherMapSteps(ground: WeatherGround, seed: number, look: number, sea = 0, cells = WEATHER_MAP_CELLS, out?: Uint8Array, synoptic = false, orographicStrength = 1, heading?: number): Generator<void, WeatherMapData> {
  return yield* composeSteps(yield* weatherLayerSteps(ground, seed, look, sea, cells, synoptic, orographicStrength, heading), out)
}

/** The map with the systems where the seed put them. */
function* composeSteps(layers: WeatherLayers, out?: Uint8Array): Generator<void, WeatherMapData> {
  const n = layers.cells, data = out && out.length === n * n * 4 ? out : new Uint8Array(n * n * 4)
  for (let z = 0; z < n; z++) {
    layers.compose(z, 0, n, 0, 0, data, z * n * 4)
    if (z % SLICE_ROWS === SLICE_ROWS - 1) yield
  }
  return { data, cells: n, size: layers.size }
}

/** All of a world's weather but where its systems have got to, a slice at a time. */
export function* weatherLayerSteps(ground: WeatherGround, seed: number, look: number, sea = 0, cells = WEATHER_MAP_CELLS, synoptic = false, orographicStrength = 1, heading?: number): Generator<void, WeatherLayers> {
  const n = cells, size = ground.size
  const strata = strataFor(look, 1)
  // Two planets on one seed keep different weather.
  seed = Math.abs(Math.floor(seed)) * 31 + Math.max(0, Math.round(look)) * 7919

  // Lift: the land's height over the sea as a share of the world's highest, read coarsely and
  // spread a little so a cap reaches past its peak.
  const gn = Math.min(WEATHER_GROUND_CELLS, n), gcell = size / gn, half = size * 0.5
  const lift = new Float32Array(gn * gn)
  let highest = 0
  for (let z = 0, i = 0; z < gn; z++) {
    for (let x = 0; x < gn; x++, i++) {
      const h = ground.heightAt((x + 0.5) * gcell - half, (z + 0.5) * gcell - half) - sea
      const above = Number.isFinite(h) ? Math.max(0, h) : 0
      lift[i] = above
      if (above > highest) highest = above
    }
    if (z % GROUND_ROWS === GROUND_ROWS - 1) yield
  }
  // Where the highest ground stands, for a plume off it.
  let peakAt = 0
  if (synoptic) for (let i = 1; i < lift.length; i++) if (lift[i] > lift[peakAt]) peakAt = i
  const systems = synoptic ? placeSystems(seed, look, highest > WEATHER_MIN_RELIEF ? { x: ((peakAt % gn) + 0.5) / gn, z: (Math.floor(peakAt / gn) + 0.5) / gn } : undefined, heading) : null
  const weather = { cover: 0, clear: 0, tower: 0, background: 0 }
  const invRelief = 1 / Math.max(highest, WEATHER_MIN_RELIEF)
  const oro = Number.isFinite(orographicStrength) ? Math.max(0, Math.min(1.5, orographicStrength)) : 1
  const orographic = !(synoptic && oro > 0) ? null : heading === undefined ? computeOrographicFields(lift, gn, highest) : yield* windTerrainSteps(lift, gn, highest, heading)
  for (let i = 0; i < lift.length; i++) lift[i] = smooth(0.35, 0.9, lift[i] * invRelief)
  blurWrap(lift, gn, 1)

  const x0 = new Int32Array(n), x1 = new Int32Array(n), wx = new Float32Array(n)
  // Accumulate weighted noise layers directly into shared buffers to eliminate 3x 256 KB allocations.
  const fieldArr = yield* tileNoise(n, 2, 2, seed, x0, x1, wx, new Float32Array(n * n), 0.5, false)
  yield* tileNoise(n, 5, 5, seed + 11, x0, x1, wx, fieldArr, 0.32, true)
  yield* tileNoise(n, 11, 11, seed + 23, x0, x1, wx, fieldArr, 0.18, true)
  // Streets: rows drawn out along the wind.
  const streets = heading === undefined ? yield* tileNoise(n, 3, 14, seed + 37, x0, x1, wx) : yield* streetsAlong(n, heading, seed + 37)
  const kindArr = yield* tileNoise(n, 3, 3, seed + 53, x0, x1, wx, new Float32Array(n * n), 0.7, false)
  yield* tileNoise(n, 8, 8, seed + 71, x0, x1, wx, kindArr, 0.3, true)
  const moist = yield* tileNoise(n, 4, 4, seed + 97, x0, x1, wx)
  // Coarse regional altitude-regime wave (2x2 periodic) so synoptic worlds exhibit distinct low-stratus,
  // mid-cumulus, and high-base regions instead of clustering cloud kind narrowly around one biome mean (#438).
  const altRegime = synoptic ? yield* tileNoise(n, 2, 2, seed + 131, x0, x1, wx) : null

  // The planet's usual kind: a sheet where it does not heap, towers where its tops spread.
  const usual = Math.min(1, Math.max(0, 0.1 + 0.42 * Math.min(1, strata.billow) + 0.4 * strata.anvil))
  const upScale = 0.3 * Math.min(1, strata.billow + strata.anvil)
  const gscale = gn / n
  for (let x = 0; x < n; x++) {
    const fx = (x + 0.5) * gscale - 0.5, ix = Math.floor(fx)
    x0[x] = (ix + gn) % gn; x1[x] = (ix + 1 + gn) % gn; wx[x] = fx - ix
  }
  const invHeapedSpan = 1 / (0.6 - 0.2), invCoverSpan = 1 / (0.72 - 0.22)
  /** What the land and the noise give the cell in hand: ww its windward side, rs the rain shadow it lies in. */
  const here = { up: 0, kind: 0, field: 0, cover: 0, ww: 0, rs: 0, regionalKind: 0 }
  const landAt = (x: number, z: number) => {
    const fz = (z + 0.5) * gscale - 0.5, iz = Math.floor(fz), tz = fz - iz, i = z * n + x
    const r0 = ((iz + gn) % gn) * gn, r1 = ((iz + 1 + gn) % gn) * gn, c0 = x0[x], c1 = x1[x], tx = wx[x]
    const l0 = lift[r0 + c0] + (lift[r0 + c1] - lift[r0 + c0]) * tx
    const up = l0 + (lift[r1 + c0] + (lift[r1 + c1] - lift[r1 + c0]) * tx - l0) * tz

    const kind = Math.min(1, Math.max(0, usual + (kindArr[i] - 0.5) * 0.7 + up * upScale))
    // Fronts and clearings; heaped cloud breaks into streets, a sheet stays whole.
    const field = fieldArr[i]
    const ht = Math.min(1, Math.max(0, (kind - 0.2) * invHeapedSpan))
    const heaped = ht * ht * (3 - 2 * ht)
    const ct = Math.min(1, Math.max(0, (field + (streets[i] - 0.5) * 0.3 * heaped - 0.22) * invCoverSpan))
    here.up = up; here.kind = kind; here.field = field; here.cover = ct * ct * (3 - 2 * ct)
    if (!systems) return
    here.ww = here.rs = 0
    if (orographic) {
      const wwGrid = orographic.windward
      const rsGrid = orographic.shadow
      const w0 = wwGrid[r0 + c0] + (wwGrid[r0 + c1] - wwGrid[r0 + c0]) * tx
      here.ww = Math.min(1, (w0 + (wwGrid[r1 + c0] + (wwGrid[r1 + c1] - wwGrid[r1 + c0]) * tx - w0) * tz) * oro)
      const s0 = rsGrid[r0 + c0] + (rsGrid[r0 + c1] - rsGrid[r0 + c0]) * tx
      here.rs = Math.min(1, (s0 + (rsGrid[r1 + c0] + (rsGrid[r1 + c1] - rsGrid[r1 + c0]) * tx - s0) * tz) * oro)
    }
    // Spread regional cloud morphology across low sheets, elevated dry cumulus, and storm towers (#438).
    const regimeShift = altRegime ? (altRegime[i] - 0.5) * 0.48 : 0
    here.regionalKind = Math.min(1, Math.max(0, kind + regimeShift - here.rs * 0.08))
  }
  // Weather that travels is this formula too, in weatherMix.ts mixWeather: change both. A test holds them together.
  const compose: WeatherLayers['compose'] = (z, from, to, ox, oz, data, o) => {
    for (let x = from, i = z * n + from; x < to; x++, i++, o += 4) {
      landAt(x, z)
      const { up, kind, field, cover, ww, rs, regionalKind } = here
      if (systems) {
        sampleSystems(systems, (x + 0.5) / n, (z + 0.5) / n, weather, ox, oz)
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
  let made: WeatherFields | null = null
  function* fieldSteps(all: SynopticSystems): Generator<void, WeatherFields> {
    if (made) return made
    const four = () => new Uint8Array(n * n * 4), byte = (v: number) => Math.round(255 * v)
    const landA = four(), landB = four(), plume = four()
    // A plume stays on its peak while the rest goes over it.
    const stays = { ...all, lows: [], highs: [], fronts: [], cells: [] }
    for (let z = 0, o = 0; z < n; z++) {
      for (let x = 0; x < n; x++, o += 4) {
        landAt(x, z)
        landA[o] = byte(here.cover * all.background); landA[o + 1] = byte(here.field); landA[o + 2] = byte(here.up); landA[o + 3] = byte(here.ww)
        landB[o] = byte(here.rs); landB[o + 1] = byte(here.regionalKind); landB[o + 2] = byte(moist[z * n + x])
        if (!all.plume) continue
        sampleSystems(stays, (x + 0.5) / n, (z + 0.5) / n, weather)
        plume[o] = byte(weather.cover); plume[o + 1] = byte(weather.tower)
      }
      if (z % SLICE_ROWS === SLICE_ROWS - 1) yield
    }
    return made = { cells: n, landA, landB, plume, strength: all.plume?.strength ?? 0, storm: 0, systems: { ...all, plume: null } }
  }
  return { cells: n, size, compose, fields: systems && (() => fieldSteps(systems)) }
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

/**
 * What the rain the ground remembers answers to with cap cloud on. It is the deck of worldWeather.ts, taken from the settings
 * themselves: the first soak is laid out before there is a sky to ask. The sky's settings are looked up by name, as the
 * look is, so that whoever loads this file does not load the sky and the land with it.
 */
export function rainRule(): RainRule | null {
  if (!(weatherCapCloud.value > 0)) return null
  const air = atmosphereValue(), planet = air > 0 ? Number(params.get('weather.cloudCoverage')?.value ?? 0) : 0
  const cover = Math.min(1, planet * strataFor(Math.round(Number(params.get('terrain.look')?.value ?? 2)), air).cumulus)
  return { cover, liftShare: liftShare(planet, cover), local: 1 }
}

/** The weather map at run time: built for the terrain, rebuilt in place when it regenerates. */
export function createWeatherMap(
  terrain: Pick<Terrain, 'size' | 'heightAt' | 'onRegenerate' | 'regeneratedByReshape'>,
  wantCells?: () => number,
): WeatherMap {
  const resolveCells = (): number => {
    if (sharedWeather()) return WEATHER_SHARED_CELLS
    const n = wantCells ? wantCells() : WEATHER_MAP_CELLS
    return n === WEATHER_MAP_COARSE_CELLS ? WEATHER_MAP_COARSE_CELLS : WEATHER_MAP_CELLS
  }
  let cells = resolveCells()
  let data = new Uint8Array(cells * cells * 4)
  /** The bytes as the last build gave them, for taking back what the fog fed. */
  let built = new Uint8Array(0)
  let texture = mapTexture(data, cells, 'Weather map')
  let map: WeatherMapData = { data, cells, size: Math.max(1, terrain.size) }
  let buildMs = 0, version = 0, layout = 0, revision = 0, disposed = false, fed = false
  let mist: Float32Array | null = null
  let moving: MovingWeather | null = null, clock = weatherTime(), mistRevision = 0, seenSoak = -1
  /** The speed this map was last asked to go at, and the pass, there for as long as that is over 0 and drawing once `moving` is. */
  let speed = systemSpeed(), pass: WeatherPass | null = speed > 0 ? createWeatherPass(cells) : null
  /** This frame did something for moving weather: that is its share, and no build is worked at. */
  let carried = false
  const soakBytes = new Uint8Array(SOAK_CELLS * SOAK_CELLS * 4), soakTexture = mapTexture(soakBytes, SOAK_CELLS, 'Rain the ground remembers')
  /** Somebody has asked for the soak. */
  let remembered = false
  /** Another texture is in place than the one the shaders hold, and ensureResolution has not told anyone yet. */
  let swapped = false
  /** `fresh` is what the ground, the seed and the settings give, null of moving weather; `drawn` has the fog's share in it too. */
  interface Built { cells: number; size: number; fresh: Uint8Array | null; drawn: Uint8Array | null; mist: Float32Array | null; moving: MovingWeather | null }
  /** A build asked for in play: worked at by step(), into bytes nobody reads yet. */
  let job: { steps: Generator<void, Built>; cells: number; ms: number; resize: boolean } | null = null

  /** All a layout reads besides the ground's heights and its own number of cells. */
  const inputs = () => ({
    size: terrain.size, seed: Number(params.get('world.seed')?.value ?? 0), look: Math.round(Number(params.get('terrain.look')?.value ?? 2)), sea: seaLevel(),
    synoptic: weatherSynoptic.value > 0, orographic: weatherOrographic.value, heading: weatherWindTerrain.value > 0 ? prevailingWindBaseHeading() : undefined,
  })
  /** What the newest layout read: its inputs, and every height it asked for as x, z, height. */
  let read: { inputs: ReturnType<typeof inputs>; heights: number[] } = { inputs: inputs(), heights: [] }
  const begin = (targetCells: number) => {
    const from = inputs(), heights: number[] = []
    read = { inputs: from, heights }
    const ground: WeatherGround = { size: from.size, heightAt(x, z) { const h = terrain.heightAt(x, z); heights.push(x, z, h); return h } }
    return weatherLayerSteps(ground, from.seed, from.look, from.sea, targetCells, from.synoptic, from.orographic, from.heading)
  }
  /** Something the newest layout read has moved since: the sea, which lays nothing out as it glides, or ice on a lake. */
  const stale = (): boolean => {
    const now = inputs(), { inputs: was, heights } = read
    for (const key of Object.keys(now) as (keyof typeof now)[]) if (now[key] !== was[key]) return true
    for (let i = 0; i < heights.length; i += 3) if (terrain.heightAt(heights[i], heights[i + 1]) !== heights[i + 2]) return true
    return false
  }
  /** Where the systems go, or null when they stand still or there are none. */
  const track = (): WeatherTrack | null => speed > 0 && weatherSynoptic.value > 0
    ? {
        speed, heading: prevailingWindBaseHeading(), get wetting() { return weatherWetting.value }, get drying() { return weatherDrying.value },
        rule: rainRule(), storm: weatherCapCloud.value > 0 ? weatherStormCloud.value : 0,
      } : null
  /** `whole` is a build done at once: the bridge gives weather that stands still its share of the fog afterwards, as it always did. */
  function* work(targetCells: number, whole: boolean, known?: WeatherLayers): Generator<void, Built> {
    const layers = known ?? (yield* begin(targetCells)), { size, fields } = layers, way = track()
    if (way && fields) return { cells: layers.cells, size, fresh: null, drawn: null, mist: null, moving: yield* movingSteps(layers, yield* fields(), way, api?.feeder ?? null, () => clock, { skyFirst: !whole && !moving, remember: remembered }) }
    const fresh = (yield* composeSteps(layers)).data
    if (whole || !api?.feeder) return { cells: layers.cells, size, fresh, drawn: fresh, mist: null, moving: null }
    const drawn = fresh.slice()
    return { cells: layers.cells, size, fresh, drawn, mist: yield* api.feeder.map({ data: drawn, cells: layers.cells, size }), moving: null }
  }
  /** The soak follows the mist's count. Its texture is uploaded only when it changed. */
  const showSoak = (): boolean => {
    if (moving && seenSoak === moving.mistRevision) return false
    seenSoak = moving ? moving.mistRevision : -1
    mistRevision++
    if (!remembered) return true
    if (moving) soakBytes.set(moving.soak.data)
    else soakBytes.fill(0)
    soakTexture.needsUpdate = true
    return true
  }
  const place = (next: Built, resize: boolean) => {
    if (next.cells !== cells) {
      // WebGPU DataTexture dimensions are immutable once uploaded: swap to a fresh uniquely-versioned
      // DataTexture and defer disposal of the previous one so promotion from 128 -> 256 never submits
      // a destroyed texture before consumers rebind.
      const prev = texture
      cells = next.cells
      data = new Uint8Array(cells * cells * 4)
      texture = mapTexture(data, cells, 'Weather map')
      deferTextureDispose(prev)
    }
    const moved = moving !== null
    moving = next.moving; mist = next.mist; fed = moving !== null || mist !== null
    built = (next.fresh ?? new Uint8Array(0)) as Uint8Array<ArrayBuffer>
    if (moving) {
      moving.copy(data)
      pass ??= createWeatherPass(cells)
      pass.load(moving)
    } else if (next.drawn) data.set(next.drawn)
    if (moving || moved) { seenSoak = -1; showSoak(); swapped = true }
    if (!moving && speed === 0) { pass?.dispose(); pass = null }
    map = { data, cells, size: next.size }
    version++; revision++
    if (!resize) layout++
    texture.needsUpdate = true
  }
  const build = (targetCells = resolveCells(), resize = false) => {
    if (disposed || !(terrain.size > 0)) return
    // Other weather still being built is taken over by this build, whatever this one was asked for.
    if (job && !job.resize) resize = false
    job = null
    const from = performance.now()
    clock = weatherTime()
    place(runSteps(work(targetCells, true)), resize)
    buildMs = performance.now() - from
    try { performance.measure('weather-map-build', { start: from, duration: buildMs }) } catch { /* an engine without User Timing */ }
  }
  const step = (budgetMs = 1): boolean => {
    if (!job || disposed || carried) return false
    const from = performance.now(), done = workFor(job.steps, budgetMs)
    job.ms += performance.now() - from
    if (!done) return false
    const { ms, resize } = job
    buildMs = ms; job = null
    swapped ||= done.value.cells !== cells
    place(done.value, resize)
    return true
  }
  /**
   * A change in play: a slice a frame, or all at once as it always was for the older settings without weather.shared.
   * Never all at once where systems travel, before it or after: that is two layouts, and every one of the past rain for a reader.
   */
  const change = (targetCells = resolveCells(), resize = false, stepped = sharedWeather() || moving !== null || track() !== null) => {
    if (disposed || !(terrain.size > 0)) return
    if (stepped && version > 0) job = { steps: work(targetCells, false), cells: targetCells, ms: 0, resize: resize && (!job || job.resize) }
    else build(targetCells, resize)
  }
  /** The same moving weather over the same land, laid out again: with other fog, other ground, or mist of another time. `other`: its cloud is another as well. */
  const again = (other = false) => {
    if (!moving || disposed) return
    // A build already waiting has yet to look at the clock and the fog, or starts over to.
    if (job) change(job.cells, job.resize && !other, true)
    else job = { steps: work(cells, false, moving.layers), cells, ms: 0, resize: !other }
  }
  const move = (now: number, hold = false, budgetMs = 1) => {
    carried = false
    if (disposed || !Number.isFinite(now)) return
    clock = now
    if (systemSpeed() !== speed) {
      speed = systemSpeed()
      // Here before there is weather for it, so that its shader is built while the veil is still up.
      if (speed > 0) pass ??= createWeatherPass(cells)
      change(resolveCells(), false, true)
    }
    if (!moving) return
    const went = moving.advance(now, hold || job ? 0 : budgetMs, data)
    if (went === 'jumped') layout++
    if (moving.lost && !job) again()
    if (went === 'copied') { carried = true; revision++ }
    else carried = showSoak()
  }
  const ensureResolution = (): boolean => {
    if (disposed) return false
    if (swapped) { swapped = false; return true }
    const want = resolveCells()
    if (want <= cells || job?.cells === want) return false
    change(want, true)
    return cells === want
  }
  let api: WeatherMap | null = null
  build(cells)
  // Land shaped in play keeps its weather until the new map is whole (#542). A world nobody has seen yet is built at once.
  const unsubscribeTerrain = terrain.onRegenerate?.(() => { if (terrain.regeneratedByReshape?.()) change(resolveCells(), false, true); else build() }, true) ?? (() => {})
  // The settings lay the same world's weather out again, in place.
  const unsubscribeSetting = params.onChange(id => {
    if (id === weatherSynoptic.def.id || id === weatherOrographic.def.id) change()
    else if (id === weatherWindTerrain.def.id) change(resolveCells(), false, true)
    else if (id === WIND_PARAM_IDS.direction && (weatherWindTerrain.value > 0 || speed > 0)) change(resolveCells(), false, true)
    else if (id === weatherWetting.def.id || id === weatherDrying.def.id) { if (remembered) again() }
    else if (id === weatherCapCloud.def.id) again(weatherStormCloud.value > 0)
    else if (id === weatherStormCloud.def.id && weatherCapCloud.value > 0) again(true)
    // The planet's cover and air are only in the ground's memory where its rain answers to the cover over the place.
    else if (weatherCapCloud.value > 0 && (id === 'weather.cloudCoverage' || id === 'world.atmosphere')) again()
  })
  const unsubscribe = () => { unsubscribeTerrain(); unsubscribeSetting() }
  const made: WeatherMap = {
    feeder: null,
    get fed() { return fed },
    get mist() { return moving ? moving.mist : mist },
    get moving() { return moving },
    get mistRevision() { return mistRevision },
    soak() {
      if (!remembered) {
        remembered = true
        // The sky stands meanwhile, and weather still being built starts over with the rain in it.
        if (moving) again()
        else if (job) change(job.cells, job.resize, true)
      }
      return soakTexture
    },
    move,
    // The settings veil goes by here and not by discover(): while weather is still being laid out, or has no reader yet,
    // the shader is built.
    draw(renderer) { if (moving && weatherPictureRead()) pass?.draw(renderer, weatherPictureSteps.value); else pass?.discover(renderer) },
    discover(renderer) { pass?.discover(renderer) },
    refeed(atOnce) {
      if (!moving || disposed) return
      if (!atOnce || job) { again(); return }
      place(runSteps(work(cells, true, moving.layers)), true)
    },
    get texture() { return moving && pass ? pass.texture : texture },
    get worldSize() { return map.size },
    get map() { return map },
    get buildMs() { return buildMs },
    get version() { return version },
    get layout() { return layout },
    rebuild() {
      if (disposed || version === 0 || moving) return
      data.set(built); fed = false; revision++; texture.needsUpdate = true
      // Those bytes are the ground's own only while the ground, the sea and the settings they came from still stand.
      if (stale()) change()
    },
    step,
    get building() { return job !== null },
    ensureResolution,
    refresh() { if (disposed) return; revision++; texture.needsUpdate = true },
    get revision() { return revision },
    dispose() { if (disposed) return; disposed = true; job = null; moving = null; unsubscribe(); pass?.dispose(); pass = null; deferTextureDispose(texture); deferTextureDispose(soakTexture) },
  }
  api = made
  return made
}
