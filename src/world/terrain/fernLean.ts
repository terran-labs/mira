/**
 * How a large fern gives way to a hull (#1044; the Alpine lead, 24 December 2026).
 *
 * A grove's ferns stand a metre tall and nearly three across. Pressing each vertex a hull covers
 * straight down (landParting.ts, 'press', made for the low cascade ferns) cut such a fern in two at
 * the hull's edge: the covered half on the ground, the rest standing, and the fronds between pulled
 * into vertical ribbons. So a large fern moves as a plant, and what it does is decided once a plant
 * from its root and the hull, not vertex by vertex:
 *
 * - Beside a hull it leans away: every vertex turns about the root, in the upright plane that points
 *   away from the hull, so the push grows with height along a frond and is capped at `most`.
 * - Under a hull it lies down the way the hull points, as a plant driven over does: every vertex
 *   turns about the root toward the hull's heading until the whole plant is under the hull's floor.
 *
 * Both are one kind of move (`comb`): seen from the root, in the upright plane of one level
 * direction, a vertex's angle from that direction along the ground shrinks, and nothing else about
 * it changes. So every vertex stays exactly as far from its root as it started, no two points of
 * the plant ever end further apart than they began (nothing stretches or tears, whatever the mesh),
 * and nothing is turned below the root's level.
 *
 * (Tried first: laying each frond down where it stood, outward from the root. That keeps a frond's
 * own length but spreads everything near the middle of the crown: edges of the real mesh ended up to
 * eleven times longer.)
 *
 * Plain arithmetic, no three.js: landParting.ts publishes `plantLean` each frame and its vertex
 * stage does what `leanVertex` does here.
 */
export const FERN_LEAN = {
  /** The most a plant leans, radians. */
  most: 1.1,
  /** A plant leans its most once a hull's edge has come this share of its reach toward its root. */
  reachShare: 0.5,
  /** A plant's height above its root as a share of its reach, at most. */
  height: 0.85,
  /** How far any point of a plant is from its root as a share of its reach, at most. */
  far: 1.2,
  /** Share of the angle to the ground that a frond lying the plant's way keeps when it leans. */
  ground: 0.15,
  /** The least height above its root that a plant under a hull is laid down to, metres. */
  low: 0.06,
  /** A plant whose root is this far under a hull's edge (past the room kept round it) lies down fully, metres. */
  under: 0.3,
} as const

/** A hull on the level: centre, half height, heading, half length and half width. */
export interface LeanHull { x: number; y: number; z: number; halfHeight: number; fx: number; fz: number; halfLength: number; halfWidth: number }
/**
 * What one plant does. (x, z) is the level direction away from the hull and `angle` the lean that way
 * in radians. (fx, fz) is the hull's heading and `keep` the share of its angle from that heading
 * that every vertex keeps: 1 standing as placed, near 0 lying flat along the heading.
 */
export interface PlantLean { x: number; z: number; angle: number; fx: number; fz: number; keep: number }
export const standing = (): PlantLean => ({ x: 0, z: 1, angle: 0, fx: 0, fz: 1, keep: 1 })

const smooth = (e0: number, e1: number, v: number) => { const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }

/**
 * What a plant rooted at (rx, ry, rz) with fronds `reach` metres long does beside or under a hull,
 * with `gap` metres kept round the hull. Written to `out`; standing as placed (angle 0, keep 1) when
 * the hull is out of reach.
 */
export function plantLean(h: LeanHull, rx: number, ry: number, rz: number, reach: number, gap: number, out: PlantLean = standing()): PlantLean {
  out.x = 0; out.z = 1; out.angle = 0; out.fx = h.fx; out.fz = h.fz; out.keep = 1
  if (!(gap > 0) || !(h.halfHeight > 0) || !(reach > 0)) return out
  // A hull's wheels hang about a metre below its box. One wholly above the plant leaves it alone.
  const top = ry + FERN_LEAN.height * reach
  const low = 1 - smooth(top, top + 0.6, h.y - h.halfHeight - 1)
  if (low <= 0) return out
  const fx = h.fx, fz = h.fz, sx = fz, sz = -fx
  // Measured from the hull's footprint drawn in by `under`: the room kept round the hull is then
  // a band `round` wide with rounded corners, and the way from that inner box to the root, which
  // is the way the plant leans, turns smoothly as a corner passes. Over the inner box the plant
  // lies flat and leans no way at all.
  const round = gap + FERN_LEAN.under
  const halfL = Math.max(h.halfLength - FERN_LEAN.under, 0), halfW = Math.max(h.halfWidth - FERN_LEAN.under, 0)
  const qx = rx - h.x, qz = rz - h.z
  const ra = qx * fx + qz * fz, rs = qx * sx + qz * sz
  let da = ra - Math.max(-halfL, Math.min(halfL, ra)), ds = rs - Math.max(-halfW, Math.min(halfW, rs))
  const from = Math.hypot(da, ds)
  const outside = Math.max(from - round, 0)
  if (outside >= reach) return out
  if (from > 1e-4) { da /= from; ds /= from } else { da = 0; ds = 1 }
  // Laid down as the root goes under: from half way into the room kept to the inner box.
  const deep = smooth(gap * 0.5, round, round - from)
  out.x = fx * da + sx * ds
  out.z = fz * da + sz * ds
  // A plant deep under a hull stops leaning, so it does not swing as the hull's middle passes over.
  out.angle = FERN_LEAN.most * smooth(0, FERN_LEAN.reachShare, (reach - outside) / reach) * low * (1 - deep)
  // Lying down: a point r from the root, turned to within `flat` of the heading along the ground, is
  // at most r sin(flat) high. The furthest point of the plant sets the angle that clears the floor.
  const floor = Math.max(FERN_LEAN.low, h.y - h.halfHeight - 0.05 - ry)
  const flat = Math.asin(Math.min(1, floor / (FERN_LEAN.far * reach))) / Math.PI
  out.keep = 1 + (flat - 1) * deep * low
  return out
}

/**
 * Turn (x, y, z), metres from the root, toward the level direction (ux, uz): its angle from that
 * direction, in the upright plane through it, becomes `keep` of what it was less `turn`, and no less
 * than `least` of what it was. Never more than the angle was, so nothing is stretched. What of it
 * hangs below the root's level (a frond tip down a bank) stays below by as much.
 */
function comb(p: { x: number; y: number; z: number }, ux: number, uz: number, keep: number, turn: number, least: number): void {
  const a = p.x * ux + p.z * uz, up = Math.max(p.y, 0)
  const r = Math.hypot(a, up)
  if (r < 1e-6) return
  const angle = Math.atan2(up, a)
  const to = Math.max(angle * keep - turn, angle * Math.min(keep, least))
  const a2 = r * Math.cos(to)
  p.x += ux * (a2 - a)
  p.z += uz * (a2 - a)
  p.y = r * Math.sin(to) + Math.min(p.y, 0)
}

/**
 * Where a vertex (dx, dy, dz) metres from its plant's root is drawn under `lean`, also from the
 * root. Written to `out`.
 */
export function leanVertex(lean: PlantLean, dx: number, dy: number, dz: number, out = { x: 0, y: 0, z: 0 }): { x: number; y: number; z: number } {
  out.x = dx; out.y = dy; out.z = dz
  if (lean.keep < 0.9999) comb(out, lean.fx, lean.fz, lean.keep, 0, 1)
  if (lean.angle > 1e-4) comb(out, lean.x, lean.z, 1, lean.angle, FERN_LEAN.ground)
  return out
}
