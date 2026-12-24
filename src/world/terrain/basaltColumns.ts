import * as THREE from 'three/webgpu'
import { hash2 } from './noise'
import type { OutcropArchetype } from './TerrainOutcroppings'

/** Local +Z faces downhill. Dimensions are in column radii. */
export const BASALT_BASE = -5
export const BASALT_GRADE = 0.65
export const DRUMS = [
  { x: -2.25, z: 2.91, yaw: 0.29, length: 2.46 },
  { x: 1.52, z: 3.32, yaw: -0.54, length: 1.85 },
]

/** The same cooled joints, broken crowns and two fallen drums at every distance.
 * Only the number of samples around and along each joint changes. */
export function basaltColumns(lod: OutcropArchetype): THREE.BufferGeometry {
  const vertices: number[] = [], indices: number[] = [], tones: number[] = []
  const point = new THREE.Vector3()
  const rotation = new THREE.Euler(0, 0, 0, 'YXZ')
  let joint = 0
  const noise = (i: number) => hash2(joint, i, 884) / 0x80000000 - 1

  function column(x: number, y: number, z: number, length: number, radius: number,
    tilt = 0, yaw = 0, fallen = false) {
    joint++
    const sides = joint % 4 === 1 ? 5 : 6
    const samples = [[0.08, 0.5, 0.92], [0.11, 0.89], [0], [0]][lod]
    const count = sides * samples.length
    const phase = Math.PI / sides + noise(1) * 0.12
    const corners = Array.from({ length: sides }, (_, i) => {
      const a = phase + (i + noise(i + 3) * 0.035) * Math.PI * 2 / sides
      const r = radius * (1 + noise(i + 12) * 0.08)
      return { x: r * Math.cos(a), z: r * Math.sin(a) }
    })
    rotation.set(0, yaw, tilt, 'YXZ')
    const first = tones.length
    const value = 1 + noise(22) * 0.21
    function vertex(u: number, v: number, w: number, tone: number) {
      point.set(u, v, w).applyEuler(rotation)
      vertices.push(x + point.x, y + point.y, z + point.z)
      tones.push(value * tone)
    }
    // Irregular cross joints pinch the shafts. Two progressively smaller rings
    // turn the wall onto the broken top without a split in the normals.
    const half = length * 0.5
    const split = length * (0.12 + noise(30) * 0.13)
    const bevel = Math.min(0.16, length * 0.055)
    function ring(h: number, scale: number, tone: number) {
      const base = tones.length
      const f = h / length + 0.5
      for (let i = 0; i < sides; i++) {
        const a = corners[i], b = corners[(i + 1) % sides]
        for (const t of samples) {
          const angle = (i + t) * Math.PI * 2 / sides
          const wear = Math.sin(3 * angle + h * 2 + joint) * 0.035
            + Math.cos(5 * angle - h * 4) * 0.022
          const r = scale * (1 + wear + 0.15 * t * (1 - t))
          const u = (a.x + (b.x - a.x) * t) * r
          const w = (a.z + (b.z - a.z) * t) * r
          // Keep the same cut plane across each bevel, including short drums.
          const cut = Math.min(1, length / 3) * (0.21 * Math.sin(angle + joint)
            + 0.08 * Math.cos(3 * angle + joint) + 0.055 * Math.sin(5 * angle))
          vertex(u + f * noise(25) * 0.19, h + cut, w + f * noise(26) * 0.16,
            tone * (1 + wear * 2.4))
        }
      }
      if (base === first) return
      for (let i = 0; i < count; i++) {
        const a = base + i, b = base + (i + 1) % count
        indices.push(a - count, a, b - count, b - count, a, b)
      }
    }
    ring(-half, fallen && lod < 2 ? 0.76 : 1, 0.68)
    if (lod === 0) {
      ring(-half + bevel, 1, 0.8)
      ring(-half * 0.4, 1.02, 0.89)
      ring(split - bevel, 1, 0.94)
      ring(split, 0.91, 0.49)
      ring(split + bevel, 1, 0.88)
    } else if (lod < 3) ring(split, 0.97, 0.86)
    if (lod < 2) ring(half * 0.66, 1, 1)
    if (lod < 3) ring(half - bevel, 0.98, 1.04)
    if (lod === 0) ring(half - bevel * 0.26, 0.89, 1.12)
    ring(half, lod < 3 ? 0.73 : 0.93, 1.12)
    const top = tones.length - count
    const centre = tones.length
    vertex(0, -half, 0, 0.82)
    vertex(noise(25) * 0.19, half + 0.03, noise(26) * 0.16, 1.05)
    for (let i = 0; i < count; i++) {
      const next = (i + 1) % count
      indices.push(centre, first + i, first + next, centre + 1, top + next, top + i)
    }
  }

  // A staggered cooling front. Short lower stumps reveal the cross sections
  // of the next row. Rear joints change direction in the shattered entablature.
  const rows = [[1.4, 3.8, 2.3, 4.7, 1.1], [4.1, 5.8, 6.3, 3.7], [5.6, 7.2, 5.9]]
  for (const [row, heights] of rows.entries()) {
    for (const [i, h] of heights.entries()) {
      const x = (i - (heights.length - 1) / 2) * 1.67
      const z = 1.25 - row * 1.46
      column(x, (h + BASALT_BASE) / 2, z, h - BASALT_BASE, 1, noise(27) * 0.034)
      if (row === 2) column(x, h + 0.4, z, 2.24, 1.08, (i - 1) * 0.41 + 0.2, noise(29))
    }
  }
  for (const d of DRUMS) {
    column(d.x, 0.38 - d.z * BASALT_GRADE, d.z, d.length, 0.83,
      -Math.PI / 2 + Math.atan(BASALT_GRADE * Math.sin(d.yaw)), d.yaw, true)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  geometry.setAttribute('basaltTone', new THREE.Float32BufferAttribute(tones, 1))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}
