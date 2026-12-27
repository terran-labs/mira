/**
 * Elevation zones for mountain worlds (#762): valley floor and old growth, montane forest, subalpine parkland,
 * bare rock and talus, permanent snow and glacial ice. One seeded description shared by the ground shader (zone
 * weights, snow and ice) and scenery placement (which band a tree stands in), so what grows and what lies on the
 * ground agree.
 *
 * Heights are shares of the world's summit height, so any world with high ground can use the same bands. Bands are
 * never horizontal lines: the effective elevation of a point is raised on shaded north faces and on exposed ground,
 * lowered in sheltered hollows, and broken by broad and mid-scale noise, so zone edges follow the terrain.
 *
 * Determinism: scenery placement (collision) reads ZONE_BANDS, fixed numbers, never live settings, so every client
 * places the same trees. The ground shader's part, with live client settings for the look only, is in
 * elevationZonesShader.ts, kept apart so the terrain worker that places trees never loads the shader library.
 */

import { type SliceStep, drain } from '../../core/sliced'

/** Band floors as shares of the summit height. */
export interface ZoneBands {
  /** Montane forest begins (below: valley floor and old growth). */
  montane: number
  /** Subalpine parkland begins: stands thin into clumps. */
  subalpine: number
  /** Tree limit: stunted krummholz only up to here, in shelter. */
  treeLimit: number
  /** Permanent snow on gentle ground begins. */
  snow: number
  /** The last krummholz clumps: sheltered mats just past the snow line, standing in its lowest patches. */
  krummholz: number
  /** Glacial ice in high bowls begins. */
  ice: number
}

/** The bands scenery uses. Fixed: tree placement is collision and must be the same on every client. */
export const ZONE_BANDS: Readonly<ZoneBands> = Object.freeze({ montane: 0.09, subalpine: 0.23, treeLimit: 0.37, snow: 0.42, krummholz: 0.45, ice: 0.6 })

/** How far a fully north-facing slope (in shade) lowers each band, as a share of the summit. */
export const ZONE_ASPECT = 0.09
/** How far full shelter (a hollow) lowers the tree bands and raises snow hold, as a share of the summit. */
export const ZONE_SHELTER = 0.05

/** Prevailing wind (world xz, toward which it blows): the same fixed wind the road weather uses. */
export const ZONE_WIND: readonly [number, number] = [-0.8, 0.6]

export type Zone = 'valley' | 'montane' | 'subalpine' | 'treeLimit' | 'rock' | 'snow'

/** What the ground at a point is like, for placement. All inputs are plain numbers. */
export interface ZonePoint {
  /** Effective elevation as a share of the summit, after aspect, shelter and noise. */
  elevation: number
  zone: Zone
  /** 0 at the bottom of its band, 1 at the top. */
  within: number
}

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

/**
 * Effective elevation for trees: north (shaded) faces and exposed ground read higher, hollows lower.
 * `north` is the slope normal's component toward north (-z), 0..1; `shelter` 0 exposed .. 1 hollow; `noise` -1..1.
 */
export function treeElevation(y: number, summit: number, north: number, shelter: number, noise: number): number {
  const s = Math.max(1, summit)
  return y / s + ZONE_ASPECT * Math.max(0, north) * 0.6 - ZONE_SHELTER * shelter + 0.035 * noise
}

/** The zone a tree at this effective elevation stands in (ZONE_BANDS). */
export function zoneOf(elevation: number, bands: Readonly<ZoneBands> = ZONE_BANDS): ZonePoint {
  const e = elevation
  const at = (lo: number, hi: number, zone: Zone): ZonePoint => ({ elevation: e, zone, within: Math.min(1, Math.max(0, (e - lo) / Math.max(1e-6, hi - lo))) })
  if (e < bands.montane) return at(0, bands.montane, 'valley')
  if (e < bands.subalpine) return at(bands.montane, bands.subalpine, 'montane')
  if (e < bands.treeLimit * 0.86) return at(bands.subalpine, bands.treeLimit * 0.86, 'subalpine')
  if (e < bands.treeLimit) return at(bands.treeLimit * 0.86, bands.treeLimit, 'treeLimit')
  if (e < bands.snow) return at(bands.treeLimit, bands.snow, 'rock')
  return at(bands.snow, 1.2, 'snow')
}

/**
 * Tree density multiplier by band: dense below, thinning upward. Near the limit shelter favours trees but exposed
 * ground keeps a floor, so the limit reads as scattered clumps rather than a handful of trees. Past the tree limit
 * sparse krummholz mats hold on in shelter, a few standing in the lowest snow, and nothing grows above
 * `bands.krummholz`.
 */
export function zoneTreeDensity(point: ZonePoint, shelter: number, bands: Readonly<ZoneBands> = ZONE_BANDS): number {
  switch (point.zone) {
    case 'valley': return 1
    case 'montane': return 1 - 0.35 * point.within
    case 'subalpine': return (0.62 - 0.32 * point.within) * (0.45 + 0.55 * smooth(0.1, 0.6, shelter))
    case 'treeLimit': return 0.45 * (1 - 0.6 * point.within) * (0.3 + 0.7 * smooth(0.12, 0.6, shelter))
    case 'rock': return 0.17 * (1 - 0.5 * point.within) * (0.2 + 0.8 * smooth(0.1, 0.55, shelter))
    case 'snow':
      if (point.elevation >= bands.krummholz) return 0
      return 0.16 * (1 - smooth(bands.snow, bands.krummholz, point.elevation)) * smooth(0.2, 0.6, shelter)
    default: return 0
  }
}


const TOPS = new WeakMap<object, number>()
/** The share of the land the reference height stands above: high, but past any single spike or sharpened wall. */
export const ZONE_TOP_PERCENTILE = 0.995
/**
 * The height zones are measured against: the high ground the terrain actually has, the 99.5th percentile of its
 * land heights (so one spike or a sharpened wall does not drag every band up), and at least its layout summit.
 * The Sierra layout's summit only scans its own basin (302 m on seeds 373048 and 1, where real peaks reach about
 * 630 m), so bands against it would sit far too low. Cached per height array.
 */
export function zoneTop(data: ZoneGround): number { return drain(zoneTopSteps(data)) }

type ZoneGround = { heights: ArrayLike<number> & object; layout: { summitHeight: number } }
/** Heights sorted in one piece. */
const SORT_PIECE = 32768
/** The same in pieces. */
export function* zoneTopSteps(data: ZoneGround): Generator<SliceStep, number> {
  let top = TOPS.get(data.heights)
  if (top === undefined) {
    const h = data.heights
    // Typed arrays' numeric sort, not a comparator on a boxed array: the same percentile,
    // several times faster on a 263k-sample world (#762 startup).
    let count = 0
    for (let i = 0; i < h.length; i++) if (h[i] > 0 && Number.isFinite(h[i])) count++
    const land = new Float64Array(count)
    for (let i = 0, k = 0; i < h.length; i++) if (h[i] > 0 && Number.isFinite(h[i])) land[k++] = h[i]
    const parts: Float64Array[] = []
    for (let from = 0; from < count; from += SORT_PIECE) {
      yield
      parts.push(land.subarray(from, from + SORT_PIECE).sort())
    }
    // Down from the highest, taking the higher of the parts' ends, to the height at that place in the whole order.
    let high = 0
    const ends = parts.map(p => p.length - 1)
    for (let above = count ? count - Math.min(count - 1, Math.floor(count * ZONE_TOP_PERCENTILE)) : 0; above > 0; above--) {
      let from = -1
      for (let p = 0; p < parts.length; p++) if (ends[p] >= 0 && (from < 0 || parts[p][ends[p]] > parts[from][ends[from]])) from = p
      high = parts[from][ends[from]--]
    }
    const summit = Number.isFinite(data.layout.summitHeight) ? data.layout.summitHeight : 0
    top = Math.max(summit, high)
    TOPS.set(data.heights, top)
  }
  return Math.max(20, top)
}
