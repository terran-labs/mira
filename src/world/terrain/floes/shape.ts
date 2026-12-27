/**
 * The outline of an ice floe (issue #1019): a rounded convex polygon, one of FLOE_SHAPES, scaled by
 * the floe's radius and turned by its heading.
 *
 * The outline is the floe for everything: the collider is its extrusion, the drawn slab follows it,
 * the load test asks whether a wheel stands inside it, and the minimap draws it. It is built from
 * integer hashes and + - * / only (no trigonometry), so every client holds the same polygon.
 *
 * Convex on purpose: convex hulls are the cheapest solids a physics engine can hold, and old floes
 * are rounded polygons, ground smooth against their neighbours.
 */
import { hash2 } from '../noise'

/** How many different outlines floes adrift have. */
export const FLOE_DRIFT_SHAPES = 4
/** The outline of the tongues (TONGUE), after those. */
export const TONGUE_SHAPE = FLOE_DRIFT_SHAPES
/** How many different outlines there are. A floe names its own by `shape` (0 to FLOE_SHAPES - 1). */
export const FLOE_SHAPES = FLOE_DRIFT_SHAPES + 1
/** Directions sampled before the hull is taken. */
const SPOKES = 24
/** cos and sin of every 15 degrees, as literals: the same numbers in every engine. */
export const DIRS: readonly (readonly [number, number])[] = [
  [1, 0], [0.9659258, 0.2588190], [0.8660254, 0.5], [0.7071068, 0.7071068], [0.5, 0.8660254], [0.2588190, 0.9659258],
  [0, 1], [-0.2588190, 0.9659258], [-0.5, 0.8660254], [-0.7071068, 0.7071068], [-0.8660254, 0.5], [-0.9659258, 0.2588190],
  [-1, 0], [-0.9659258, -0.2588190], [-0.8660254, -0.5], [-0.7071068, -0.7071068], [-0.5, -0.8660254], [-0.2588190, -0.9659258],
  [0, -1], [0.2588190, -0.9659258], [0.5, -0.8660254], [0.7071068, -0.7071068], [0.8660254, -0.5], [0.9659258, -0.2588190],
]
/** A corner that turns further than this (cosine of 16 degrees) is ground off into two. */
const SHARP = 0.9612617
const SHAPE_SEED = 0x1019f10e | 0
const unit = (h: number): number => (h >>> 8) / 16777216

/**
 * One outline: hashed spoke lengths, smoothed twice round the ring, stretched a little along one
 * axis, then its convex hull with the sharp corners ground off, scaled so the farthest corner is at
 * radius 1.
 */
function buildOutline(shape: number): Float32Array {
  let r: number[] = []
  for (let k = 0; k < SPOKES; k++) r.push(0.62 + 0.38 * unit(hash2(shape, k, SHAPE_SEED)))
  for (let pass = 0; pass < 2; pass++) {
    const s: number[] = []
    for (let k = 0; k < SPOKES; k++) s.push((r[(k + SPOKES - 1) % SPOKES] + 2 * r[k] + r[(k + 1) % SPOKES]) / 4)
    r = s
  }
  // Longer one way than the other, by up to a third: floes are seldom round.
  const stretch = 0.72 + 0.28 * unit(hash2(shape, 99, SHAPE_SEED))
  const pts: [number, number][] = []
  for (let k = 0; k < SPOKES; k++) pts.push([DIRS[k][0] * r[k], DIRS[k][1] * r[k] * stretch])
  // Convex hull (Andrew's monotone chain), counter-clockwise seen with x right and z up.
  const sorted = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: [number, number][] = [], upper: [number, number][] = []
  for (const p of sorted) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p) }
  for (let i = sorted.length - 1; i >= 0; i--) { const p = sorted[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p) }
  const corners = lower.slice(0, -1).concat(upper.slice(0, -1))
  // On a giant a side is ten metres long, and a corner between two of them stands out from afar.
  const hull: [number, number][] = []
  for (let i = 0; i < corners.length; i++) {
    const p = corners[i], a = corners[(i + corners.length - 1) % corners.length], b = corners[(i + 1) % corners.length]
    const ux = p[0] - a[0], uz = p[1] - a[1], vx = b[0] - p[0], vz = b[1] - p[1]
    if (ux * vx + uz * vz >= SHARP * Math.sqrt((ux * ux + uz * uz) * (vx * vx + vz * vz))) { hull.push(p); continue }
    hull.push([p[0] - ux / 4, p[1] - uz / 4], [p[0] + vx / 4, p[1] + vz / 4])
  }
  let far = 0
  for (const [x, z] of hull) far = Math.max(far, Math.sqrt(x * x + z * z))
  const out = new Float32Array(hull.length * 2)
  for (let i = 0; i < hull.length; i++) { out[i * 2] = hull[i][0] / far; out[i * 2 + 1] = hull[i][1] / far }
  return out
}

/**
 * A tongue: the piece of shelf ice a moored slab is reached over (plan.ts, moor). Metres in its own frame, +x out to
 * sea, its middle at the origin. Its top turns on `hinge`, at the firm ice, and rests on the slab's rim at `joint`.
 * Past the joint it goes on under the slab's top as a lip, so nothing can drop between the two. It is drawn a little
 * short of the slab (`end`), which leaves the crack a player sees.
 */
export const TONGUE = { hinge: -14.25, joint: 13.75, end: 13.6, lip: 0.35, half: 6.9 } as const
/** Its corners, counter-clockwise: broad where it broke off the shelf, narrower and askew at the slab. */
const TONGUE_CORNERS: readonly (readonly [number, number])[] = [
  [14.75, -3.4], [14.75, 3.7], [12.6, 5], [6, 6.2], [-2.5, 6.9], [-9, 6.8], [-13.4, 5.9],
  [-14.75, 4.6], [-14.75, -4.9], [-13.6, -6.1], [-8, -6.6], [0.5, -6.3], [8.5, -5.3], [12.8, -4.4],
]
/** The circle round it, metres: every tongue is this size. */
export const TONGUE_RADIUS = Math.sqrt(Math.max(...TONGUE_CORNERS.map(([x, z]) => x * x + z * z)))

const outlines: Float32Array[] = []
/**
 * A shape's outline as a unit polygon: x, z pairs, counter-clockwise, convex, the farthest corner at
 * distance 1. The same array every call; do not write to it. Scale by the floe's radius and turn by
 * its heading (x' = x cos h - z sin h, z' = x sin h + z cos h).
 */
export function floeOutline(shape: number): Float32Array {
  const s = ((shape | 0) % FLOE_SHAPES + FLOE_SHAPES) % FLOE_SHAPES
  return outlines[s] ??= s === TONGUE_SHAPE ? Float32Array.from(TONGUE_CORNERS.flat(), v => v / TONGUE_RADIUS) : buildOutline(s)
}

/**
 * How far inside the outline a point lies, in the floe's own frame and in units of its radius:
 * positive inside (the distance to the nearest edge), negative outside. Convex, so it is the least
 * of the edges' signed distances.
 */
export function floeInside(shape: number, lx: number, lz: number): number {
  const o = floeOutline(shape), n = o.length / 2
  let least = Infinity
  for (let i = 0; i < n; i++) {
    const ax = o[i * 2], az = o[i * 2 + 1], j = (i + 1) % n
    const ex = o[j * 2] - ax, ez = o[j * 2 + 1] - az
    // Counter-clockwise: the inside is to the left of each edge.
    const d = (ex * (lz - az) - ez * (lx - ax)) / Math.sqrt(ex * ex + ez * ez)
    if (d < least) least = d
  }
  return least
}

/** How far the outline reaches from its middle along the unit direction (lx, lz), in units of its radius. */
export function floeReach(shape: number, lx: number, lz: number): number {
  const o = floeOutline(shape), n = o.length / 2
  let most = 0
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, ax = o[i * 2], az = o[i * 2 + 1], ex = o[j * 2] - ax, ez = o[j * 2 + 1] - az
    most = Math.max(most, (ez * lx - ex * lz) / (ez * ax - ex * az))
  }
  return 1 / most
}

/** The outline's area, in units of radius squared. */
export function floeArea(shape: number): number {
  const o = floeOutline(shape), n = o.length / 2
  let a = 0
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; a += o[i * 2] * o[j * 2 + 1] - o[j * 2] * o[i * 2 + 1] }
  return a / 2
}
