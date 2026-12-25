/**
 * What the Murmur draws (issue #1094): points on the surface of a vehicle, and an arrow.
 *
 * A vehicle's drawing is taken from the meshes it is made of, whatever vehicle it is: nothing
 * here knows a vehicle kind. A new vehicle is drawn because it has triangles.
 *
 * Points are picked with a generator seeded from the world seed, so every client that builds
 * the same vehicle picks the same points.
 */
import * as THREE from 'three/webgpu'
import { rng } from '../terrain/noise'

/** Points in one shape. Birds beyond this share stations with a small offset of their own. */
export const SHAPE_POINTS = 4096

export interface MurmurShape {
  /** `SHAPE_POINTS` positions (x, y, z) in the vehicle's own frame, centred, in units of `half`. */
  points: Float32Array
  /** Half of the vehicle's longest side, metres: the drawing's size follows it. */
  half: number
}

interface Part {
  position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute
  index: THREE.BufferAttribute | null
  matrix: THREE.Matrix4
  /** First and one past last triangle. */
  from: number
  to: number
}

function shown(o: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) {
    if (!p.visible) return false
    if (p === root) break
  }
  return true
}

/** Budget of triangles weighed per slice before `pause` is awaited. */
const SLICE = 40000

/**
 * Take `SHAPE_POINTS` points from the visible meshes under `root`, weighted by area, in
 * `root`'s frame. With `pause` the work yields between slices, so a vehicle swapped in during
 * play is sampled across frames instead of in one. Returns null for a root with no triangles.
 */
export async function sampleVehicleShape(
  root: THREE.Object3D, seed: number, pause?: () => Promise<void>,
): Promise<MurmurShape | null> {
  root.updateWorldMatrix(true, true)
  const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert()
  const parts: Part[] = []
  root.traverse(o => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh || !shown(o, root)) return
    const position = mesh.geometry?.getAttribute('position')
    if (!position || position.itemSize < 3) return
    // Light is not part of a vehicle's shape: beams, flames and glows are drawn additively.
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
    if (material?.blending === THREE.AdditiveBlending) return
    const index = mesh.geometry.getIndex()
    const drawn = mesh.geometry.drawRange
    const all = (index ? index.count : position.count) / 3
    const from = Math.min(all, Math.floor(drawn.start / 3))
    const to = Math.min(all, from + (Number.isFinite(drawn.count) ? Math.floor(drawn.count / 3) : all))
    if (to <= from) return
    const local = new THREE.Matrix4().multiplyMatrices(toRoot, mesh.matrixWorld)
    const instanced = o as THREE.InstancedMesh
    if (instanced.isInstancedMesh) {
      const each = new THREE.Matrix4()
      for (let i = 0; i < instanced.count; i++) {
        instanced.getMatrixAt(i, each)
        parts.push({ position, index, matrix: new THREE.Matrix4().multiplyMatrices(local, each), from, to })
      }
    } else parts.push({ position, index, matrix: local, from, to })
  })

  let triangles = 0
  for (const p of parts) triangles += p.to - p.from
  if (triangles === 0) return null

  // Cumulative area, one entry per triangle across every part.
  const area = new Float64Array(triangles)
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  const ab = new THREE.Vector3(), ac = new THREE.Vector3()
  const corner = (p: Part, tri: number): void => {
    const i = tri * 3
    const ia = p.index ? p.index.getX(i) : i, ib = p.index ? p.index.getX(i + 1) : i + 1, ic = p.index ? p.index.getX(i + 2) : i + 2
    a.fromBufferAttribute(p.position, ia).applyMatrix4(p.matrix)
    b.fromBufferAttribute(p.position, ib).applyMatrix4(p.matrix)
    c.fromBufferAttribute(p.position, ic).applyMatrix4(p.matrix)
  }
  const box = new THREE.Box3()
  let total = 0, at = 0, sinceYield = 0
  for (const p of parts) {
    for (let tri = p.from; tri < p.to; tri++) {
      corner(p, tri)
      const size = ab.subVectors(b, a).cross(ac.subVectors(c, a)).length() * 0.5
      if (Number.isFinite(size) && size > 0) {
        total += size
        box.expandByPoint(a).expandByPoint(b).expandByPoint(c)
      }
      area[at++] = total
      if (pause && ++sinceYield >= SLICE) { sinceYield = 0; await pause() }
    }
  }
  if (!(total > 0)) return null

  const centre = box.getCenter(new THREE.Vector3())
  const extent = box.getSize(new THREE.Vector3())
  const half = Math.max(extent.x, extent.y, extent.z) * 0.5
  if (!(half > 0)) return null

  // Which part a triangle number belongs to.
  const starts: number[] = []
  let run = 0
  for (const p of parts) { starts.push(run); run += p.to - p.from }

  const random = rng(seed ^ 0x4d75726d)
  const points = new Float32Array(SHAPE_POINTS * 3)
  for (let n = 0; n < SHAPE_POINTS; n++) {
    const want = random() * total
    let lo = 0, hi = triangles - 1
    while (lo < hi) { const mid = (lo + hi) >> 1; if (area[mid] < want) lo = mid + 1; else hi = mid }
    let part = 0
    while (part + 1 < parts.length && starts[part + 1] <= lo) part++
    corner(parts[part], parts[part].from + lo - starts[part])
    let s = random(), t = random()
    if (s + t > 1) { s = 1 - s; t = 1 - t }
    points[n * 3] = (a.x + (b.x - a.x) * s + (c.x - a.x) * t - centre.x) / half
    points[n * 3 + 1] = (a.y + (b.y - a.y) * s + (c.y - a.y) * t - centre.y) / half
    points[n * 3 + 2] = (a.z + (b.z - a.z) * s + (c.z - a.z) * t - centre.z) / half
  }
  return { points, half }
}

/**
 * The arrow: a flat arrow along +x, one unit either way, with most of its points on its edge
 * so the outline is crisp and the rest filling it. Generated, the same on every client.
 */
export function arrowShape(seed: number): Float32Array {
  const random = rng(seed ^ 0x6172726f)
  const points = new Float32Array(SHAPE_POINTS * 3)
  // Outline, counter-clockwise: tail, shaft, barb, tip, barb, shaft.
  const S = 0.15, B = 0.5, N = 0.15
  const outline = [[-1, -S], [N, -S], [N, -B], [1, 0], [N, B], [N, S], [-1, S]]
  const lengths = outline.map((p, i) => {
    const q = outline[(i + 1) % outline.length]
    return Math.hypot(q[0] - p[0], q[1] - p[1])
  })
  const around = lengths.reduce((sum, l) => sum + l, 0)
  for (let n = 0; n < SHAPE_POINTS; n++) {
    let x: number, y: number
    if (random() < 0.6) {
      let d = random() * around, i = 0
      while (i < lengths.length - 1 && d > lengths[i]) d -= lengths[i++]
      const p = outline[i], q = outline[(i + 1) % outline.length], k = d / lengths[i]
      x = p[0] + (q[0] - p[0]) * k
      y = p[1] + (q[1] - p[1]) * k
    } else if (random() < 0.62) {
      // Shaft, by its share of the arrow's area.
      x = -1 + random() * (1 + N)
      y = (random() * 2 - 1) * S
    } else {
      // Head: narrower toward the tip.
      const k = Math.sqrt(random())
      x = 1 - k * (1 - N)
      y = (random() * 2 - 1) * B * k
    }
    points[n * 3] = x
    points[n * 3 + 1] = y
    points[n * 3 + 2] = (random() * 2 - 1) * 0.03
  }
  return points
}
