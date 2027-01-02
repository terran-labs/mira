/**
 * Ice floes (#1019). Unit outline in x and z, metres in y. The instance supplies the radius.
 * The cap stays on the driving plane, with the sea at -FLOE_FREEBOARD. All three builds share
 * the broken edge's landmarks. Closer views resolve the smaller chips between them.
 */
import { drain, type SliceStep } from '../../../core/sliced'
import { rng } from '../noise'
import { FLOE_FREEBOARD, FLOE_THICKNESS, floeKeelDepth } from './plan'
import { FLOE_SHAPES, TONGUE_RADIUS, TONGUE_SHAPE, floeOutline } from './shape'
import { tongueFoot, tonguePieces, tongueSolid, type TonguePiece } from './tongue'

export const FLOE_LODS = 3
const W = FLOE_FREEBOARD, T = FLOE_THICKNESS
/** Added to the rim's share of the outline (floeBand) on the wall of a crack. */
export const CRACK = 2
/** Added to it on the snow at a crack's lip, so that it passes 1 there and nowhere else on top: over the last half metre the snow thins (material.ts). */
export const LIP = 0.09

// Each cross section runs from the snow to the underside. Even the far build keeps the
// cap, the wet shelf and the foot of each block. Only the near one resolves the undercut.
const PROFILES = [
  { stride: 1, rings: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] },
  { stride: 2, rings: [0, 1, 3, 4, 7, 8] },
  { stride: 4, rings: [0, 4, 8] },
] as const
/** A tongue's rubble up close: under a metre across, it has no undercut to show. */
const RUBBLE = { stride: 2, rings: [0, 1, 4, 8] } as const

/** The farthest any block of the wall stands back from the outline, as a share of the radius. */
const WALL_BACK = 0.028

export interface FloeMeshData {
  positions: Float32Array
  normals: Float32Array
  /** Pattern seed carried by the slab and fraction of the outline (0 middle, 1 rim, LIP more at a crack and CRACK more inside it). */
  bands: Float32Array
  indices: Uint32Array
  ranges: { start: number; count: number; radius: number }[]
}

// A straight chord of length L misses the curved ice by about L² / (8R).
// Allow for the diagonal as well as the radial step, with a little room for lean.
const CAP_STEP = 5.2 // metres at a drawn planet radius of 770 m
function capSteps(radius: number): number {
  return radius <= 7.2 ? 1 : Math.ceil(radius / CAP_STEP)
}

/** Lay rings along the convex outline. Inner rings need fewer vertices than the outside.
 * Split long sides as well as long spokes, including the last edge shared with the bevel.
 * The shorter diagonal between two rows keeps a long skinny triangle off the driving plane. */
function snowCap(pos: number[], band: number[], idx: number[], corners: number, n: number, steps: number) {
  const perSide = n / corners
  const length = (a: number, b: number) => Math.hypot(pos[a*3] - pos[b*3], pos[a*3+2] - pos[b*3+2])
  function add(x: number, z: number, share: number) {
    const v = pos.length / 3
    pos.push(x,0,z)
    band.push(band[0],share)
    return v
  }
  function span(row: number[], a: number, b: number, shoulder?: number) {
    const pieces = Math.ceil(length(a,b) * steps)
    let prev = a
    for (let i = 1; i <= pieces; i++) {
      const t = i / pieces
      const next = i === pieces ? b : add(
        pos[a*3]*(1-t) + pos[b*3]*t, pos[a*3+2]*(1-t) + pos[b*3+2]*t,
        band[a*2+1]*(1-t) + band[b*2+1]*t)
      row.push(next)
      if (shoulder !== undefined) idx.push(prev, next, shoulder)
      prev = next
    }
  }
  const point = (k: number) => 1 + k*perSide
  let inner = Array<number>(corners).fill(0)
  const rows = inner.map(() => [0])
  for (let r = 1; r <= steps; r++) {
    const outer = inner.map((_, k) => {
      const v = point(k), t = r / steps
      return r === steps ? v : add(pos[v*3]*t, pos[v*3+2]*t, band[v*2+1]*t)
    })
    for (let k = 0; k < corners; k++) {
      const a = rows[k], b = [outer[k]]
      if (r === steps) {
        for (let j = 0; j < perSide; j++) {
          const u = point(k)+j, v = u%n + 1
          span(b, u, v, u+n)
          idx.push(v, v+n, u+n)
        }
      } else span(b, outer[k], outer[(k+1)%corners])
      let i = 0, j = 0
      while (i+1 < a.length || j+1 < b.length) {
        if (j+1 === b.length || (i+1 < a.length && length(a[i+1],b[j]) < length(a[i],b[j+1]))) {
          idx.push(a[i],a[i+1],b[j])
          i++
        } else {
          idx.push(a[i],b[j+1],b[j])
          j++
        }
      }
      rows[k] = b
    }
    inner = outer
  }
}

// Each interval in the index buffer reuses the same walls. A draw can
// switch caps under load without constructing or uploading a new mesh.
export const CAP_RADII = [7.2, 10.4, 15.6, 20.8, 31.2, 41.6, 72.8]

/** Every build the game draws, by level of detail and then outline, as Floes takes them. One a piece. */
export function* floeBuildSteps(): Generator<SliceStep, FloeMeshData[]> {
  const builds: FloeMeshData[] = []
  for (let lod = 0; lod < FLOE_LODS; lod++) for (let shape = 0; shape < FLOE_SHAPES; shape++) {
    builds.push(buildFloeGeometry(shape, lod, CAP_RADII))
    yield
  }
  return builds
}
/** The same, all at once. */
export const floeBuilds = (): FloeMeshData[] => drain(floeBuildSteps())

/** Build one outline at one level of detail, for one size or for an instanced draw. A tongue is built of its pieces, in the one mesh. */
export function buildFloeGeometry(shape: number, lod: number, radius: number | readonly number[] = 40): FloeMeshData {
  if (shape !== TONGUE_SHAPE) return buildBlock(shape, lod, radius, floeOutline(shape))
  // From afar the rubble is too small to see.
  const pieces = tonguePieces().filter(p => lod < FLOE_LODS - 1 || p.tall === 1), parts = pieces.map(p => buildBlock(shape, p.tall < 1 ? lod + 1 : lod, radius, p.outline, p))
  const base = parts.map((_, k) => parts.slice(0, k).reduce((n, p) => n + p.positions.length / 3, 0))
  parts.forEach(({ positions: at }, k) => {
    const { x, z, lower, tiltX, tiltZ, tall } = pieces[k]
    for (let i = 0; i < at.length; i += 3) {
      at[i + 1] = at[i + 1] * tall - lower + (at[i] * tiltX + at[i + 2] * tiltZ) * TONGUE_RADIUS
      at[i] += x / TONGUE_RADIUS; at[i + 2] += z / TONGUE_RADIUS
    }
  })
  const indices: number[] = [], ranges = parts[0].ranges.map((range, r) => {
    const start = indices.length
    // The far build has one range for every size.
    parts.forEach((p, k) => { const { start: from, count } = p.ranges[Math.min(r, p.ranges.length - 1)]; for (let i = from; i < from + count; i++) indices.push(p.indices[i] + base[k]) })
    return { start, count: indices.length - start, radius: range.radius }
  })
  const all = (of: (p: FloeMeshData) => Float32Array): Float32Array => Float32Array.from(parts.flatMap(p => Array.from(of(p))))
  return { positions: all(p => p.positions), normals: all(p => p.normals), bands: all(p => p.bands), indices: Uint32Array.from(indices), ranges }
}

/** One block of ice inside the outline `poly`, which is seen whole from its middle. `piece`: the piece of a tongue it is. */
function buildBlock(shape: number, lod: number, radius: number | readonly number[], poly: Float32Array, piece?: TonguePiece): FloeMeshData {
  const level = Math.min(FLOE_LODS - 1, Math.max(0, lod | 0))
  const { stride, rings } = piece && piece.tall < 1 && level === 1 ? RUBBLE : PROFILES[level]
  const corners = poly.length / 2
  // Metres the wall goes on down below an ordinary slab's foot, `x` along the outline.
  const deeper = (x: number): number => piece?.tall === 1 ? tongueFoot(piece.x + x * TONGUE_RADIUS) - T : 0
  const n = corners * 4 / stride, m = rings.length
  const count = 2 + n * m
  const pos = Array<number>(count * 3).fill(0), band = Array<number>(count * 2).fill(0)
  band[0] = shape

  // A broken face holds its thickness for a stretch, then shears off abruptly; two bites are
  // thinner than the rest. Draw the whole sequence before selecting samples so a nearer view
  // never rolls a new set of breaks.
  // How far the wall stands back under the snow is a share of the radius, so it grows with the
  // slab: 1% is 10 cm on a small one and 40 cm on a giant. Keep every setback within WALL_BACK,
  // or a giant shows open water right up to its snow where its wall should be.
  const random = rng(0x1019ce + shape + (piece?.seed ?? 0))
  const bite = Math.floor(random() * corners)
  const blocks = Array.from({ length: corners }, (_, i) => {
    const hollow = i === bite || i === (bite + Math.floor(corners / 2)) % corners
    return {
      foot: hollow ? 1 - WALL_BACK : 0.984 - random() * 0.012,
      depth: hollow ? T - 0.42 : T - random() * 0.3,
      split: 0.23 + random() * 0.54,
    }
  })
  // Keep the raised corner inside the outline even at the widest foot (0.984).
  const rake = blocks.map(() => random() * 0.012 - 0.006)
  // Seen along the ice, a corner of the outline is an angle in the slab's end. Bow the snow's shoulder
  // and the wall out between the corners, so each turns through half as much. The flat snow keeps to the
  // outline: that is what carries a tyre, no less and no more. A tongue's corners are breaks, and stay sharp.
  const bow = Array.from({ length: corners }, (_, k) => {
    if (piece) return 0
    const p = (k + corners - 1) % corners, q = (k + 1) % corners
    const ax = poly[2 * k] - poly[2 * p], az = poly[2 * k + 1] - poly[2 * p + 1], bx = poly[2 * q] - poly[2 * k], bz = poly[2 * q + 1] - poly[2 * k + 1]
    // The tangent of half the turn.
    return (ax * bz - az * bx) / (Math.hypot(ax, az) * Math.hypot(bx, bz) + ax * bx + az * bz)
  })
  for (let k = 0; k < corners; k++) {
    const next = (k + 1) % corners
    const a = blocks[k]
    const samples = [0, a.split - 0.08, a.split + 0.05, (a.split + 1) / 2]
    for (let j = 0; j < 4; j++) {
      // The lip of a crack is sheer: a chip there would show a tyre hanging over it.
      const crack = piece?.crack[k] ?? false, chip = random() ** 3 * (crack ? 0.1 : 1), lip = random(), cut = random(), ledge = random()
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
        // Keep the chips inside the outline but beyond the driving surface,
        // even at the largest radius (42 mm inset at 70 m).
        [1 - 0.0003 * (1 + chip), 0],
        [1 - 0.033 * chip, 0.065 + 0.19 * lip],
        [0.997 - 0.039 * chip, 0.26 + 0.065 * ledge],
        [0.99 - 0.012 * cut, W - 0.17 + 0.07 * lip],
        [shelf, W - 0.065 + 0.1 * ledge],
        [shelf - 0.003, W + 0.1 + 0.08 * cut],
        [0.98 - 0.008 * cut, W + 0.21 + 0.07 * chip],
        [foot + rake[block], 0.84],
        [foot + rake[block] * bevel / (depth - 0.84), base],
        [foot - 0.004 - 0.01 * cut, depth - 0.6 * bevel],
      ]
      for (let r = 0; r < m; r++) {
        const [s, down] = section[rings[r]]
        const u = samples[j] + joint * Math.max(0, down - W) / (T - W)
        const out = rings[r] === 0 ? 0 : u * (1 - u) * (bow[k] * (1 - u) + bow[next] * u)
        const x = poly[2 * k] * (1 - u) + poly[2 * next] * u + (poly[2 * next + 1] - poly[2 * k + 1]) * out
        const z = poly[2 * k + 1] * (1 - u) + poly[2 * next + 1] * u - (poly[2 * next] - poly[2 * k]) * out
        const v = 1 + r * n + i
        pos[v * 3] = x * s
        pos[v * 3 + 1] = -down - (rings[r] > 7 ? deeper(x) : 0)
        pos[v * 3 + 2] = z * s
        band[v * 2] = shape
        // Under the lip of a crack it is dark (material.ts).
        band[v * 2 + 1] = crack ? s + (r > 0 ? CRACK : LIP) : s
      }
    }
  }
  const last = count - 1
  pos[last * 3 + 1] = -T - deeper(0)
  band[last * 2] = shape
  const sides: number[] = [], perSide = n / corners, wet = rings.indexOf(4)
  const wall = (from: number, to: number, i: number, j: number): void => {
    const a = 1 + from * n + i, b = 1 + from * n + j, c = 1 + to * n + i, d = 1 + to * n + j
    sides.push(a, b, c, b, d, c)
  }
  const crackAt = (i: number): boolean => piece?.crack[Math.floor(i / perSide)] ?? false
  for (let r = 1; r + 1 < m; r++) for (let i = 0; i < n; i++) if (!crackAt(i)) wall(r, r + 1, i, (i + 1) % n)
  // A hand wide and dark from the lip down, a crack shows none of that: a plain wall to the waterline, and a plainer one to the foot.
  for (let i = 0; i < n; i++) if (crackAt(i)) {
    if (wet > 1) wall(1, wet, i, (i + 1) % n)
    if (i % perSide === 0) wall(wet, m - 1, i, (i + perSide) % n)
  }
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; sides.push(last, 1 + (m - 1) * n + i, 1 + (m - 1) * n + j) }
  const idx: number[] = []
  // A piece's share of the circle round its tongue: small ones need fewer rings.
  const size = piece ? Math.max(...piece.outline.map((v, i, o) => i % 2 ? 0 : Math.hypot(v, o[i + 1]))) : 1
  const radii = level === 2 ? [Infinity] : typeof radius === 'number' ? [radius] : radius
  const ranges = radii.map(r => {
    const start = idx.length
    snowCap(pos, band, idx, corners, n, level === 2 ? 1 : capSteps(r * size))
    idx.push(...sides)
    return { start, count: idx.length - start, radius: r }
  })
  const positions = Float32Array.from(pos), bands = Float32Array.from(band)
  const indices = Uint32Array.from(idx)
  const normals = smoothNormals(positions, indices.subarray(0, ranges[0].count))
  // No side light across the flat cap, even when its rim meets a long far-build face.
  for (let i = 0; i < pos.length/3; i++) {
    if (pos[i*3+1] !== 0) continue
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
  return { positions, normals, bands, indices, ranges }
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
 * under the waterline: the body of the ice, and the rim anything meets from the side. A tongue has one to a plate and to each heap of rubble.
 * Both have sea ice's friction.
 *
 * `keel`: from the waterline down, drawn in, and hanging to a point under the middle, so the whole
 * underside is a shallow cone rising toward the rim at about 7 degrees. It has no friction at all:
 * wet ice under water. Anything buoyant that comes up under a floe is pressed against a slope it
 * cannot grip and slides out to the rim by its own buoyancy, so nothing can be held under a slab.
 */
export function floeSolid(shape: number, radius: number): { top: Float32Array; topIndices: Uint32Array; slab: Float32Array[]; keel: Float32Array } {
  if (shape === TONGUE_SHAPE) return tongueSolid(UNDER_TOP, TOP_INSET)
  const o = floeOutline(shape), n = o.length / 2, inner = 1 - TOP_INSET / radius
  const top = new Float32Array(n * 3), slab = new Float32Array(n * 6), keel = new Float32Array(n * 6 + 3)
  for (let i = 0; i < n; i++) {
    const x = o[i * 2] * radius, z = o[i * 2 + 1] * radius
    top.set([x * inner, 0, z * inner], i * 3)
    slab.set([x, -UNDER_TOP, z, x, -(W + 0.45), z], i * 6)
    keel.set([x * 0.99, -(W + 0.4), z * 0.99, x * 0.8, -T, z * 0.8], i * 6)
  }
  keel.set([0, -floeKeelDepth(radius), 0], n * 6)
  return { top, topIndices: Uint32Array.from(faceUp(n)), slab: [slab], keel }
}

/** A convex face of `n` corners cut into strips from one side to the other, facing up, wound as the drawn top is. */
function faceUp(n: number): number[] {
  const idx: number[] = []
  for (let a = 0, b = n - 1; b - a >= 2; a++, b--) {
    idx.push(a, b, a + 1)
    if (b - a > 2) idx.push(a + 1, b, b - 1)
  }
  return idx
}
