/**
 * Where each column of the low deck starts and stops, how its noise is placed so the deck does
 * not read as a grid of tiles from orbit, and how much of the thin layers a place carries
 * (issue 438, stage 2).
 *
 * Stage 1 arranged the weather into systems but every cloud still sat on one flat base. Here a
 * column's base and top follow what the weather map says stands there: a moist sheet dips under
 * the usual base, fair-weather cumulus floats higher where the air is dry, and a tower punches
 * well over the rest and spreads a shelf at its top.
 *
 * These are the shader's formulas (cloudStrata.ts sampleDensityAtlas and shellLayer) as plain
 * functions: for tests, and so a number here and the picture cannot drift apart.
 *
 * Heights are shares of the stage 1 deck's thickness, measured from the stage 1 base: 0 is the
 * old base and 1 the old top. With every setting at 0 each function returns what stage 1 drew.
 */
import { KIND_TOP, MOIST_TOP } from './cloudLook'
import type { ColumnTable } from '../../world/weather/movingWeather'

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x))

/** How far under the usual base a moist sheet or windward ridge banner dips, at full spread (#438). */
export const BASE_DIP = 0.52
/** How far over the usual base dry fair-weather cumulus floats, at full spread (#438). */
export const BASE_LIFT = 0.44
/** How far windward orographic lift pulls a cloud base down toward mountain flanks, clamped inside BASE_DIP (#438). */
export const OROGRAPHIC_DIP = 0.32
/** How far over the stage 1 deck a tower's top reaches, at full spread (#438). */
export const TOWER_RISE = 0.95
/** Where a tower's shelf starts and how far it takes to spread, as stage 1 placed the anvil. */
export const SHELF_FROM = 0.6, SHELF_SPAN = 0.3

/** How much of a column is sheet, cumulus and tower, from the weather map's kind (0 sheet, 0.5 cumulus, 1 tower). They sum to 1. */
export function kindShares(kind: number, out: { sheet: number; cumulus: number; tower: number } = { sheet: 0, cumulus: 0, tower: 0 }): typeof out {
  const k2 = clamp01(kind) * 2
  out.sheet = 1 - clamp01(k2)
  out.tower = clamp01(k2 - 1)
  out.cumulus = 1 - out.sheet - out.tower
  return out
}

export interface ColumnSpan {
  /** The column's base. Negative under the stage 1 base. */
  base: number
  /** The column's top. Over 1 above the stage 1 deck. */
  top: number
  /** How far a tower's top was raised: its shelf rides up with it. */
  rise: number
}

/**
 * A column's base and top. `kind`, `moisture`, and optional `lift` are the weather map's G, B,
 * and A there, `spread` is post.cloudBaseSpread, `moistTop` what a moist column adds to its top
 * (MOIST_TOP times the weather map's share).
 */
export function columnSpan(kind: number, moisture: number, spread: number, moistTop = MOIST_TOP, out: ColumnSpan = { base: 0, top: 0, rise: 0 }, lift = 0): ColumnSpan {
  const k = clamp01(kind), m = clamp01(moisture), s = clamp01(spread), l = clamp01(lift)
  const k2 = k * 2
  const sheet = 1 - clamp01(k2), tower = clamp01(k2 - 1), cumulus = 1 - sheet - tower
  // Stage 1's top, unchanged (cloudLook.ts kindTop).
  const top0 = Math.min(1, KIND_TOP.sheet + (KIND_TOP.cumulus - KIND_TOP.sheet) * clamp01(k2) + tower * (KIND_TOP.tower - KIND_TOP.cumulus) + m * Math.max(0, moistTop))
  // The whole column moves: moist sheets and windward mountain banners dip lower; dry cumulus floats higher.
  const rawShift = s * (BASE_LIFT * cumulus * (1 - m) - BASE_DIP * sheet * (0.4 + 0.6 * m) - OROGRAPHIC_DIP * l * (0.35 + 0.65 * m))
  const shift = Math.max(-BASE_DIP * s, Math.min(BASE_LIFT * s, rawShift))
  out.rise = s * TOWER_RISE * tower
  // (+ 0: a product with a zero spread can be -0.)
  out.base = shift + 0
  out.top = top0 + shift + out.rise
  return out
}

/** The slab the march must cover to hold every column at this spread: [low, high] in the same units. */
export function deckSlab(spread: number): [number, number] {
  const s = clamp01(spread)
  return [-BASE_DIP * s + 0, 1 + TOWER_RISE * s]
}

/** Room left over the highest top and under the lowest base the weather map holds, for what lies between its cells. */
export const EXTREME_MARGIN = 0.03

/**
 * The slab this world's weather actually fills: the lowest base and highest top of any column
 * the weather map holds, never outside deckSlab's. A world with no towers has nothing over its
 * cumulus, and the march need not step through that air (issue 438, stage 3).
 *
 * `data` is the weather map's bytes (cover, kind, moisture, lift per cell). `usualKind` and
 * `weather` are the deck's: the kind it draws with the weather map's share at 0, and that share.
 * A column's top rises with its kind and its moisture, and its base is lowest at a cell's corner,
 * so the cells bound what the shader's bilinear read can give; the margin covers the rest.
 */
export function columnExtremes(data: ArrayLike<number>, spread: number, usualKind: number, weather: number, moistTop = MOIST_TOP * weather, out: [number, number] = [0, 1]): [number, number] {
  const slab = deckSlab(spread), w = clamp01(weather), span: ColumnSpan = { base: 0, top: 0, rise: 0 }
  let low = Infinity, high = -Infinity
  // Kind and moisture are bytes (65,536 pairs); track min and max lift per pair because base and
  // top are both monotonically non-increasing in lift, so extremes occur at maxLift / minLift.
  const seen = new Uint8Array(65536)
  const minLift = new Uint8Array(65536)
  const maxLift = new Uint8Array(65536)
  for (let i = 0; i + 3 < data.length; i += 4) {
    const key = (data[i + 1] << 8) | data[i + 2]
    const liftByte = data[i + 3] & 255
    if (!seen[key]) {
      seen[key] = 1
      minLift[key] = liftByte
      maxLift[key] = liftByte
    } else {
      if (liftByte < minLift[key]) minLift[key] = liftByte
      if (liftByte > maxLift[key]) maxLift[key] = liftByte
    }
  }
  for (let key = 0; key < 65536; key++) {
    if (!seen[key]) continue
    const k = usualKind + ((key >> 8) / 255 - usualKind) * w
    const m = (key & 255) / 255
    columnSpan(k, m, spread, moistTop, span, (maxLift[key] / 255) * w)
    if (span.base < low) low = span.base
    if (minLift[key] !== maxLift[key]) columnSpan(k, m, spread, moistTop, span, (minLift[key] / 255) * w)
    if (span.top > high) high = span.top
  }
  if (!(high > low)) { out[0] = slab[0]; out[1] = slab[1]; return out }
  out[0] = Math.max(slab[0], low - EXTREME_MARGIN) + 0
  out[1] = Math.min(slab[1], high + EXTREME_MARGIN)
  return out
}

/** While weather travels the slab grows in whole steps this large, in deck thicknesses, so it moves rarely and then holds. */
export const SLAB_STEP = 0.05

/**
 * Widen `slab` to hold every column of one layout of travelling weather, margin and all. It never narrows: where the
 * march starts and how long it is place every sample, so a slab that followed the weather would make the clouds crawl.
 * Start from [Infinity, -Infinity]. What is shown between two layouts stays inside the margin of the two.
 */
export function widenSlab(slab: [number, number], table: ColumnTable, spread: number, usualKind: number, weather: number, moistTop = MOIST_TOP * weather): [number, number] {
  const { least, most } = table, w = clamp01(weather), span: ColumnSpan = { base: 0, top: 0, rise: 0 }, widest = deckSlab(spread)
  let low = Infinity, high = -Infinity
  for (let key = 0; key < least.length; key++) {
    if (least[key] > most[key]) continue
    const k = usualKind + ((key >> 8) / 255 - usualKind) * w, m = (key & 255) / 255
    // Lift only ever lowers a column: its lowest base is at the most lift, its highest top at the least.
    columnSpan(k, m, spread, moistTop, span, (most[key] / 255) * w)
    if (span.base < low) low = span.base
    if (least[key] !== most[key]) columnSpan(k, m, spread, moistTop, span, (least[key] / 255) * w)
    if (span.top > high) high = span.top
  }
  if (!(high > low)) { slab[0] = Math.min(slab[0], widest[0]); slab[1] = Math.max(slab[1], widest[1]); return slab }
  slab[0] = Math.min(slab[0], Math.max(widest[0], Math.floor((low - EXTREME_MARGIN) / SLAB_STEP) * SLAB_STEP)) + 0
  slab[1] = Math.max(slab[1], Math.min(widest[1], Math.ceil((high + EXTREME_MARGIN) / SLAB_STEP) * SLAB_STEP))
  return slab
}

/** The most the grid of noise tiles is sheared by the warp: metres across per metre along. */
export const WARP_SHEAR = 0.28
/** The warp never moves a place by more than this many tiles. */
export const WARP_MOST = 0.35
/** How far the weather map's own pattern moves the noise, in tiles, at full breakup. */
export const WEATHER_WARP = 0.2
/** How far the wind carries the top of the stage 1 deck past its base, in tiles along x and z. */
export const WIND_LEAN = [0.09, 0.035] as const
/** How much flatter a sheet's noise is than a cumulus head's, and how much taller a tower's. */
export const SHEET_FLATTEN = 0.3, TOWER_STRETCH = 0.15

/**
 * The size of the slow warp, in tiles, for a world `tiles` noise tiles across. One wave spans
 * the world, so the warp wraps where the world does; its size is set so the grid's rows bend by
 * WARP_SHEAR at most whatever the number of tiles, and close cloud is not smeared.
 */
export function warpTiles(tiles: number, breakup: number): number {
  const t = Math.max(1, tiles)
  return clamp01(breakup) * Math.min(WARP_MOST, WARP_SHEAR * t / (2 * Math.PI))
}

/**
 * How far the noise is moved at a place, in tiles. `u`, `v` are the place as fractions of the
 * world, `kind` and `moisture` the weather map there, `height` the height over the column's base.
 */
export function noiseOffset(u: number, v: number, kind: number, moisture: number, height: number, tiles: number, breakup: number, out: [number, number] = [0, 0]): [number, number] {
  const b = clamp01(breakup), a = warpTiles(tiles, b), tau = Math.PI * 2
  out[0] = a * Math.sin(tau * v + 1.7) + b * ((clamp01(kind) - 0.5) * WEATHER_WARP + height * WIND_LEAN[0]) + 0
  out[1] = a * Math.sin(tau * u + 0.4) + b * ((clamp01(moisture) - 0.5) * WEATHER_WARP + height * WIND_LEAN[1]) + 0
  return out
}

/** How much the noise is scaled upward for a kind of cloud: over 1 flattens it (a sheet), under 1 draws it tall (a tower). */
export function noiseVertical(kind: number, breakup: number): number {
  const k2 = clamp01(kind) * 2
  return 1 + clamp01(breakup) * (SHEET_FLATTEN * (1 - clamp01(k2)) - TOWER_STRETCH * clamp01(k2 - 1))
}

/** How far upwind the mid layer looks for the ground or storm that lifts it, and the cirrus for its storm (near and far), as fractions of the world along x. */
export const MID_LEE = 0.04, CIRRUS_NEAR = 0.05, CIRRUS_FAR = 0.12
/** What a place with nothing upwind keeps of each thin layer, at full coupling. */
export const MID_FLOOR = 0.15, CIRRUS_FLOOR = 0.2

/** A storm's strength in a weather map sample: its cover, where it is a tower. */
export function stormAt(cover: number, kind: number): number {
  return clamp01(cover) * clamp01(clamp01(kind) * 2 - 1)
}

/**
 * The share of the mid layer a place carries. `lift`, `cover` and `kind` are the weather map
 * MID_LEE upwind: lens cloud stands in the lee of ground that lifts the air and on a storm's flank.
 */
export function midCoupling(lift: number, cover: number, kind: number, amount: number): number {
  const source = Math.max(clamp01(lift), stormAt(cover, kind))
  return 1 + clamp01(amount) * (clamp01(MID_FLOOR + 1.7 * source) - 1)
}

/**
 * The share of the cirrus a place carries, from the weather map CIRRUS_NEAR and CIRRUS_FAR
 * upwind: cirrus streams off a storm's top, and thinly off any moist cloud.
 */
export function cirrusCoupling(near: { cover: number; kind: number; moisture: number }, far: { cover: number; kind: number; moisture: number }, amount: number): number {
  const source = (w: { cover: number; kind: number; moisture: number }) => clamp01(w.cover) * Math.max(clamp01(clamp01(w.kind) * 2 - 1), 0.6 * clamp01(w.moisture))
  const outflow = Math.max(source(near), 0.8 * source(far))
  return 1 + clamp01(amount) * (clamp01(CIRRUS_FLOOR + 2.2 * outflow) - 1)
}
