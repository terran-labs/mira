/**
 * The wind field: a pure function of the world seed, the shared room clock and a position.
 *
 * Every client computes the same wind from numbers it already shares (world sliders, the
 * seed, the clock), so wind costs no network traffic. Nothing here keeps state between calls
 * except the clock hook and a small cache of the summit height per terrain.
 *
 * Shape of the field:
 *  - A prevailing direction from the seed that drifts slowly (a few minutes per swing), plus
 *    the direction slider.
 *  - Gusts from smooth noise in time. Each place sees them a few seconds earlier or later,
 *    from an offset that is periodic in the world tile, so gusts sweep across the island.
 *  - Strength rising with height above sea level: nearly calm at the shore, the reference
 *    speed at the summit rim, a little more above it for anything flying.
 *  - Every spatial term has the tile as its period, so the field is continuous across the
 *    wrap seam of the round planet.
 *
 * Horizontal only: y is always 0.
 */
import { localizedThermals, thermalClimb, worldSeed } from '../../../shared/params'
import { seaLevel } from '../seaLevel'
import type { Terrain } from '../Terrain'
import { addThermalWind, thermalColumns } from './thermals'
import { thermalLift, thermals, STORMINESS_REFERENCE, atmosphereValue, gustiness, storminess, windDirection, windSpeed } from './params'
import { roomSeconds } from '../../core/clock'

/** Everything the field depends on, as plain numbers. */
export interface WindFrame {
  seed: number
  /** Side of the wrapping tile in metres. */
  wrap: number
  /** Sea or lava level in metres. */
  sea: number
  /** Height of the summit rim in metres: where the reference speed is reached. */
  top: number
  storminess: number
  /** m/s at the summit at the reference storminess. */
  speed: number
  gustiness: number
  /** Degrees added to the prevailing direction. */
  direction: number
  atmosphere: number
}

export interface Vec3Like { x: number; y: number; z: number }

/** Share of the summit wind left at sea level. */
export const SEA_LEVEL_SHARE = 0.1
/** Above the rim the wind keeps growing up to this many times the summit value. */
export const ALTITUDE_CAP = 1.4
/** Exponent of the height profile: above 1 keeps the lower slopes and roads calm. */
export const HEIGHT_EXPONENT = 1.4
/** Wind speed, m/s, that counts as full strength for `windStrength01` (a strong gale). */
export const FULL_STRENGTH = 30

// ---------------------------------------------------------------------------------------
// Shared clock
// ---------------------------------------------------------------------------------------

/**
 * Seconds on the shared room clock. The room server's clock is wall time (Date.now on the
 * server), so wall time is already a close guess; the networking layer installs the synced
 * clock with `setWeatherClock(() => clock.now())`.
 */
let clock: () => number = roomSeconds

export function setWeatherClock(now: () => number): void {
  clock = now
}

export function weatherTime(): number {
  return clock()
}

// ---------------------------------------------------------------------------------------
// Noise
// ---------------------------------------------------------------------------------------

function hash(n: number, seed: number): number {
  // n can be about 2e9 (wall clock seconds): fold it into 32 bits before mixing.
  const lo = n - Math.floor(n / 4294967296) * 4294967296
  let h = Math.imul((lo >>> 0) ^ Math.imul(seed | 0, 0x27d4eb2d), 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295 * 2 - 1
}

/**
 * The last lattice cell each noise stream looked up. Callers in one frame (every vehicle,
 * every particle spawned) ask for nearly the same time, so the two hashes of a cell are
 * usually already here. Pure memo: the values are exactly what `hash` returns.
 */
interface Cell { i: number; seed: number; a: number; b: number }
const cell = (): Cell => ({ i: Number.NaN, seed: Number.NaN, a: 0, b: 0 })
const CELLS = { slow: cell(), mid: cell(), fast: cell(), drift: cell(), veer: cell() }

/** Smooth 1D value noise in [-1, 1], one lattice point per unit. `memo` is that stream's cell. */
function noise1(x: number, seed: number, memo?: Cell): number {
  const i = Math.floor(x)
  const f = x - i
  const u = f * f * (3 - 2 * f)
  if (!memo) { const a = hash(i, seed); return a + (hash(i + 1, seed) - a) * u }
  if (memo.i !== i || memo.seed !== seed) { memo.i = i; memo.seed = seed; memo.a = hash(i, seed); memo.b = hash(i + 1, seed) }
  return memo.a + (memo.b - memo.a) * u
}

/** The seed's own fixed angles (k = 1..5), hashed once per seed rather than on every call. */
const ANGLES = 6
let anglesSeed = Number.NaN
const angles = new Float64Array(ANGLES)
function seedAngle(seed: number, k: number): number {
  if (seed !== anglesSeed) {
    for (let j = 0; j < ANGLES; j++) angles[j] = (hash(j, seed) + 1) * Math.PI
    anglesSeed = seed
  }
  return angles[k]
}

const TAU = Math.PI * 2
const DEG_TO_RAD = Math.PI / 180
const INV_13 = 1 / 13
const INV_240 = 1 / 240
const INV_7 = 1 / 7

/**
 * Gust shape in [-1, 1] at time t: three octaves, slowest first. Periods of 13, 5 and 2
 * seconds give swells a player can feel and hear arrive and pass.
 */
function gustNoise(t: number, seed: number): number {
  return (noise1(t * INV_13, seed + 101, CELLS.slow) * 0.6 + noise1(t * 0.2, seed + 202, CELLS.mid) * 0.3 + noise1(t * 0.5, seed + 303, CELLS.fast) * 0.1) * 1.25
}

// ---------------------------------------------------------------------------------------
// The field
// ---------------------------------------------------------------------------------------

/** Effective mean summit speed for a frame, m/s. */
function meanSpeed(f: WindFrame): number {
  const air = Number.isFinite(f.atmosphere) ? Math.max(0, f.atmosphere) : 0
  if (!(air > 0) || !(f.speed > 0) || !Number.isFinite(f.speed) || !(f.storminess > 0) || !Number.isFinite(f.storminess)) return 0
  return f.speed * (f.storminess / STORMINESS_REFERENCE) * Math.min(1, air * 4)
}

/** Effective gustiness for a frame, 0..1+. */
function gustAmount(f: WindFrame): number {
  if (!(f.gustiness > 0) || !Number.isFinite(f.gustiness)) return 0
  const st = Number.isFinite(f.storminess) && f.storminess > 0 ? f.storminess : 0
  return f.gustiness * (0.6 + 0.8 * st)
}

/** Scaled height at which the wind stops growing: ALTITUDE_CAP times the summit value. */
const HEIGHT_LIMIT = ALTITUDE_CAP ** (1 / HEIGHT_EXPONENT)
const HEIGHT_MAX_SHARE = SEA_LEVEL_SHARE + (1 - SEA_LEVEL_SHARE) * ALTITUDE_CAP

/** Share of the summit wind at height y: SEA_LEVEL_SHARE at sea level, 1 at the rim. */
export function heightShare(f: WindFrame, y: number): number {
  const sea = Number.isFinite(f.sea) ? f.sea : 0
  if (!Number.isFinite(y) || y <= sea) return SEA_LEVEL_SHARE
  const top = Number.isFinite(f.top) ? f.top : sea + 20
  const span = Math.max(20, top - sea)
  const h = (y - sea) / span
  if (h >= HEIGHT_LIMIT) return HEIGHT_MAX_SHARE
  return SEA_LEVEL_SHARE + (1 - SEA_LEVEL_SHARE) * h ** HEIGHT_EXPONENT
}

/**
 * Seconds by which a place leads or lags the island's gusts, periodic in the tile so the
 * field is continuous across the seam. About plus or minus 8 s.
 */
function gustLag(f: WindFrame, x: number, z: number): number {
  if (!(f.wrap > 0) || !Number.isFinite(f.wrap) || !Number.isFinite(x) || !Number.isFinite(z)) return 0
  const invWrap = TAU / f.wrap
  const kx = x * invWrap
  const kz = z * invWrap
  return 4 * (Math.sin(kx + seedAngle(f.seed, 1)) + Math.sin(kz + seedAngle(f.seed, 2)))
}

/** Gust envelope in [0, 1] at a place and time: 0 a lull, 0.5 the mean, 1 the strongest gust. */
export function gustEnvelope(f: WindFrame, x: number, z: number, t: number): number {
  if (!Number.isFinite(t)) return 0.5
  return Math.min(1, Math.max(0, 0.5 + 0.5 * gustNoise(t - gustLag(f, x, z), f.seed)))
}

/** Prevailing direction in radians (0 blows toward +x) at time t. */
export function windHeading(f: WindFrame, t: number, gust = 0): number {
  const safeDir = Number.isFinite(f.direction) ? f.direction : 0
  const safeT = Number.isFinite(t) ? t : 0
  const safeGust = Number.isFinite(gust) ? gust : 0
  return seedAngle(f.seed, 3) + safeDir * DEG_TO_RAD
    + 0.9 * noise1(safeT * INV_240, f.seed + 404, CELLS.drift) + 0.25 * safeGust * noise1(safeT * INV_7, f.seed + 505, CELLS.veer)
}

/**
 * The heading's cosine and sine for the last (seed, direction, time, gust) asked for. The
 * heading is the same everywhere on the world, so one frame's callers share it.
 */
const heading = { seed: Number.NaN, direction: Number.NaN, t: Number.NaN, gust: Number.NaN, cos: 1, sin: 0 }

let lastWindWrap = NaN, lastWindInvWrap = 0

function windSpeedAt(f: WindFrame, x: number, y: number, z: number, t: number, mean: number, gust: number): number {
  if (f.seed !== anglesSeed) seedAngle(f.seed, 0)
  if (f.wrap !== lastWindWrap) { lastWindWrap = f.wrap; lastWindInvWrap = TAU / f.wrap }
  const kx = x * lastWindInvWrap
  const kz = z * lastWindInvWrap
  // Skip 2 sin() calls and 3 gust noise octaves when gustiness is 0 (gust multiplier is identically 1).
  let g = 1
  if (gust !== 0) {
    const lag = 4 * (Math.sin(kx + angles[1]) + Math.sin(kz + angles[2]))
    const n = gustNoise(t - lag, f.seed)
    // Skewed: gusts rise further above the mean than lulls fall below it, as real wind does.
    g = Math.max(0.15, 1 + gust * (n > 0 ? 1.3 * n : 0.7 * n))
  }
  // A gentle, tile-periodic pattern of sheltered and exposed ground.
  const patch = 1 + 0.15 * Math.sin(kx + angles[4]) * Math.sin(kz + angles[5])
  return mean * heightShare(f, y) * g * patch
}

/**
 * Wind velocity in m/s at a world position and shared time, written into `out`. Horizontal.
 */
export function windAt<T extends Vec3Like>(f: WindFrame, x: number, y: number, z: number, t: number, out: T): T {
  const mean = meanSpeed(f)
  out.y = 0
  if (
    !(mean > 0) || !(f.wrap > 0) || !Number.isFinite(f.wrap) ||
    !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(t)
  ) { out.x = 0; out.z = 0; return out }
  const gust = gustAmount(f)
  const speed = windSpeedAt(f, x, y, z, t, mean, gust)
  const dir = Number.isFinite(f.direction) ? f.direction : 0
  const m = heading
  if (m.t !== t || m.gust !== gust || m.seed !== f.seed || m.direction !== dir) {
    const a = windHeading(f, t, gust)
    m.seed = f.seed; m.direction = dir; m.t = t; m.gust = gust
    m.cos = Math.cos(a); m.sin = Math.sin(a)
  }
  out.x = m.cos * speed
  out.z = m.sin * speed
  return out
}

/** Wind speed at a place as 0..1 of a strong gale, for the score and other mixers. */
export function windStrength01(f: WindFrame, x: number, y: number, z: number, t: number): number {
  const mean = meanSpeed(f)
  if (
    !(mean > 0) || !(f.wrap > 0) || !Number.isFinite(f.wrap) ||
    !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(t)
  ) return 0
  return Math.min(1, windSpeedAt(f, x, y, z, t, mean, gustAmount(f)) * (1 / FULL_STRENGTH))
}

// ---------------------------------------------------------------------------------------
// Frame from the live world
// ---------------------------------------------------------------------------------------

const summitCache = new WeakMap<object, { version: number; seed: number; top: number }>()
const DEFAULT_TOP = 300

/** The rim height of a terrain's summit, cached per terrain generation. */
function summitTop(terrain: Partial<Terrain> | null | undefined): number {
  if (!terrain?.summit) return DEFAULT_TOP
  const version = (terrain as { version?: number }).version ?? 0
  const seed = worldSeed.value
  const hit = summitCache.get(terrain)
  if (hit && hit.version === version && hit.seed === seed) return hit.top
  const top = terrain.summit()?.rimHeight ?? DEFAULT_TOP
  if (hit) { hit.version = version; hit.seed = seed; hit.top = top }
  else summitCache.set(terrain, { version, seed, top })
  return top
}

/**
 * The frame for the current world, from shared sliders and the terrain. Pass `out` to reuse
 * one object per step.
 */
export function currentWindFrame(terrain?: Partial<Terrain> | null, out: WindFrame = {} as WindFrame): WindFrame {
  out.seed = worldSeed.value | 0
  out.wrap = terrain?.wrapSize ?? terrain?.size ?? 2000
  out.sea = seaLevel()
  out.top = summitTop(terrain)
  out.storminess = storminess.value
  out.speed = windSpeed.value
  out.gustiness = gustiness.value
  out.direction = windDirection.value
  out.atmosphere = atmosphereValue()
  return out
}

/** Parameter ids the wind reads, for other lanes (audio, score) that mirror it. */
export const WIND_PARAM_IDS = {
  storminess: storminess.def.id,
  speed: windSpeed.def.id,
  gustiness: gustiness.def.id,
  direction: windDirection.def.id,
  atmosphere: 'world.atmosphere',
} as const


// ---------------------------------------------------------------------------------------
// Drift for effects
// ---------------------------------------------------------------------------------------

let driftTerrain: Partial<Terrain> | null = null
const driftFrame = {} as WindFrame
let driftFrameAt = -Infinity

/** The terrain `windDrift` reads the summit height from. The WeatherSystem sets it. */
export function setWindTerrain(terrain: Partial<Terrain> | null): void {
  driftTerrain = terrain
  driftFrameAt = -Infinity
}

/**
 * Wind velocity in m/s at a world position now, for particles, smoke and plumes: add it to
 * their velocity (or a share of it) and they lean and travel downwind with the gusts players
 * feel. Horizontal; y is 0. Cheap enough for every live particle: the sliders are read at
 * most every 50 ms and the rest is a few sines and noise lookups.
 */
export function windDrift<T extends Vec3Like>(x: number, y: number, z: number, out: T): T {
  const t = weatherTime()
  if (Math.abs(t - driftFrameAt) > 0.05) { currentWindFrame(driftTerrain, driftFrame); driftFrameAt = t }
  return windAt(driftFrame, x, y, z, t, out)
}

// ---------------------------------------------------------------------------------------
// One room-wide wind, for things that need a single direction (sea waves)
// ---------------------------------------------------------------------------------------

const roomFrame = {} as WindFrame

export function addThermalWindAtListener(position: Vec3Like, out: Vec3Like): void {
  if (!localizedThermals.value || !driftTerrain || atmosphereValue() <= 0.05) return
  addThermalWind(thermalColumns(driftTerrain as Terrain, worldSeed.value), driftTerrain.wrapSize,
    position, thermalClimb.value * thermals.value * thermalLift.value * atmosphereValue() / 1.65, out)
}

/**
 * The room's prevailing wind heading in radians, 0 blowing toward +x and pi / 2 toward +z.
 * The seed's direction plus the direction slider, drifting slowly (about 50 degrees either
 * way over several minutes) and with no gusts in it, so it is the same everywhere on the
 * world and smooth in time. Deterministic from the seed, the sliders and the shared clock.
 */
export function prevailingWindHeading(t: number = weatherTime()): number {
  return windHeading(currentWindFrame(driftTerrain, roomFrame), t, 0)
}

/**
 * The room's stationary base wind heading in radians (seed angle plus direction slider, without
 * time drift), 0 blowing toward +x and pi / 2 toward +z. Used as a shear-free local basis for
 * fine chop and gust patches while `prevailingWindHeading` provides live smooth drift.
 */
export function prevailingWindBaseHeading(): number {
  const f = currentWindFrame(driftTerrain, roomFrame)
  return seedAngle(f.seed, 3) + (f.direction * Math.PI) / 180
}

/**
 * The room's mean wind strength, 0 calm to 1 a strong gale: the summit's mean wind over
 * FULL_STRENGTH, with no gusts and no height. 0 on an airless world or at storminess 0.
 */
export function prevailingWindStrength(): number {
  return Math.min(1, meanSpeed(currentWindFrame(driftTerrain, roomFrame)) / FULL_STRENGTH)
}

/**
 * Effective gustiness for the room's prevailing wind, 0 when airless or calm air (storminess 0
 * or windSpeed 0) and scaling with `weather.gustiness` and `weather.storminess` when wind blows.
 */
export function prevailingWindGustiness(): number {
  const f = currentWindFrame(driftTerrain, roomFrame)
  return meanSpeed(f) > 0 ? gustAmount(f) : 0
}
