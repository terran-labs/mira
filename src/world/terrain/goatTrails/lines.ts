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

/** Resample a planner path to points about STEP apart, as x, z pairs. */
function resample(xs: ArrayLike<number>, zs: ArrayLike<number>, n: number, length: number): Float32Array {
  const count = Math.max(2, Math.round(length / STEP) + 1)
  const out = new Float32Array(count * 2)
  for (let i = 0; i < count; i++) {
    const t = (i / (count - 1)) * (n - 1), k = Math.min(n - 2, Math.floor(t)), f = t - k
    out[2 * i] = xs[k] + (xs[k + 1] - xs[k]) * f
    out[2 * i + 1] = zs[k] + (zs[k + 1] - zs[k]) * f
  }
  return out
}

/** Every worn line for a world's goat bands and shelves. Same plan and shelves give the same lines. */
export function goatTrailLines(bands: GoatBands | undefined, ledges: readonly GoatLedge[], ground: Ground, size: number,
  options: TrailOptions): TrailLine[] {
  const lines: TrailLine[] = []
  if (!bands) return lines
  const leaders: Float32Array[] = []
  for (const group of bands.plan.groups) {
    group.members.forEach((member, m) => {
      let first = true
      for (const leg of member.legs) {
        const p = leg.path
        if (!treadsTrail(leg)) continue
        const pts = resample(p.x, p.z, p.n, p.length)
        // One main thread a goat wide: the nanny's first leg. Her later legs and the others' braids are
        // fainter and narrower (coordinator, 23 Dec: three beds of one width and colour read as ruts).
        const lead = m === 0 && first
        const wear = m === 0 ? (lead ? MEMBER_WEAR[0] : REPEAT_WEAR) : MEMBER_WEAR[m] ?? 0.2
        lines.push({ pts, wear, half: options.half * (lead ? 1 : m === 0 ? 0.8 : BRAID_WIDTH), along: alongWear(pts, lines.length) })
        if (m === 0) { leaders.push(pts); first = false }
      }
    })
  }
  pinchThreads(lines.map(l => l.pts as Float32Array), size)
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
      lines.push({ pts, wear: 0.6, half: options.half * BRAID_WIDTH })
      made++
      lastAt = along
    }
  }
  if (options.trees?.length) for (const line of lines) roundTrunks(line, options.trees, size)
  return lines
}

/** A thread pinches onto the one beside it and braids out again over about this length, metres. */
const PINCH_WAVE = 30
/** Threads further apart than this keep their own lines. */
export const PINCH_REACH = 5

/**
 * Threads that run side by side converge at pinches and braid apart on open ground, so the gap
 * between two threads changes along the way and never holds a wheel track's steady spacing
 * (coordinator review of the second frames, 23 December 2026: two threads 2.5 m apart read as an
 * axle; the third frames showed the nanny's own way out and back doing the same). Each thread's
 * points are pulled toward the nearest point of any thread before it (leaders come first), by a
 * share that rises and falls along the thread.
 */
function pinchThreads(threads: readonly Float32Array[], size: number): void {
  threads.forEach((p, f) => {
    if (f === 0) return
    const leaders = threads.slice(0, f)
    let along = 0
    const phase = f * 2.39
    for (let i = 0; i < p.length / 2; i++) {
      if (i) along += Math.hypot(p[2 * i] - p[2 * i - 2], p[2 * i + 1] - p[2 * i - 1])
      let best = PINCH_REACH * PINCH_REACH, dx = 0, dz = 0
      for (const l of leaders) for (let k = 0; k < l.length; k += 2) {
        const ex = wrapDelta(p[2 * i], l[k], size), ez = wrapDelta(p[2 * i + 1], l[k + 1], size), d = ex * ex + ez * ez
        if (d < best) { best = d; dx = ex; dz = ez }
      }
      if (best >= PINCH_REACH * PINCH_REACH) continue
      const wave = 0.5 + 0.5 * Math.sin((along / PINCH_WAVE) * Math.PI * 2 + phase)
      // Fully rejoined over the top of the wave, split apart in its trough: braids part and meet again.
      const pull = wave >= 0.7 ? 1 : wave <= 0.25 ? 0 : (t => t * t * (3 - 2 * t))((wave - 0.25) / 0.45)
      p[2 * i] += dx * pull; p[2 * i + 1] += dz * pull
    }
  })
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
/** Room a trail leaves round a trunk beyond its own half width, metres. */
const TRUNK_ROOM = 0.35

/**
 * A trail goes round a trunk, never through it: points within a trunk's room are pushed out to its
 * edge, and their neighbours part of the way, so the thread bows round the tree. The goats' planner
 * keeps them clear of trees on a coarse grid; this keeps the drawn thread clear at its own scale.
 */
function roundTrunks(line: TrailLine, trees: Float32Array, size: number): void {
  const p = line.pts as Float32Array, n = p.length / 2
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (let i = 0; i < n; i++) { x0 = Math.min(x0, p[2 * i]); x1 = Math.max(x1, p[2 * i]); z0 = Math.min(z0, p[2 * i + 1]); z1 = Math.max(z1, p[2 * i + 1]) }
  const pad = 4
  for (let t = 0; t < trees.length; t += TREE_STRIDE) {
    const tx = trees[t], tz = trees[t + 2]
    const cx = (x0 + x1) / 2 + wrapDelta((x0 + x1) / 2, tx, size), cz = (z0 + z1) / 2 + wrapDelta((z0 + z1) / 2, tz, size)
    if (cx < x0 - pad || cx > x1 + pad || cz < z0 - pad || cz > z1 + pad) continue
    const room = trees[t + 3] * TRUNK_RADIUS + TRUNK_ROOM + line.half
    for (let i = 0; i < n; i++) {
      const dx = wrapDelta(cx, p[2 * i], size), dz = wrapDelta(cz, p[2 * i + 1], size), d = Math.hypot(dx, dz)
      if (d >= room + 1.5) continue
      // Out to the room's edge and a little more, easing to no push 1.5 m beyond it, so the bend is smooth.
      const want = d < room ? room + 0.35 : d + 0.35 * (room + 1.5 - d) / 1.5
      const ux = d > 1e-4 ? dx / d : 1, uz = d > 1e-4 ? dz / d : 0
      p[2 * i] += ux * (want - d); p[2 * i + 1] += uz * (want - d)
    }
  }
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

  constructor(readonly lines: readonly TrailLine[], private readonly size: number) {
    this.n = Math.max(1, Math.ceil(size / this.cell))
    for (const line of lines) {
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
