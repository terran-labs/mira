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
 * as one list. A goat ledge has no approach: its approachStart is its point count.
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
}

export interface TrailOptions {
  /** Half width of the leader's tread, metres; the followers' braids are narrower. */
  half: number
}

/** How hard each member of a band wears its line, in GOAT_MEMBERS order: nanny, kid, yearling, billy. */
const MEMBER_WEAR = [1, 0.35, 0.5, 0.55]
/** Followers' braids are this share of the leader's width. */
const BRAID_WIDTH = 0.7
/** Spacing of trail points, metres. */
const STEP = 1
/** A spur from an approach: sampled this often along it, reaching at most this far to a goat line. */
const SPUR_EVERY = 10
const SPUR_REACH = 28
/** At most this many spurs off one approach, at least this far apart along it. */
const SPURS_PER_APPROACH = 3
const SPUR_APART = 36
/** A ledge's end is walked to the nearest goat line within this many metres, or left unlinked. */
const LINK_REACH = 70
/** Headings tried at each step of a ledge link, either side of straight at the target. */
const LINK_TURNS = [0, 0.35, -0.35, 0.7, -0.7, 1.05, -1.05]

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
      const wear = MEMBER_WEAR[m] ?? 0.4
      for (const leg of member.legs) {
        const p = leg.path
        if (leg.still || p.n < 2 || !(p.length > 1.5)) continue
        const pts = resample(p.x, p.z, p.n, p.length)
        lines.push({ pts, wear, half: options.half * (m === 0 ? 1 : BRAID_WIDTH) })
        if (m === 0) leaders.push(pts)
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
      lines.push({ pts, wear: 0.6, half: options.half * BRAID_WIDTH })
      made++
      lastAt = along
    }
  }
  // Links: a ledge with no approach (a goat ledge on the steep rock) is reached from its ends.
  for (const ledge of ledges) {
    const path = ledge.path, count = path.length / 4
    if (ledge.approachStart < count - 1 || count < 2) continue
    for (const [e, i] of [[0, 1], [count - 1, count - 2]]) {
      const ex = path[4 * e], ez = path[4 * e + 1]
      const ox = wrapDelta(path[4 * i], ex, size), oz = wrapDelta(path[4 * i + 1], ez, size), ol = Math.hypot(ox, oz) || 1
      const link = walkLink(ex + (ox / ol) * path[4 * e + 3] * 0.6, ez + (oz / ol) * path[4 * e + 3] * 0.6, ox / ol, oz / ol, leaders, ground, size)
      if (link) lines.push({ pts: link, wear: 0.7, half: options.half * BRAID_WIDTH })
    }
  }
  return lines
}

/** The nearest leader point to (x, z) within `reach`, as a wrapped offset, or undefined. */
function nearestLeader(x: number, z: number, leaders: readonly Float32Array[], size: number, reach: number): [number, number, number] | undefined {
  let best = reach, bx = 0, bz = 0
  for (const pts of leaders) for (let i = 0; i < pts.length; i += 2) {
    const dx = wrapDelta(x, pts[i], size), dz = wrapDelta(z, pts[i + 1], size), d = Math.sqrt(dx * dx + dz * dz)
    if (d < best) { best = d; bx = dx; bz = dz }
  }
  return best < reach ? [bx, bz, best] : undefined
}

/**
 * Walk from a ledge's end to the nearest goat line a metre at a time. Each step takes the heading,
 * of a few either side of straight at the line, that is closest to it and no steeper than a goat
 * climbs; so on steep rock the link traverses and zigzags as a real goat path does. Starts off
 * along the ledge (dirX, dirZ). Undefined when no line is in reach or the rock turns it back.
 */
function walkLink(x: number, z: number, dirX: number, dirZ: number, leaders: readonly Float32Array[], ground: Ground,
  size: number): Float32Array | undefined {
  const first = nearestLeader(x, z, leaders, size, LINK_REACH)
  if (!first) return undefined
  const pts: number[] = [x, z]
  let hx = dirX, hz = dirZ, h = ground(x, z)
  const limit = Math.ceil(LINK_REACH * 1.8)
  for (let step = 0; step < limit; step++) {
    const near = nearestLeader(x, z, leaders, size, LINK_REACH)
    if (!near) return undefined
    if (near[2] < 1.5) return pts.length >= 6 ? new Float32Array(pts) : undefined
    const tx = near[0] / near[2], tz = near[1] / near[2]
    let pick: [number, number, number] | undefined, score = Infinity
    for (const turn of LINK_TURNS) {
      // Steer from the target heading, keeping some of the last one so the line does not kink.
      const bx = tx * 0.7 + hx * 0.3, bz = tz * 0.7 + hz * 0.3, bl = Math.hypot(bx, bz) || 1
      const c = Math.cos(turn), s = Math.sin(turn)
      const dx = (bx * c - bz * s) / bl, dz = (bx * s + bz * c) / bl
      const nx = x + dx * STEP, nz = z + dz * STEP, nh = ground(nx, nz)
      if (Math.abs(nh - h) > GOAT_MAX_SLOPE * STEP) continue
      const d = Math.hypot(wrapDelta(nx, x + near[0], size), wrapDelta(nz, z + near[1], size))
      if (d < score) { score = d; pick = [dx, dz, nh] }
    }
    if (!pick) return undefined
    hx = pick[0]; hz = pick[1]; h = pick[2]
    x += hx * STEP; z += hz * STEP
    pts.push(x, z)
  }
  return undefined
}

/** Hermite falloff from 1 inside `a` to 0 beyond `b`. */
const fall = (d: number, a: number, b: number) => d <= a ? 1 : d >= b ? 0 : (t => 1 - t * t * (3 - 2 * t))((d - a) / (b - a))

/** How far a trail's worn edge fades into the grass beyond its tread, metres. */
export const TRAIL_EDGE = 0.7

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
        this.segs.push(p[i - 2], p[i - 1], p[i], p[i + 1], line.wear, line.half)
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
