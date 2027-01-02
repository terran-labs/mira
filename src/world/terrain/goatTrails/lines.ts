/**
 * Goat trails (#820): where the mountain goats wear the hillside down. The owner, 23 December 2026:
 * "for the average sloping granite hillside, I think it would be even more fun if there are little
 * goat trails and fissures and shelves and things to explore."
 *
 * A trail is not placed; it is walked. Every band's round comes from the shared planner
 * (creatures/plan.ts) as a smoothed path per goat per leg, so a trail runs exactly where the goats
 * are seen to walk. The nanny leads and wears the line deepest; the kid, yearling and billy follow
 * a little to one side and wear fainter braids beside it. Where a band's round passes near a
 * shelf's approach, a short spur joins the two, the way goats cut across to the easy ground.
 *
 * Look only: nothing here moves the ground or touches a collider, and the lines are rebuilt from
 * the goats' plan on any world that has goats. A trail across slope steeper than a vehicle can
 * climb stays a goat trail: drawing it does not make it drivable.
 *
 * Pure: no renderer imports, so groundcover and tests read the same lines the mesh draws.
 */
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import type { GoatBands, GoatLedge } from '../../creatures/worldFauna/goatHabitat'
import { GOAT_MAX_SLOPE, goatLedgesOf } from '../../creatures/worldFauna/goatHabitat'
import type { TerrainData } from '../generate'

/**
 * The shelves and the goat-width ledges above them (data.goatLedges, the shelves lane's prototype),
 * as one list. A goat ledge has no approach (its approachStart is its point count), so it gets no
 * spur: on seeds 894493 and 4242 every ledge sits 96 to 720 m from the nearest band line and up to
 * 210 m above it, too far for a trail goats are not seen to walk. A trail reaches a ledge when the
 * goats' plan puts a stop on one; the joint slots use ledge floors now.
 */
export function trailLedges(data: TerrainData): readonly GoatLedge[] {
  const goat = (data as TerrainData & { goatLedges?: readonly GoatLedge[] }).goatLedges
  const shelves = goatLedgesOf(data)
  return goat?.length ? [...shelves, ...goat] : shelves
}

/** One worn line: points as x, z pairs about 1 m apart, its wear (0 to 1) and half width (m). */
export interface TrailLine {
  readonly pts: Float32Array
  readonly wear: number
  readonly half: number
  /** Closed tread around a rock. Its cross sections follow radii from this point. */
  readonly centre?: { x: number, z: number }
  /**
   * Wear along the line, one value per point (0 to 1, multiplying `wear`): stretches where grass has
   * come back and stretches trodden bare, so a thread is never one even stripe end to end.
   */
  readonly along?: Float32Array
}

export interface TrailOptions {
  /** Half width of the leader's tread, metres; the followers' braids are narrower. */
  half: number
  /** The world's trees (TerrainData.trees, TREE_STRIDE numbers each): trails bend round their trunks. */
  trees?: Float32Array
}

/**
 * How hard each member of a band wears its line, in GOAT_MEMBERS order: nanny, kid, yearling, billy.
 * The nanny's thread leads; the others are faint beside it, so a traverse never reads as twin ruts.
 */
const MEMBER_WEAR = [1, 0.14, 0.2, 0.2]
/** The nanny's later legs over ground she already crossed: a second thread, fainter than her first. */
const REPEAT_WEAR = 0.4
/** A leg that wanders within a patch this small (metres, either way) is grazing, not travelling: no trail. */
const GRAZE_PATCH = 8

/** Whether a planner leg wears a trail: it moves and travels further than a grazing patch. */
export function treadsTrail(leg: { still?: boolean; path: { n: number; length: number; x: ArrayLike<number>; z: ArrayLike<number> } }): boolean {
  const p = leg.path
  if (leg.still || p.n < 2 || !(p.length > 1.5)) return false
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (let i = 0; i < p.n; i++) { x0 = Math.min(x0, p.x[i]); x1 = Math.max(x1, p.x[i]); z0 = Math.min(z0, p.z[i]); z1 = Math.max(z1, p.z[i]) }
  return Math.max(x1 - x0, z1 - z0) >= GRAZE_PATCH
}
/** Followers' braids are this share of the leader's width. */
const BRAID_WIDTH = 0.55
/** Spacing of trail points, metres. */
const STEP = 1
/** A spur from an approach: sampled this often along it, reaching at most this far to a goat line. */
const SPUR_EVERY = 10
const SPUR_REACH = 28
/** At most this many spurs off one approach, at least this far apart along it. */
const SPURS_PER_APPROACH = 3
const SPUR_APART = 36

type Ground = (x: number, z: number) => number

/** The x, z pairs of a line again, at even steps of about STEP along it, with its two ends kept. */
function respace(p: ArrayLike<number>): Float32Array {
  const n = p.length / 2, step = (k: number) => Math.hypot(p[2 * k + 2] - p[2 * k], p[2 * k + 3] - p[2 * k + 1])
  let length = 0
  for (let k = 0; k < n - 1; k++) length += step(k)
  const count = Math.max(2, Math.round(length / STEP) + 1), out = new Float32Array(count * 2)
  let k = 0, before = 0, here = step(0)
  for (let i = 0; i < count; i++) {
    const at = (length * i) / (count - 1)
    while (k < n - 2 && before + here < at) { before += here; here = step(++k) }
    const f = here > 1e-9 ? Math.min(1, (at - before) / here) : 0
    out[2 * i] = p[2 * k] + (p[2 * k + 2] - p[2 * k]) * f
    out[2 * i + 1] = p[2 * k + 1] + (p[2 * k + 3] - p[2 * k + 1]) * f
  }
  return out
}

/** The sharpest turn a trail takes from one step to the next, as its cosine: 50 degrees, about a metre's radius. */
const SHARPEST = Math.cos((50 * Math.PI) / 180)

/**
 * A line with even steps and no sharp corner: wherever it turns harder than a goat would, the points round the
 * corner are drawn together until it does not. A ribbon folds over itself at a sharp corner and shows as a dark wedge.
 */
function easeCorners(p: Float32Array): Float32Array {
  for (let round = 0; round < 60; round++) {
    p = respace(p)
    const last = p.length / 2 - 1, ease = new Set<number>()
    for (let i = 1; i < last; i++) {
      const ax = p[2 * i] - p[2 * i - 2], az = p[2 * i + 1] - p[2 * i - 1], bx = p[2 * i + 2] - p[2 * i], bz = p[2 * i + 3] - p[2 * i + 1]
      if (ax * bx + az * bz >= SHARPEST * Math.hypot(ax, az) * Math.hypot(bx, bz)) continue
      for (let k = Math.max(1, i - 2); k <= Math.min(last - 1, i + 2); k++) ease.add(k)
    }
    if (!ease.size) break
    const from = p.slice()
    for (const k of ease) for (let c = 2 * k; c <= 2 * k + 1; c++) p[c] = from[c] / 2 + (from[c - 2] + from[c + 2]) / 4
  }
  return p
}

/** Every worn line for a world's goat bands and shelves. Same plan and shelves give the same lines. */
export function goatTrailLines(bands: GoatBands | undefined, ledges: readonly GoatLedge[], ground: Ground, size: number,
  options: TrailOptions): TrailLine[] {
  const lines: TrailLine[] = []
  if (!bands) return lines
  const leaders: Float32Array[] = [], threads: Thread[] = [], trees = options.trees ?? new Float32Array(0)
  for (const group of bands.plan.groups) {
    group.members.forEach((member, m) => {
      let first = true
      for (const leg of member.legs) {
        const p = leg.path
        if (!treadsTrail(leg)) continue
        // One main thread a goat wide: the nanny's first leg. Her later legs and the others' braids are
        // fainter and narrower (coordinator, 23 Dec: three beds of one width and colour read as ruts).
        const lead = m === 0 && first
        const wear = m === 0 ? (lead ? MEMBER_WEAR[0] : REPEAT_WEAR) : MEMBER_WEAR[m] ?? 0.2
        const half = options.half * (lead ? 1 : m === 0 ? 0.8 : BRAID_WIDTH)
        const walked = respace(Array.from({ length: 2 * p.n }, (_, i) => (i % 2 ? p.z : p.x)[i >> 1]))
        // Each thread is finished before the next is drawn onto it, so threads that meet go round a tree together.
        const pts = settle(pinch(walked, threads, size), half, trees, size)
        lines.push({ pts, wear, half, along: alongWear(pts, lines.length) })
        threads.push(threadOf(pts))
        if (m === 0) { leaders.push(pts); first = false }
      }
    })
  }
  // Spurs: from the edge of a shelf's approach across to the nearest stretch of a band's line.
  for (const ledge of ledges) {
    const path = ledge.path, start = ledge.approachStart
    let made = 0, lastAt = -Infinity, along = 0, nextAt = 0
    for (let k = start + 1; k < path.length / 4 && made < SPURS_PER_APPROACH; k++) {
      const ax = path[4 * k], az = path[4 * k + 1], px = path[4 * k - 4], pz = path[4 * k - 3]
      along += Math.hypot(wrapDelta(px, ax, size), wrapDelta(pz, az, size))
      if (along < nextAt || along - lastAt < SPUR_APART) continue
      nextAt = along + SPUR_EVERY
      const halfWidth = path[4 * k + 3]
      let best = Infinity, bx = 0, bz = 0
      for (const pts of leaders) for (let i = 0; i < pts.length; i += 2) {
        const dx = wrapDelta(ax, pts[i], size), dz = wrapDelta(az, pts[i + 1], size), d = Math.sqrt(dx * dx + dz * dz)
        if (d > halfWidth + 3 && d < SPUR_REACH + halfWidth && d < best) { best = d; bx = ax + dx; bz = az + dz }
      }
      if (best === Infinity) continue
      // Leave the approach from its edge, and only where a goat could walk the whole way.
      const dx = bx - ax, dz = bz - az, inv = 1 / best
      const sx = ax + dx * inv * halfWidth, sz = az + dz * inv * halfWidth
      const reach = best - halfWidth, count = Math.max(2, Math.round(reach / STEP) + 1)
      const pts = new Float32Array(count * 2)
      let walkable = true
      for (let i = 0; i < count; i++) {
        const t = i / (count - 1)
        // A goat's line bends with the hill: a gentle sideways bow, not a ruler's edge.
        const bow = Math.sin(Math.PI * t) * 0.12 * reach
        pts[2 * i] = sx + dx * inv * reach * t - dz * inv * bow
        pts[2 * i + 1] = sz + dz * inv * reach * t + dx * inv * bow
        if (i && Math.abs(ground(pts[2 * i], pts[2 * i + 1]) - ground(pts[2 * i - 2], pts[2 * i - 1])) > GOAT_MAX_SLOPE * STEP * 1.2) walkable = false
      }
      if (!walkable) continue
      const half = options.half * BRAID_WIDTH
      lines.push({ pts: settle(pts, half, trees, size), wear: 0.6, half })
      made++
      lastAt = along
    }
  }
  return joinCrossings(lines, size)
}

/** Two threads that meet at less than this run together, as its sine: 25 degrees. */
const MEETS = Math.sin((25 * Math.PI) / 180)
/** Beyond a crossing the fainter thread is gone for this far, metres, and comes back over the next stretch. */
const PARTED = 5
const RETURNS = 4
/** Where a thread is worn less than this share of itself, none is seen. */
const GONE = 0.15

/** Where thread `a` is crossed by thread `b`, and how many points along each of them. */
export interface Crossing { a: number; i: number; b: number; j: number }

/** Every place where one thread runs clean across another, or across its own way out. */
export function trailCrossings(lines: readonly TrailLine[], size: number): Crossing[] {
  // Steps are about a metre long, so two that cross have their middles in neighbouring cells.
  const n = Math.max(3, Math.floor(size / 2)), cell = size / n, found: Crossing[] = []
  const cells = new Map<number, number[]>(), at = (v: number) => Math.floor((wrapCoord(v, size) + size / 2) / cell)
  lines.forEach(({ pts: p }, b) => {
    for (let j = 0; j < p.length / 2 - 1; j++) {
      const x = p[2 * j], z = p[2 * j + 1], sx = p[2 * j + 2] - x, sz = p[2 * j + 3] - z, cx = at(x + sx / 2), cz = at(z + sz / 2)
      for (let c = 0; c < 9; c++) {
        const near = cells.get(((cz + Math.floor(c / 3) - 1 + n) % n) * n + ((cx + (c % 3) - 1 + n) % n))
        for (let k = 0; near && k < near.length; k += 2) {
          const a = near[k], i = near[k + 1], q = lines[a].pts
          if (a === b && j - i < PARTED) continue
          const rx = q[2 * i + 2] - q[2 * i], rz = q[2 * i + 3] - q[2 * i + 1], turn = rx * sz - rz * sx
          if (Math.abs(turn) < MEETS * Math.hypot(rx, rz) * Math.hypot(sx, sz) || !turn) continue
          const ox = wrapDelta(q[2 * i], x, size), oz = wrapDelta(q[2 * i + 1], z, size)
          const t = (ox * sz - oz * sx) / turn, u = (ox * rz - oz * rx) / turn
          if (t >= 0 && t < 1 && u >= 0 && u < 1) found.push({ a, i: i + t, b, j: j + u })
        }
      }
      const own = (cz % n) * n + (cx % n), here = cells.get(own)
      if (here) here.push(b, j); else cells.set(own, [b, j])
    }
  })
  return found
}

/** Whether a crossing shows as a clean X: both threads are seen two metres out on either side of it. */
export function showsAsX(lines: readonly TrailLine[], { a, i, b, j }: Crossing): boolean {
  const arm = (line: TrailLine, at: number) => {
    const k = Math.round(at)
    return k < 0 || k >= line.pts.length / 2 ? 0 : line.along ? line.along[k] : 1
  }
  return Math.min(arm(lines[a], i - 2), arm(lines[a], i + 2), arm(lines[b], j - 2), arm(lines[b], j + 2)) > GONE
}

/**
 * Two trails never cross in a clean X (the coordinator, 25 December 2026): the fainter runs up to the other and joins
 * it, and what goes on beyond comes in again some metres further along. Only how worn a thread is changes, never where
 * it runs.
 */
export function joinCrossings(lines: readonly TrailLine[], size: number): TrailLine[] {
  const out = lines.map(line => ({ ...line, along: line.along?.slice() ?? new Float32Array(line.pts.length / 2).fill(1) }))
  for (const crossing of trailCrossings(out, size)) {
    if (!showsAsX(out, crossing)) continue
    const { a, i, b, j } = crossing, first = out[a].wear < out[b].wear
    const { along } = out[first ? a : b], from = first ? i : j
    for (let k = Math.floor(from) + 1; k < along.length && k < from + PARTED + RETURNS; k++) {
      along[k] *= Math.max(0, (k - from - PARTED) / RETURNS)
    }
  }
  return out
}

/** A thread pinches onto the one beside it and braids out again over about this length, metres. */
const PINCH_WAVE = 30
/** Threads further apart than this keep their own lines. */
export const PINCH_REACH = 5
/** Up to this far apart they meet fully; between here and PINCH_REACH the pull fades to nothing. */
const PINCH_HOLD = 2.5
/** The pull is evened out over this many points either way, so a thread bends across to its neighbour and never steps. */
const PINCH_EASE = 3

/** A finished thread and the middle and half size of the box round it. */
interface Thread { pts: Float32Array; x: number; z: number; rx: number; rz: number }

function threadOf(pts: Float32Array): Thread {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (let i = 0; i < pts.length; i += 2) { x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]); z0 = Math.min(z0, pts[i + 1]); z1 = Math.max(z1, pts[i + 1]) }
  return { pts, x: (x0 + x1) / 2, z: (z0 + z1) / 2, rx: (x1 - x0) / 2, rz: (z1 - z0) / 2 }
}

/**
 * Threads that run side by side converge at pinches and braid apart on open ground, so the gap
 * between two threads changes along the way and never holds a wheel track's steady spacing
 * (coordinator review of the second frames, 23 December 2026: two threads 2.5 m apart read as an
 * axle; the third frames showed the nanny's own way out and back doing the same). A thread is drawn
 * toward the nearest place on any thread before it (leaders come first), by a share that rises and
 * falls along the way and fades out toward PINCH_REACH. Cut off sharply there it stepped up to 6.7 m
 * from one point to the next, and drew a dark wedge across the snow (24 December 2026).
 */
function pinch(p: Float32Array, threads: readonly Thread[], size: number): Float32Array {
  if (!threads.length) return p
  const n = p.length / 2, phase = threads.length * 2.39
  let pull: Float32Array<ArrayBufferLike> = new Float32Array(2 * n), along = 0
  for (let i = 0; i < n; i++) {
    const px = p[2 * i], pz = p[2 * i + 1]
    if (i) along += Math.hypot(px - p[2 * i - 2], pz - p[2 * i - 1])
    const wave = 0.5 + 0.5 * Math.sin((along / PINCH_WAVE) * Math.PI * 2 + phase)
    // Fully rejoined over the top of the wave, split apart in its trough: braids part and meet again.
    const share = 1 - fall(wave, 0.25, 0.7)
    if (!(share > 0)) continue
    let best = PINCH_REACH * PINCH_REACH, dx = 0, dz = 0
    for (const { pts: q, x, z, rx, rz } of threads) {
      // This point in the other thread's own copy of the world.
      const ox = wrapDelta(x, px, size), oz = wrapDelta(z, pz, size)
      if (Math.abs(ox) > rx + PINCH_REACH || Math.abs(oz) > rz + PINCH_REACH) continue
      for (let k = 2; k < q.length; k += 2) {
        const ax = q[k - 2] - x - ox, az = q[k - 1] - z - oz, sx = q[k] - q[k - 2], sz = q[k + 1] - q[k - 1]
        const t = Math.max(0, Math.min(1, -(ax * sx + az * sz) / (sx * sx + sz * sz || 1)))
        const ex = ax + sx * t, ez = az + sz * t, d = ex * ex + ez * ez
        if (d < best) { best = d; dx = ex; dz = ez }
      }
    }
    const held = share * fall(Math.sqrt(best), PINCH_HOLD, PINCH_REACH)
    pull[2 * i] = dx * held; pull[2 * i + 1] = dz * held
  }
  for (let pass = 0; pass < 2; pass++) {
    const from = pull
    pull = from.map((_, c) => {
      let sum = 0, count = 0
      for (let k = c - 2 * PINCH_EASE; k <= c + 2 * PINCH_EASE; k += 2) if (k >= 0 && k < 2 * n) { sum += from[k]; count++ }
      return sum / count
    })
  }
  return p.map((v, c) => v + pull[c])
}

/** Lengths of the stretches along a thread, metres: grass come back, then trodden bare. */
const ALONG_WAVES = [23, 9.5]

/**
 * Wear along a thread, per point: two slow waves with seeded phases, so the bed goes from bare to
 * grassed-over and back every few tens of metres. The floor of 0.3 keeps a recovered stretch faintly
 * trodden, so the thread stays one line.
 */
function alongWear(pts: Float32Array, seed: number): Float32Array {
  const n = pts.length / 2, out = new Float32Array(n)
  let along = 0
  for (let i = 0; i < n; i++) {
    if (i) along += Math.hypot(pts[2 * i] - pts[2 * i - 2], pts[2 * i + 1] - pts[2 * i - 1])
    const a = 0.5 + 0.5 * Math.sin((along / ALONG_WAVES[0]) * Math.PI * 2 + seed * 1.7)
    const b = 0.5 + 0.5 * Math.sin((along / ALONG_WAVES[1]) * Math.PI * 2 + seed * 3.1)
    out[i] = Math.min(1, 0.3 + 0.75 * (a * 0.7 + b * 0.3))
  }
  return out
}

/** Numbers per tree in TerrainData.trees (forest.ts TREE_STRIDE), and a trunk's radius per unit scale. */
const TREE_STRIDE = 5
const TRUNK_RADIUS = 0.4
/** Room a trail leaves round a trunk beyond its own half width when it goes round one, metres. */
const TRUNK_ROOM = 0.35
/** A trail nearer to a trunk than this goes round it. */
const TRUNK_NEAR = 0.15

/** Even steps, no sharp corner and no tread over a trunk, all at once: each cure can undo the other, so they take turns. */
function settle(p: Float32Array, half: number, trees: Float32Array, size: number): Float32Array {
  for (let round = 0; round < 16; round++) {
    p = easeCorners(p)
    if (!roundTrunks(p, half, trees, size, 3.5 + round)) break
  }
  return p
}

/**
 * A trail goes round a trunk, never through it: the whole stretch beside the trunk bows out on the side it already
 * passes, over `reach` metres either way. The goats' planner keeps them clear of trees on a coarse grid; this keeps the
 * drawn thread clear at its own scale. Returns whether anything moved.
 */
function roundTrunks(p: Float32Array, half: number, trees: Float32Array, size: number, reach: number): boolean {
  const { x, z, rx, rz } = threadOf(p), n = p.length / 2, step = Math.hypot(p[2] - p[0], p[3] - p[1])
  let moved = false
  for (let t = 0; t < trees.length; t += TREE_STRIDE) {
    const cx = x + wrapDelta(x, trees[t], size), cz = z + wrapDelta(z, trees[t + 2], size), trunk = trees[t + 3] * TRUNK_RADIUS + half
    if (Math.abs(cx - x) > rx + trunk + 1 || Math.abs(cz - z) > rz + trunk + 1) continue
    let best = Infinity, at = 0, side = 0, nx = 0, nz = 0
    for (let k = 1; k < n; k++) {
      const ax = p[2 * k - 2] - cx, az = p[2 * k - 1] - cz, sx = p[2 * k] - p[2 * k - 2], sz = p[2 * k + 1] - p[2 * k - 1], len = Math.hypot(sx, sz) || 1
      const f = Math.max(0, Math.min(1, -(ax * sx + az * sz) / (len * len))), ex = ax + sx * f, ez = az + sz * f, d = Math.hypot(ex, ez)
      if (d < best) { best = d; at = k - 1 + f; nx = -sz / len; nz = sx / len; side = ex * nx + ez * nz }
    }
    if (best >= trunk + TRUNK_NEAR) continue
    moved = true
    const push = (trunk + TRUNK_ROOM - Math.abs(side)) * (side < 0 ? -1 : 1), bow = Math.max(reach, 2.5 * (trunk + TRUNK_ROOM))
    for (let i = 0; i < n; i++) {
      const away = Math.abs(i - at) * step
      if (away >= bow) continue
      const share = push * (0.5 + 0.5 * Math.cos((Math.PI * away) / bow))
      p[2 * i] += nx * share; p[2 * i + 1] += nz * share
    }
  }
  return moved
}

/** Hermite falloff from 1 inside `a` to 0 beyond `b`. */
const fall = (d: number, a: number, b: number) => d <= a ? 1 : d >= b ? 0 : (t => 1 - t * t * (3 - 2 * t))((d - a) / (b - a))

/** How far a trail's worn edge fades into the grass beyond its tread, metres: a few blades. */
export const TRAIL_EDGE = 0.15

/**
 * The lines bucketed on a coarse grid, for asking how worn one spot is. Groundcover asks this for
 * every plant it considers, so a query touches only the segments in its own cell.
 */
export class TrailMap {
  private readonly cell = 8
  private readonly n: number
  private readonly buckets = new Map<number, number[]>()
  /** Segments as x0, z0, x1, z1, wear, half. */
  private readonly segs: number[] = []

  readonly lines: TrailLine[] = []

  constructor(lines: readonly TrailLine[], private readonly size: number) {
    this.n = Math.max(1, Math.ceil(size / this.cell))
    this.append(lines)
  }

  /** Keep the map held by the grass layers when another distant band is ready. */
  append(lines: readonly TrailLine[]) {
    for (const line of lines) {
      this.lines.push(line)
      const p = line.pts
      for (let i = 2; i < p.length; i += 2) {
        const s = this.segs.length / 6
        const along = line.along ? (line.along[i / 2 - 1] + line.along[i / 2]) / 2 : 1
        this.segs.push(p[i - 2], p[i - 1], p[i], p[i + 1], line.wear * along, line.half)
        const r = line.half + TRAIL_EDGE
        const x0 = Math.min(p[i - 2], p[i]) - r, x1 = Math.max(p[i - 2], p[i]) + r
        const z0 = Math.min(p[i - 1], p[i + 1]) - r, z1 = Math.max(p[i - 1], p[i + 1]) + r
        for (let z = z0; ; z = Math.min(z1, z + this.cell)) {
          for (let x = x0; ; x = Math.min(x1, x + this.cell)) {
            const key = this.key(x, z)
            let b = this.buckets.get(key)
            if (!b) this.buckets.set(key, b = [])
            if (!b.includes(s)) b.push(s)
            if (x >= x1) break
          }
          if (z >= z1) break
        }
      }
    }
  }

  get empty(): boolean { return this.segs.length === 0 }

  private key(x: number, z: number): number {
    const half = this.size / 2, n = this.n
    const i = Math.min(n - 1, Math.floor((wrapCoord(x, this.size) + half) / this.cell))
    const j = Math.min(n - 1, Math.floor((wrapCoord(z, this.size) + half) / this.cell))
    return j * n + i
  }

  /**
   * How worn the ground is here, 0 to 1: the line's wear across its tread, falling to nothing over
   * TRAIL_EDGE beyond it. Overlapping braids add, up to fully worn.
   */
  wearAt(x: number, z: number): number {
    const b = this.buckets.get(this.key(x, z))
    if (!b) return 0
    const s = this.segs, size = this.size
    let w = 0
    for (let k = 0; k < b.length; k++) {
      const o = b[k] * 6
      const ax = wrapDelta(x, s[o], size), az = wrapDelta(z, s[o + 1], size)
      const ex = s[o + 2] - s[o], ez = s[o + 3] - s[o + 1]
      const len2 = ex * ex + ez * ez
      const t = len2 > 1e-9 ? Math.max(0, Math.min(1, -(ax * ex + az * ez) / len2)) : 0
      const dx = ax + ex * t, dz = az + ez * t
      const half = s[o + 5]
      w += s[o + 4] * fall(Math.sqrt(dx * dx + dz * dz), half, half + TRAIL_EDGE)
      if (w >= 1) return 1
    }
    return w
  }
}
