/**
 * Decks a player lays level with each other and overlapping become one floor (#542).
 *
 * Each deck is still its own primitive: this works out, for the decks of one plan, which part of
 * each top to draw so the overlap has a single surface, and which arcs of each glowing rim lie on
 * the outside of the group. Rails need nothing here: routeJoins.ts already drops a rail that lies
 * on another deck's floor and guardChains.ts joins the cut ends.
 *
 * Who keeps the overlap: the deck that comes first in the plan. A later deck loses the part of
 * its top that lies inside an earlier one. Where two kept parts meet along an edge, every corner
 * of one that falls on the other's edge is added to that edge too, so the floor and its collider
 * have no corner resting against the middle of another triangle's side.
 *
 * Only solid discs fuse. A ring deck, and a deck at a different height, are left as they are.
 * A deck with no partner is not in the result at all, so its mesh is exactly what it was.
 */
import type { DeckSpec } from './grammar'

type P2 = readonly [number, number]

export interface FusedDeck {
  /** The top to draw, as convex polygons in plan (x, z), each wound like the deck's own fan. */
  readonly top: readonly (readonly P2[])[]
  /** Arcs of the rim to draw, as [from, to] angles in radians, to > from. Empty when it is all inside. */
  readonly rim: readonly (readonly [number, number])[]
}

/** How close two heights must be for two decks to count as one floor, m. */
const LEVEL = 0.04
/** Lengths under this are the same point, m. */
const EPS = 1e-5
const TAU = Math.PI * 2

function outline(d: DeckSpec, sides: number, radius = d.radius): P2[] {
  const yaw = d.yaw ?? 0
  return Array.from({ length: sides }, (_, i) => {
    const a = yaw + (i / sides) * TAU
    return [d.x + Math.cos(a) * radius, d.z + Math.sin(a) * radius] as const
  })
}

/** Twice the signed area: its sign is the winding. */
function area2(poly: readonly P2[]): number {
  let sum = 0
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length]
    sum += a[0] * b[1] - b[0] * a[1]
  }
  return sum
}

/** Which side of the line a to b the point is on, scaled by the line's length. */
function side(a: P2, b: P2, p: P2): number {
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
}

/** The part of a convex polygon on the side of the line a to b where `side` has the sign `keep`. */
function clipHalf(poly: readonly P2[], a: P2, b: P2, keep: number): P2[] {
  const out: P2[] = []
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length]
    const sp = side(a, b, p) * keep, sq = side(a, b, q) * keep
    if (sp >= 0) out.push(p)
    if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) {
      const t = sp / (sp - sq)
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t])
    }
  }
  return out
}

function tidy(poly: readonly P2[]): P2[] | null {
  const out: P2[] = []
  for (const p of poly) {
    const last = out[out.length - 1]
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > EPS) out.push(p)
  }
  while (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= EPS) out.pop()
  return out.length >= 3 && Math.abs(area2(out)) > 1e-6 ? out : null
}

/** A convex polygon less a convex cutter: the pieces outside it, each convex. */
function subtract(poly: readonly P2[], cutter: readonly P2[]): P2[][] {
  // Inside the cutter is the side of each of its edges that its own winding points to.
  const inward = Math.sign(area2(cutter)) || 1
  const out: P2[][] = []
  let rest: readonly P2[] = poly
  for (let i = 0; i < cutter.length && rest.length >= 3; i++) {
    const a = cutter[i], b = cutter[(i + 1) % cutter.length]
    const outside = tidy(clipHalf(rest, a, b, -inward))
    if (outside) out.push(outside)
    rest = clipHalf(rest, a, b, inward)
  }
  return out
}

function insideConvex(poly: readonly P2[], p: P2): boolean {
  const inward = Math.sign(area2(poly)) || 1
  for (let i = 0; i < poly.length; i++) {
    if (side(poly[i], poly[(i + 1) % poly.length], p) * inward < 0) return false
  }
  return true
}

/** Give every edge the corners of other polygons that rest on it, in order along the edge. */
function shareCorners(groups: P2[][][]): void {
  const corners: P2[] = []
  for (const polys of groups) for (const poly of polys) for (const p of poly) corners.push(p)
  for (const polys of groups) {
    for (let k = 0; k < polys.length; k++) {
      const poly = polys[k]
      const next: P2[] = []
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length]
        const dx = b[0] - a[0], dz = b[1] - a[1], length = Math.hypot(dx, dz)
        next.push(a)
        if (length <= EPS) continue
        const on: { t: number; p: P2 }[] = []
        for (const c of corners) {
          const t = ((c[0] - a[0]) * dx + (c[1] - a[1]) * dz) / (length * length)
          if (t * length <= EPS || (1 - t) * length <= EPS) continue
          if (Math.abs(side(a, b, c)) / length > EPS) continue
          if (!on.some(o => Math.abs(o.t - t) * length <= EPS)) on.push({ t, p: c })
        }
        on.sort((u, v) => u.t - v.t)
        for (const o of on) next.push(o.p)
      }
      polys[k] = next
    }
  }
}

/** Angles at which the circle about (cx, cz) crosses the segment a to b. */
function circleCrossings(cx: number, cz: number, radius: number, a: P2, b: P2, out: number[]): void {
  const dx = b[0] - a[0], dz = b[1] - a[1], fx = a[0] - cx, fz = a[1] - cz
  const qa = dx * dx + dz * dz
  if (qa <= EPS * EPS) return
  const qb = 2 * (fx * dx + fz * dz), qc = fx * fx + fz * fz - radius * radius
  const disc = qb * qb - 4 * qa * qc
  if (disc <= 0) return
  const root = Math.sqrt(disc)
  for (const t of [(-qb - root) / (2 * qa), (-qb + root) / (2 * qa)]) {
    if (t < 0 || t > 1) continue
    out.push(Math.atan2(fz + dz * t, fx + dx * t))
  }
}

/** The arcs of a deck's rim circle that lie outside every partner's floor. */
function rimArcs(d: DeckSpec, rimRadius: number, partners: readonly (readonly P2[])[]): [number, number][] {
  const cuts: number[] = []
  for (const poly of partners) {
    for (let i = 0; i < poly.length; i++) circleCrossings(d.x, d.z, rimRadius, poly[i], poly[(i + 1) % poly.length], cuts)
  }
  const at = (a: number): P2 => [d.x + Math.cos(a) * rimRadius, d.z + Math.sin(a) * rimRadius]
  const covered = (a: number) => partners.some(poly => insideConvex(poly, at(a)))
  if (cuts.length < 2) return covered(0) ? [] : [[0, TAU]]
  const angles = cuts.map(a => ((a % TAU) + TAU) % TAU).sort((u, v) => u - v)
  const arcs: [number, number][] = []
  for (let i = 0; i < angles.length; i++) {
    const from = angles[i], to = i + 1 < angles.length ? angles[i + 1] : angles[0] + TAU
    if (to - from <= 1e-6 || covered((from + to) / 2)) continue
    // Join an arc to the one before it when the cut between them lay inside nothing.
    const last = arcs[arcs.length - 1]
    if (last && Math.abs(last[1] - from) <= 1e-9) last[1] = to
    else arcs.push([from, to])
  }
  return arcs
}

/**
 * Work out the fused tops and rims for the decks of one plan. `sidesOf` gives each deck's side
 * count at the level of detail being built, and `rimRadius` where its glowing rim runs. Only
 * decks that overlap a level partner appear in the result.
 */
export function fuseDecks(
  decks: readonly DeckSpec[],
  sidesOf: (deck: DeckSpec) => number,
  rimRadius: (deck: DeckSpec) => number,
): Map<DeckSpec, FusedDeck> {
  const solid = decks.filter(d => (d.innerRadius ?? 0) <= 0.2 && d.radius > 0.5)
  const partners = new Map<DeckSpec, DeckSpec[]>()
  for (const a of solid) {
    for (const b of solid) {
      if (a === b || Math.abs(a.y - b.y) > LEVEL) continue
      // Decks that only touch, or sit a hair inside each other's rim, are left alone.
      if (Math.hypot(a.x - b.x, a.z - b.z) >= a.radius + b.radius - 0.05) continue
      const list = partners.get(a)
      if (list) list.push(b)
      else partners.set(a, [b])
    }
  }
  const result = new Map<DeckSpec, FusedDeck>()
  if (!partners.size) return result

  const fused = solid.filter(d => partners.has(d))
  const outlines = new Map(fused.map(d => [d, outline(d, sidesOf(d))]))
  const tops: P2[][][] = fused.map(d => {
    const own = outlines.get(d)!
    const earlier = partners.get(d)!.filter(o => solid.indexOf(o) < solid.indexOf(d)).map(o => outlines.get(o)!)
    const pieces: P2[][] = []
    for (let i = 0; i < own.length; i++) {
      // The deck's own fan triangle, wound as emitDeck winds it: centre, next corner, this corner.
      let parts: P2[][] = [[[d.x, d.z], own[(i + 1) % own.length], own[i]]]
      for (const cutter of earlier) parts = parts.flatMap(part => subtract(part, cutter))
      for (const part of parts) pieces.push(part)
    }
    return pieces
  })
  shareCorners(tops)
  fused.forEach((d, i) => {
    result.set(d, { top: tops[i], rim: rimArcs(d, rimRadius(d), partners.get(d)!.map(o => outlines.get(o)!)) })
  })
  return result
}
