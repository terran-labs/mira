/**
 * Whale shark bodies (issue #717), generated: one smooth welded body per level of detail.
 *
 * A unit shark: nose at z = +0.5, tail fork at z = -0.5, length 1 (the shader scales by each
 * animal's length). Forward is +z and up is +y, so the shark's own right is -x and local +x is
 * its left; `pose.ts` (`anchorOf`) and the shader use the same frame.
 *
 * The silhouette of a real whale shark: a broad, flat head with a wide mouth straight across
 * its front; three ridges running down each side of the back; a tall first dorsal fin, a small
 * second; long sickle pectorals; a tall crescent tail whose upper lobe is longer than the lower.
 * Normals are welded and smooth everywhere (docs/ART-STYLE.md section 4: marine life is never
 * faceted).
 *
 * Each vertex carries `sharkSurf` (along 0 nose..1 tail fork, around 0..1 from the top round
 * the right side, part, span):
 *   part 0 body, 1 fin, 2 tail; span is how far out along a fin (0 at its root, 1 at its tip).
 * Negative span gives the depth of the mouth and gill creases. Skinning moves the vertices
 * and normals together. The spot pattern stays in the bind frame.
 */
import * as THREE from 'three/webgpu'
import { weightShark } from './rig'

export interface SharkLod {
  /** Rings along the body and segments round it. */
  rings: readonly number[]
  segments: number
  /** Segments along a fin and across it; 0 keeps the outline alone. */
  finAlong: number
  finAcross: number
}

// Tight loops turn the lips inward. Between the cheek and the shoulder,
// alternate ridges and troughs follow the five gill slits.
const NEAR = [
  0, .0018, .004, .008, .014, .022, .032, .045, .051, .057, .063, .068, .078, .088, .101, .118, .137, .157,
  .165, .173, .181, .189, .197, .205, .213, .221, .229, .237, .245, .255, .27, .286, .301,
  .32, .34, .362, .385, .409, .432, .46, .487, .514, .54, .567, .596, .626, .657, .687,
  .716, .745, .773, .8, .824, .848, .869, .891, .913, .935, .954, .972, .985, .995, 1,
]
const MIDDLE = [0, .014, .057, .085, .14, .204, .27, .36, .46, .55, .65, .74, .82, .89, .946, 1]
const FAR = [0, .057, .265, .54, .828, 1]

/** Discrete levels of detail: near, mid, far. Triangle counts are held by a test. */
export const SHARK_LODS: readonly SharkLod[] = [
  { rings: NEAR, segments: 32, finAlong: 10, finAcross: 8 },
  { rings: MIDDLE, segments: 12, finAlong: 4, finAcross: 2 },
  { rings: FAR, segments: 6, finAlong: 0, finAcross: 0 },
]
export const SHARK_LOD_TRIANGLE_BUDGET = [6000, 576, 92] as const

/** Body half-width and half-height (fractions of length) at `a` along it, 0 nose to 1 tail fork. */
export function bodySection(a: number, build = 0): { w: number; h: number; lift: number } {
  // Builds: 0 true to life, 1 long and elegant, 2 heavy.
  const headW = build === 1 ? 0.092 : build === 2 ? 0.165 : 0.125
  const bodyH = build === 1 ? 0.052 : build === 2 ? 0.086 : 0.07
  const nose = Math.min(1, a / 0.045)
  const round = Math.sqrt(Math.max(0, nose * (2 - nose)))
  // Width: the broad head carries right back to the gills, then the body tapers to a slim peduncle.
  const taper = a < 0.3 ? 1 : a < 0.86 ? 1 - 0.83 * smooth01((a - 0.3) / 0.56) : 0.17 - 0.12 * smooth01((a - 0.86) / 0.14)
  const w = headW * round * taper * (1 + 0.08 * bump(a, 0.28, 0.14))
  // Height: low and flat at the head, rising to the dorsal hump, falling away to the tail.
  const rise = 0.55 + 0.45 * smooth01(a / 0.38)
  const fall = a < 0.45 ? 1 : a < 0.86 ? 1 - 0.7 * smooth01((a - 0.45) / 0.41) : 0.3 - 0.18 * smooth01((a - 0.86) / 0.14)
  const h = bodyH * round * rise * fall
  // The back rises over the hump while the belly stays flatter.
  const lift = 0.25 * h * smooth01(a / 0.4) * (1 - smooth01((a - 0.6) / 0.3))
  return { w, h, lift }
}

function smooth01(x: number): number {
  const u = Math.min(1, Math.max(0, x))
  return u * u * (3 - 2 * u)
}
function bump(x: number, c: number, r: number): number {
  const d = (x - c) / r
  return Math.exp(-d * d)
}

/** Ridge lift at an angle round the body (0 top, 0.25 right side), along the back from head to tail stock. */
function ridges(around: number, a: number, build = 0): number {
  const along = smooth01((a - 0.12) / 0.1) * (1 - smooth01((a - 0.78) / 0.1))
  if (along <= 0) return 0
  let r = 0
  // Three each side: high, middle, low, and the midline.
  for (const at of [0, 0.075, 0.145, 0.215]) {
    const d1 = Math.abs(around - at), d2 = Math.abs(around - (1 - at))
    const d = Math.min(d1, d2)
    r += Math.exp(-(d / 0.018) * (d / 0.018))
  }
  return 0.06 * r * along * RIDGE_SCALE[build]
}
/** Ridge height per build: the heavy build is deeply ridged, the elegant one smoother. */
const RIDGE_SCALE = [1, 0.6, 1.8]

interface Builder { pos: number[]; nrm: number[]; surf: number[]; idx: number[] }

/**
 * Half-thickness of a fin's section at `v` along its chord (0 leading edge, 1 trailing), as a
 * share of the chord's thickness: a symmetric aerofoil (the NACA four-digit form, closed at the
 * trailing edge), so the leading edge is round and full and the trailing edge fines away, as a
 * real fin's does. Largest, 0.5, about three tenths back.
 */
export function finSection(v: number): number {
  const x = Math.min(1, Math.max(0, v))
  return 5 * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x * x * x - 0.1036 * x * x * x * x)
}

/** Chord stations bunched at both edges (cosine spacing), so the round leading edge is drawn round. */
const chordAt = (j: number, n: number): number => 0.5 - 0.5 * Math.cos(Math.PI * j / n)

function addBody(b: Builder, lod: SharkLod, build: number): void {
  const { rings, segments } = lod
  const base = b.pos.length / 3
  for (const a of rings) {
    // End in a wide oval rim, not a pole. Pull the mouth corners back.
    const muzzle = 1 - smooth01(a / .066)
    // The stock narrows to one point inside the caudal blade. The
    // tip and the blade there both follow the fork joint completely.
    if (a === 1) {
      // One point in space, one UV per sector. A shared belly UV would
      // pull cream across the back of the entire last span at distance.
      for (let j = 0; j < segments; j++) {
        b.pos.push(0, 0, -.482)
        b.surf.push(.982, (j + .5) / segments, 0, 0)
      }
      break
    }
    const stock = smooth01((a - .932) / .068)
    const station = a - .018 * stock
    const s = bodySection(station + .014 * muzzle, build)
    for (let j = 0; j <= segments; j++) {
      // Put two short rows either side of each eye. They fan back
      // into the ordinary spacing before the shoulder.
      let around = j / segments
      if (rings === NEAR && a < .12 && j % (segments / 2) !== 0) {
        const side = around < .5 ? .25 : .75
        const offset = around - side
        around -= .57 * offset * bump(offset, 0, .086) * bump(a, .057, .028)
      }
      const th = around * Math.PI * 2
      // around 0 is the top; increasing goes down the right side (-x).
      const sx = -Math.sin(th), sy = Math.cos(th)
      const ridge = 1 + ridges(around, a, build)
      // Flat head: squash the top and belly near the front; the mouth line runs across the front.
      // The broad, flat head: flattest on the heavy build, carried a little further back.
      const flatHead = build === 2 ? 0.36 : build === 1 ? 0.2 : 0.25
      const flat = 1 - flatHead * (1 - smooth01(a / (build === 2 ? 0.24 : 0.2))) * Math.abs(sy)
      let y = sy * s.h * ridge * flat + s.lift
      y = y * (1 - .86 * Math.exp(-a / .006)) - .005 * muzzle
      const gill = a < .165 || a > .245 ? 0 : Math.sin((a - .165) * Math.PI / .016) ** 2
        * smooth01((.77 - Math.abs(sy)) / .53)
      const orbit = bump(a, .057, .007) * bump(Math.abs(around - .5), .255, .028)
      const x = sx * (s.w * ridge - .0036 * gill + .003 * orbit)
      const sweep = .018 * muzzle * sx * sx + .008 * sy * sy * bump(a, .205, .055)
      b.pos.push(x * (1 - stock), y * (1 - stock), .5 - station - sweep)
      b.surf.push(station, around, 0, -.55 * gill)
    }
  }
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < segments; j++) {
      const p = base + i * (segments + 1) + j
      const q = p + segments + 1
      if (i === rings.length - 2) b.idx.push(p, q, p + 1)
      else b.idx.push(p, q, p + 1, p + 1, q, q + 1)
    }
  }
  // Roll the lip back into the mouth. A dark hollow remains between
  // the two edges when the jaw drops, even on the smallest shape.
  let rim = base
  if (lod.rings === NEAR) {
    rim = b.pos.length / 3
    for (let j = 0; j <= segments; j++) {
      const p = (base + j) * 3
      b.pos.push(b.pos[p] * .89, b.pos[p + 1], b.pos[p + 2] - .012)
      b.surf.push(.012, j / segments, 0, -1)
      if (j < segments) b.idx.push(rim + j, base + j, base + j + 1, rim + j, base + j + 1, rim + j + 1)
    }
  }
  const palate = b.pos.length / 3
  b.pos.push(0, -.004, .432)
  b.surf.push(.068, .5, 0, -1)
  for (let j = 0; j < segments; j++) b.idx.push(palate, rim + j, rim + j + 1)
}

// Aim the last diagonal through the thick part of the section. Otherwise
// the two sides cancel at a tip shared only by coplanar triangles.
function bladeQuad(b: Builder, p: number, q: number, reverse: boolean, tip: boolean) {
  const a = tip ? p : q, c = tip ? q + 1 : p + 1
  const left = tip ? q : q + 1, right = tip ? p + 1 : p
  if (reverse) b.idx.push(a, c, left, a, right, c)
  else b.idx.push(a, left, c, a, c, right)
}

/**
 * A fin: a thin, double-sided blade with a rounded section, rooted along the body at
 * `rootA0..rootA1` and reaching out along `dir` (unit, in the unit shark's space) by `span`,
 * swept back by `sweep`. Its section thins to the edge.
 */
function addFin(
  b: Builder, lod: SharkLod, rootA0: number, rootA1: number, rootAround: number, dir: [number, number, number],
  span: number, sweep: number, thick: number, part: number, build: number, curve = 0,
): void {
  const nA = lod.finAlong, nC = lod.finAcross
  const base = b.pos.length / 3
  if (!nA) {
    // Three triangles keep both roots, the swept leading edge and
    // the full span, including on the small rear fins.
    for (const [u, v] of [[0, 0], [.55, 0], [1, .5], [.55, 1], [0, 1]]) {
      const a = rootA0 + (rootA1 - rootA0) * (.5 + (v - .5) * (1 - .82 * u)) + sweep * u * u
      const s = bodySection(a, build), th = rootAround * Math.PI * 2
      const inset = u === 0 ? .79 : .92
      b.pos.push(-Math.sin(th) * s.w * inset + dir[0] * span * u,
        Math.cos(th) * s.h * inset + s.lift + dir[1] * span * u + curve * u * u, .5 - a)
      b.surf.push(a, rootAround, part, u)
    }
    b.idx.push(base, base + 1, base + 4, base + 4, base + 1, base + 3, base + 1, base + 2, base + 3)
    return
  }
  // Two faces sharing the edge: offset each side by the section thickness.
  for (const face of [1, -1]) {
    for (let i = 0; i <= nA; i++) {
      const u = i / nA // root to tip
      const chord = 1 - 0.82 * u // tapers to a point
      for (let j = 0; j <= nC; j++) {
        const v = chordAt(j, nC) // leading to trailing edge
        const a = rootA0 + (rootA1 - rootA0) * (0.5 + (v - 0.5) * chord) + sweep * u * u
        const s = bodySection(Math.min(0.98, Math.max(0.02, a)), build)
        const th = rootAround * Math.PI * 2
        const rx = -Math.sin(th) * s.w * 0.92, ry = Math.cos(th) * s.h * 0.92 + s.lift
        const reach = span * u
        const bend = curve * u * u
        const x = rx + dir[0] * reach
        const y = ry + dir[1] * reach + bend
        const z = 0.5 - a + dir[2] * reach
        // Section: an aerofoil across the chord, thinning toward the tip and closing round it.
        const sec = 2 * finSection(v) * (1 - 0.55 * u) * Math.sqrt(Math.max(0, 1 - u))
        // Thickness is across the blade: perpendicular to dir in the body cross-section plane.
        const nx = -dir[1], ny = dir[0]
        const off = face * thick * sec
        b.pos.push(x + nx * off, y + ny * off, z)
        b.surf.push(Math.min(1, Math.max(0, a)), rootAround, part, u)
      }
    }
    const offs = base + (face === 1 ? 0 : (nA + 1) * (nC + 1))
    for (let i = 0; i < nA; i++) {
      for (let j = 0; j < nC; j++) {
        const p = offs + i * (nC + 1) + j
        const q = p + nC + 1
        bladeQuad(b, p, q, face < 0, i === nA - 1 && j === nC - 1)
      }
    }
  }
}

/** Tail: a crescent, upper lobe longer than the lower, set vertically at the tail fork. */
function addTail(b: Builder, lod: SharkLod, build: number): void {
  const nA = lod.finAlong || 4, nC = lod.finAcross || 1
  const upper = build === 1 ? 0.32 : build === 2 ? 0.24 : 0.26
  const lower = 0.17
  const base = b.pos.length / 3
  // At a single chord segment the sides coincide. Draw one two-sided
  // surface and spend the other four triangles on the crescent.
  for (const face of nC === 1 ? [1] : [1, -1]) {
    for (let i = 0; i <= nA; i++) {
      const u = i / nA * 2 - 1 // -1 lower tip .. 0 root .. +1 upper tip
      const lobe = u >= 0 ? upper : lower
      const reach = Math.abs(u) * lobe
      // Crescent: the tips swept back, the root at the fork.
      const sweepBack = 0.12 * Math.abs(u) ** 1.3 * (u >= 0 ? 1.15 : 0.9)
      const chord = 0.085 * (1 - 0.85 * Math.abs(u))
      for (let j = 0; j <= nC; j++) {
        const v = chordAt(j, nC)
        const y = Math.sign(u) * reach * (u >= 0 ? 0.92 : 0.85) + 0.012 * Math.abs(u)
        const z = -0.47 - sweepBack - chord * v + 0.03 * (1 - Math.abs(u))
        // The same aerofoil as the fins, thick at the fork and closing round each lobe's tip.
        const sec = 2 * finSection(v) * (1 - 0.5 * Math.abs(u)) * Math.sqrt(Math.max(0, 1 - Math.abs(u)))
        const x = face * 0.013 * sec
        b.pos.push(x, y, z)
        // Planar coordinates in the bind pose carry the same spots
        // across every tessellation, including past the fork (along > 1).
        b.surf.push(.5 - z, .17 + 1.22 * y, 2, Math.abs(u))
      }
    }
    const offs = base + (face === 1 ? 0 : (nA + 1) * (nC + 1))
    for (let i = 0; i < nA; i++) {
      for (let j = 0; j < nC; j++) {
        const p = offs + i * (nC + 1) + j
        const q = p + nC + 1
        const tip = (i === 0 && j === 0) || (i === nA - 1 && j === nC - 1)
        bladeQuad(b, p, q, face > 0, tip)
      }
    }
  }
}

/** Average normals across vertices that share a position (seams, fin roots), so nothing is faceted. */
function weldNormals(geo: THREE.BufferGeometry): void {
  geo.computeVertexNormals()
  const p = geo.getAttribute('position') as THREE.BufferAttribute
  const n = geo.getAttribute('normal') as THREE.BufferAttribute
  const key = (i: number): string => `${Math.round(p.getX(i) * 1e5)},${Math.round(p.getY(i) * 1e5)},${Math.round(p.getZ(i) * 1e5)}`
  const sums = new Map<string, [number, number, number]>()
  for (let i = 0; i < p.count; i++) {
    const k = key(i)
    const s = sums.get(k) ?? [0, 0, 0]
    s[0] += n.getX(i); s[1] += n.getY(i); s[2] += n.getZ(i)
    sums.set(k, s)
  }
  // Every shared place is welded: the body's seam, and where a fin's two faces meet at its
  // leading and trailing edges and closed tip, so the edges read round rather than as a crease.
  for (let i = 0; i < p.count; i++) {
    const s = sums.get(key(i))!
    const l = Math.hypot(s[0], s[1], s[2]) || 1
    n.setXYZ(i, s[0] / l, s[1] / l, s[2] / l)
  }
  n.needsUpdate = true
}

/** The unit shark at one level of detail. */
export function buildSharkGeometry(lodIndex: number, build = 0): THREE.BufferGeometry {
  const lod = SHARK_LODS[lodIndex]
  const b: Builder = { pos: [], nrm: [], surf: [], idx: [] }
  addBody(b, lod, build)
  // Pectorals: sickles held out and a little down, swept well back (a sixth of the length).
  // Thickness is the section's at the root, as a share of length: about 17 cm on a 14 m adult.
  const pecSpan = build === 1 ? 0.18 : build === 2 ? 0.15 : 0.16
  addFin(b, lod, 0.23, 0.31, 0.3, [-0.95, -0.31, 0], pecSpan, 0.16, 0.012, 1, build, -0.01)
  addFin(b, lod, 0.23, 0.31, 0.7, [0.95, -0.31, 0], pecSpan, 0.16, 0.012, 1, build, -0.01)
  addFin(b, lod, 0.4, 0.53, 0, [0, 1, 0], build === 1 ? 0.135 : build === 2 ? 0.1 : 0.11, 0.08, 0.012, 1, build)
  addFin(b, lod, 0.66, 0.71, 0, [0, 1, 0], 0.04, 0.03, 0.007, 1, build)
  addFin(b, lod, 0.6, 0.66, 0.5, [0, -1, 0], 0.035, 0.03, 0.007, 1, build)
  addTail(b, lod, build)
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3))
  geo.setAttribute('sharkSurf', new THREE.Float32BufferAttribute(b.surf, 4))
  geo.setIndex(b.idx)
  weightShark(geo)
  weldNormals(geo)
  geo.computeBoundingSphere()
  return geo
}

export function triangleCount(geo: THREE.BufferGeometry): number {
  return (geo.index ? geo.index.count : (geo.getAttribute('position') as THREE.BufferAttribute).count) / 3
}
