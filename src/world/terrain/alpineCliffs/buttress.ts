import * as THREE from 'three/webgpu'
import { clamp01, perlin, ridged, smoothstep } from '../noise'
import { DIP_X, DIP_Z, MAX_PIECES } from './bands'

// The finest ring has a sample every 2 to 3 metres on a 60 m wide wall.
// Coarser rings use exact subsets, so the rock cannot change phase at a LOD seam.
const COLUMNS = 64
const ROWS = 40
export const CONTACT_STRIDE = COLUMNS * ROWS + 2
const SEED = 807

/** One closed, star-shaped shell. Local +Z is downhill. Y is in units of exposed height. */
function sculpt(i: number, j: number, calm = false) {
  const angle = i * Math.PI * 2 / COLUMNS
  const x = Math.sin(angle), z = Math.cos(angle)
  const t = (j - 8) / 32
  const h = Math.max(0, t)
  const skirt = Math.min(0, t) * 3
  const bend = perlin(x * 2.1 + h * 2, z * 2.1 - h, SEED)
  // A calm wall (#830): the mesh has a vertex every 2 to 3 m, so the terms finer than that fade out
  // above the foot instead of folding into teeth. Broad towers carry the skyline; the shader draws the joints.
  const top = calm ? smoothstep(0.02, 0.3, h) : 0
  const weather = perlin(x * 9 + h * 15, z * 9 - h * 19, SEED + 1) * (1 - top)
  // Inclined thrust sheets cut the taper. Compress the two rows
  // straddling each lip into a physical shelf, with a shallow undercut below it.
  const phase = (j % 8) / 8
  const shelf = smoothstep(0.5, 0.625, phase)
  const bench = h > 0 ? (phase - shelf) * 0.033 : 0
  const lip = Math.max(0, 1 - Math.abs(phase - 0.5) * 4)
  const heel = Math.max(0, 1 - Math.abs(phase - 0.625) * 6)
  const strength = smoothstep(-0.47, 0.27, perlin(x * 1.7 + h * 3, z * 2.2 + h * 4, SEED + 5))
  const steps = smoothstep(0, 0.16, h) * (1 - smoothstep(0.86, 1, h)) * (0.23 + strength * 0.77) * (1 - top * 0.6)

  // A deep joint persists across beds. Smaller branching fissures die out
  // against the stronger stone. Neither field needs a baked cavity texture.
  const joint = ridged(x * 1.7 + h * 0.71, z * 1.7 - h * 1.24, SEED + 2, 3)
  const split = ridged(x * 4.7 - h * 2.5, z * 4.7 + h * 4, SEED + 3, 2)
  // A narrow, wandering cleft branches at a change in bed strength.
  const cleft = Math.abs(x + 0.19 * z - 0.27 * h + 0.095 * bend)
  const chimney = (1 - smoothstep(0.018, 0.17, cleft)) * smoothstep(0.06, 0.45, h)
  const crack = smoothstep(0.56, 0.98, joint) * 0.18 * (1 - top * 0.45) + split * 0.097 * (1 - top) + chimney * 0.19 * (1 - top * 0.45)
  const erosion = perlin(x * 4 + h * 7, z * 4 - h * 6, SEED + 4) * 0.13 * (1 - top * 0.5) + weather * 0.069
  const toe = 0.98 - 0.16 * smoothstep(-0.2, 0.4, t)
  // Strip one shoulder more heavily. Carry a wide face up to the crest
  // on the other, leaving a broken, sloping divide between the two.
  const spall = smoothstep(0.48, 1, h) * (0.19 - x * 0.19)
  const crown = Math.sqrt(Math.max(0, 1 - h ** (calm ? 8 : 7)))
  const radius = Math.min(1, toe + bend * 0.21 - crack + erosion - spall
    + steps * (lip * 0.068 - heel * 0.12 + bench * 0.48)) * crown
  const px = x * radius
  // Swing the divide downhill and back, so no view finds one straight ridge.
  const pz = z * radius + top * perlin(px * 2.6 + 3.1, h * 1.3, SEED + 6) * 0.1
  // Apply the dip to the final displaced position, so the ledge itself tilts.
  const tilt = (px * DIP_X + pz * DIP_Z) * smoothstep(-0.2, 0.05, t) * (1 - smoothstep(0.88, 1, h))
  const serration = (bend * 0.041 + weather * 0.012 - crack * 0.09 - chimney * 0.06) * crown
    + top * crown * perlin(px * 1.4, pz * 1.4 + 7.7, SEED + 7) * 0.09
  const y = j === 0 ? -0.75 : Math.min(1, skirt + h + steps * bench + tilt + serration)
  return {
    x: px + h * 0.095, y, z: pz - h * 0.19, tilt,
    cavity: clamp01(0.99 - crack * 2.55 - heel * steps * 0.36 - Math.max(0, -t)),
  }
}

/** `calm` is the wall of a world made since terrain.alpineCrests (#830). Without it the shell is the one
 * every earlier world was drawn and collided with, bit for bit. */
export function buildButtress(lod: number, { calm = false }: { calm?: boolean } = {}): THREE.BufferGeometry {
  const stride = 1 << lod
  const n = COLUMNS / stride, rows = ROWS / stride
  const vertices: number[] = []
  const cavity: number[] = []
  const indices: number[] = []
  const deltas: number[] = []

  // The morph target is the point on the corresponding coarse triangle,
  // including its diagonal. Transitioning the index density then moves no edge.
  const at = (i: number, j: number) => sculpt((i % n) * stride, j * stride, calm)
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i < (j === rows ? 1 : n); i++) {
      const v = at(i, j)
      vertices.push(v.x, v.y, v.z)
      // Every coarser shell is a subset of the same sampled surface.
      cavity.push(v.cavity, v.tilt, (j * COLUMNS + i) * stride)
      if (lod < 3 && ((i | j) & 1)) {
        const a = at(i - (i & 1), j + (j & 1))
        const b = at(i + (i & 1), j - (j & 1))
        deltas.push((a.x + b.x) / 2 - v.x, (a.y + b.y) / 2 - v.y,
          (a.z + b.z) / 2 - v.z, (a.tilt + b.tilt) / 2 - v.tilt)
      } else deltas.push(0, 0, 0, 0)
    }
  }
  vertices.push(0, -0.75, 0)
  cavity.push(0.4, 0, CONTACT_STRIDE - 1)
  deltas.push(0, 0, 0, 0)
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n
    for (let j = 0; j < rows; j++) {
      const a = j * n + i, b = j * n + next
      if (j === rows - 1) indices.push(a, b, rows * n)
      else indices.push(a, b, a + n, b, b + n, a + n)
    }
    indices.push(next, i, rows * n + 1)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  geo.setAttribute('cliffCavity', new THREE.Float32BufferAttribute(cavity, 3))
  geo.setAttribute('cliffGround', new THREE.InstancedBufferAttribute(new Float32Array(MAX_PIECES * 4), 4))
  geo.setAttribute('cliffDelta', new THREE.Float32BufferAttribute(deltas, 4))
  geo.setAttribute('cliffDip', new THREE.InstancedBufferAttribute(new Float32Array(MAX_PIECES * 2), 2))
  geo.setAttribute('cliffTile', new THREE.InstancedBufferAttribute(new Float32Array(MAX_PIECES * 3), 3))
  geo.setAttribute('cliffMorph', new THREE.InstancedBufferAttribute(new Float32Array(MAX_PIECES * 4), 4))
  // The collision surface shares this index buffer across all sites.
  geo.setIndex(new THREE.Uint32BufferAttribute(indices, 1))
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}
