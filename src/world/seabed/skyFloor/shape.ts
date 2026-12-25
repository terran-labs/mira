/**
 * The whales' sky floor (issue #1089): the generated shapes. No image and no loaded mesh.
 *
 * Two smooth forms, each a unit ball pushed in and out by a few broad seeded swells, with its
 * normals taken from the swollen surface itself so it shades as one rounded thing at any vertex
 * count (docs/ART-STYLE.md: nothing natural is flat-faceted).
 *
 * - A marker stone: a water-worn cobble in three outlines, each round enough to roll.
 * - A coral head: a low lumpy dome for the fixed chart, in a near shape and a far one.
 */
import * as THREE from 'three/webgpu'
import { mulberry } from './layout'

interface Swell { wx: number; wy: number; wz: number; f: number; p: number; a: number }

function swells(seed: number, count: number, freq: [number, number], amp: number): Swell[] {
  const rand = mulberry(seed)
  const out: Swell[] = []
  for (let i = 0; i < count; i++) {
    // A direction on the ball, a frequency and a phase.
    const u = rand() * 2 - 1, t = rand() * 2 * Math.PI, s = Math.sqrt(1 - u * u)
    out.push({ wx: s * Math.cos(t), wy: u, wz: s * Math.sin(t), f: freq[0] + rand() * (freq[1] - freq[0]), p: rand() * 2 * Math.PI, a: amp * (0.5 + rand() * 0.5) / Math.sqrt(count) })
  }
  return out
}

/**
 * A swollen ball. `squash` flattens it; `foot` (0..1) draws the underside in toward a flat base
 * so a coral head sits on the bed instead of balancing on it. `worn` is how far out the ball
 * stands in a direction before the swells (wornFaces).
 */
function blob(seed: number, around: number, up: number, squash: number, list: Swell[], foot: number, worn?: (x: number, y: number, z: number) => number): THREE.BufferGeometry {
  const at = (dx: number, dy: number, dz: number, out: THREE.Vector3) => {
    const n = 1 / Math.hypot(dx, dy, dz)
    const x = dx * n, y = dy * n, z = dz * n
    let r = worn ? worn(x, y, z) : 1
    for (const s of list) r += s.a * Math.sin((x * s.wx + y * s.wy + z * s.wz) * s.f + s.p)
    const low = y < 0 ? 1 + y * foot : 1
    return out.set(x * r, y * r * squash * low, z * r)
  }
  const cols = around + 1, rows = up + 1
  const position = new Float32Array(cols * rows * 3), normal = new Float32Array(cols * rows * 3)
  const p = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3()
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), nrm = new THREE.Vector3()
  const EPS = 0.02
  for (let j = 0; j < rows; j++) {
    const lat = (j / up - 0.5) * Math.PI
    for (let i = 0; i < cols; i++) {
      const lon = (i % around) / around * 2 * Math.PI
      d.set(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon))
      at(d.x, d.y, d.z, p)
      // Two directions across the ball at this point, well formed at the poles too.
      e1.set(-d.z, 0, d.x)
      if (e1.lengthSq() < 1e-6) e1.set(1, 0, 0)
      e1.normalize()
      e2.crossVectors(d, e1).normalize()
      at(d.x + e1.x * EPS, d.y + e1.y * EPS, d.z + e1.z * EPS, a).sub(p)
      at(d.x + e2.x * EPS, d.y + e2.y * EPS, d.z + e2.z * EPS, b).sub(p)
      nrm.crossVectors(b, a).normalize()
      if (nrm.dot(d) < 0) nrm.negate()
      const k = (j * cols + i) * 3
      position[k] = p.x; position[k + 1] = p.y; position[k + 2] = p.z
      normal[k] = nrm.x; normal[k + 1] = nrm.y; normal[k + 2] = nrm.z
    }
  }
  const index: number[] = []
  for (let j = 0; j < up; j++) for (let i = 0; i < around; i++) {
    const q = j * cols + i
    index.push(q, q + cols, q + 1, q + 1, q + cols, q + cols + 1)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(position, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
  g.setIndex(index)
  g.name = `sky-floor-blob-${seed}`
  return g
}

/**
 * A ball worn flat on a few broad faces, as a stone is where it has lain and rubbed: the ball cut
 * by planes `near` to `far` of its radius from the centre, every cut run softly into the next
 * (a p-norm of the cuts), so there is no edge anywhere.
 */
function wornFaces(seed: number, count: number, near: number, far: number): (x: number, y: number, z: number) => number {
  const rand = mulberry(seed)
  const faces = Array.from({ length: count }, (_, i) => {
    // Spread over the ball by the golden angle, each pushed off its place.
    const u = 1 - 2 * (i + 0.5) / count + (rand() - 0.5) * 0.35, t = i * 2.399963 + (rand() - 0.5) * 0.9
    const y = Math.min(0.98, Math.max(-0.98, u)), s = Math.sqrt(1 - y * y)
    return { x: s * Math.cos(t), y, z: s * Math.sin(t), h: near + rand() * (far - near) }
  })
  const SOFT = 9
  return (x, y, z) => {
    let sum = 1
    for (const f of faces) {
      const c = (x * f.x + y * f.y + z * f.z) / f.h
      if (c > 0) sum += c ** SOFT
    }
    return sum ** (-1 / SOFT)
  }
}

/** The three outlines of a marker stone: seed, worn faces and how near they cut, and its three breadths. */
const OUTLINES = [
  { seed: 11, faces: 5, near: 0.72, far: 0.86, size: [1.02, 0.94, 1.08] }, // a blunt block
  { seed: 37, faces: 4, near: 0.66, far: 0.80, size: [1.22, 0.86, 1.0] }, // a long loaf
  { seed: 53, faces: 7, near: 0.76, far: 0.88, size: [0.96, 1.12, 1.0] }, // many small faces, taller
] as const
export const STONE_OUTLINES = OUTLINES.length
/** The widest any outline reaches from its middle, for a stone of radius 1. */
export const STONE_BREADTH = 1.15

/** A marker stone, radius about 1, in outline `which`. About 3,000 triangles: a diver swims right up to one, and its outline must stay smooth. */
export function stoneGeometry(which: number): THREE.BufferGeometry {
  const o = OUTLINES[which]
  const g = blob(o.seed, 48, 32, 1, [...swells(o.seed, 4, [1.4, 2.6], 0.07), ...swells(o.seed + 2, 5, [3.4, 5.6], 0.035)], 0, wornFaces(o.seed + 4, o.faces, o.near, o.far))
  // Its breadths, with the normals carried through (BufferGeometry.scale uses the normal matrix).
  g.scale(o.size[0], o.size[1], o.size[2])
  return g
}

/** The dark at a stone's foot: a flat disc of radius 1, its own shade left to the material. */
export function contactGeometry(): THREE.BufferGeometry {
  const g = new THREE.RingGeometry(0.001, 1, 28, 4)
  g.rotateX(-Math.PI / 2)
  g.name = 'sky-floor-contact'
  return g
}

/** Radius a coral head is built at, metres: the size of a real one, so its polyps are the reef's size (BenthicReef.ts, POLYP_DENSITY). */
export const CORAL_RADIUS = 0.4

/** Pale coral, linear: the shaded valleys between the lobes and the crests that carry the polyps. */
const VALLEY = [0.30, 0.27, 0.22] as const, CREST = [0.86, 0.82, 0.72] as const

/**
 * A coral head, radius CORAL_RADIUS: a low dome of soft lobes on a flat foot. `far` is the distant
 * shape (docs/PERFORMANCE-STANDARDS.md: discrete levels). It carries what the reef's shared
 * material reads (createOpaqueStoneMaterial): `color`, `surf` (living glow, bare stone) and `bio`
 * (foot to crown, round the head, limb, share of the glow that is polyps).
 */
export function coralGeometry(far: boolean): THREE.BufferGeometry {
  const broad = swells(23, 4, [1.5, 2.5], 0.16), lobes = swells(29, 7, [5, 8], 0.13)
  const g = far ? blob(23, 8, 5, 0.66, broad, 0.85) : blob(23, 20, 12, 0.66, [...broad, ...lobes], 0.85)
  const position = g.getAttribute('position') as THREE.BufferAttribute
  const n = position.count
  const color = new Float32Array(n * 3), surf = new Float32Array(n * 2), bio = new Float32Array(n * 4)
  const d = new THREE.Vector3()
  for (let i = 0; i < n; i++) {
    d.fromBufferAttribute(position, i)
    d.y /= 0.66
    d.normalize()
    // How far out the lobes stand here: 0 in a valley, 1 on a crest. The far shape takes the middle.
    let out = 0
    if (!far) for (const s of lobes) out += s.a * Math.sin((d.x * s.wx + d.y * s.wy + d.z * s.wz) * s.f + s.p)
    const crest = far ? 0.6 : Math.min(1, Math.max(0, 0.5 + out / 0.16))
    const up = Math.min(1, Math.max(0, (d.y + 1) / 2))
    for (let c = 0; c < 3; c++) color[i * 3 + c] = VALLEY[c] + (CREST[c] - VALLEY[c]) * crest
    surf[i * 2] = 1.3 * (0.25 + 0.75 * crest) * (0.35 + 0.65 * up)
    bio[i * 4] = up
    bio[i * 4 + 1] = Math.atan2(d.z, d.x) / (2 * Math.PI) + 0.5
    bio[i * 4 + 3] = 0.3
  }
  g.setAttribute('color', new THREE.BufferAttribute(color, 3))
  g.setAttribute('surf', new THREE.BufferAttribute(surf, 2))
  g.setAttribute('bio', new THREE.BufferAttribute(bio, 4))
  g.scale(CORAL_RADIUS, CORAL_RADIUS, CORAL_RADIUS)
  return g
}
