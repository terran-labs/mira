import * as THREE from 'three/webgpu'
import { hash2 } from './noise'
import type { OutcropArchetype } from './TerrainOutcroppings'

// Leave room for a foreground cliff even if all other silhouettes are visible.
export const MARS_SITE_LIMIT = 44
export const MARS_SKIRT = -0.26

// A resistant bed breaks away in ledges. Follow its cross section from the
// buried skirt to the centre of the cap. The third column shades recessed beds.
const beds = [
  [MARS_SKIRT, 0.98, 0.6], [0.025, 1, 0.83], [0.11, 0.91, 1], [0.16, 0.84, 0.90],
  [0.21, 0.77, 0.67], [0.26, 0.77, 0.96], [0.29, 0.75, 1], [0.32, 0.67, 0.69],
  [0.38, 0.65, 0.80], [0.43, 0.67, 1], [0.47, 0.66, 1], [0.50, 0.59, 0.73],
  [0.58, 0.56, 0.85], [0.65, 0.57, 1], [0.69, 0.56, 1], [0.72, 0.51, 0.78],
  [0.77, 0.50, 0.90], [0.83, 0.48, 0.68], [0.86, 0.49, 0.58], [0.88, 0.54, 0.72],
  [0.92, 0.56, 0.99], [0.965, 0.55, 1], [0.99, 0.51, 1], [1, 0.46, 1],
  [1.01, 0.37, 1], [1.01, 0.27, 1], [1, 0.18, 1], [1.01, 0.09, 1],
]
const courses = [
  beds.map((_, i) => i),
  [0, 1, 3, 4, 5, 7, 9, 10, 11, 13, 14, 15, 18, 19, 21, 22, 24, 26],
  [0, 1, 4, 6, 8, 10, 13, 15, 18, 20, 22, 25],
  [0, 1, 4, 7, 11, 18, 21, 24],
]

/** Local X runs downwind. The shared engine applies the same per-site
 * vertical displacement to the rendered shell and the Rapier triangle mesh. */
export function marsBeds(lod: OutcropArchetype): THREE.BufferGeometry {
  const vertices: number[] = [], cavity: number[] = [], indices: number[] = []
  const point = (x: number, y: number, z: number, light: number, dip: number, oxide: number) => {
    vertices.push(x, y, z)
    cavity.push(light, dip, oxide)
  }
  // One welded surface per stone. The two fans close the last courses.
  function close(first: number, n: number) {
    const bottom = vertices.length / 3 - 2, last = bottom - n
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      indices.push(bottom, first + i, first + j, bottom + 1, last + j, last + i)
      for (let k = first; k < last; k += n) {
        const a = k + i, b = k + j
        indices.push(a, a + n, b, b, a + n, b + n)
      }
    }
  }

  const n = [48, 32, 20, 12][lod]
  const tau = 2 * Math.PI
  for (const row of courses[lod]) {
    const [h, radius, light] = beds[row]
    for (let i = 0; i < n; i++) {
      const theta = tau * i / n
      const a = theta + 0.043 * Math.sin(4 * theta) + 0.018 * Math.sin(7 * theta + 1)
      const u = Math.cos(a), v = Math.sin(a)
      // Scalloped bays carry down the wall, with smaller flutes cutting
      // across softer beds. The windward nose is wider than the lee end.
      const bay = Math.exp(-8 * (1 - Math.cos(a - 1.08)))
      const groove = Math.sin(9 * a + h) + 0.54 * Math.sin(16 * a - 2.1 * h)
      const ribs = 0.085 * Math.sin(5 * a - 0.8 * h) + 0.059 * groove
      const wash = 0.031 * Math.cos(4 * a + 13 * h) + 0.022 * Math.sin(11 * a - 19 * h)
      const r = radius * (1 + ribs + wash - 0.21 * bay + 0.09 * Math.sin(3 * a - 1.8))
      const x = r * u - 0.15 * h
      const z = r * v * (1 - 0.28 * u)
      const relief = 0.031 * Math.sin(4 * a + h * 3) + 0.015 * Math.cos(12 * a + h * 4)
      const y = h + relief * Math.min(1, radius * 2) - 0.07 * h * bay
      // Tilt the crown into a wind tail, preserving a blunt upstream head.
      // Use the same coefficient along a joint to keep overhangs intact.
      const tail = 0.47 + (0.62 * u + 0.15 * v * v) * Math.min(0.78, radius)
      point(x, y, z, light, Math.max(0, y) * tail, 0.5 + 0.2 * groove)
    }
  }
  point(0, MARS_SKIRT - 0.03, 0, 0.6, 0, 0)
  point(-0.15, 1.025, 0, 1, 1.025 * 0.47, 0.5)
  close(0, n)

  // Breakdowns cluster at a few joint mouths. Bury the heel of every
  // fragment and let the local ground hide the uphill half of the skirt.
  const stones = [34, 16, 6, 0][lod]
  for (let i = 0; i < stones; i++) {
    const rand = (j: number) => hash2(i, j, 895) / 0x100000000
    const big = i < 10
    const a = [0.32, 1.85, 3.30, 4.78][i % 4] + (rand(1) - 0.5) * 1.14
    const d = 0.97 + rand(2) * (big ? 0.23 : 0.39)
    const x = Math.cos(a) * d, z = Math.sin(a) * d * (1 - 0.17 * Math.cos(a))
    const span = big ? 0.085 + 0.083 * rand(3) : 0.028 + 0.05 * rand(3)
    const yaw = a + rand(4) - 0.5, c = Math.cos(yaw), s = Math.sin(yaw)
    const height = span * (0.42 + 0.44 * rand(5))
    const first = vertices.length / 3
    const count = big ? [12, 8, 6][lod] : 7
    const section = big && !lod ? [0, 1, 2, 3, 4] : [0, 2, 4]
    for (const k of section) {
      for (let j = 0; j < count; j++) {
        const angle = tau * j / count
        const r = span * [0.68, 1, 0.94, 0.84, 0.62][k] * (1 + 0.14 * Math.sin(3 * angle + i) + 0.09 * Math.cos(5 * angle + k))
        const u = 0.66 * Math.cos(angle) * r, v = Math.sin(angle) * r
        const y = k ? height * (k / 4 + 0.17 * Math.cos(2 * angle + i) - 0.28 * u / span) : -0.12
        point(x + c * u - s * v, y, z + s * u + c * v, 0.68 + 0.08 * k, 0, rand(8))
      }
    }
    point(x, -0.14, z, 0.6, 0, 0)
    point(x, height * 1.09, z, 1, 0, rand(8))
    close(first, count)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  g.setAttribute('cliffCavity', new THREE.Float32BufferAttribute(cavity, 3))
  // The engine fills these four instance attributes together during compaction.
  for (const [name, size] of [['cliffTile', 3], ['cliffDip', 2], ['cliffMorph', 4], ['cliffGround', 4]] as const) {
    g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(MARS_SITE_LIMIT * size), size))
  }
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}
