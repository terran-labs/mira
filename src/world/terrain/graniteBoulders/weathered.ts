import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three/webgpu'
import { rng, smoothstep } from '../noise'

/**
 * Weathered Sierra granite (#821). Granite boulders are corestones: blocks cut by joints whose
 * corners and edges have rotted away underground, then peeled in curved sheets once exposed. So
 * every form here starts as a closed rounded mass, never as intersected planes, and carries:
 * - a rounded joint-block body (a superellipsoid, so faces bow and corners are round),
 * - lumps at three scales of seeded 3D noise,
 * - exfoliation shells: curved sheets peeled back from the crown, each a softened step,
 * - spalled hollows: shallow dished scars with broken rims,
 * - joint cracks and, on the twin and cleft forms, a deep split from the crown down.
 * Talus (forms 6 and 7) is built the other way round, from the block inward: fresh rockfall below a
 * headwall is an angular joint-bounded block (a tabular slab, a wedge), its edges worn to a small
 * radius and its faces rough. So it starts as a convex polytope of joint planes, rounds the edges
 * with a bevel near 7 percent of its size, then displaces each face at three scales (a broad bow,
 * centimetre spall steps, a fine grain) so no patch stays coplanar while corners and straight
 * runs still read in the silhouette.
 * Nothing in it is flat: the owner, 23 December 2026, on a faceted boulder in Valneos Alpine:
 * "Why are we using poly art rock boulder styling here?"
 *
 * Every level samples the same continuous surface on a geodesic sphere, so a coarse level's
 * vertices lie on the fine level's surface and one transform (taken from a dense reference)
 * scales them all alike. The finest level is also the collider (ShoreBoulders.colliderShape).
 */

/** Shore ledge, sheet, block, twin, moraine, cleft, scree plate and talus wedge. */
export type GraniteForm = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7

/** Geodesic frequency per level: 20 f^2 triangles. Debris (cobbles, scree chips) is lighter. */
export const GRANITE_FREQUENCY: Record<number, number> = { 3: 5, 1: 3, 0: 2 }
export const DEBRIS_FREQUENCY: Record<number, number> = { 1: 2, 0: 1 }

/** Continuous ranges per form: [min, max] for each seeded parameter. */
interface FormRange {
  round: [number, number] // superellipsoid exponent: 2 is a sphere, 4 a soft box
  height: [number, number] // crown above the centre, before normalising
  long: [number, number] // length against width
  lump: [number, number] // lump amplitude
  shells: number // exfoliation sheets on the crown
  spalls: number // spalled hollows
  split: [number, number] // depth of a crown-down split (0: a fine crack only)
  taper: [number, number] // a wedge narrowing along its length
  block?: 'slab' | 'wedge' // talus: a joint-bounded polytope instead of a rounded mass
  rough?: [number, number] // relief on a block face, as a share of the radius
}
const FORMS: Record<GraniteForm, FormRange> = {
  0: { round: [2.4, 3.0], height: [0.76, 0.86], long: [1.05, 1.3], lump: [0.07, 0.1], shells: 2, spalls: 2, split: [0, 0], taper: [0, 0.08] },
  1: { round: [2.4, 2.9], height: [0.66, 0.76], long: [1.1, 1.4], lump: [0.05, 0.08], shells: 3, spalls: 1, split: [0, 0], taper: [0, 0.05] },
  2: { round: [2.5, 2.9], height: [0.92, 1.02], long: [1.0, 1.2], lump: [0.06, 0.09], shells: 1, spalls: 3, split: [0, 0], taper: [0, 0.06] },
  3: { round: [2.5, 3.0], height: [0.88, 0.96], long: [1.15, 1.35], lump: [0.06, 0.09], shells: 1, spalls: 2, split: [0.34, 0.42], taper: [0, 0.05] },
  4: { round: [2.2, 2.6], height: [0.74, 0.82], long: [1.0, 1.2], lump: [0.08, 0.11], shells: 2, spalls: 2, split: [0, 0], taper: [0, 0.06] },
  5: { round: [2.3, 2.7], height: [0.88, 0.96], long: [1.05, 1.25], lump: [0.07, 0.1], shells: 1, spalls: 2, split: [0.28, 0.36], taper: [0, 0.06] },
  6: { round: [2, 2], height: [0.56, 0.64], long: [1.3, 1.5], lump: [0, 0], shells: 0, spalls: 0, split: [0, 0], taper: [0, 0], block: 'slab', rough: [0.036, 0.042] },
  7: { round: [2, 2], height: [0.8, 0.9], long: [1.25, 1.45], lump: [0, 0], shells: 0, spalls: 0, split: [0, 0], taper: [0, 0], block: 'wedge', rough: [0.036, 0.042] },
}

export interface GraniteShape {
  round: number; height: number; long: number; lump: number; taper: number
  shells: { axis: Vector3; at: number; depth: number }[]
  spalls: { at: Vector3; size: number; depth: number }[]
  crack: { normal: Vector3; offset: number; depth: number; width: number }
  /** Talus: the joint planes of the block (outward normal, distance from the centre). Empty otherwise. */
  cuts: { normal: Vector3; offset: number; spall?: { dir: Vector3; at: number; depth: number } }[]
  rough: number
  seed: number
  // Joint frame for the shader's painted veins (surface.ts reads aStoneJoint.xy).
  dip: number; tilt: number; lean: number
}

const range = (r: () => number, [a, b]: [number, number]) => a + (b - a) * r()

/**
 * Small stones: `true` is a rounded river or shore cobble; `'chip'` is a talus chip, the same
 * small stone broken from a block along joint planes (#821).
 */
export type Debris = boolean | 'chip'

/** A form's seeded shape. `debris` stones are small: rounder and plainer, or broken chips. */
export function graniteShape(form: GraniteForm, debris: Debris = false): GraniteShape {
  const f = FORMS[form]
  const seed = 821 + form * 37 + (debris ? 1000 : 0)
  const r = rng(seed)
  const unit = () => new Vector3(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1).normalize()
  const shells: GraniteShape['shells'] = []
  for (let i = 0; i < (debris ? 0 : f.shells); i++) {
    // Sheets peel from the crown, leaning a little off vertical.
    const axis = new Vector3(r() - 0.5, 2.2, r() - 0.5).normalize()
    shells.push({ axis, at: 0.42 + 0.17 * i + r() * 0.08, depth: 0.028 + r() * 0.02 })
  }
  const spalls: GraniteShape['spalls'] = []
  for (let i = 0; i < (debris ? 1 : f.spalls); i++) {
    // Shoulders and sides, where freeze and thaw pry flakes off.
    const at = new Vector3(r() * 2 - 1, r() * 0.9 - 0.1, r() * 2 - 1).normalize()
    spalls.push({ at, size: 0.38 + r() * 0.22, depth: 0.05 + r() * 0.04 })
  }
  const crackDir = new Vector3(1, (r() - 0.5) * 0.5, (r() - 0.5) * 0.8).normalize()
  const split = debris ? 0 : range(r, f.split)
  const shape: GraniteShape = {
    round: debris ? 2.3 + r() * 0.4 : range(r, f.round),
    height: debris ? 0.7 + r() * 0.2 : range(r, f.height),
    long: debris ? 1 + r() * 0.25 : range(r, f.long),
    lump: debris ? 0.06 : range(r, f.lump),
    taper: debris ? 0 : range(r, f.taper),
    shells, spalls,
    crack: split > 0
      ? { normal: crackDir, offset: (r() - 0.5) * 0.2, depth: split, width: 0.26 }
      : { normal: crackDir, offset: (r() - 0.5) * 0.5, depth: debris ? 0 : 0.035, width: 0.09 },
    cuts: [], rough: 0,
    seed,
    dip: (r() - 0.5) * 0.6, tilt: (r() - 0.5) * 0.4, lean: (r() - 0.5) * 0.5,
  }
  // A chip takes the cobble's seeded proportions (same draws, so cobbles stay unchanged) and then
  // the slab's joint planes, from the separate stream below.
  const chip = debris === 'chip'
  if (f.block && (!debris || chip)) {
    // Joint planes, from their own stream so the rounded forms keep their shapes: a box out of
    // square (joints are never quite orthogonal), then oblique joints that knock off corners.
    // A slab is wide and thin; a wedge's crown falls away along its length.
    const q = rng(seed + 7), { height, long } = shape
    shape.rough = range(q, f.rough ?? [0.03, 0.03])
    const j = () => (q() - 0.5) * 0.16
    const add = (x: number, y: number, z: number, o: number) => shape.cuts.push({ normal: new Vector3(x, y, z).normalize(), offset: o })
    const wedge = f.block === 'wedge'
    add(j() + (wedge ? 0.5 : 0), 1, j(), height * (wedge ? 0.92 : 1))
    add(j(), -1, j(), 0.85)
    add(1, j(), j(), long * (wedge ? 0.92 : 1)); add(-1, j(), j(), long * (0.92 + q() * 0.08))
    add(j(), j(), 1, 0.9 + q() * 0.08); add(j(), j(), -1, 0.86 + q() * 0.08)
    for (let i = 0; i < (wedge ? 3 : 4); i++) {
      const az = (i / (wedge ? 3 : 4) + 0.12 + q() * 0.12) * Math.PI * 2
      add(Math.cos(az) * long, (q() - 0.3) * 0.9, Math.sin(az), (wedge ? 1.02 : 0.98) + q() * 0.1)
    }
    // A wedge's thick butt end breaks off along a joint that dips back from its crown.
    if (wedge) add(-1, 0.7, (q() - 0.5) * 0.4, long * 0.88)
    // Large blocks only (chips keep their shape): break up the broad faces so no single plane
    // spans a whole side (#821 follow-up). Drawn after every earlier value, so nothing above moves.
    if (!debris) blockFaces(shape, q, wedge)
  }
  return shape
}

/** Which macro relief breaks a large talus block's faces (#821 follow-up, three variants for review). */
export const TALUS_FACES: 'a' | 'b' | 'c' = 'a'

function blockFaces(shape: GraniteShape, q: () => number, wedge: boolean) {
  const { height, long } = shape
  const add = (n: Vector3, o: number) => { shape.cuts.push({ normal: n.normalize(), offset: o }) }
  if (TALUS_FACES === 'a') {
    // Knocked-off corners: two deep corner breaks and one vertical edge, so a face's outline is
    // never a rectangle.
    for (let i = 0; i < 4; i++) {
      // Corners alternate sides so each broad face loses at least one; two are crown corners.
      const sx = q() < 0.5 ? -1 : 1, sz = i % 2 ? -1 : 1, up = i < 2 ? 0.55 + q() * 0.4 : (q() - 0.5) * 0.3
      const corner = new Vector3(sx * long * 0.95, i < 2 ? height : 0.1, sz * 0.92)
      const n = new Vector3(sx * (0.7 + q() * 0.6), up, sz * (0.7 + q() * 0.6)).normalize()
      add(n, corner.dot(n) * (0.69 + q() * 0.07))
    }
  } else if (TALUS_FACES === 'b') {
    // Stepped spalls: each side and the crown break across one ragged riser into a sheet set back
    // by a few percent of the block.
    for (const c of shape.cuts) {
      if (c.normal.y < -0.5) continue
      const t = Math.abs(c.normal.y) > 0.7 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)
      const dir = t.addScaledVector(c.normal, -t.dot(c.normal)).normalize()
        .applyAxisAngle(c.normal, (q() - 0.5) * 2.4)
      c.spall = { dir, at: 0.05 + q() * 0.3, depth: 0.09 + q() * 0.05 }
    }
  } else {
    // A second joint set: each long side becomes two planes meeting along a softened ridge.
    const sides = shape.cuts.slice(2, 6)
    for (const c of sides) {
      const axis = new Vector3(0, 1, 0).applyAxisAngle(c.normal, (q() - 0.5) * 2.6)
      const tilt = 0.26 + q() * 0.1
      const a = c.normal.clone().applyAxisAngle(axis, tilt), b = c.normal.clone().applyAxisAngle(axis, -tilt)
      c.normal.copy(a)
      add(b, c.offset * (0.97 + q() * 0.05))
    }
  }
  void wedge
}

// Seeded 3D gradient noise, about -1 to 1. Small and self-contained: the module builds its
// shapes once per world, on the main thread, from a few thousand samples.
function gradientNoise(seed: number) {
  const perm = new Uint8Array(512), r = rng(seed)
  const p = Array.from({ length: 256 }, (_, i) => i)
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]] }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255]
  const g = (h: number, x: number, y: number, z: number) => {
    const k = h & 15, u = k < 8 ? x : y, v = k < 4 ? y : k === 12 || k === 14 ? x : z
    return ((k & 1) ? -u : u) + ((k & 2) ? -v : v)
  }
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)
  return (x: number, y: number, z: number) => {
    const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z)
    x -= X; y -= Y; z -= Z
    const xi = X & 255, yi = Y & 255, zi = Z & 255
    const u = fade(x), v = fade(y), w = fade(z)
    const a = perm[xi] + yi, aa = perm[a] + zi, ab = perm[a + 1] + zi
    const b = perm[xi + 1] + yi, ba = perm[b] + zi, bb = perm[b + 1] + zi
    const l = (t: number, p0: number, p1: number) => p0 + t * (p1 - p0)
    return l(w, l(v, l(u, g(perm[aa], x, y, z), g(perm[ba], x - 1, y, z)), l(u, g(perm[ab], x, y - 1, z), g(perm[bb], x - 1, y - 1, z))),
      l(v, l(u, g(perm[aa + 1], x, y, z - 1), g(perm[ba + 1], x - 1, y, z - 1)), l(u, g(perm[ab + 1], x, y - 1, z - 1), g(perm[bb + 1], x - 1, y - 1, z - 1))))
  }
}

/** The surface along a unit direction: a point and how sheltered it is (1 open, lower in cracks and scars). */
function surfaceAt(shape: GraniteShape, noise: (x: number, y: number, z: number) => number, d: Vector3, out: Vector3): number {
  if (shape.cuts.length) return blockAt(shape, noise, d, out)
  const { round: p, height, long, lump, taper } = shape
  // Superellipsoid radius along d, with axes (long, height, 1). Bowed faces, round corners.
  const ax = long, ay = height, az = 1
  const r0 = Math.pow(Math.abs(d.x / ax) ** p + Math.abs(d.y / ay) ** p + Math.abs(d.z / az) ** p, -1 / p)
  // Warp the noise domain a little so lumps do not line up with the axes.
  const wx = d.x + 0.18 * noise(d.x * 1.3 + 7, d.y * 1.3, d.z * 1.3)
  const wy = d.y + 0.18 * noise(d.x * 1.3, d.y * 1.3 + 7, d.z * 1.3)
  const wz = d.z + 0.18 * noise(d.x * 1.3, d.y * 1.3, d.z * 1.3 + 7)
  let r = r0 * (1 + lump * noise(wx * 1.7, wy * 1.7, wz * 1.7) + lump * 0.45 * noise(wx * 3.6 + 3, wy * 3.6, wz * 3.6)
    + lump * 0.18 * noise(wx * 8.1, wy * 8.1 + 5, wz * 8.1))
  let shade = 1
  // Exfoliation: past each sheet's edge the crown sits one sheet lower. A ragged, softened step.
  for (const s of shape.shells) {
    const along = d.dot(s.axis) + 0.07 * noise(d.x * 3.1 + 11, d.y * 3.1, d.z * 3.1)
    const peel = smoothstep(s.at - 0.035, s.at + 0.035, along)
    r -= s.depth * peel
    shade -= 0.12 * peel * (1 - smoothstep(s.at + 0.035, s.at + 0.12, along))
  }
  // Spalled hollows: a dished scar, deepest at its middle, with a broken rim.
  for (const s of shape.spalls) {
    const c = Math.acos(Math.min(1, Math.max(-1, d.dot(s.at)))) / s.size
      + 0.12 * noise(d.x * 4.3, d.y * 4.3 + 13, d.z * 4.3)
    if (c < 1) {
      const dish = (1 - smoothstep(0.62, 1, c)) * (0.75 + 0.25 * (1 - c * c))
      r -= s.depth * dish
      shade -= 0.3 * dish
    }
  }
  // A joint crack from the crown, closing downwards. The twin and cleft forms split deep.
  const k = shape.crack
  if (k.depth > 0) {
    const across = d.dot(k.normal) - k.offset + 0.05 * noise(d.x * 2.7 + 17, d.y * 2.7, d.z * 2.7)
    const groove = (1 - smoothstep(0, k.width, Math.abs(across))) * smoothstep(-0.5, 0.25, d.y)
    r -= k.depth * groove * groove
    shade -= 0.75 * groove
  }
  out.copy(d).multiplyScalar(r)
  // A wedge narrows along its length; the lower flank flares a little into the ground it sits in.
  out.z *= 1 - taper * (d.x * 0.5 + 0.5)
  const flare = 1 + 0.08 * smoothstep(-0.1, -0.7, d.y)
  out.x *= flare
  out.z *= flare
  return Math.max(0.22, shade)
}

/** Bevel of a talus block's edges, in units of its half size: about 7 percent of the piece. */
const BEVEL = 0.085

/**
 * A talus block along unit direction d: the radius to the nearest joint plane, the planes joined
 * by a smooth minimum (the worn edge), then relief at three scales on every face. Returns shelter.
 */
function blockAt(shape: GraniteShape, noise: (x: number, y: number, z: number) => number, d: Vector3, out: Vector3): number {
  const rough = shape.rough
  let r = Infinity, shade = 1
  shape.cuts.forEach((c, i) => {
    const facing = d.dot(c.normal)
    if (facing <= 0.04) return
    // Relief is sampled at the point on the face, not by direction, so its scale stays even out
    // to the face's far corners (a flat face is stretched in direction space away from its centre).
    const base = c.offset / facing, x = d.x * base, y = d.y * base, z = d.z * base
    // Broad bow: a face swells a little at its middle. Spall steps: each face breaks across ragged
    // risers into offset sheets a few centimetres apart.
    const bow = rough * 5 * facing * facing * (0.7 + 0.3 * noise(x * 1.1 + i * 2.1, y * 1.1, z * 1.1 + 7))
    const step = rough * (1.2 * smoothstep(-0.2, 0.2, noise(x * 2.2 + i * 5.3, y * 2.2 + 41, z * 2.2 - i * 3.1))
      + 0.8 * smoothstep(-0.16, 0.16, noise(x * 3.4 - i * 2.9, y * 3.4, z * 3.4 + 43)))
    let ri = base + bow - step
    if (c.spall) {
      // A spall: past a ragged riser across the face the rock stands one sheet lower.
      const u = x * c.spall.dir.x + y * c.spall.dir.y + z * c.spall.dir.z - c.spall.at
      ri -= c.spall.depth * smoothstep(-0.05, 0.05, u + 0.12 * noise(x * 1.7 + i, y * 1.7 - 9, z * 1.7 + 3)) * (1 + 0.9 * Math.max(0, u))
    }
    if (r === Infinity) { r = ri; return }
    const h = Math.max(0, Math.min(1, 0.5 + 0.5 * (ri - r) / BEVEL))
    r = ri * (1 - h) + r * h - BEVEL * h * (1 - h)
  })
  // Grain everywhere at the surface point, three octaves from hand-span to fingertip: rough rock.
  const x = d.x * r, y = d.y * r, z = d.z * r
  r *= 1 + rough * (1.25 * noise(x * 2.8 + 47, y * 2.8, z * 2.8 - 5) + 0.9 * noise(x * 6.2 + 31, y * 6.2, z * 6.2) + 0.35 * noise(x * 12.5, y * 12.5 + 37, z * 12.5))
  out.copy(d).multiplyScalar(r)
  // Shelter: lower in the hollow behind a step, for the shader's contact shade.
  shade -= 0.15 * Math.max(0, 0.5 - Math.abs(noise(d.x * 2.4 + 41, d.y * 2.4, d.z * 2.4)))
  return Math.max(0.22, shade)
}

/** Unit-sphere geodesic: icosahedron faces split f times, vertices shared across edges. */
function geodesic(f: number): { dirs: Vector3[]; tris: number[] } {
  const t = (1 + Math.sqrt(5)) / 2
  const v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]]
    .map(([x, y, z]) => new Vector3(x, y, z))
  const faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]]
  const dirs: Vector3[] = [], tris: number[] = [], index = new Map<string, number>()
  const id = (p: Vector3) => {
    const n = p.clone().normalize()
    const key = `${Math.round(n.x * 1e6)},${Math.round(n.y * 1e6)},${Math.round(n.z * 1e6)}`
    let i = index.get(key)
    if (i === undefined) { i = dirs.push(n) - 1; index.set(key, i) }
    return i
  }
  for (const [a, b, c] of faces) {
    const A = v[a], B = v[b], C = v[c]
    const at = (i: number, j: number) => id(new Vector3().addScaledVector(A, (f - i - j) / f).addScaledVector(B, i / f).addScaledVector(C, j / f))
    for (let i = 0; i < f; i++) for (let j = 0; j < f - i; j++) {
      tris.push(at(i, j), at(i + 1, j), at(i, j + 1))
      if (j < f - i - 1) tris.push(at(i + 1, j), at(i + 1, j + 1), at(i, j + 1))
    }
  }
  return { dirs, tris }
}

const frames = new Map<number, { reach: number; low: number; high: number }>()
/** One transform for every level of a shape, from a dense reference, so the levels agree. */
function frameFor(shape: GraniteShape, noise: ReturnType<typeof gradientNoise>) {
  // A talus chip shares its cobble's seed but not its shape, so the key carries the joint planes.
  const key = shape.seed * 2 + (shape.cuts.length ? 1 : 0)
  let f = frames.get(key)
  if (f) return f
  const { dirs } = geodesic(12), p = new Vector3()
  let reach = 0, low = Infinity, high = -Infinity
  for (const d of dirs) {
    surfaceAt(shape, noise, d, p)
    reach = Math.max(reach, Math.hypot(p.x, p.z)); low = Math.min(low, p.y); high = Math.max(high, p.y)
  }
  f = { reach, low, high }
  frames.set(key, f)
  return f
}

/** Rim the horizontal reach to this, as the fractured blocks did (shoreBoulderLayout SHORE_STONE_REACH). */
const REACH = 1.035
/** The buried underside, in units of the instance's height scale: the stone's base sits well below its seat. */
const BASE = -0.85

/**
 * One level of a weathered granite form. Indexed, closed and two-manifold, with smooth normals,
 * `aStoneAo` (contact shade) and `aStoneJoint` (joint frame, rim wear, shelter) for surface.ts.
 */
export function weatheredGranite(form: GraniteForm, detail: number, debris: Debris = false): BufferGeometry {
  const shape = graniteShape(form, debris)
  const noise = gradientNoise(shape.seed)
  const frame = frameFor(shape, noise)
  const freq = (debris ? DEBRIS_FREQUENCY : GRANITE_FREQUENCY)[detail] ?? (debris ? 2 : 3)
  const { dirs, tris } = geodesic(freq)
  const top = shape.height
  const sXZ = REACH / frame.reach
  const sY = (top - BASE) / (frame.high - frame.low)
  const pos = new Float32Array(dirs.length * 3), shelter = new Float32Array(dirs.length)
  const p = new Vector3()
  dirs.forEach((d, i) => {
    shelter[i] = surfaceAt(shape, noise, d, p)
    pos[i * 3] = p.x * sXZ
    pos[i * 3 + 1] = BASE + (p.y - frame.low) * sY
    pos[i * 3 + 2] = p.z * sXZ
  })
  const geometry = new BufferGeometry()
  geometry.setIndex(tris)
  geometry.setAttribute('position', new Float32BufferAttribute(pos, 3))
  geometry.computeVertexNormals()
  const normals = geometry.getAttribute('normal')
  // Convexity for rim wear: how far a vertex stands out from its ring along its own normal.
  const sum = new Float32Array(dirs.length * 3), count = new Float32Array(dirs.length), edge = new Float32Array(dirs.length)
  for (let t = 0; t < tris.length; t += 3) for (let j = 0; j < 3; j++) {
    const a = tris[t + j], b = tris[t + (j + 1) % 3]
    for (const [u, v] of [[a, b], [b, a]]) {
      sum[u * 3] += pos[v * 3]; sum[u * 3 + 1] += pos[v * 3 + 1]; sum[u * 3 + 2] += pos[v * 3 + 2]
      count[u]++
      edge[u] += Math.hypot(pos[v * 3] - pos[u * 3], pos[v * 3 + 1] - pos[u * 3 + 1], pos[v * 3 + 2] - pos[u * 3 + 2])
    }
  }
  const ao = new Float32Array(dirs.length), joint = new Float32Array(dirs.length * 4)
  const { dip, tilt, lean } = shape
  for (let i = 0; i < dirs.length; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2]
    const n = count[i] || 1
    const out = (x - sum[i * 3] / n) * normals.getX(i) + (y - sum[i * 3 + 1] / n) * normals.getY(i) + (z - sum[i * 3 + 2] / n) * normals.getZ(i)
    const rim = smoothstep(0.02, 0.12, out / (edge[i] / n || 1))
    joint.set([x + lean * y + 0.07 * z, dip * x + y + tilt * z, rim, shelter[i]], i * 4)
    ao[i] = shelter[i] * smoothstep(-0.29, 0.41, y)
  }
  geometry.setAttribute('aStoneAo', new Float32BufferAttribute(ao, 1))
  geometry.setAttribute('aStoneJoint', new Float32BufferAttribute(joint, 4))
  geometry.computeBoundingSphere()
  return geometry
}
