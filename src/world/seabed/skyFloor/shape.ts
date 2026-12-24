/**
 * The whales' sky floor (issue #1089): the generated shapes. No image and no loaded mesh.
 *
 * Two smooth forms, each a unit ball pushed in and out by a few broad seeded swells, with its
 * normals taken from the swollen surface itself so it shades as one rounded thing at any vertex
 * count (docs/ART-STYLE.md: nothing natural is flat-faceted).
 *
 * - A marker stone: a water-rounded cobble, nearly a ball, so it can be rolled.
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
 * so a coral head sits on the bed instead of balancing on it.
 */
function blob(seed: number, around: number, up: number, squash: number, list: Swell[], foot: number): THREE.BufferGeometry {
  const at = (dx: number, dy: number, dz: number, out: THREE.Vector3) => {
    const n = 1 / Math.hypot(dx, dy, dz)
    const x = dx * n, y = dy * n, z = dz * n
    let r = 1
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

/** A marker stone, radius 1: a rounded cobble. About 1,000 triangles. */
export function stoneGeometry(): THREE.BufferGeometry {
  return blob(11, 28, 18, 0.92, swells(11, 5, [1.4, 2.6], 0.13), 0)
}

/** A coral head, radius 1: a low dome of soft lobes on a flat foot. `far` is the distant shape (docs/PERFORMANCE-STANDARDS.md: discrete levels). */
export function coralGeometry(far: boolean): THREE.BufferGeometry {
  const list = [...swells(23, 4, [1.5, 2.5], 0.16), ...swells(29, 7, [5, 8], far ? 0 : 0.11)]
  return far ? blob(23, 8, 5, 0.66, list, 0.85) : blob(23, 16, 10, 0.66, list, 0.85)
}
