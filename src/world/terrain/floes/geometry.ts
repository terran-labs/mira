/**
 * Ice floes (#1019). Unit outline in x and z, metres in y. The instance supplies the radius.
 * The cap stays on the driving plane, with the sea at -FLOE_FREEBOARD. All three builds share
 * the broken edge's landmarks. Closer views resolve the smaller chips between them.
 */
import { rng } from '../noise'
import { FLOE_FREEBOARD, FLOE_THICKNESS, floeKeelDepth } from './plan'
import { floeOutline } from './shape'

export const FLOE_LODS = 3
const W = FLOE_FREEBOARD, T = FLOE_THICKNESS

// Each cross section runs from the snow to the underside. Even the far build keeps the
// cap, the wet shelf and the foot of each block. Only the near one resolves the undercut.
const PROFILES = [
  { stride: 1, rings: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] },
  { stride: 2, rings: [0, 1, 3, 4, 7, 8] },
  { stride: 4, rings: [0, 4, 8] },
] as const

export interface FloeMeshData {
  positions: Float32Array
  normals: Float32Array
  /** Pattern seed carried by the slab and fraction of the outline (0 middle, 1 rim). */
  bands: Float32Array
  indices: Uint32Array
}

/** Build one outline at one level of detail. */
export function buildFloeGeometry(shape: number, lod: number): FloeMeshData {
  const level = Math.min(FLOE_LODS - 1, Math.max(0, lod | 0))
  const { stride, rings } = PROFILES[level]
  const poly = floeOutline(shape), corners = poly.length / 2
  const n = corners * 4 / stride, m = rings.length
  const count = 2 + n * m
  const positions = new Float32Array(count * 3), bands = new Float32Array(count * 2)
  bands[0] = shape

  // A broken face holds its thickness for a stretch, then shears off abruptly. Two bites
  // through the lower layer expose hollows under the lip. Draw the whole sequence before
  // selecting samples so a nearer view never rolls a new set of breaks.
  const random = rng(0x1019ce + shape)
  const bite = Math.floor(random() * corners)
  const blocks = Array.from({ length: corners }, (_, i) => {
    const hollow = i === bite || i === (bite + Math.floor(corners / 2)) % corners
    return {
      foot: hollow ? 0.81 : 0.9 + random() * 0.078,
      depth: hollow ? 1.46 : T - random() * 0.48,
      split: 0.23 + random() * 0.54,
    }
  })
  // Keep the raised corner inside the outline even at the widest foot (0.978).
  const rake = blocks.map(() => random() * 0.04 - 0.02)
  for (let k = 0; k < corners; k++) {
    const next = (k + 1) % corners
    const a = blocks[k]
    const samples = [0, a.split - 0.08, a.split + 0.05, (a.split + 1) / 2]
    for (let j = 0; j < 4; j++) {
      const chip = random() ** 3, lip = random(), cut = random(), ledge = random()
      if (j % stride !== 0) continue
      const i = (4 * k + j) / stride
      const block = j < 2 ? k : next
      const { foot, depth } = blocks[block]
      const shelf = 1 - 0.016 * ledge
      const bevel = 0.07 + 0.32 * chip
      // Both ends of a block share a fracture plane. Trim its lower corners at
      // different heights and shear the joint sideways as it descends.
      const base = depth - bevel
      const joint = j === 0 ? 0 : (a.split - 0.5) * 0.28
      // (fraction of the outline, depth in metres). The sea cuts back under the snow.
      // The ledge below it projects again, then splits into partly submerged blocks.
      const section = [
        [0.997 - 0.003 * chip, 0],
        [1 - 0.033 * chip, 0.065 + 0.19 * lip],
        [0.997 - 0.039 * chip, 0.26 + 0.065 * ledge],
        [0.99 - 0.029 * cut, W - 0.17 + 0.07 * lip],
        [shelf, W - 0.065 + 0.1 * ledge],
        [shelf - 0.003, W + 0.1 + 0.08 * cut],
        [0.97 - 0.042 * cut, W + 0.21 + 0.07 * chip],
        [foot + rake[block], 0.84],
        [foot + rake[block] * bevel / (depth - 0.84), base],
        [foot - 0.012 - 0.026 * cut, depth - 0.6 * bevel],
      ]
      for (let r = 0; r < m; r++) {
        const [s, down] = section[rings[r]]
        const u = samples[j] + joint * Math.max(0, down - W) / (T - W)
        const x = poly[2 * k] * (1 - u) + poly[2 * next] * u
        const z = poly[2 * k + 1] * (1 - u) + poly[2 * next + 1] * u
        const v = 1 + r * n + i
        positions[v * 3] = x * s
        positions[v * 3 + 1] = -down
        positions[v * 3 + 2] = z * s
        bands[v * 2] = shape
        bands[v * 2 + 1] = s
      }
    }
  }
  const last = count - 1
  positions[last * 3 + 1] = -T
  bands[last * 2] = shape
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
  const normals = smoothNormals(positions, indices)
  // No side light across the flat cap, even when its rim meets a long far-build face.
  for (let i = 1; i <= n; i++) {
    normals[3 * i] = normals[3 * i + 2] = 0
    normals[3 * i + 1] = 1
  }
  // The snow rounds over the chipped shoulder. Keep that narrow bevel facing
  // the sky even where the cut below it recedes sharply under the snow.
  if (rings[1] === 1) for (let i = n + 1; i <= n * 2; i++) {
    const v = i * 3
    const x = normals[v], z = normals[v + 2]
    const y = Math.max(normals[v + 1], 0.025)
    const length = Math.hypot(x, y, z)
    normals[v] = x / length
    normals[v + 1] = y / length
    normals[v + 2] = z / length
  }
  return { positions, normals, bands, indices }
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
