/**
 * An ice floe's solid, generated from its outline (issue #1019): no asset, three discrete builds.
 *
 *   level 0  near   every corner of the outline rounded twice, eleven rings top to keel
 *   level 1  mid    rounded once, six rings
 *   level 2  far    the outline as planned, three rings
 *
 * The builds are separate meshes switched per floe by distance and graphics level; none is a
 * thinned copy of another. All three have smooth shared normals: natural ice is never faceted
 * (docs/ART-STYLE.md).
 *
 * A unit build: the outline at radius 1 (the instance scales x and z by the floe's radius) with
 * heights in real metres, its top at y = 0 and the waterline at y = -FLOE_FREEBOARD, so every size
 * of floe has the same thickness and rim.
 */
import { FLOE_FREEBOARD, FLOE_THICKNESS, floeKeelDepth } from './plan'
import { floeOutline } from './shape'

export const FLOE_LODS = 3
/** Corner-rounding passes per level. */
const ROUNDING = [2, 1, 0] as const

/**
 * Rings from the top's middle to the keel, as (share of the outline, metres below the top). The
 * top is a shade domed so it catches light; the rim rolls over; the flank is undercut at the
 * waterline where the sea eats it; the keel draws in under water.
 */
const W = FLOE_FREEBOARD, T = FLOE_THICKNESS
const PROFILES: readonly (readonly (readonly [number, number])[])[] = [
  [[0.35, -0.05], [0.7, -0.03], [0.9, 0], [0.965, 0.04], [0.995, 0.16], [1, W - 0.12], [0.975, W + 0.05], [0.99, W + 0.45], [0.93, T * 0.62], [0.78, T * 0.9], [0.45, T]],
  [[0.6, -0.04], [0.95, 0.02], [1, 0.18], [0.98, W + 0.05], [0.9, T * 0.7], [0.5, T]],
  [[0.94, 0], [1, 0.2], [0.8, T]],
]

/** One pass of corner cutting (Chaikin): every corner becomes two points a quarter along its edges. */
function round(poly: number[]): number[] {
  const n = poly.length / 2, out: number[] = []
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const ax = poly[i * 2], az = poly[i * 2 + 1], bx = poly[j * 2], bz = poly[j * 2 + 1]
    out.push(ax * 0.75 + bx * 0.25, az * 0.75 + bz * 0.25, ax * 0.25 + bx * 0.75, az * 0.25 + bz * 0.75)
  }
  return out
}

export interface FloeMeshData {
  positions: Float32Array
  normals: Float32Array
  /** Per vertex: metres above the waterline (negative under water), and how far out toward the rim (0 middle, 1 rim). */
  bands: Float32Array
  indices: Uint32Array
}

/** Build one outline at one level of detail. */
export function buildFloeGeometry(shape: number, lod: number): FloeMeshData {
  const level = Math.min(FLOE_LODS - 1, Math.max(0, lod | 0))
  let poly = Array.from(floeOutline(shape))
  for (let p = 0; p < ROUNDING[level]; p++) poly = round(poly)
  const n = poly.length / 2, rings = PROFILES[level], m = rings.length
  // Vertices: the top's middle, then each ring, then the keel's middle.
  const count = 1 + n * m + 1
  const positions = new Float32Array(count * 3), bands = new Float32Array(count * 2)
  positions[1] = 0.06
  bands[0] = W + 0.06; bands[1] = 0
  for (let r = 0; r < m; r++) {
    const [s, down] = rings[r]
    for (let i = 0; i < n; i++) {
      const v = 1 + r * n + i
      positions[v * 3] = poly[i * 2] * s; positions[v * 3 + 1] = -down; positions[v * 3 + 2] = poly[i * 2 + 1] * s
      bands[v * 2] = W - down; bands[v * 2 + 1] = s
    }
  }
  const last = count - 1
  positions[last * 3 + 1] = -T
  bands[last * 2] = W - T; bands[last * 2 + 1] = 0
  const idx: number[] = []
  // The outline runs counter-clockwise with x right and z up, which is clockwise seen from above
  // (+y, z toward the viewer): so (centre, next, this) faces up.
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; idx.push(0, 1 + j, 1 + i) }
  for (let r = 0; r + 1 < m; r++) for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const a = 1 + r * n + i, b = 1 + r * n + j, c = 1 + (r + 1) * n + i, d = 1 + (r + 1) * n + j
    idx.push(a, b, c, b, d, c)
  }
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; idx.push(last, 1 + (m - 1) * n + i, 1 + (m - 1) * n + j) }
  const indices = Uint32Array.from(idx)
  return { positions, normals: smoothNormals(positions, indices), bands, indices }
}

/** Area-weighted vertex normals: every vertex is shared, so the whole solid shades smooth. */
function smoothNormals(p: Float32Array, idx: Uint32Array): Float32Array {
  const out = new Float32Array(p.length)
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    for (const k of [a, b, c]) { out[k] += nx; out[k + 1] += ny; out[k + 2] += nz }
  }
  for (let k = 0; k < out.length; k += 3) {
    const l = Math.hypot(out[k], out[k + 1], out[k + 2]) || 1
    out[k] /= l; out[k + 1] /= l; out[k + 2] /= l
  }
  return out
}

/** How far the solid ice lies under the top it carries, and how far that top stops short of the outline, metres. */
const UNDER_TOP = 0.03, TOP_INSET = 0.05

/**
 * What a floe of `radius` is to the physics engine, its origin at the middle of the top (as the drawn
 * solid's is): x, y, z runs, and three corners to a triangle.
 *
 * `top`: the flat face vehicles drive on, as triangles. The engine finds one point of contact between a
 * flat foot and the face of a convex hull with this many corners, and a vehicle standing on flat feet
 * (the jet's gear) sank 10 cm into it, shook and crept. Against triangles it finds all four.
 *
 * `slab`: the planned outline (the convex polygon the load test uses) from just under that top to just
 * under the waterline: the body of the ice, and the rim anything meets from the side.
 * Both have sea ice's friction.
 *
 * `keel`: from the waterline down, drawn in, and hanging to a point under the middle, so the whole
 * underside is a shallow cone rising toward the rim at about 7 degrees. It has no friction at all:
 * wet ice under water. Anything buoyant that comes up under a floe is pressed against a slope it
 * cannot grip and slides out to the rim by its own buoyancy, so nothing can be held under a slab.
 */
export function floeSolid(shape: number, radius: number): { top: Float32Array; topIndices: Uint32Array; slab: Float32Array; keel: Float32Array } {
  const o = floeOutline(shape), n = o.length / 2, inner = 1 - TOP_INSET / radius
  const top = new Float32Array(n * 3), slab = new Float32Array(n * 6), keel = new Float32Array(n * 6 + 3)
  for (let i = 0; i < n; i++) {
    const x = o[i * 2] * radius, z = o[i * 2 + 1] * radius
    top.set([x * inner, 0, z * inner], i * 3)
    slab.set([x, -UNDER_TOP, z, x, -(W + 0.45), z], i * 6)
    keel.set([x * 0.99, -(W + 0.4), z * 0.99, x * 0.8, -T, z * 0.8], i * 6)
  }
  keel.set([0, -floeKeelDepth(radius), 0], n * 6)
  // Cut into strips from one side to the other, facing up, wound as the drawn top is.
  const idx: number[] = []
  for (let a = 0, b = n - 1; b - a >= 2; a++, b--) {
    idx.push(a, b, a + 1)
    if (b - a > 2) idx.push(a + 1, b, b - 1)
  }
  return { top, topIndices: Uint32Array.from(idx), slab, keel }
}
