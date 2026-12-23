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
  /** Width of the approach traverse (m). */
  approachWidth: number
  /** The carved centreline from the far end of the shelf to the foot of the approach: x, z, floor, half width. */
  path: Float32Array
  /** Index in `path` where the level floor ends and the approach begins. */
  approachStart: number
}

/** Tuning, in one place so the lab can sweep it. Lengths in metres, grades as rise over run. */
export const SHELVES = {
  /** Candidate spacing for shelf seeds. */
  seedSpacing: 16,
  /** The ordinary hillside: gradients between these (about 18 to 43 degrees). Steeper is a heroic face. */
  minSlope: 0.32,
  maxSlope: 0.95,
  /** A shelf continues along the contour while the gradient stays between these. */
  traceMinSlope: 0.2,
  traceMaxSlope: 1.1,
  /** Phase within a granite bed (0 to 1 up the bed) that marks its hard top, and the band around it. */
  bedTop: 0.93,
  bedBand: 0.035,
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
  approachTurnCos: 0.94,
  /** The Buggy's tested climb (tan 14 degrees): ground at or under it counts as drivable. */
  climb: 0.249,
  /** Deepest dip in a shelf floor that is filled level (m); the world is fresh, nothing stands there. */
  maxFill: 2.5,
  /** Longest approach before the shelf is given up as unreachable. */
  maxApproach: 520,
  /** Deepest the cut may bite into the hill at the inner edge. */
  maxCut: 24,
  /** Gradient of the cut wall behind the floor (about 58 degrees: a granite riser). */
  wall: 1.6,
  /** Trace step, and the sharpest turn per step before the hill is judged to end the shelf. */
  step: 2,
  maxTurnCos: 0.82,
  /** Spacing between shelves, centreline to centreline, and the most per tile. */
  spacing: 110,
  maxShelves: 36,
} as const

type Tuning = { -readonly [K in keyof typeof SHELVES]: number }

export interface ShelfGrid {
  resolution: number
  cell: number
  size: number
  heights: Float32Array
}

export interface ShelfOptions {
  seed: number
  /** Per grid cell, distance to the nearest road (data.roadDist); shelves keep off roads. */
  roadDist?: Float32Array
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
}

const wrap = (d: number, size: number) => d - size * Math.round(d / size)

/** Carve granite shelves into `grid` in place. */
export function carveGraniteShelves(grid: ShelfGrid, options: ShelfOptions, tuning: Partial<Tuning> = {}): ShelfResult {
  const T: Tuning = { ...SHELVES, ...tuning }
  const { resolution: n, cell, size, heights } = grid
  const clear = new Uint8Array(n * n)
  const shelves: GraniteShelf[] = []
  const span = n - 1
  if (!(span > 2) || !(cell > 0) || !(size > 0)) return { shelves, clear }
  const half = size / 2
  let mark = performance.now()
  const lap = (name: string) => {
    if (!options.timings) return
    const now = performance.now(); options.timings[`graniteShelves.${name}`] = now - mark; mark = now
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
  const reach = new Uint8Array(n * n)
  {
    const queue = new Int32Array(span * span)
    let head = 0, tail = 0
    for (const p of options.pads ?? []) {
      const i = ((Math.round((p.x + half) / cell) % span) + span) % span, j = ((Math.round((p.z + half) / cell) % span) + span) % span
      if (!reach[j * n + i]) { reach[j * n + i] = 1; queue[tail++] = j * span + i }
    }
    while (head < tail) {
      const k = queue[head++], i = k % span, j = (k - i) / span, y = heights[j * n + i]
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue
        const ii = (i + di + span) % span, jj = (j + dj + span) % span
        if (reach[jj * n + ii] || Math.abs(heights[jj * n + ii] - y) > T.climb * cell * (di && dj ? Math.SQRT2 : 1) || !gentleCell(ii, jj)) continue
        reach[jj * n + ii] = 1; queue[tail++] = jj * span + ii
      }
    }
  }
  const cellIndex = (x: number, z: number) => {
    const i = ((Math.round((x + half) / cell) % span) + span) % span, j = ((Math.round((z + half) / cell) % span) + span) % span
    return j * n + i
  }
  const reachable = (x: number, z: number) => reach[cellIndex(x, z)] === 1
  const roadAt = (x: number, z: number) => options.roadDist ? options.roadDist[cellIndex(x, z)] : Infinity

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
      // Keep off roads. A shelf ends short of one, shoulder and all. An approach may cut into the
      // shoulder to finish on the road; one that reaches the road's surface without arriving fails.
      if (roadAt(x, z) < (grade > 0 ? ROAD_FLAT_HALF + 2 : ROAD_FLAT_HALF + ROAD_SHOULDER + width / 2)) return stop(grade, 'road', pts)
      const g = gradient(x, z)
      // Gentle ground not joined to a pad (a plateau): a level shelf has run off the hill, an approach is lost.
      if (g.s < (grade > 0 ? grade * 1.15 : T.traceMinSlope)) return stop(grade, 'gentle', pts)
      if (g.s > T.traceMaxSlope) return stop(grade, 'steep', pts)
      const ux = g.x / g.s, uz = g.z / g.s
      // The cut must not bite too deep into the hill at the inner edge.
      if (height(x + ux * width, z + uz * width) - floor > T.maxCut) return stop(grade, 'deepCut', pts)
      if (kept(x, z, width) || (!first && nearTaken(x, z, width * 0.5 + 6))) return stop(grade, 'keptOrTaken', pts)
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
  const carvePath = (path: Float32Array) => {
    const count = path.length / 4
    const best = new Map<number, { d: number; target: number; floorBand: boolean }>()
    for (let p = 1; p < count; p++) {
      const ax = path[4 * p - 4], az = path[4 * p - 3], af = path[4 * p - 2], ah = path[4 * p - 1]
      const bx = path[4 * p], bz = path[4 * p + 1], bf = path[4 * p + 2], bh = path[4 * p + 3]
      const reach = Math.max(ah, bh) + T.maxCut / T.wall + cell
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
          best.set(k, { d, target: d <= halfW ? floor : floor + (d - halfW) * T.wall, floorBand: d <= halfW })
          if (d <= halfW + 3) clear[k] = 1
        }
      }
    }
    for (const [k, b] of best) {
      // Never touch a road's surface.
      if (options.roadDist && options.roadDist[k] < ROAD_FLAT_HALF + 2) continue
      // Cut down to the bench, and fill shallow dips in its floor level.
      if (b.target < heights[k] || (b.floorBand && b.target - heights[k] <= T.maxFill)) heights[k] = Math.fround(b.target)
    }
  }

  // 2. Trace and carve each seed in turn, best first, on the ground the earlier ones left.
  for (const s of seeds) {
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
    for (const [end, tail, sign] of [[edge.length - 3, edge.length - 6, 1], [0, 3, -1]] as const) {
      const ex = edge[end], ez = edge[end + 1]
      // Keep heading the way the shelf ran.
      const g = gradient(ex, ez)
      const ux = g.x / (g.s || 1), uz = g.z / (g.s || 1)
      const runX = ex - edge[tail], runZ = ez - edge[tail + 1]
      const side = (-uz * runX + ux * runZ) >= 0 ? 1 : -1
      const t = trace(ex, ez, floor, side, T.approachGrade, T.maxApproach, T.approachWidth)
      if (t.reached && t.pts.length >= 6) { approach = t; fromRight = sign > 0; break }
    }
    if (!approach) { tally('drop.unreached'); continue }
    // Inward normals and the carved centreline: shelf from its far end, then the approach.
    const outer: number[] = []
    const widths: number[] = []
    const ordered = fromRight ? edge : reverseTriples(edge)
    for (let k = 0; k < ordered.length; k += 3) { outer.push(ordered[k], ordered[k + 1], ordered[k + 2]); widths.push(width) }
    const approachStart = outer.length / 3
    for (let k = 3; k < approach.pts.length; k += 3) { outer.push(approach.pts[k], approach.pts[k + 1], approach.pts[k + 2]); widths.push(T.approachWidth) }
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
    carvePath(path)
    for (let k = 0; k < count; k++) taken.push(path[4 * k], path[4 * k + 1], path[4 * k + 3])
    shelves.push({ x: cx / approachStart, z: cz / approachStart, y: floor, length, width, approachWidth: T.approachWidth, path, approachStart })
  }
  for (let j = 0; j < n; j++) { heights[j * n + span] = heights[j * n]; clear[j * n + span] = clear[j * n] }
  for (let i = 0; i < n; i++) { heights[span * n + i] = heights[i]; clear[span * n + i] = clear[i] }
  lap('carve')
  if (options.timings) for (const [k, v] of Object.entries(why)) options.timings[`graniteShelves.why.${k}`] = v
  if (options.timings) options.timings['graniteShelves.seeds'] = seeds.length
  return { shelves, clear }
}

function reverseTriples(a: readonly number[]): number[] {
  const out: number[] = []
  for (let k = a.length - 3; k >= 0; k -= 3) out.push(a[k], a[k + 1], a[k + 2])
  return out
}

