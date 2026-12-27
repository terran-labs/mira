/**
 * Kinds of forest across Alpine (#1044): which wood belongs on which ground.
 *
 * One survey per world (`forestKindsOf`), then one pure function of a point (`forestKindAt`). The
 * survey reads real ground on a 16 m grid: height as a share of the high ground, broad slope, which
 * way it faces, whether it lies in a hollow or on a rib, how far and how high it is from the nearest
 * lake or stream, and two slow seeded drifts so two worlds differ. From it:
 *
 *   redwood       the wettest, most sheltered low ground. Only in groves, and the groves are chosen
 *                 by scoring real sites, one of them within a short drive of the arrival pad.
 *   aspen         sunny moist benches. Only in clones, each one tight patch, chosen the same way.
 *   pine          dry, sunny, south facing gentle ground: parkland, trees far apart.
 *   fir, hemlock  everything else below the limit, strongest on cool north faces.
 *
 * Bank trees and the treeline are decided at the tree itself by the forest pass (the lake's bank
 * cover and the elevation zones), as before.
 *
 * Placement is collision: integer hashes, heights, + - * / and Math.sqrt only, so every client
 * plants the same trees. No live settings, no Math.random, no Math.sin or Math.pow.
 */
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { shapedGround } from '../architecture/baseFootprint'
import { type SliceStep, drain } from '../../core/sliced'
import type { TerrainData } from './generate'
import { hash2, pperlin, smoothstep, subSeed } from './noise'
import { zoneTopSteps } from './elevationZones'
import { freshwaterLakesOf } from './forestLayout'
import { nearCavern } from './caves/cavernLayout'
import { distanceToPolylineCapped } from './raster'

export const FOREST_KIND = { open: 0, redwood: 1, firHemlock: 2, pine: 3, aspen: 4, bank: 5, treeline: 6 } as const
export type ForestKind = typeof FOREST_KIND[keyof typeof FOREST_KIND]
export const FOREST_KIND_NAMES = ['open', 'redwood', 'fir and hemlock', 'pine parkland', 'aspen', 'bank', 'treeline'] as const

/** Metres per survey cell. */
export const KIND_CELL = 16

// The redwood contract (DESIGN.md). Giants and old trees: unit tree 62 m tall, crown reaching at
// most 9.5 m, a foot 2.6 m in radius times girth (up to 1.15), the drawn flare 0.5 m past it. Planted scale
// 0.55 to 1.25. Young trees are their own species with a slim stem (1.05 m times girth), planted at
// 0.4 to 0.75 of the same unit height.
export const REDWOOD_CROWN_RADIUS = 9.5
/** Radius of a giant's foot at the soil at scale 1, with the widest girth and the drawn flare. */
export const REDWOOD_FLARE_RADIUS = 3.1
export const REDWOOD_SCALE_MIN = 0.55
export const REDWOOD_SCALE_MAX = 1.25
export const REDWOOD_YOUNG_CROWN_RADIUS = 6.5
/** Radius of a young redwood's foot at scale 1, with the widest girth. */
export const REDWOOD_YOUNG_FOOT_RADIUS = 1.3
export const REDWOOD_YOUNG_SCALE_MIN = 0.4
/**
 * A fallen redwood at scale 1 (redwoods/redwoodLog.ts): 16 m along its own X from the torn root
 * plate at -8 to the broken end at +8, its axis `axisY` above its origin. `radius` is the solid
 * trunk's, `rootRadius` the root plate's, a ball at `rootAt` along the axis. It beds `sink` into
 * the ground. One or two lie in each grove that has the shade for one (REDWOOD_LOG_SITE), carried in
 * the tree list as SPECIES.redwoodLog.
 */
export const REDWOOD_LOG = { half: 8, radius: 1.3, rootRadius: 2.3, rootAt: -7.4, axisY: 1.18, sink: 0.25, scaleMin: 0.85, scaleMax: 1.1 } as const
/**
 * Where a fallen log may lie. The first rule took the first clear place it tried, and on Alpine
 * 894493 that was the grove's fringe: meadow grass underfoot and a base ten metres off (frames of
 * the joined build, 24 December 2026). The Alpine lead ruled the same day: in full shade, "the place
 * in the grove with the most cover that is wide enough to take the log", never beside a pad, never
 * on a road, a base or a stream, and clear of a vehicle's way through the grove.
 *
 * `cover` is the least shade of standing redwoods (forest.ts, redwoodCover) the log's middle and both
 * its ends must have: 1 is the grove's interior. `tries` places are weighed in each grove and the
 * most covered clear one takes the log; a grove with no such place has none. `trunkGap` is the clear
 * ground kept between the log and any trunk's foot, metres, `padBerth` the metres kept from a pad's
 * middle, `baseBerth` the metres kept beyond a base's graded ground, and `apart` the least distance
 * between a grove's two logs, middle to middle.
 */
export const REDWOOD_LOG_SITE = { cover: 1, tries: 400, trunkGap: 3.5, padBerth: 70, baseBerth: 30, apart: 30 } as const
/**
 * The sixteen ways a log may lie: where its broken end points from its root, as (x, z). Heading k
 * is the drawn instance turned k times 22.5 degrees about the vertical, which carries its own +X
 * to (cos, -sin). Written out, so the planting uses no trigonometry.
 */
/**
 * The old stump at the heart of a ring of redwoods (redwoods/redwoodStump.ts), carried in the tree list
 * as SPECIES.redwoodStump at scale 1. Not a standing tree: it shades nothing. `seed` grows the one
 * stump drawn and sizes its collider (redwoodStumpSize); `most` is the widest any seed's stump
 * reaches with its root folds, for the bots' grid and the ferns, which do not grow the model.
 */
export const REDWOOD_STUMP = { seed: 29, most: 3, sink: 0.1 } as const

export const LOG_HEADINGS: readonly (readonly [number, number])[] = [
  [1, 0], [0.92388, -0.382683], [0.707107, -0.707107], [0.382683, -0.92388],
  [0, -1], [-0.382683, -0.92388], [-0.707107, -0.707107], [-0.92388, -0.382683],
  [-1, 0], [-0.92388, 0.382683], [-0.707107, 0.707107], [-0.382683, 0.92388],
  [0, 1], [0.382683, 0.92388], [0.707107, 0.707107], [0.92388, 0.382683],
]
/**
 * Which way a log planted at (x, z) lies, an index into LOG_HEADINGS: from its place alone, so the
 * planting, the collider, the bots' grid and the drawing agree without the tree list carrying a
 * turn. Logs are planted on whole metres, which every reader rounds back to exactly.
 */
export function logHeading(x: number, z: number, seed: number): number {
  return hash2(Math.round(x), Math.round(z), subSeed(seed, 1047)) & 15
}
export const REDWOOD_YOUNG_SCALE_MAX = 0.75
/** A grove is kept when this many giants and ring trees can really stand in it; a clone, this many stems. */
export const GROVE_LEAST_TREES = 14
/**
 * No aspen clone holds fewer stems than this: a handful of stems reads as stray saplings, not a
 * clone. A surveyed site that holds `CLONE_SITE_STEMS` counts towards the aspen the world has; the
 * sites that fall short of a clone give their stems to those that stay, which grow to take them.
 */
export const CLONE_LEAST_STEMS = 30
export const CLONE_SITE_STEMS = 14
/** The widest a clone grows, nominal metres, taking the stems of the sites that were dropped. */
export const CLONE_RADIUS_MOST = 72
export const GROVES_MOST = 3
/** The fullest site grows into a forest: this nominal radius, reaching about 170 m on ground that suits it. */
export const FOREST_RADIUS = 165
/** The pad's grove holds at least this many redwoods, young ones filling in where giants are few. */
export const PAD_GROVE_LEAST_TREES = 40
/** The least redwoods in the world's forest, where the ground has room for them. */
export const FOREST_LEAST_TREES = 110
/** An old stump at a ring's heart, and the clear ground between it and any trunk: a buggy passes. */
export const STUMP_RADIUS = 2.5
/** The most the fir and hemlock wood thickens, on a high north face. */
export const FIR_PULL_MOST = 1.5
export const STUMP_GAP = 4
/** Pines stand this many times the sum of their crown radii apart, in parks of 15 to 40. */
export const PINE_CROWN_RADIUS = 3.6
export const PINE_GAP = 1.3
export const PARK_LEAST_PINES = 15
export const PARK_MOST_PINES = 40
export const PARKS_MOST = 8
/**
 * A park of fewer pines than `PARK_SMALL_UNDER` is too few to read as parkland: the small parks of
 * a world are merged, the fullest of them growing to `PARK_MERGED_LEAST` or more with the pines of
 * the rest. Parks at or over `PARK_SMALL_UNDER` are left as surveyed.
 */
export const PARK_SMALL_UNDER = 25
export const PARK_MERGED_LEAST = 28
/** The widest a merged park grows, nominal metres. */
export const PARK_RADIUS_MOST = 120
/**
 * Fir and hemlock woods: this many in each world, gathered from the scattered copses, each planting
 * as much ground as the redwood forest. `FIR_WOOD_RADIUS` is the nominal radius that does so beside
 * a forest of `FOREST_LEAST_TREES` redwoods (3.7 ha by tools/forest-kinds-map.ts on Alpine 894493),
 * and `FIR_WOOD_STAND` the wood's density in its heart, as a copse's is in its own.
 */
export const FIR_WOODS = 2
export const FIR_WOOD_RADIUS = 135
export const FIR_WOOD_STAND = 0.7
/** Groves stand this far apart, centre to centre, so they are spread over the world. */
export const GROVE_SPREAD = 420
export const CLONES_MOST = 9
/** Clear ground between two redwood trunks at the soil: a vehicle drives between any pair. */
export const REDWOOD_TRUNK_GAP = 9
/** Nominal metres between giants (a jittered triangular lattice); young trees stand in knots between. */
export const REDWOOD_SPACING = 20
/** Nominal metres between the stems of an aspen clone. */
export const ASPEN_SPACING = 4.6
export const ASPEN_CROWN_RADIUS = 2.6

/** A pad's grove lies between these distances of the arrival pad: out of its clearing, a short drive away. */
const PAD_GROVE_NEAR = 95
const PAD_GROVE_FAR = 160

export interface KindPatch {
  x: number
  z: number
  /** Nominal radius in metres; the edge wanders with the ground and a ragged noise. */
  radius: number
  /** The site's surveyed score, 0..1. */
  score: number
  /** True for the grove chosen for the arrival pad. */
  pad?: boolean
  /** True where no site scored well and the best there was had to do. */
  forced?: boolean
  /** Trees the forest pass stood in it. */
  trees?: number
  /** The one grove grown into a forest. */
  forest?: boolean
  /** The radius the survey gave it, kept so a second forest pass on the same world starts from it. */
  radius0?: number
}

export interface ForestKinds {
  readonly size: number
  readonly n: number
  readonly top: number
  readonly seed: number
  /** Per survey cell, 0..1: how well the ground suits each kind. */
  readonly redwood: Float32Array
  readonly pine: Float32Array
  readonly aspen: Float32Array
  /** Per cell: wetness from the nearest lake or stream, and the low gentle gate redwoods need. */
  readonly wet: Float32Array
  readonly lowFlat: Float32Array
  /** Per cell, 0..1: gentle and smooth ground, without the crags a 4 m sample shows. */
  readonly even: Float32Array
  /** Per cell, 0.3..1.2: how the fir and hemlock wood thickens on north faces and higher ground. */
  readonly fir: Float32Array
  /** Per cell, 0..1: how well the ground about it, some 150 m across, would hold a fir wood. */
  readonly wood: Float32Array
  /** Every site surveyed for a grove, a clone and a pine park, best first (the pad's groves lead). */
  readonly prospects: { groves: KindPatch[]; clones: KindPatch[]; parks: KindPatch[] }
  /**
   * The groves and clones the world has: the prospects where trees can really stand, set by the
   * forest pass (forest.ts) once it has tried each against the ground and its clearances.
   */
  groves: KindPatch[]
  clones: KindPatch[]
  parks: KindPatch[]
  /** The fir and hemlock woods, chosen by the forest pass clear of the groves and parks that stood. */
  woods: KindPatch[]
  /**
   * How far the scattered copses are worn back at their thin edges to pay for the woods, as a stand
   * density: 0 wears nothing. Set by the forest pass so the wood plants the ground it did before.
   */
  firErode: number
  /** Old stumps at the hearts of the rings that stood, for the drawing. */
  stumps: { x: number; z: number; radius: number }[]
  /** What the forest pass found, for the map tool's report. */
  tally: { clonesAtEdge: number; aspenStems: number }
  /** Fallen logs laid in the groves, for the report. */
  logs?: number
}

export interface KindWeights {
  /** 0..1 inside a redwood grove, fading over its last 20 to 40 m. */
  redwood: number
  /** 0..1 inside an aspen clone. */
  aspen: number
  /** 0..1 inside a pine park. */
  pine: number
  /** 0.3..1.2: the fir and hemlock wood's own density here, thick on north faces and higher ground. */
  fir: number
  /** 0..1 inside a gathered fir and hemlock wood. */
  wood: number
}

export const newKindWeights = (): KindWeights => ({ redwood: 0, aspen: 0, pine: 0, fir: 1, wood: 0 })

/**
 * The fir and hemlock wood's density where the plain stand field gives `stand`: its scattered copses,
 * worn back at their thin edges by `erode`, or a gathered wood where one stands, whichever is the
 * thicker; and none of it where a grove, a clone or a park has the ground.
 */
export function firStand(stand: number, w: Readonly<KindWeights>, erode: number): number {
  const copse = (erode > 0 ? stand * smoothstep(erode, erode + 0.2, stand) : stand) * w.fir
  // A wood keeps its trees on a sunny face too: it is the one place the firs close ranks.
  const wood = FIR_WOOD_STAND * w.wood * (w.fir > 0.9 ? w.fir : 0.9)
  return (copse > wood ? copse : wood) * (1 - w.redwood) * (1 - w.aspen) * (1 - w.pine)
}

const clamp01 = (v: number) => v < 0 ? 0 : v > 1 ? 1 : v
const unit10 = (bits: number) => (bits & 1023) / 1023

const surveys = new WeakMap<object, ForestKinds>()

/** The world's survey, made once and kept with its height field. */
export function forestKindsOf(data: TerrainData): ForestKinds { return drain(forestKindsSteps(data)) }

/** The same in pieces. */
export function* forestKindsSteps(data: TerrainData): Generator<SliceStep, ForestKinds> {
  let kinds = surveys.get(data.heights)
  if (!kinds) { kinds = yield* surveyForestKinds(data); surveys.set(data.heights, kinds) }
  return kinds
}

function* surveyForestKinds(data: TerrainData): Generator<SliceStep, ForestKinds> {
  const size = data.size, half = size * 0.5
  const n = Math.max(8, Math.round(size / KIND_CELL)), g = size / n
  const res = data.resolution, period = res - 1, invCell = 1 / data.cell
  const heights = data.heights
  const seed = subSeed(data.seed, 1044)
  const top = yield* zoneTopSteps(data)
  const heightAt = (x: number, z: number): number => {
    let ix = Math.round((x + half) * invCell) % period; if (ix < 0) ix += period
    let iz = Math.round((z + half) * invCell) % period; if (iz < 0) iz += period
    return heights[iz * res + ix]
  }
  const cells = n * n
  const h = new Float32Array(cells)
  for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) h[iz * n + ix] = heightAt(-half + (ix + 0.5) * g, -half + (iz + 0.5) * g)

  // Water: every survey cell under a lake's surface, and every cell a stream runs through. A chamfer
  // sweep then gives each cell its distance to the nearest water and that water's height.
  const dist = new Float32Array(cells).fill(1e9)
  const level = new Float32Array(cells)
  const cellOf = (x: number, z: number): number => {
    let ix = Math.floor((wrapCoord(x, size) + half) / g) % n; if (ix < 0) ix += n
    let iz = Math.floor((wrapCoord(z, size) + half) / g) % n; if (iz < 0) iz += n
    return iz * n + ix
  }
  yield
  const smallTarns: { x: number; z: number; elevation: number; radius: number }[] = []
  for (const lake of freshwaterLakesOf(data)) {
    const span = Math.ceil(lake.radius / g) + 1
    const cx = Math.floor((lake.x + half) / g), cz = Math.floor((lake.z + half) / g)
    let marked = false
    for (let dz = -span; dz <= span; dz++) for (let dx = -span; dx <= span; dx++) {
      const x = -half + (cx + dx + 0.5) * g, z = -half + (cz + dz + 0.5) * g
      const ox = wrapDelta(lake.x, x, size), oz = wrapDelta(lake.z, z, size)
      if (ox * ox + oz * oz > lake.radius * lake.radius) continue
      const c = cellOf(x, z)
      if (h[c] < lake.elevation - 0.2) { dist[c] = 0; level[c] = lake.elevation; marked = true }
    }
    // Keep the shared dist[] grid identical for redwoods/pines/woods; track small tarns
    // separately so aspen clones still cluster around narrow alpine pools (#1324).
    if (!marked) smallTarns.push(lake)
  }
  for (const river of data.lava.rivers) {
    const pts = river.points
    for (let i = 0; i < pts.length; i++) {
      const c = cellOf(pts[i].x, pts[i].z)
      if (dist[c] > 0) { dist[c] = 0; level[c] = pts[i].y }
      // Fill between points more than a cell apart.
      if (i + 1 < pts.length) {
        const dx = wrapDelta(pts[i].x, pts[i + 1].x, size), dz = wrapDelta(pts[i].z, pts[i + 1].z, size)
        const steps = Math.ceil(Math.sqrt(dx * dx + dz * dz) / (g * 0.5))
        for (let k = 1; k < steps; k++) {
          const t = k / steps, m = cellOf(pts[i].x + dx * t, pts[i].z + dz * t)
          if (dist[m] > 0) { dist[m] = 0; level[m] = pts[i].y + (pts[i + 1].y - pts[i].y) * t }
        }
      }
    }
  }
  const diag = g * 1.4142135623730951
  const relax = (c: number, from: number, step: number) => {
    const d = dist[from] + step
    if (d < dist[c]) { dist[c] = d; level[c] = level[from] }
  }
  const wrapN = (i: number) => i < 0 ? i + n : i >= n ? i - n : i
  // Two rounds, so distances carry across the world's wrap.
  for (let round = 0; round < 2; round++) {
    yield
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      const c = iz * n + ix, up = wrapN(iz - 1) * n, l = wrapN(ix - 1), r = wrapN(ix + 1)
      relax(c, iz * n + l, g); relax(c, up + ix, g); relax(c, up + l, diag); relax(c, up + r, diag)
    }
    for (let iz = n - 1; iz >= 0; iz--) for (let ix = n - 1; ix >= 0; ix--) {
      const c = iz * n + ix, down = wrapN(iz + 1) * n, l = wrapN(ix - 1), r = wrapN(ix + 1)
      relax(c, iz * n + r, g); relax(c, down + ix, g); relax(c, down + l, diag); relax(c, down + r, diag)
    }
  }

  const redwood = new Float32Array(cells), pine = new Float32Array(cells), aspen = new Float32Array(cells)
  const wetOut = new Float32Array(cells), lowFlat = new Float32Array(cells)
  const even = new Float32Array(cells), fir = new Float32Array(cells), woodRaw = new Float32Array(cells)
  const at = (ix: number, iz: number) => h[wrapN(iz) * n + wrapN(ix)]
  const at2 = (ix: number, iz: number) => h[(((iz % n) + n) % n) * n + (((ix % n) + n) % n)]
  const driftPeriod = Math.max(2, Math.round(size / 420)), driftK = driftPeriod / size
  const patchPeriod = Math.max(4, Math.round(size / 150)), patchK = patchPeriod / size
  for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
    if (ix === 0 && iz % 8 === 0) yield
    const c = iz * n + ix, y = h[c]
    const x = -half + (ix + 0.5) * g, z = -half + (iz + 0.5) * g
    // Broad slope over 32 m, and the hollow or rib over a 48 m ring.
    const gx = (at(ix + 1, iz) - at(ix - 1, iz)) / (2 * g), gz = (at(ix, iz + 1) - at(ix, iz - 1)) / (2 * g)
    const slope = Math.sqrt(gx * gx + gz * gz), len = Math.sqrt(gx * gx + gz * gz + 1)
    // The normal is (-gx, 1, -gz) / len and north is -z: gz / len faces north, -gz / len south.
    const south = -gz / len
    const ring = (at2(ix + 3, iz) + at2(ix - 3, iz) + at2(ix, iz + 3) + at2(ix, iz - 3)
      + at2(ix + 2, iz + 2) + at2(ix - 2, iz + 2) + at2(ix + 2, iz - 2) + at2(ix - 2, iz - 2)) / 8
    const hollow = smoothstep(1.5, 14, ring - y), rib = smoothstep(1.5, 14, y - ring)
    // A valley floor: ground well below what stands 160 m away on every side.
    const far = (at2(ix + 10, iz) + at2(ix - 10, iz) + at2(ix, iz + 10) + at2(ix, iz - 10)
      + at2(ix + 7, iz + 7) + at2(ix - 7, iz + 7) + at2(ix + 7, iz - 7) + at2(ix - 7, iz - 7)) / 8
    const valley = smoothstep(6, 34, far - y)
    // Crags: how far the 4 m samples inside the cell stray from what the broad slope explains.
    let lo = Infinity, hi = -Infinity
    for (let oz = -6; oz <= 6; oz += 4) for (let ox = -6; ox <= 6; ox += 4) {
      const v = heightAt(x + ox, z + oz)
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
    const rough = smoothstep(1.2, 4.5, hi - lo - slope * 17)
    const e = y / top
    const rise = y - level[c]
    const wet = dist[c] > 1e8 ? 0 : (1 - smoothstep(30, 200, dist[c])) * (1 - smoothstep(6, 28, rise))
    const driftA = pperlin(x * driftK, z * driftK, seed + 11, driftPeriod, driftPeriod)
    const driftB = pperlin(x * driftK, z * driftK, seed + 23, driftPeriod, driftPeriod)
    const patch = pperlin(x * patchK, z * patchK, seed + 37, patchPeriod, patchPeriod)
    const low = 1 - smoothstep(0.11, 0.21, e)
    const gentle = 1 - smoothstep(0.12, 0.36, slope)
    const moist = Math.max(wet, 0.5 * hollow * gentle)
    const sunny = smoothstep(0.02, 0.15, south), shady = smoothstep(0.02, 0.15, -south)
    wetOut[c] = wet
    lowFlat[c] = low * gentle
    even[c] = (1 - smoothstep(0.08, 0.26, slope)) * (1 - rough)
    // Fir and hemlock are the cool wood: full on north faces and up the mountain, thin on low sunny
    // ground. Level ground keeps three fifths of its wood: the redwoods, parks and clones are new
    // planted ground, and the world's planted share may grow by a tenth and no more.
    const high = smoothstep(0.08, 0.2, e)
    fir[c] = Math.min(FIR_PULL_MOST, Math.max(0.35, 0.6 + 0.6 * shady + 0.3 * high - 0.4 * sunny * (1 - 0.6 * high)))
    // A fir wood wants room: dry ground a tree can stand on, under the heights where the wood thins
    // (the stand field's own 155 to 295 m), on the cool side of the hill.
    woodRaw[c] = dist[c] > 0 ? (1 - smoothstep(0.3, 0.6, slope)) * (1 - 0.7 * smoothstep(155, 295, y)) * fir[c] / FIR_PULL_MOST : 0
    redwood[c] = clamp01(low * gentle * Math.max(wet, 0.7 * valley, 0.45 * hollow) * (0.82 + 0.3 * driftA))
    // Pine wants it dry and bright: a south face, or a rib the wind keeps open.
    const dry = 1 - smoothstep(0.12, 0.5, moist)
    // The slow drift gathers it into broad parks, not a ribbon along every south facing foot slope.
    pine[c] = clamp01(dry * (1 - smoothstep(0.24, 0.5, slope)) * (1 - smoothstep(0.2, 0.3, e))
      * (0.5 + 0.5 * Math.max(sunny, 0.6 * rib) - 0.45 * shady) * (0.75 + 0.85 * driftB + 0.3 * patch))
    // Aspen clones belong around genuine water (lakeshores, tarns, riverbanks, streams),
    // never on dry hilltops or dry road ends (#1324). Keep clone centres on dry bank ground
    // (dist[c] > 0) at water-level elevation (not far below perched tarns or atop cliffs).
    let aspenDist = dist[c]
    let aspenRise = rise
    for (let ti = 0; ti < smallTarns.length; ti++) {
      const tarn = smallTarns[ti]
      const ox = wrapDelta(tarn.x, x, size), oz = wrapDelta(tarn.z, z, size)
      const d = Math.sqrt(ox * ox + oz * oz) - tarn.radius
      if (d <= 0) { aspenDist = 0; break }
      if (d < aspenDist) { aspenDist = d; aspenRise = y - tarn.elevation }
    }
    if (aspenDist > 0 && aspenDist < 1e8 && y > 0.5) {
      const nearWater = 1 - smoothstep(22, 92, aspenDist)
      const bankRise = smoothstep(-3, 0.5, aspenRise) * (1 - smoothstep(14, 28, aspenRise))
      aspen[c] = clamp01(nearWater * bankRise * (0.45 + 0.55 * even[c]) * (1 - smoothstep(0.24, 0.36, e))
        * (0.75 + 0.25 * sunny - 0.2 * shady) * (0.85 + 0.3 * patch))
    }
  }

  const kinds: ForestKinds = { size, n, top, seed, redwood, pine, aspen, wet: wetOut, lowFlat, even, fir, wood: boxMean(woodRaw, n, 4),
    prospects: { groves: [], clones: [], parks: [] }, groves: [], clones: [], parks: [], woods: [], firErode: 0, stumps: [], tally: { clonesAtEdge: 0, aspenStems: 0 } }
  yield* chooseSites(data, kinds)
  return kinds
}

/** The mean of a field over a (2r+1) square of cells, wrapping. */
function boxMean(field: Float32Array, n: number, r: number): Float32Array {
  const tmp = new Float32Array(n * n), out = new Float32Array(n * n), w = 2 * r + 1
  for (let iz = 0; iz < n; iz++) {
    let sum = 0
    for (let k = -r; k <= r; k++) sum += field[iz * n + ((k % n) + n) % n]
    for (let ix = 0; ix < n; ix++) {
      tmp[iz * n + ix] = sum / w
      sum += field[iz * n + (ix + r + 1) % n] - field[iz * n + ((ix - r) % n + n) % n]
    }
  }
  for (let ix = 0; ix < n; ix++) {
    let sum = 0
    for (let k = -r; k <= r; k++) sum += tmp[(((k % n) + n) % n) * n + ix]
    for (let iz = 0; iz < n; iz++) {
      out[iz * n + ix] = sum / w
      sum += tmp[((iz + r + 1) % n) * n + ix] - tmp[(((iz - r) % n + n) % n) * n + ix]
    }
  }
  return out
}

function* chooseSites(data: TerrainData, kinds: ForestKinds): Generator<SliceStep, void> {
  const { size, n, seed } = kinds
  const half = size * 0.5, g = size / n
  const cx = (i: number) => -half + ((i % n) + 0.5) * g
  const cz = (i: number) => -half + (Math.floor(i / n) + 0.5) * g
  const apart = (ax: number, az: number, bx: number, bz: number) => {
    const dx = wrapDelta(ax, bx, size), dz = wrapDelta(az, bz, size)
    return Math.sqrt(dx * dx + dz * dz)
  }
  // Ground a grove may not be centred on: pads, caves, bases, the monument.
  const keepOut: { x: number; z: number; r: number }[] = []
  for (const p of data.layout.spawns) keepOut.push({ x: p.x, z: p.z, r: PAD_GROVE_NEAR })
  for (const c of data.caves ?? []) keepOut.push({ x: c.x, z: c.z, r: c.clearRadius + 30 })
  for (const b of data.spaceBases ?? []) for (const d of shapedGround(b)) keepOut.push({ x: d.x, z: d.z, r: d.r + 40 })
  if (data.monument) keepOut.push({ x: data.monument.x, z: data.monument.z, r: data.monument.radius + 40 })
  // A cavern's pit is a sheltered hollow by every measure here, and nothing is planted over one.
  const blocked = (x: number, z: number) => keepOut.some(k => apart(x, z, k.x, k.z) < k.r) || nearCavern(data, x, z, 40)

  /** Greedy best sites of a smoothed field, each `gap` from those before it. Ties go to the lower cell. */
  const pick = function* (field: Float32Array, count: number, least: number, gap: number, taken: KindPatch[], weight?: (x: number, z: number) => number): Generator<SliceStep, { cell: number; score: number }[]> {
    const out: { cell: number; score: number }[] = []
    for (let k = 0; k < count; k++) {
      yield
      let best = -1, bestScore = 0
      for (let c = 0; c < field.length; c++) {
        let s = field[c]
        if (s <= bestScore) continue
        const x = cx(c), z = cz(c)
        if (weight) { s *= weight(x, z); if (s <= bestScore) continue }
        if (blocked(x, z)) continue
        if (taken.some(t => apart(x, z, t.x, t.z) < gap + t.radius)) continue
        if (out.some(o => apart(x, z, cx(o.cell), cz(o.cell)) < gap)) continue
        best = c; bestScore = s
      }
      if (best < 0 || (bestScore < least && k > 0)) break
      out.push({ cell: best, score: field[best] })
    }
    return out
  }

  // Prospects for redwood groves: up to three round the pad, then the best of the rest of the world.
  // The forest pass keeps those where trees can really stand.
  const grove = boxMean(kinds.redwood, n, 3)
  const pad = data.layout.spawns[0]
  const { groves, clones, parks } = kinds.prospects
  const groveRadius = (cell: number, score: number) => 66 + 58 * clamp01(score / 0.6) * (0.75 + 0.25 * unit10(hash2(cell, 3, seed)))
  if (pad) {
    for (const near of yield* pick(grove, 3, 0.05, 70, [], (x, z) => {
      const d = apart(x, z, pad.x, pad.z)
      return d < PAD_GROVE_NEAR || d > PAD_GROVE_FAR ? 0 : 1 - 0.25 * (d - PAD_GROVE_NEAR) / (PAD_GROVE_FAR - PAD_GROVE_NEAR)
    })) groves.push({ x: cx(near.cell), z: cz(near.cell), radius: groveRadius(near.cell, near.score), score: near.score, pad: true })
  }
  for (const s of yield* pick(grove, 6, 0.06, 230, groves)) {
    groves.push({ x: cx(s.cell), z: cz(s.cell), radius: groveRadius(s.cell, s.score), score: s.score })
  }
  // Prospects for pine parks: loose parks with clear grass between them.
  for (const s of yield* pick(boxMean(kinds.pine, n, 2), 14, 0.22, 150, groves)) {
    parks.push({ x: cx(s.cell), z: cz(s.cell), radius: 38 + 24 * unit10(hash2(s.cell, 7, seed)), score: s.score })
  }
  // Prospects for aspen clones: clustered on dry banks around water, clear of roads, road ends,
  // and ramp launch/landing corridors (#1324).
  const openRoadEnds: { x: number; z: number; dx: number; dz: number; ramp: boolean }[] = []
  for (const road of data.roads) {
    if (road.closed || road.points.length < 2) continue
    const first = road.points[0], next = road.points[1]
    const last = road.points[road.points.length - 1], prev = road.points[road.points.length - 2]
    const l0 = Math.sqrt(wrapDelta(next.x, first.x, size) ** 2 + wrapDelta(next.z, first.z, size) ** 2) || 1
    const l1 = Math.sqrt(wrapDelta(prev.x, last.x, size) ** 2 + wrapDelta(prev.z, last.z, size) ** 2) || 1
    const ramp = road.kind === 'ramp'
    openRoadEnds.push({ x: first.x, z: first.z, dx: wrapDelta(next.x, first.x, size) / l0, dz: wrapDelta(next.z, first.z, size) / l0, ramp })
    openRoadEnds.push({ x: last.x, z: last.z, dx: wrapDelta(prev.x, last.x, size) / l1, dz: wrapDelta(prev.z, last.z, size) / l1, ramp })
  }
  const archSites = data.architectures ?? []
  const cloneClear = (x: number, z: number): number => {
    let ix = Math.floor((wrapCoord(x, size) + half) / g) % n; if (ix < 0) ix += n
    let iz = Math.floor((wrapCoord(z, size) + half) / g) % n; if (iz < 0) iz += n
    // Keep the clone centre on genuinely dry riparian bank ground, never an underwater cell.
    if (kinds.aspen[iz * n + ix] <= 0.04) return 0
    for (let i = 0; i < data.roads.length; i++) {
      const road = data.roads[i]
      if (distanceToPolylineCapped(road.points, road.closed, x, z, 28) < 28) return 0
    }
    for (let i = 0; i < openRoadEnds.length; i++) {
      const e = openRoadEnds[i]
      const dx = wrapDelta(e.x, x, size), dz = wrapDelta(e.z, z, size)
      if (dx * dx + dz * dz < 55 * 55) return 0
      if (e.ramp) {
        const along = dx * e.dx + dz * e.dz, across = dx * e.dz - dz * e.dx
        if (along > -10 && along < 75 && Math.abs(across) < 36) return 0
      }
    }
    for (let i = 0; i < archSites.length; i++) {
      const a = archSites[i]
      const dx = wrapDelta(a.x, x, size), dz = wrapDelta(a.z, z, size)
      const r = a.radius + 45
      if (dx * dx + dz * dz < r * r) return 0
      const along = dx * a.dirX + dz * a.dirZ, across = dx * a.dirZ - dz * a.dirX
      if (along > -95 && along < 130 && Math.abs(across) < 34) return 0
    }
    return 1
  }
  const bench = boxMean(kinds.aspen, n, 1)
  for (const s of yield* pick(bench, 36, 0.04, 80, [...groves, ...parks], cloneClear)) {
    clones.push({ x: cx(s.cell), z: cz(s.cell), radius: 26 + 18 * unit10(hash2(s.cell, 5, seed)), score: s.score })
  }
  kinds.groves = groves.slice(); kinds.clones = clones.slice(); kinds.parks = parks.slice()
}

/** Bilinear sample of a survey field at a world point, wrapping. */
function sample(kinds: ForestKinds, field: Float32Array, x: number, z: number): number {
  const n = kinds.n, size = kinds.size, g = size / n
  const fx = (wrapCoord(x, size) + size * 0.5) / g - 0.5, fz = (wrapCoord(z, size) + size * 0.5) / g - 0.5
  const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz
  const x0 = ((ix % n) + n) % n, x1 = (x0 + 1) % n, z0 = ((iz % n) + n) % n, z1 = (z0 + 1) % n
  const a = field[z0 * n + x0], b = field[z0 * n + x1], c = field[z1 * n + x0], d = field[z1 * n + x1]
  return a + (b - a) * tx + (c + (d - c) * tx - a - (b - a) * tx) * tz
}

/**
 * How far inside a patch a point is, 0 outside to 1 in its heart. The edge is not a circle: it
 * reaches out along ground that suits the kind, pulls back off ground that does not, and wanders
 * with a ragged noise, and it fades over `fade` of the radius (20 to 40 m for a grove).
 */
function patchWeight(kinds: ForestKinds, patch: KindPatch, x: number, z: number, suit: number, ragged: number, reach: number, fade: number): number {
  const dx = wrapDelta(patch.x, x, kinds.size), dz = wrapDelta(patch.z, z, kinds.size)
  const d2 = dx * dx + dz * dz, far = patch.radius * (1 + reach + 0.3)
  if (d2 > far * far) return 0
  const m = 1 - Math.sqrt(d2) / patch.radius + reach * (suit - 0.4) + 0.22 * ragged
  return smoothstep(0, fade, m)
}

/** The weights of the kinds that take ground from the fir and hemlock wood at a point. */
export function forestKindWeights(kinds: ForestKinds, x: number, z: number, out: KindWeights): KindWeights {
  out.redwood = 0; out.aspen = 0
  const size = kinds.size
  const raggedPeriod = Math.max(8, Math.round(size / 55)), k = raggedPeriod / size
  let ragged = 2
  for (const grove of kinds.groves) {
    const dx = wrapDelta(grove.x, x, size), dz = wrapDelta(grove.z, z, size), far = grove.radius * 2.2
    if (dx * dx + dz * dz > far * far) continue
    if (ragged === 2) ragged = pperlin(x * k, z * k, kinds.seed + 41, raggedPeriod, raggedPeriod)
    // A grove holds to low gentle ground: it does not climb the valley's wall.
    // A forest is drawn more by its radius and less by the ground than a grove, so it stays one body.
    const w = patchWeight(kinds, grove, x, z, sample(kinds, kinds.redwood, x, z), ragged, grove.forest ? 0.45 : 0.9, grove.forest ? 0.22 : 0.32)
      * smoothstep(0.04, 0.22, sample(kinds, kinds.lowFlat, x, z))
    if (w > out.redwood) out.redwood = w
  }
  for (const clone of kinds.clones) {
    const dx = wrapDelta(clone.x, x, size), dz = wrapDelta(clone.z, z, size), far = clone.radius * 1.7
    if (dx * dx + dz * dz > far * far) continue
    if (ragged === 2) ragged = pperlin(x * k, z * k, kinds.seed + 41, raggedPeriod, raggedPeriod)
    // Clones hug water banks as they grow and never spill inland onto dry slopes (#1324).
    const suit = sample(kinds, kinds.aspen, x, z)
    const w = patchWeight(kinds, clone, x, z, suit, ragged, 0.5, 0.38) * smoothstep(0.01, 0.08, suit)
    if (w > out.aspen) out.aspen = w
  }
  let pine = 0
  for (const park of kinds.parks) {
    const dx = wrapDelta(park.x, x, size), dz = wrapDelta(park.z, z, size), far = park.radius * 1.9
    if (dx * dx + dz * dz > far * far) continue
    if (ragged === 2) ragged = pperlin(x * k, z * k, kinds.seed + 41, raggedPeriod, raggedPeriod)
    const w = patchWeight(kinds, park, x, z, sample(kinds, kinds.pine, x, z), ragged, 0.5, 0.4)
    if (w > pine) pine = w
  }
  out.pine = pine
  out.fir = sample(kinds, kinds.fir, x, z)
  let wood = 0
  for (const stand of kinds.woods) {
    const dx = wrapDelta(stand.x, x, size), dz = wrapDelta(stand.z, z, size), far = stand.radius * 1.8
    if (dx * dx + dz * dz > far * far) continue
    if (ragged === 2) ragged = pperlin(x * k, z * k, kinds.seed + 41, raggedPeriod, raggedPeriod)
    // One body, as the redwood forest is: drawn by its radius more than by the ground.
    const w = patchWeight(kinds, stand, x, z, Math.min(1, out.fir / 1.2), ragged, 0.45, 0.22)
    if (w > wood) wood = w
  }
  out.wood = wood
  return out
}

const scratch = newKindWeights()

/**
 * Which kind of forest belongs at a point, and how strongly (0..1). Across a boundary the strengths
 * cross over 20 to 40 m, and the forest pass plants single trees of one kind among the other by
 * rolling each tree against them, so no line is drawn. Bank and treeline are decided at the tree
 * (forest.ts) from the lake's bank cover and the elevation zones.
 */
export function forestKindAt(data: TerrainData, x: number, z: number): { kind: ForestKind; strength: number } {
  const w = forestKindWeights(forestKindsOf(data), x, z, scratch)
  if (w.redwood >= 0.5) return { kind: FOREST_KIND.redwood, strength: w.redwood }
  if (w.aspen >= 0.5) return { kind: FOREST_KIND.aspen, strength: w.aspen }
  const rest = (1 - w.redwood) * (1 - w.aspen)
  return w.pine >= 0.5 ? { kind: FOREST_KIND.pine, strength: w.pine * rest } : { kind: FOREST_KIND.firHemlock, strength: Math.min(1, w.fir) * (1 - w.pine) * rest }
}

// ---------------------------------------------------------------------------------------
// Where the trees of a grove and a clone stand
// ---------------------------------------------------------------------------------------

export interface PlannedTree { x: number; z: number; scale: number; /** A ring's trees share its index; -1 for a tree on its own. */ ring: number; /** A young redwood: its own species, a slim stem. */ young?: boolean }
export interface RedwoodRing { x: number; z: number; radius: number }

/** Unit directions as literals: a ring of four (with its quarter turn) and a ring of five. */
const D8 = 0.7071067811865476
const RING4 = [[[1, 0], [0, 1], [-1, 0], [0, -1]], [[D8, D8], [-D8, D8], [-D8, -D8], [D8, -D8]]] as const
const RING5 = [[1, 0], [0.30901699437494745, 0.9510565162951535], [-0.8090169943749475, 0.5877852522924731],
  [-0.8090169943749475, -0.5877852522924731], [0.30901699437494745, -0.9510565162951535]] as const

/**
 * Candidate redwoods for the world's groves. `giants`: rings first, then giants on a loose triangular
 * lattice about 20 m apart; about one heart cell in twenty five grows a ring of young trees round an old
 * stump instead. `young`: young trees in knots between the giants and out along the edge. `fill`:
 * more young trees for one grove that holds too few. The forest pass checks each against the
 * ground, its clearances and the trunk gap, in the order given.
 */
export function redwoodCandidates(kinds: ForestKinds, part: 'giants' | 'young' | 'fill', only?: KindPatch): { ringed: PlannedTree[]; singles: PlannedTree[]; rings: RedwoodRing[] } {
  const size = kinds.size, half = size * 0.5
  const seed = kinds.seed + 101
  const w = newKindWeights()
  const singles: PlannedTree[] = [], ringed: PlannedTree[] = [], rings: RedwoodRing[] = []
  const groves = only ? [only] : kinds.groves
  /** Walk a jittered triangular lattice of `spacing` over the cells a grove can reach. */
  const lattice = (spacing: number, jitter: number, salt: number, each: (x: number, z: number, weight: number, h: number, h2: number) => void) => {
    const cols = Math.max(2, Math.round(size / spacing)), dx = size / cols
    const rows = Math.max(2, 2 * Math.round(size / (spacing * 0.8660254037844386 * 2))), dz = size / rows
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
      const h = hash2(col, row, seed + salt)
      const x = -half + (col + (row & 1 ? 0.5 : 0) + 0.5 + jitter * (unit10(h) - 0.5)) * dx
      const z = -half + (row + 0.5 + jitter * 1.1 * (unit10(h >>> 10) - 0.5)) * dz
      let near = false
      for (const grove of groves) {
        const ox = wrapDelta(grove.x, x, size), oz = wrapDelta(grove.z, z, size), far = grove.radius * 2.2
        if (ox * ox + oz * oz < far * far) { near = true; break }
      }
      if (!near) continue
      const weight = forestKindWeights(kinds, x, z, w).redwood
      if (weight > 0) each(x, z, weight, h, hash2(col, row, seed + salt + 1))
    }
  }
  const youngScale = (h2: number) => REDWOOD_YOUNG_SCALE_MIN + (REDWOOD_YOUNG_SCALE_MAX - REDWOOD_YOUNG_SCALE_MIN) * unit10(h2 >>> 10)
  // Giants: loose enough that no row or column shows from above; the trunk gap is checked tree by tree.
  if (part === 'giants') lattice(REDWOOD_SPACING, 0.5, 0, (x, z, weight, h, h2) => {
    if (weight > 0.8 && (h2 & 0xff) < 10) {
      // A ring of young trees round an old stump: four 8 to 8.6 m out, or five 9.5 to 10 m out, so the
      // gap between any two of their slim feet still passes a vehicle, and a buggy passes the stump.
      const five = ((h2 >>> 8) & 3) === 0
      const radius = five ? 9.5 + 0.5 * unit10(h2 >>> 10) : 8 + 0.6 * unit10(h2 >>> 10)
      const dirs = five ? RING5 : RING4[(h2 >>> 20) & 1]
      const flip = (h2 >>> 21) & 1 ? -1 : 1
      for (let i = 0; i < dirs.length; i++) {
        const hs = hash2(i, h2 & 0xffff, seed + 2)
        ringed.push({ x: x + dirs[i][0] * radius, z: z + dirs[i][1] * radius * flip, scale: 0.5 + 0.22 * unit10(hs), ring: rings.length, young: true })
      }
      rings.push({ x, z, radius })
      return
    }
    // Giants hold the heart and thin toward the edge, with a few old monarchs among them.
    if (unit10(h >>> 20) >= 0.94 * smoothstep(0.25, 0.7, weight)) return
    const u = unit10(h2 >>> 10), heart = smoothstep(0.3, 0.9, weight)
    singles.push({ x, z, scale: Math.min(REDWOOD_SCALE_MAX, 0.62 + 0.2 * heart + 0.43 * u * u), ring: -1 })
  })
  // Young trees: a closer lattice, kept in knots, standing in the gaps the giants leave and carrying
  // the grove's edge out among the firs across its last 20 to 40 m.
  const knotPeriod = Math.max(8, Math.round(size / 34)), knotK = knotPeriod / size
  if (part === 'young') lattice(11, 0.8, 7, (x, z, weight, h, h2) => {
    const knot = smoothstep(-0.05, 0.3, pperlin(x * knotK, z * knotK, seed + 9, knotPeriod, knotPeriod))
    const edge = 1 - smoothstep(0.45, 0.95, weight)
    if (unit10(h >>> 20) >= smoothstep(0.02, 0.4, weight) * (0.05 + 0.7 * knot * knot + 0.28 * edge)) return
    singles.push({ x, z, scale: youngScale(h2), ring: -1, young: true })
  })
  // Fill: every cell of another lattice, heart first, for the pass to take as many as it needs.
  if (part === 'fill') {
    const filled: { tree: PlannedTree; weight: number; tie: number }[] = []
    lattice(12, 0.8, 13, (x, z, weight, h, h2) => { filled.push({ tree: { x, z, scale: youngScale(h2), ring: -1, young: true }, weight, tie: h }) })
    filled.sort((a, b) => b.weight - a.weight || a.tie - b.tie)
    for (const f of filled) singles.push(f.tree)
  }
  return { ringed, singles, rings }
}

/** A close jittered lattice inside each patch, in cell order whatever order the patches came in. */
function patchLattice(kinds: ForestKinds, patches: readonly KindPatch[], spacing: number, reach: number, seed: number,
  each: (x: number, z: number, patch: KindPatch, h: number, h2: number) => void): void {
  const size = kinds.size, half = size * 0.5
  const cols = Math.max(2, Math.round(size / spacing)), step = size / cols
  const cellsOf = new Map<number, KindPatch>()
  for (const patch of patches) {
    const span = Math.ceil(patch.radius * reach / step)
    const c0 = Math.floor((patch.x + half) / step), r0 = Math.floor((patch.z + half) / step)
    for (let dr = -span; dr <= span; dr++) for (let dc = -span; dc <= span; dc++) {
      const col = (((c0 + dc) % cols) + cols) % cols, row = (((r0 + dr) % cols) + cols) % cols
      if (!cellsOf.has(row * cols + col)) cellsOf.set(row * cols + col, patch)
    }
  }
  for (const key of [...cellsOf.keys()].sort((a, b) => a - b)) {
    const col = key % cols, row = (key - col) / cols
    const h = hash2(col, row, seed)
    each(-half + (col + 0.15 + 0.7 * unit10(h)) * step, -half + (row + 0.15 + 0.7 * unit10(h >>> 10)) * step, cellsOf.get(key)!, h, hash2(col, row, seed + 2))
  }
}

/** Candidate aspen stems: close, one age to a clone, smaller at its edge. */
export function aspenCandidates(kinds: ForestKinds): PlannedTree[] {
  const seed = kinds.seed + 131
  const w = newKindWeights()
  const out: PlannedTree[] = []
  patchLattice(kinds, kinds.clones, ASPEN_SPACING, 1.7, seed, (x, z, clone, h, h2) => {
    const weight = forestKindWeights(kinds, x, z, w).aspen
    if (unit10(h >>> 20) >= 0.86 * weight) return
    // A clone grown to take another's stems stays out from under the redwoods.
    if (w.redwood >= 0.5) return
    const age = unit10(hash2(Math.round(clone.x), Math.round(clone.z), seed + 1))
    out.push({ x, z, scale: (0.5 + 0.22 * age) * (0.82 + 0.18 * weight) + 0.08 * unit10(h2), ring: -1 })
  })
  return out
}

/**
 * Candidate pines for the parks, or for `only` some of them: the forest pass keeps those that stand
 * the pine gap apart. A place's candidate is the same whichever parks are asked for.
 */
export function pineCandidates(kinds: ForestKinds, only?: readonly KindPatch[]): PlannedTree[] {
  const seed = kinds.seed + 151
  const w = newKindWeights()
  const out: PlannedTree[] = []
  patchLattice(kinds, only ?? kinds.parks, 9, 1.9, seed, (x, z, _park, h, h2) => {
    const weight = forestKindWeights(kinds, x, z, w).pine
    if (unit10(h >>> 20) >= 0.9 * smoothstep(0.05, 0.5, weight)) return
    const u = unit10(h2)
    out.push({ x, z, scale: 0.85 + 0.65 * u * u, ring: -1 })
  })
  return out
}
