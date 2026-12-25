/**
 * Granite shelves (#820): ledges on the ordinary granite hillside that a player can drive up to,
 * park on and look out from. The owner, 23 December 2026: "I'd like to see more shelves in these
 * granite surfaces. Things you can drive up to and park on and admire the view."
 *
 * Nothing is stamped. A shelf forms where the top of a hard granite bed meets an ordinary flank:
 * the same banded hardness the geomorphology pass erodes (alpineGeo/geomorph.ts, `bandHeight` and
 * its strike warp), so benches sit on resistant beds the way they do on real exfoliating granite.
 * From that seed the shelf follows the hill's own contour, left and right, until the hill ends it:
 * a couloir or ridge nose turns the contour too sharply, a heroic face gets too steep, or the cut
 * into the hill gets too deep. Its length, line and end shapes are therefore the hill's.
 *
 * Every shelf is reached from below. From one end an approach traverse descends across the slope
 * at a fixed grade, steering by the local gradient, until it reaches ground a vehicle can already
 * drive to from an arrival pad (roads included). A shelf whose approach cannot get there is not
 * carved at all, so no ledge exists that a vehicle could be stranded on ("nothing but physics
 * moves a player", AGENTS.md).
 *
 * The carve is a bench cut into the hill with a steep inner wall; shallow dips in the floor are
 * filled level. It runs on a fresh world after the roads are laid and before lakes, caves and the
 * forest are planned, so nothing stands on the hillside yet; it never touches a road's surface or
 * a pad, and the outer edge is the hill's natural slope below.
 *
 * Deterministic across engines: arithmetic, square roots, floor; no trig, no Math.pow. Periodic on
 * the tile. No renderer imports.
 */
import { pperlin, subSeed } from '../noise'
import { GEOMORPH } from './geomorph'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../roadConstants'

/** One shelf: its level floor's centre, height and size, and the whole carved line (shelf and approach). */
export interface GraniteShelf {
  /** Centre of the level floor (world metres) and the floor's height. */
  x: number
  z: number
  y: number
  /** Length of the level floor along the contour and its width into the hill (m). */
  length: number
  width: number
  /** Width of the approach traverse (m); 0 for a goat ledge, which has none. */
  approachWidth: number
  /** The carved centreline from the far end of the shelf to the foot of the approach: x, z, floor, half width. */
  path: Float32Array
  /** Index in `path` where the level floor ends and the approach begins. */
  approachStart: number
}

/** Tuning, in one place so the lab can sweep it. Lengths in metres, grades as rise over run. */
export const SHELVES = {
  /** Candidate spacing for shelf seeds. */
  seedSpacing: 8,
  /** The ordinary hillside: gradients between these (about 18 to 43 degrees). Steeper is a heroic face. */
  minSlope: 0.32,
  maxSlope: 0.95,
  /** A shelf continues along the contour while the gradient stays between these. */
  traceMinSlope: 0.2,
  traceMaxSlope: 1.1,
  /** Phase within a granite bed (0 to 1 up the bed) that marks its hard top, and the band around it. */
  bedTop: 0.93,
  bedBand: 0.1,
  /** Height a shelf must stand above its surroundings to look out from. */
  minRise: 18,
  /** Level floor length range: shorter is rejected, longer is cut off. */
  minLength: 28,
  maxLength: 90,
  /** Floor width into the hill: varies with the massiveness of the rock. */
  minWidth: 14,
  maxWidth: 22,
  /**
   * Approach traverse: width and grade. On the 4 m heightfield a bench needs about three cells of
   * level ground across before a vehicle's wheels all sit on it: 14 m. The grade stays under the
   * Buggy's tested 14 degree climb (tests/vehicles2/buggy-shared-chassis-570).
   */
  approachWidth: 14,
  approachGrade: 0.16,
  /** Sharpest an approach turns per step: a 14 m bench needs gentler bends than a shelf's line. */
  approachTurnCos: 0.93,
  /** The Buggy's tested climb (tan 14 degrees): ground at or under it counts as drivable. */
  climb: 0.249,
  /** Deepest dip in a shelf floor that is filled level (m); the world is fresh, nothing stands there. */
  maxFill: 2.5,
  /** Longest approach before the shelf is given up as unreachable. */
  maxApproach: 800,
  /** Deepest the cut may bite into the hill at the inner edge. */
  maxCut: 24,
  /** Gradient of the cut wall behind the floor (about 58 degrees: a granite riser). */
  wall: 1.6,
  /**
   * The highest step a carve may leave against ground it did not touch, unless the hill already had
   * one as high there: the wall's own rise across one and a half 4 m cells. A carve that would leave
   * more is undone (a cut wall ending in mid air; review N1 on #820 found 38 m).
   */
  maxStep: 1.6 * 6,
  /**
   * How far (m, across) the cut wall may climb behind the floor's inner edge to meet the hill: the
   * run that lifts it maxCut. Runs of 30 and 45 m were tried on ten seeds: one more shelf in all,
   * walls up to twice as tall, and twice the pass time.
   */
  wallRun: 15,
  /**
   * How far the hill may stand above the wall's top where the trace checks it (m). At 0 the trace
   * ends where the wall would not meet the hill; the outline check after the carve holds the rest.
   */
  daylightSlack: 0,
  /** Trace step, and the sharpest turn per step before the hill is judged to end the shelf. */
  step: 2,
  maxTurnCos: 0.82,
  /**
   * 1: undo a carve whose floor band keeps any cell more than 0.5 m off its level, including cells the
   * carve had to leave (a road's envelope, another bench's floor). Goat ledges on steep rock need it;
   * shelves, on gentler ground, are held by their test.
   */
  fullFloor: 0,
  /**
   * The broken rock rim along a shelf's open edge (#820 round 6): ground just outside the floor on its
   * downhill side is raised up to this far above the floor (m), in runs with gaps, so the edge and the
   * drop beyond it read from the floor. 0 for none. Never on an approach, never inside the floor band.
   */
  rimHeight: 1.2,
  /** How far past the floor's edge the rim reaches (m), and the share of its length left open. */
  rimReach: 5,
  rimGap: 0.4,
  /** Spacing between shelves, centreline to centreline, and the most per tile. */
  spacing: 110,
  maxShelves: 36,
} as const

/**
 * Goat ledges (#820 prototype): the same carve on the steep rock above the shelves, where every shelf
 * seed fails (too steep for an Omega-width bench). A 12 to 14 m floor (round 4: wide enough for a
 * riser above, a tread and a lip below to read on the 4 m ground), a steeper cut wall so it meets rock
 * steeper than a shelf's, and shorter runs. No vehicle approach: on ten seeds every ledge's approach ended on rock too steep for a ramp a
 * vehicle climbs. Carved with `approach: false`; a vehicle that lands on one drives off its open outer
 * edge. They keep the other shelf rules: no new step above maxStep, no tree or rock on them.
 */
export const GOAT_LEDGES: Partial<Tuning> = {
  minSlope: 0.95,
  maxSlope: 1.8,
  traceMinSlope: 0.7,
  traceMaxSlope: 2,
  minLength: 20,
  maxLength: 60,
  minWidth: 12,
  maxWidth: 14,
  maxCut: 26,
  /** About 72 degrees: steeper than the rock it is cut into (at most 1.8 here). */
  wall: 3,
  wallRun: 12,
  fullFloor: 1,
  /** No rim: a vehicle that lands on a ledge leaves it over its open edge. */
  rimHeight: 0,
  spacing: 50,
}

type Tuning = { -readonly [K in keyof typeof SHELVES]: number }

export interface ShelfGrid {
  resolution: number
  cell: number
  size: number
  heights: Float32Array
}

export interface ShelfOptions {
  seed: number
  /**
   * Builds what the carve keeps clear of, called only once a site passes the slope and bed test:
   * `roadClear`, true distance to the nearest road centreline valid out to at least ROAD_ENVELOPE +
   * 15 m (data.roadDist reads a sentinel past 21.5 m); `protect`, 1 where no shelf may lie or cut;
   * `water`, 1 on open water, where no vehicle drives.
   */
  prepare?: () => { roadClear?: Float32Array; protect?: Uint8Array; water?: Uint8Array }
  /** Floors carved by an earlier run (NaN where none), shared so no later bench lowers or fills them. */
  claimed?: Float32Array
  /** Shelves an earlier run left joined to a pad: no bench of this run may cut the ground that joins them. */
  keepJoined?: readonly GraniteShelf[]
  /** Carve these, in order and unjudged, instead of searching for sites: a test of what follows the carve. */
  lines?: readonly GraniteShelf[]
  /** Timing and profiling key prefix. */
  label?: string
  /**
   * Carve a vehicle approach down to a pad's ground (default) or none: goat ledges on rock too steep
   * for any ramp a vehicle can climb. A vehicle never drives onto those; one that lands on one leaves
   * over its open outer edge (tests/vehicles2/granite-shelf-drive-820).
   */
  approach?: boolean
  /** Where vehicles start: the drivable ground joined to them is what an approach must reach. */
  pads?: readonly { x: number; z: number }[]
  /** Arrival pads and designed landforms left untouched, each with a radius. */
  keep: readonly { x: number; z: number; radius: number }[]
  timings?: Record<string, number>
}

export interface ShelfResult {
  shelves: GraniteShelf[]
  /** Per grid cell, 1 where a shelf floor or approach must stay clear of trees and rocks. */
  clear: Uint8Array
  /** Floors carved, by cell (NaN where none), for a later run's `claimed`. */
  claimed: Float32Array
}

const wrap = (d: number, size: number) => d - size * Math.round(d / size)

/** A road's flat strip, its graded shoulder and a margin: the carve never changes ground inside it. */
export const ROAD_ENVELOPE = ROAD_FLAT_HALF + ROAD_SHOULDER + 3

/**
 * The steepest rise per metre on the ground between a grid vertex and its neighbour (di, dj). Each cell is two
 * triangles split from (x + 1, z) to (x, z + 1), as HeightSampler and the collider have it, so a diagonal
 * step the other way crosses that split halfway: two low corners can hide a ridge a vehicle cannot climb.
 */
export function stepGrade(at: (i: number, j: number) => number, i: number, j: number, di: number, dj: number, cell: number): number {
  const y = at(i, j), to = at(i + di, j + dj)
  if (di * dj <= 0) return Math.abs(to - y) / (di && dj ? cell * Math.SQRT2 : cell)
  const split = (at(i + di, j) + at(i, j + dj)) / 2
  return Math.max(Math.abs(split - y), Math.abs(to - split)) / (cell * Math.SQRT1_2)
}

/** Carve granite shelves into `grid` in place. */
export function carveGraniteShelves(grid: ShelfGrid, options: ShelfOptions, tuning: Partial<Tuning> = {}): ShelfResult {
  const T: Tuning = { ...SHELVES, ...tuning }
  const { resolution: n, cell, size, heights } = grid
  const clear = new Uint8Array(n * n)
  const shelves: GraniteShelf[] = []
  const span = n - 1
  const label = options.label ?? 'graniteShelves'
  const withApproach = options.approach ?? true
  // Floors already carved, by cell (NaN where none). No later bench may lower or fill one.
  const claimed = options.claimed ?? new Float32Array(n * n).fill(NaN)
  if (!(span > 2) || !(cell > 0) || !(size > 0)) return { shelves, clear, claimed }
  const half = size / 2
  let mark = performance.now()
  const lap = (name: string) => {
    if (!options.timings) return
    const now = performance.now(); options.timings[`${label}.${name}`] = now - mark; mark = now
  }

  const at = (i: number, j: number) => heights[((j % span) + span) % span * n + ((i % span) + span) % span]
  const height = (x: number, z: number) => {
    const fx = (x + half) / cell, fz = (z + half) / cell
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j
    return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v
  }
  // Gradient over 6 m either way: smooth enough not to see the grid's facets.
  const grad = { x: 0, z: 0, s: 0 }
  const gradient = (x: number, z: number) => {
    const e = 6
    grad.x = (height(x + e, z) - height(x - e, z)) / (2 * e)
    grad.z = (height(x, z + e) - height(x, z - e)) / (2 * e)
    grad.s = Math.sqrt(grad.x * grad.x + grad.z * grad.z)
    return grad
  }

  // The geomorphology pass's granite beds: the same warp and band (geomorph.ts, its talus field).
  const bedSeed = subSeed(options.seed, 8071)
  const bedPhase = (x: number, z: number, y: number) => {
    const xn = (x + half) / size, zn = (z + half) / size
    const band = y / GEOMORPH.bandHeight + 0.9 * pperlin(xn * 6, zn * 6, bedSeed, 6, 6)
    return band - Math.floor(band)
  }
  const massive = (x: number, z: number) => 0.5 + 0.5 * pperlin((x + half) / size * 4, (z + half) / size * 4, bedSeed + 3, 4, 4)

  const kept = (x: number, z: number, margin: number) => {
    for (const k of options.keep) {
      const dx = wrap(x - k.x, size), dz = wrap(z - k.z, size)
      if (dx * dx + dz * dz < (k.radius + margin) * (k.radius + margin)) return true
    }
    return false
  }

  // The ground a vehicle can already reach: every cell joined to an arrival pad by steps between
  // neighbouring cells within the tested climb, over cells whose own slope (across 8 m) is within it
  // too, so the fill cannot zig-zag up a hillside a vehicle could not hold. An approach must end in it.
  const gentleCell = (i: number, j: number) => {
    const gx = (at(i + 1, j) - at(i - 1, j)) / (2 * cell), gz = (at(i, j + 1) - at(i, j - 1)) / (2 * cell)
    return gx * gx + gz * gz <= T.climb * T.climb
  }
  const flood = (): Uint8Array => {
    const out = new Uint8Array(n * n)
    const queue = new Int32Array(span * span)
    let head = 0, tail = 0
    for (const p of options.pads ?? []) {
      const i = ((Math.round((p.x + half) / cell) % span) + span) % span, j = ((Math.round((p.z + half) / cell) % span) + span) % span
      if (!out[j * n + i]) { out[j * n + i] = 1; queue[tail++] = j * span + i }
    }
    while (head < tail) {
      const k = queue[head++], i = k % span, j = (k - i) / span
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue
        const ii = (i + di + span) % span, jj = (j + dj + span) % span
        if (out[jj * n + ii] || water?.[jj * n + ii] || stepGrade(at, i, j, di, dj, cell) > T.climb || !gentleCell(ii, jj)) continue
        out[jj * n + ii] = 1; queue[tail++] = jj * span + ii
      }
    }
    return out
  }
  let roadClear: Float32Array | undefined, protectMask: Uint8Array | undefined, water: Uint8Array | undefined
  let reach: Uint8Array = new Uint8Array(0)
  const cellIndex = (x: number, z: number) => {
    const i = ((Math.round((x + half) / cell) % span) + span) % span, j = ((Math.round((z + half) / cell) % span) + span) % span
    return j * n + i
  }
  const reachable = (x: number, z: number) => reach[cellIndex(x, z)] === 1
  const roadAt = (x: number, z: number) => roadClear ? roadClear[cellIndex(x, z)] : Infinity

  const wallReach = T.wallRun
  /** Would a bench centred at (x, z), half width `halfW`, floor `floor`, change a claimed floor? */
  const clashes = (x: number, z: number, halfW: number, floor: number) => {
    const r = halfW + wallReach
    const i0 = Math.floor((x - r + half) / cell), i1 = Math.ceil((x + r + half) / cell)
    const j0 = Math.floor((z - r + half) / cell), j1 = Math.ceil((z + r + half) / cell)
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const c = claimed[(((j % span) + span) % span) * n + ((i % span) + span) % span]
      if (c !== c) continue
      const ex = i * cell - half - x, ez = j * cell - half - z, d = Math.sqrt(ex * ex + ez * ez)
      // An approach joins an earlier floor by descending onto it: above it by no more than a climbable
      // ramp over the distance (the carve never changes a claimed cell, so theirs stays as it is).
      // Below theirs, or above by more, is a clash, as is our cut wall dipping below their floor.
      if (d <= halfW + cell) { if (c - floor > 0.8 || floor - c > 0.8 + T.climb * d) return true; continue }
      if (floor + (d - halfW) * T.wall < c - 0.25) return true
    }
    return false
  }

  // 1. Seeds: on the ordinary flank, at the hard top of a bed, standing above their surroundings.
  type Seed = { x: number; z: number; score: number; order: number }
  const seeds: Seed[] = []
  const lattice = Math.max(1, Math.round(size / T.seedSpacing))
  const stepXZ = size / lattice
  for (let b = 0; b < lattice; b++) for (let a = 0; a < lattice; a++) {
    const x = -half + (a + 0.5) * stepXZ, z = -half + (b + 0.5) * stepXZ
    const y = height(x, z)
    const g = gradient(x, z)
    if (g.s < T.minSlope || g.s > T.maxSlope) continue
    const phase = bedPhase(x, z, y)
    const off = Math.abs(phase - T.bedTop)
    if (off > T.bedBand) continue
    if (kept(x, z, 40)) continue
    // Look out: the ground 80 m downhill must lie well below.
    const ux = g.x / g.s, uz = g.z / g.s
    const below = height(x - ux * 80, z - uz * 80)
    if (y - below < T.minRise) continue
    // Not in a couloir: the contour must not be concave (a gully) here.
    const tx = -uz, tz = ux
    const across = height(x + tx * 12, z + tz * 12) + height(x - tx * 12, z - tz * 12) - 2 * y
    if (across < -3) continue
    seeds.push({ x, z, score: off / T.bedBand - 0.004 * Math.min(120, y - below) - 0.3 * massive(x, z), order: seeds.length })
  }
  seeds.sort((p, q) => p.score - q.score || p.order - q.order)
  lap('seeds')
  // No site passes the slope and bed test: nothing to carve, and none of the setup below to pay for.
  if (options.lines) seeds.length = 0
  else if (!seeds.length) {
    if (options.timings) options.timings[`${label}.seeds`] = 0
    return { shelves, clear, claimed }
  }
  {
    const prepared = options.prepare?.() ?? {}
    roadClear = prepared.roadClear; protectMask = prepared.protect; water = prepared.water
    if (withApproach) reach = flood()
  }
  lap('prepare')

  // The ground and claims this run found, to carve again from if a bench has to go.
  const hill = { heights: heights.slice(), claimed: claimed.slice() }
  // Carved centrelines so far, for spacing: x, z, half width.
  const taken: number[] = []
  const nearTaken = (x: number, z: number, margin: number) => {
    for (let k = 0; k < taken.length; k += 3) {
      const dx = wrap(x - taken[k], size), dz = wrap(z - taken[k + 1], size), r = taken[k + 2] + margin
      if (dx * dx + dz * dz < r * r) return true
    }
    return false
  }
  /**
   * From a floor's inner edge at (x, z), does the cut wall (rising at T.wall from `floor`) end within
   * T.maxStep of the hill at the end of the carve's reach, uphill and 30 degrees to either side? Then
   * the carve's last cells meet the hill without a cliff against untouched ground.
   */
  const daylights = (x: number, z: number, ux: number, uz: number, floor: number) => {
    const ends = [wallReach, wallReach + cell]
    for (const [a, b] of [[1, 0], [0.866, 0.5], [0.866, -0.5]]) {
      const dx = ux * a - uz * b, dz = uz * a + ux * b
      for (const t of ends) if (height(x + dx * t, z + dz * t) > floor + T.wall * Math.min(t, wallReach + cell) + T.daylightSlack) return false
    }
    return true
  }
  /** Does a bench centred at (x, z) with half width `halfW` reach protected ground? */
  const protectedNear = (x: number, z: number, halfW: number) => {
    const mask = protectMask
    if (!mask) return false
    const r = halfW + 4
    const i0 = Math.floor((x - r + half) / cell), i1 = Math.ceil((x + r + half) / cell)
    const j0 = Math.floor((z - r + half) / cell), j1 = Math.ceil((z + r + half) / cell)
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const ex = i * cell - half - x, ez = j * cell - half - z
      if (ex * ex + ez * ez > r * r) continue
      if (mask[(((j % span) + span) % span) * n + ((i % span) + span) % span]) return true
    }
    return false
  }

  /**
   * Follow the hill from (x, z) along the contour (grade 0) or descending across it (grade > 0),
   * keeping the floor `floor` under the outer edge. `side` picks the direction along the contour.
   * Returns the outer-edge points (x, z, floor) until the hill ends it, and why it stopped.
   */
  type Trace = { pts: number[]; reached: boolean }
  // Why traces end and seeds are dropped, for tools/alpine-geomorph-lab.ts and tests (profiling only).
  const why: Record<string, number> = {}
  const tally = (key: string) => { why[key] = (why[key] ?? 0) + 1 }
  const stop = (grade: number, reason: string, pts: number[]): Trace => { tally(`${grade > 0 ? 'approach' : 'shelf'}.${reason}`); return { pts, reached: false } }
  const trace = (x0: number, z0: number, floor0: number, side: number, grade: number, maxLen: number, width: number): Trace => {
    const pts: number[] = []
    let x = x0, z = z0, floor = floor0, px = 0, pz = 0, first = true
    for (let travelled = 0; travelled <= maxLen; travelled += T.step) {
      // An approach has arrived where vehicles can already drive from a pad, roads included.
      if (grade > 0 && !first && reachable(x, z)) { pts.push(x, z, floor); return { pts, reached: true } }
      const g = gradient(x, z)
      // Gentle ground not joined to a pad (a plateau): a level shelf has run off the hill, an approach is lost.
      if (g.s < (grade > 0 ? grade * 1.15 : T.traceMinSlope)) return stop(grade, 'gentle', pts)
      if (g.s > T.traceMaxSlope) return stop(grade, 'steep', pts)
      const ux = g.x / g.s, uz = g.z / g.s
      // The bench's centre, half its width uphill of the outer edge.
      const cx = x + ux * width / 2, cz = z + uz * width / 2
      // Keep off roads, measured from the bench's centre with the true distance. A shelf's floor stays
      // outside the road's envelope; an approach may run up to it (the carve leaves the envelope as it
      // is) but fails if it reaches the road's surface without arriving.
      if (roadAt(cx, cz) < (grade > 0 ? ROAD_FLAT_HALF + 2 : ROAD_ENVELOPE + width / 2)) return stop(grade, 'road', pts)
      // Never through a floor already carved, nor so close that this cut lowers it.
      if (clashes(cx, cz, width / 2, floor)) return stop(grade, 'claimed', pts)
      // Clear of rivers, lakes, caves and structures, floor and the first of the cut wall.
      if (protectedNear(cx, cz, width / 2)) return stop(grade, 'protected', pts)
      // The cut must not bite too deep into the hill at the inner edge.
      if (height(x + ux * width, z + uz * width) - floor > T.maxCut) return stop(grade, 'deepCut', pts)
      // The cut wall rises from the floor's inner edge at T.wall and must meet the hill again before
      // the carve's reach ends; where the hill keeps rising faster, the wall would stop in mid air and
      // leave a cliff of a single cell. Checked uphill and to either side of it.
      if (!daylights(x + ux * width, z + uz * width, ux, uz, floor)) return stop(grade, 'noDaylight', pts)
      if (kept(x, z, width)) return stop(grade, 'kept', pts)
      pts.push(x, z, floor)
      // Along the contour, then turned downhill just enough to descend at `grade`.
      let tx = -uz * side, tz = ux * side
      if (!first && tx * px + tz * pz < 0) { tx = -tx; tz = -tz }
      const sin = grade / g.s, cos = Math.sqrt(Math.max(0, 1 - sin * sin))
      let dx = tx * cos - ux * sin, dz = tz * cos - uz * sin
      const dl = Math.sqrt(dx * dx + dz * dz) || 1
      dx /= dl; dz /= dl
      if (!first && dx * px + dz * pz < (grade > 0 ? T.approachTurnCos : T.maxTurnCos)) return stop(grade, 'turn', pts)
      px = dx; pz = dz; first = false
      x += dx * T.step; z += dz * T.step
      floor -= grade * T.step
      // Pull back onto the floor's contour (one Newton step, bounded).
      const g2 = gradient(x, z)
      if (g2.s > 0.05) {
        let pull = (height(x, z) - floor) / g2.s
        pull = pull > 1.5 ? 1.5 : pull < -1.5 ? -1.5 : pull
        x -= g2.x / g2.s * pull; z -= g2.z / g2.s * pull
      }
    }
    return stop(grade, 'length', pts)
  }

  // Carving. Each cell takes the bench of its nearest point on the whole carved line: the floor
  // height there, then the cut wall beyond the half width. Taking the lowest of every segment in
  // reach instead turned a smooth ramp into steps, since a cell sits within reach of several
  // segments whose floors differ along the grade.
  /** Carve one line; returns what it changed, to undo it if the shelf turns out unreachable. */
  const carvePath = (path: Float32Array, floorEnd = path.length / 4) => {
    const count = path.length / 4
    const newlyClear: number[] = []
    const best = new Map<number, { d: number; target: number; floorBand: boolean; floor: number; halfW: number; level: boolean; along: number }>()
    // Distance along the line at each point, for the rim's runs and gaps.
    const alongAt = new Float32Array(count)
    for (let p = 1; p < count; p++) alongAt[p] = alongAt[p - 1] + Math.hypot(path[4 * p] - path[4 * p - 4], path[4 * p + 1] - path[4 * p - 3])
    for (let p = 1; p < count; p++) {
      const ax = path[4 * p - 4], az = path[4 * p - 3], af = path[4 * p - 2], ah = path[4 * p - 1]
      const bx = path[4 * p], bz = path[4 * p + 1], bf = path[4 * p + 2], bh = path[4 * p + 3]
      const reach = Math.max(ah, bh) + wallReach + cell
      const minX = Math.min(ax, bx) - reach, maxX = Math.max(ax, bx) + reach
      const minZ = Math.min(az, bz) - reach, maxZ = Math.max(az, bz) + reach
      const ex = bx - ax, ez = bz - az, len2 = ex * ex + ez * ez
      for (let gj = Math.ceil((minZ + half) / cell); gj <= Math.floor((maxZ + half) / cell); gj++) {
        for (let gi = Math.ceil((minX + half) / cell); gi <= Math.floor((maxX + half) / cell); gi++) {
          const x = gi * cell - half, z = gj * cell - half
          const qx = x - ax, qz = z - az
          let t = len2 > 0 ? (qx * ex + qz * ez) / len2 : 0
          t = t < 0 ? 0 : t > 1 ? 1 : t
          const dx = qx - ex * t, dz = qz - ez * t
          const d = Math.sqrt(dx * dx + dz * dz)
          const k = (((gj % span) + span) % span) * n + ((gi % span) + span) % span
          const prev = best.get(k)
          if (prev && prev.d <= d) continue
          const halfW = ah + (bh - ah) * t, floor = af + (bf - af) * t
          best.set(k, { d, target: d <= halfW ? floor : floor + (d - halfW) * T.wall, floorBand: d <= halfW, floor, halfW,
            level: p < floorEnd, along: alongAt[p - 1] + (alongAt[p] - alongAt[p - 1]) * t })
          if (d <= halfW + 3 && !clear[k]) { clear[k] = 1; newlyClear.push(k) }
        }
      }
    }
    const cells: number[] = [], before: number[] = [], floorCells: number[] = [], claimedNow: number[] = []
    // Every cell of the floor band and its level, skipped or not, so fullFloor can hold all of it.
    const band: number[] = [], bandLevel: number[] = []
    for (const [k, b] of best) {
      if (b.floorBand) { band.push(k); bandLevel.push(b.target) }
      // Never change ground inside a road's envelope, nor a floor another shelf carved.
      if (roadClear && roadClear[k] < ROAD_ENVELOPE) continue
      if (claimed[k] === claimed[k]) continue
      if (protectMask?.[k]) continue
      // Cut down to the bench, and fill shallow dips in its floor level.
      if (b.target < heights[k] || (b.floorBand && b.target - heights[k] <= T.maxFill)) {
        cells.push(k); before.push(heights[k])
        heights[k] = Math.fround(b.target)
      } else if (T.rimHeight > 0 && b.level && !b.floorBand && b.d <= b.halfW + T.rimReach && heights[k] < b.floor - 0.3) {
        // The broken rim: on the open (downhill) side of a level floor, a lip of rock up to rimHeight
        // above the floor, in runs of 6 to 12 m with gaps between, so the edge and its drop read.
        const run = Math.floor(b.along / 9 + 0.5 * Math.sin(b.along * 0.37 + options.seed))
        const open = ((Math.imul(run ^ (options.seed | 0), 0x27d4eb2d) >>> 0) % 1000) / 1000 < T.rimGap
        // It starts 1.7 m past the edge: a cell nearer would tilt the floor's own outer metres through
        // the ground's bilinear filtering (the floor is held level to 2 m inside its edge).
        const across = (b.d - b.halfW - 1.7) / T.rimReach
        if (!open && across >= 0) {
          const lip = b.floor + T.rimHeight * Math.min(1, 0.4 + across * 3) * (1 - across * across * 0.6)
          if (lip > heights[k]) {
            cells.push(k); before.push(heights[k])
            heights[k] = Math.fround(lip)
          }
        }
      }
      if (b.floorBand) {
        claimed[k] = b.target; claimedNow.push(k)
        // Floor a vehicle stands on (not a dip deeper than the fill, left below it).
        if (Math.abs(heights[k] - b.target) < 0.5) floorCells.push(k)
      }
    }
    return { cells: Int32Array.from(cells), before: Float32Array.from(before), cleared: Int32Array.from(newlyClear), floor: Int32Array.from(floorCells), claimedNow: Int32Array.from(claimedNow), band: Int32Array.from(band), bandLevel: Float32Array.from(bandLevel) }
  }

  // Cells any kept carve changed, so a later carve's outline is judged against untouched ground only.
  const touched = new Uint8Array(n * n)
  const leavesCliff = (c: { cells: Int32Array; before: Float32Array }) => {
    const mine = new Map<number, number>()
    for (let q = 0; q < c.cells.length; q++) mine.set(c.cells[q], c.before[q])
    for (let q = 0; q < c.cells.length; q++) {
      const k = c.cells[q], i = k % n, j = (k - i) / n
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = (((i + di) % span) + span) % span, jj = (((j + dj) % span) + span) % span, kk = jj * n + ii
        if (mine.has(kk) || touched[kk]) continue
        const now = Math.abs(heights[k] - heights[kk]), was = Math.abs(c.before[q] - heights[kk])
        if (now > was + 0.01 && now > T.maxStep) return true
      }
    }
    return false
  }
  const selfClash = (path: Float32Array) => {
    const count = path.length / 4
    for (let a = 0; a < count; a++) {
      const ax = path[4 * a], az = path[4 * a + 1], af = path[4 * a + 2], ah = path[4 * a + 3]
      for (let b = a + 1; b < count; b++) {
        const bh = path[4 * b + 3]
        // Neighbours along the line share floor by design.
        if ((b - a) * T.step <= ah + bh + 2 * cell) continue
        const ex = wrap(path[4 * b] - ax, size), ez = wrap(path[4 * b + 1] - az, size), d = Math.sqrt(ex * ex + ez * ez)
        if (d > ah + bh + wallReach) continue
        const bf = path[4 * b + 2]
        // Overlapping floors at one level (a curving shelf) are one floor; at different levels the
        // lower would cut the higher.
        if (Math.abs(af - bf) <= 0.25) continue
        if (d < ah + bh + cell) return true
        // The nearest floor cell of one, seen from the other's centre, under the other's cut wall.
        const gap = d - ah - bh
        if (bf + gap * T.wall < af - 0.25 || af + gap * T.wall < bf - 0.25) return true
      }
    }
    return false
  }

  type Carve = ReturnType<typeof carvePath>
  /** Undo the carve just made: nothing may have been carved since. */
  const takeBack = (done: Carve) => {
    for (let q = done.cells.length - 1; q >= 0; q--) heights[done.cells[q]] = done.before[q]
    for (const k of done.claimedNow) claimed[k] = NaN
    for (const k of done.cleared) clear[k] = 0
  }
  /** What is wrong with the carve just made, if anything. */
  const faultOf = (done: Carve, path: Float32Array, approachStart: number): 'cliff' | 'holed' | null => {
    // Where the carve meets ground no shelf has touched, it may not leave a step above T.maxStep that
    // is higher than the hill already had there (review N1: a cut wall ending in mid air). The
    // trace checks uphill as it goes; this holds the whole outline, ends and bends included.
    if (leavesCliff(done)) return 'cliff'
    if (!T.fullFloor) return null
    // The whole floor band within half a metre of its level, including cells the carve had to leave
    // (a road's envelope, another bench's floor): a wide goat ledge would otherwise keep a step in it.
    for (let q = 0; q < done.band.length; q++) if (Math.abs(heights[done.band[q]] - done.bandLevel[q]) > 0.5) return 'holed'
    // And level as a wheel meets it: the ground between cells blends in the rock beyond a wide ledge's
    // edge, metres lower on steep rock. Inside the floor (2 m in from its edges and ends), no step of
    // one cell may rise more than half the tested climb.
    const margin = Math.ceil(path[3] / 2) + 1
    for (let k = margin; k < approachStart - margin; k++) {
      const x = path[4 * k], z = path[4 * k + 1], r = path[4 * k + 3] - 2
      for (let ox = -r; ox <= r; ox += cell) for (let oz = -r; oz <= r; oz += cell) {
        if (Math.hypot(ox, oz) > r) continue
        const y = height(x + ox, z + oz)
        if ((Math.hypot(ox + cell, oz) <= r && Math.abs(height(x + ox + cell, z + oz) - y) > T.climb * 0.5 * cell)
          || (Math.hypot(ox, oz + cell) <= r && Math.abs(height(x + ox, z + oz + cell) - y) > T.climb * 0.5 * cell)) return 'holed'
      }
    }
    return null
  }

  // 2. Trace and carve each seed in turn, best first, on the ground the earlier ones left.
  // Two rounds: a seed whose approach found no reachable ground may reach a shelf carved after it.
  const tried = new Uint8Array(seeds.length)
  for (let round = 0; round < 2; round++) for (let si = 0; si < seeds.length; si++) {
    if (tried[si] === 2) continue
    const s = seeds[si]
    tried[si] = 1
    if (shelves.length >= T.maxShelves) break
    if (nearTaken(s.x, s.z, T.spacing)) continue
    const floor = height(s.x, s.z)
    // Massive rock carries a wider shelf; on steep ground it narrows so the cut stays within reach.
    const slope = gradient(s.x, s.z).s
    const width = Math.max(T.minWidth, Math.min(T.minWidth + (T.maxWidth - T.minWidth) * massive(s.x, s.z), 0.85 * T.maxCut / slope))
    const halfLen = T.maxLength / 2
    const left = trace(s.x, s.z, floor, -1, 0, halfLen, width)
    const right = trace(s.x, s.z, floor, 1, 0, halfLen, width)
    // The level floor's outer edge, end to end (left reversed, then right without its first point).
    const edge: number[] = []
    for (let k = left.pts.length - 3; k >= 0; k -= 3) edge.push(left.pts[k], left.pts[k + 1], left.pts[k + 2])
    for (let k = 3; k < right.pts.length; k += 3) edge.push(right.pts[k], right.pts[k + 1], right.pts[k + 2])
    const length = (edge.length / 3 - 1) * T.step
    if (length < T.minLength) { tally('drop.short'); continue }
    // An approach from either end, descending away from the shelf.
    let approach: Trace | null = null, fromRight = true
    if (withApproach) for (const [end, tail, sign] of [[edge.length - 3, edge.length - 6, 1], [0, 3, -1]] as const) {
      const ex = edge[end], ez = edge[end + 1]
      // Keep heading the way the shelf ran.
      const g = gradient(ex, ez)
      const ux = g.x / (g.s || 1), uz = g.z / (g.s || 1)
      const runX = ex - edge[tail], runZ = ez - edge[tail + 1]
      const side = (-uz * runX + ux * runZ) >= 0 ? 1 : -1
      const t = trace(ex, ez, floor, side, T.approachGrade, T.maxApproach, T.approachWidth)
      if (t.reached && t.pts.length >= 6) { approach = t; fromRight = sign > 0; break }
    }
    if (!approach && withApproach) { tally(round ? 'drop.unreached' : 'retry.unreached'); continue }
    // Inward normals and the carved centreline: shelf from its far end, then the approach.
    const outer: number[] = []
    const widths: number[] = []
    const ordered = fromRight ? edge : reverseTriples(edge)
    for (let k = 0; k < ordered.length; k += 3) { outer.push(ordered[k], ordered[k + 1], ordered[k + 2]); widths.push(width) }
    const approachStart = outer.length / 3
    if (approach) for (let k = 3; k < approach.pts.length; k += 3) { outer.push(approach.pts[k], approach.pts[k + 1], approach.pts[k + 2]); widths.push(T.approachWidth) }
    const count = outer.length / 3
    const path = new Float32Array(count * 4)
    let cx = 0, cz = 0
    for (let k = 0; k < count; k++) {
      const x = outer[3 * k], z = outer[3 * k + 1]
      // Uphill normal averaged over neighbours, so the bench does not wobble with the grid.
      let nx = 0, nz = 0
      for (let m = Math.max(0, k - 2); m <= Math.min(count - 1, k + 2); m++) {
        const g = gradient(outer[3 * m], outer[3 * m + 1])
        if (g.s > 0) { nx += g.x / g.s; nz += g.z / g.s }
      }
      const nl = Math.sqrt(nx * nx + nz * nz) || 1
      const w = widths[k]
      path[4 * k] = x + nx / nl * w / 2
      path[4 * k + 1] = z + nz / nl * w / 2
      path[4 * k + 2] = outer[3 * k + 2]
      path[4 * k + 3] = w / 2
      if (k < approachStart) { cx += path[4 * k]; cz += path[4 * k + 1] }
    }
    // The line must not cut itself: an approach can swing back below its own shelf, or a long one
    // below its own earlier stretch. Points far apart along the line at different levels must not
    // share floor, nor may either's cut wall dip below the other's floor.
    if (selfClash(path)) { tally('drop.selfClash'); continue }
    // The finished line against floors already carved: the trace checked from its outer edge, the
    // carve follows this smoothed centreline, and a claimed cell inside it would be left as a hole.
    let clash = false
    for (let k = 0; k < count && !clash; k++) clash = clashes(path[4 * k], path[4 * k + 1], path[4 * k + 3], path[4 * k + 2])
    if (clash) { tally('drop.claimed'); continue }
    const done = carvePath(path, approachStart)
    const fault = faultOf(done, path, approachStart)
    if (fault) { takeBack(done); tally(`drop.${fault}`); continue }
    for (const k of done.cells) touched[k] = 1
    tried[si] = 2
    // Its floor and approach are now ground a vehicle reaches: a later shelf's approach may end on it,
    // so shelves climb the hill one above another instead of all sitting within one climb of the valley.
    for (const k of done.floor) reach[k] = 1
    for (let k = 0; k < count; k++) taken.push(path[4 * k], path[4 * k + 1], path[4 * k + 3])
    shelves.push({ x: cx / approachStart, z: cz / approachStart, y: floor, length, width, approachWidth: approach ? T.approachWidth : 0, path, approachStart })
  }
  for (const line of options.lines ?? []) {
    for (const k of carvePath(line.path, line.approachStart).cells) touched[k] = 1
    shelves.push(line)
  }
  /**
   * After benches are dropped: the hill as it was, and every bench that stays carved again in order. Benches
   * share cells where an approach meets a floor, and a later one leaves a claimed cell uncarved, so taking one
   * out of the finished ground could leave its neighbour with a wall across it. One that no longer fits is
   * dropped too, and so is one whose floor was made whole by the bench that went: a dip that one filled may be
   * too deep for this one to fill alone.
   */
  const carveAgain = () => {
    const stood = heights.slice()
    heights.set(hill.heights); claimed.set(hill.claimed); clear.fill(0); touched.fill(0)
    for (let si = 0; si < shelves.length;) {
      const { path, approachStart } = shelves[si]
      const done = carvePath(path, approachStart)
      const worse = done.band.some((k, q) => {
        const level = done.bandLevel[q]
        return Math.abs(heights[k] - level) > Math.max(0.5, Math.abs(stood[k] - level)) + 0.01
      })
      if (worse || faultOf(done, path, approachStart)) { takeBack(done); shelves.splice(si, 1); tally('drop.leaning'); continue }
      for (const k of done.cells) touched[k] = 1
      si++
    }
  }
  const isJoined = (sh: GraniteShelf, joined: Uint8Array) => {
    for (let k = Math.floor(sh.approachStart / 3); k < Math.ceil(2 * sh.approachStart / 3); k++) {
      if (joined[cellIndex(sh.path[4 * k], sh.path[4 * k + 1])]) return true
    }
    return false
  }
  // 3. After all carving, every shelf must still be joined to a pad: flood again and drop any that
  // is not, until none is cut off. Each round drops at least one, so it ends.
  while (withApproach && shelves.length) {
    const joined = flood()
    let dropped = 0
    for (let si = shelves.length - 1; si >= 0; si--) {
      if (isJoined(shelves[si], joined)) continue
      shelves.splice(si, 1); tally('drop.cutOff'); dropped++
    }
    if (!dropped) break
    carveAgain()
  }
  // Ledges carved after the shelves may not cut the way to one: drop the ledge nearest to it until it is joined.
  while (options.keepJoined?.length && shelves.length) {
    const joined = flood(), lost = options.keepJoined.find(sh => !isJoined(sh, joined))
    if (!lost) break
    let near = 0, best = Infinity
    for (let si = 0; si < shelves.length; si++) {
      const p = shelves[si].path
      for (let a = 0; a < p.length; a += 4) for (let b = 0; b < lost.path.length; b += 4) {
        const d = Math.hypot(wrap(p[a] - lost.path[b], size), wrap(p[a + 1] - lost.path[b + 1], size))
        if (d < best) { best = d; near = si }
      }
    }
    shelves.splice(near, 1); tally('drop.cutsWay')
    carveAgain()
  }
  for (let j = 0; j < n; j++) { heights[j * n + span] = heights[j * n]; clear[j * n + span] = clear[j * n] }
  for (let i = 0; i < n; i++) { heights[span * n + i] = heights[i]; clear[span * n + i] = clear[i] }
  lap('carve')
  if (options.timings) for (const [k, v] of Object.entries(why)) options.timings[`${label}.why.${k}`] = v
  if (options.timings) options.timings[`${label}.seeds`] = seeds.length
  return { shelves, clear, claimed }
}

function reverseTriples(a: readonly number[]): number[] {
  const out: number[] = []
  for (let k = a.length - 3; k >= 0; k -= 3) out.push(a[k], a[k + 1], a[k + 2])
  return out
}

