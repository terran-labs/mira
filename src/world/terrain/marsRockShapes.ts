/** Wind erosion on basalt float rocks. Local +X follows the abrasive flow.
 * The placement seed already supplies the rock's orientation and proportions. */
import * as THREE from 'three/webgpu'
import { MARS_ROCK_SKIRT_DEPTH } from './marsRockLayout'

const hollow = (x: number, z: number) => Math.exp(-x * x - z * z)

// Each choice describes a different parent rock. A single smooth elevation
// field runs through its rim and crown, so a broken bed continues around a corner.
function crown(vent: boolean, look: number, x: number, z: number, phase: number): number {
  const rake = z + 0.10 * Math.sin(3 * x + phase) + 0.09 * x
  const weather = 0.024 * Math.sin(6 * x + 3 * z + phase)
    + 0.018 * Math.sin(8 * z - 3 * x) + 0.012 * Math.cos(13 * rake + 5 * x)
  if (vent) {
    // A single keel, parallel ribs, or an oblique fin with a scooped lee.
    const ridge = look === 1 ? 0.17 * x - 0.4 * Math.hypot(rake - 0.14, 0.1)
      : look === 2 ? -0.101 * Math.cos(6.6 * rake) - 0.14 * z - 0.09 * x
        : -0.16 * x - 0.36 * Math.hypot(rake + 0.42 * x + 0.06, 0.08) + 0.08 * z
    const flutes = 0.077 * Math.sin(11.5 * rake + phase) * (1 - 0.42 * x)
    const pits = 0.136 * hollow((x + 0.34) / 0.19, (rake - 0.36) / 0.16)
      + 0.12 * hollow((x - 0.42) / 0.23, (rake + 0.19) / 0.13)
    return ridge + flutes + weather - pits
  }
  // The break in the upper bed runs across the plate, leaving a lower shelf.
  const fault = look === 1 ? x + 0.48 * z - 0.42
    : look === 2 ? z - 0.34 * x + 0.21 : 0.77 * x - z + 0.12
  const dip = look === 1 ? -0.09 * x + 0.05 * z
    : look === 2 ? 0.13 * x - 0.06 * z : -0.13 * z + 0.09 * x
  return dip - (look === 3 ? 0.13 : 0.10) * Math.tanh(10 * (fault + weather))
    - 0.09 * hollow(fault / 0.19, (x + z) / 0.6) + weather
}

// Radii follow the section from the buried skirt over the lip to the crown.
// At distance retain the foot, waist, overhang, break and inner crown.
const VENT = [0.61, 0.82, 0.75, 0.81, 0.90, 0.94, 0.86, 0.66, 0.46, 0.24]
const SLAB = [0.61, 0.86, 0.92, 0.92, 0.92, 0.94, 0.86, 0.68, 0.47, 0.23]
const HEIGHT = [-0.30, 0.07, 0.32, 0.41, 0.49, 0.57, 0.68, 0.73, 0.76, 0.77]
const NEAR = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
const FAR = [0, 2, 5, 6, 8]

export function buildWindRock(kind: 0 | 1, detail: 1 | 3, look: 1 | 2 | 3): THREE.BufferGeometry {
  const vent = kind === 1
  // Fixed seeds keep the wind direction and broken edges aligned across levels.
  const seed = (vent ? [9, 4, 23] : [8, 19, 3])[look - 1]
  const phase = seed * Math.PI * (3 - Math.sqrt(5))
  const drift = vent ? 0.13 : 0.06
  const count = detail === 3 ? 16 : 8
  const rows = detail === 3 ? NEAR : FAR
  const vertices: number[] = [0, -MARS_ROCK_SKIRT_DEPTH, 0]
  const indices: number[] = []

  for (const row of rows) {
    const h = HEIGHT[row]
    for (let i = 0; i < count; i++) {
      const theta = i * 2 * Math.PI / count
      const a = theta + 0.05 * Math.sin(4 * theta + phase)
      const u = Math.cos(a), v = Math.sin(a)
      // The ventifact tapers downwind. Slabs retain more of the corners of
      // a split plate and lose a bite from one of their exposed edges.
      const contour = vent
        ? 1 + 0.11 * Math.cos(3 * a + phase) - 0.06 * Math.sin(2 * a + phase)
        : 1 / Math.pow(u ** 4 + v ** 4, 0.25) - 0.18 * hollow((u - 0.62) / 0.3, (v + 0.72) / 0.3)
      const scallop = 0.035 * Math.sin(5 * a + 1.6 * h + phase) + 0.025 * Math.cos(3 * a - 6 * h)
      const scour = vent
        ? 0.075 * hollow((h - 0.35) / 0.12, (u + 0.65) / 0.7)
          + 0.033 * Math.sin(6 * a + 3 * h) * Math.max(0, 1 - 5 * Math.abs(h - 0.47))
        : 0.032 * Math.sin(3 * a + phase) * Math.cos(14 * h + v)
      const bite = look === 1 ? 0.20 * hollow((u + 0.35) / 0.36, (v - 0.93) / 0.34)
        : look === 2 ? 0.21 * hollow((u - 0.91) / 0.42, (v + 0.38) / 0.47)
          : 0.24 * hollow((u + 0.75) / 0.4, (v + 0.6) / 0.41)
      const lip = 0.5 + 0.5 * Math.sin(2 * a + phase)
      // The waist comes above the 0.24 embed. Keep the lee side buttressed.
      const ledge = vent
        ? (row === 2 || row === 3 ? 0.112 * u : 0)
        : (row === 3 ? -0.08 : row === 2 ? 0.025 : 0) * lip
      const r = (vent ? VENT : SLAB)[row] * (contour + scallop - scour + ledge
        - bite * Math.max(0, 1 - 3 * Math.abs(h - 0.58)))
      const x = u * r + drift * Math.min(1, h / 0.5)
      const z = v * r * (vent ? 1 - 0.23 * u : 1) + 0.04 * Math.min(h, 0.5) * Math.sin(phase)
      const lift = Math.max(0, (h - 0.26) / 0.51)
      // Project the same bedding height down the wall. Sampling the pit at
      // each radius separately can fold the undercut through the overhang.
      const edge = 0.90 * contour
      const px = row <= 6 ? edge * u : x
      const pz = row <= 6 ? edge * v : z
      const y = h + lift * 0.30 * Math.tanh(crown(vent, look, px, pz, phase) / 0.27)
        + (0.022 * Math.sin(4 * a + phase + h * 4) + 0.048 * Math.cos(a + phase)) * r
      vertices.push(x, y, z)
    }
  }
  const top = vertices.length / 3
  vertices.push(drift, 0.77 + crown(vent, look, drift, 0, phase), 0)

  // A closed shell with two poles. Both fans share the ring vertices.
  // Two triangles per row and sector give 320 near and 80 far.
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count
    indices.push(0, i + 1, j + 1)
    for (let k = 1; k < rows.length; k++) {
      const a = 1 + (k - 1) * count + i, b = 1 + (k - 1) * count + j
      const c = a + count, d = b + count
      if ((i + k) % 2) indices.push(a, c, b, b, c, d)
      else indices.push(a, c, d, a, d, b)
    }
    indices.push(top, top - count + j, top - count + i)
  }

  // Keep the existing local envelope at both levels, including the buried skirt.
  const g = new THREE.BufferGeometry()
  const pos = new THREE.Float32BufferAttribute(vertices, 3)
  g.setAttribute('position', pos)
  g.setIndex(indices)
  const bounds = new THREE.Box3().setFromBufferAttribute(pos)
  const { min, max } = bounds
  const height = vent ? 0.86 : 0.82
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i)
    pos.setXYZ(i,
      (pos.getX(i) - min.x) * 2 / (max.x - min.x) - 1,
      y > 0 ? y * height / max.y : y,
      (pos.getZ(i) - min.z) * 2 / (max.z - min.z) - 1)
  }
  g.computeVertexNormals()
  g.computeBoundingSphere()
  return g
}
