import * as THREE from 'three/webgpu'
import type { OutcropArchetype } from '../TerrainOutcroppings'
import { rng } from '../noise'
import { MAX_PIECES } from './bands'

// Clockwise looking down, +Z downhill. Each column is one vertical joint.
// Cutting radially keeps the polygon star shaped even inside the chimneys.
const strike = [
  [-0.98, 0.23], [-0.79, 0.68], [-0.46, 0.76], [-0.36, 0.82],
  [-0.19, 0.98], [0.18, 0.88], [0.31, 0.84], [0.51, 0.78],
  [0.9, 0.48], [0.98, -0.2], [0.45, -0.89], [-0.72, -0.62],
] as const

/** Fixed outer surface on all profiles. Five rings cost 120 triangles including both caps. */
export function buildButtress(kind: OutcropArchetype): THREE.BufferGeometry {
  const random = rng(807 + kind)
  const dip = kind % 2 ? -0.14 : 0.12
  const crown = kind === 2 ? 0.38 : kind === 0 ? 0.54 : 0.6
  const bench = kind === 1 ? 0.29 : kind === 3 ? 0.49 : 0.4
  const vertices: number[] = []
  const cavity: number[] = []
  const indices: number[] = []
  const n = strike.length
  const columns = strike.map(([x, z], i) => {
    const cut = i === 3 || i === 6
    const depth = cut ? 0.34 + random() * 0.18 : 0.84 + random() * 0.16
    // Keep one intact table on the uphill side. The exposed side sheds
    // blocks at different heights down to the outermost shoulder.
    const ledge = bench + dip * x * 0.55 + (random() - 0.5) * 0.05
    const height = z < 0 || (x > -0.22 && x < 0.2)
      ? 0.99 - x * 0.012
      : Math.max(ledge + 0.19, 0.94 - x * x * 0.21 - random() * 0.1 - (cut ? 0.08 : 0))
    return { x, z, depth, cut, height, ledge, brow: 0.04 + random() * 0.13 }
  })
  // Talus foot, thrust lip, exposed shelf, overhanging brow and broken crest.
  for (let ring = 0; ring < 5; ring++) {
    for (const { x, z, depth, cut, height, ledge, brow } of columns) {
      const y = [-0.75, ledge, ledge + 0.008, height - brow, height][ring]
      const scale = [1, 0.96, 0.63, 0.76, crown][ring] * depth * (1 - random() * 0.15)
      const shear = y * dip * 1.23
      vertices.push(x * scale + shear, y, z * scale - Math.max(y, 0) * 0.17)
      cavity.push((cut ? 0.26 : 1) * [0.49, 1, 0.55, 0.95, 1][ring])
    }
  }
  vertices.push(-0.75 * dip * 1.23, -0.75, 0, dip * 1.23, 1, -0.17)
  cavity.push(0.4, 1)
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    for (let row = 0; row < 4; row++) {
      const a = row * n + i, b = row * n + j
      indices.push(a, b, a + n, b, b + n, a + n)
    }
    indices.push(j, i, n * 5, n * 4 + i, n * 4 + j, n * 5 + 1)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  geo.setAttribute('cliffCavity', new THREE.Float32BufferAttribute(cavity, 1))
  geo.setAttribute('cliffTile', new THREE.InstancedBufferAttribute(new Float32Array(MAX_PIECES * 2), 2))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}
