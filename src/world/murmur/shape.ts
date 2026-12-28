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
import { SIGHT } from './score'

/** Points in one shape. Birds beyond this share stations with a small offset of their own. */
export const SHAPE_POINTS = 4096

export interface MurmurShape {
  /** `SHAPE_POINTS` positions (x, y, z) in the vehicle's own frame, centred, in units of half its longest side. */
  points: Float32Array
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

/** Surface points weighed for one drawing. */
const CANDIDATES = 60000
/** Cells across the driver's picture, and half its width in units of `half`. */
const GRID = 112, PICTURE = 1.4
/** Points this much behind the nearest one in their cell are hidden, in units of `half`. */
const SKIN = 0.05
/** A drop this deep between neighbouring cells is an edge worth drawing. */
const STEP_BACK = 0.12
/** Share of the birds on the outline and edges, packed close enough to make one dark line. The rest fill the faces. */
const EDGE_SHARE = 0.8

/** Width over height. First face a broad stern squarely, then lift a full wingspan into plan view. */
const REAR_FROM = 2, REAR_FULL = 2.4, WINGS_FROM = 2.6, WINGS_FULL = 3

/** Budget of triangles weighed per slice before `pause` is awaited. */
const SLICE = 40000

/**
 * Take `SHAPE_POINTS` points from the visible meshes under `root`, as its driver would draw it, in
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
    // Light is not part of a vehicle's shape: beams and glows are drawn additively, and a thruster's
    // flame carries its strength in `plume`, its mesh there at full length even while it is out.
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
    if (material?.blending === THREE.AdditiveBlending || mesh.userData.plume) return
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

  // Far more points than birds, spread by area over every mesh, inside and out.
  const random = rng(seed ^ 0x4d75726d)
  const many = new Float32Array(CANDIDATES * 3)
  for (let n = 0; n < CANDIDATES; n++) {
    const want = random() * total
    let lo = 0, hi = triangles - 1
    while (lo < hi) { const mid = (lo + hi) >> 1; if (area[mid] < want) lo = mid + 1; else hi = mid }
    let part = 0
    while (part + 1 < parts.length && starts[part + 1] <= lo) part++
    corner(parts[part], parts[part].from + lo - starts[part])
    let s = random(), t = random()
    if (s + t > 1) { s = 1 - s; t = 1 - t }
    many[n * 3] = (a.x + (b.x - a.x) * s + (c.x - a.x) * t - centre.x) / half
    many[n * 3 + 1] = (a.y + (b.y - a.y) * s + (c.y - a.y) * t - centre.y) / half
    many[n * 3 + 2] = (a.z + (b.z - a.z) * s + (c.z - a.z) * t - centre.z) / half
    if (pause && ++sinceYield >= SLICE / 4) { sinceYield = 0; await pause() }
  }
  const aspect = extent.x / extent.y
  const rear = THREE.MathUtils.smoothstep(aspect, REAR_FROM, REAR_FULL)
  if (!rear) return { points: drawn(many, random) }

  // Cancel the side view and the driver's upward gaze. For wings, lift the nose another
  // quarter turn so the tips are level and the fuselage occludes the landing gear.
  const wings = THREE.MathUtils.smoothstep(aspect, WINGS_FROM, WINGS_FULL)
  const sight = new THREE.Vector3(...SIGHT)
  const across = new THREE.Vector3().crossVectors(sight, new THREE.Vector3(0, 1, 0)).normalize()
  const turn = Math.atan2(sight.x, -sight.z) * rear
  const pitch = Math.atan(sight.y) * rear + Math.PI / 2 * wings
  const pose = new THREE.Matrix4().makeRotationAxis(across, pitch)
    .multiply(new THREE.Matrix4().makeRotationY(-turn))
  for (let n = 0; n < many.length; n += 3) a.fromArray(many, n).applyMatrix4(pose).toArray(many, n)

  const points = drawn(many, random)
  // In the stern view the canopy can be a whole deck length behind the lip. Keep a
  // shallow relief so pitching over a dune cannot pull the two outlines apart.
  const compress = (rear - wings) * .95
  if (compress > 0) {
    sight.normalize()
    for (let n = 0; n < points.length; n += 3) {
      a.fromArray(points, n)
      a.addScaledVector(sight, -a.dot(sight) * compress).toArray(points, n)
    }
  }
  return { points }
}

/**
 * Choose the birds' stations from `many` surface points as a pencil would: only what the driver
 * can see of the vehicle, most of it on the outline and on edges where one part stands in front
 * of another, such as a wheel before the body. Spread evenly by area the birds would crowd on
 * hidden parts inside, and the vehicle would read as a cloud.
 */
function drawn(many: Float32Array, random: () => number): Float32Array {
  const sight = new THREE.Vector3(...SIGHT).normalize()
  const right = new THREE.Vector3().crossVectors(sight, new THREE.Vector3(0, 1, 0)).normalize()
  const up = new THREE.Vector3().crossVectors(right, sight)
  const count = many.length / 3, cells = GRID * GRID
  // How near the nearest surface is in each cell of the driver's picture.
  const nearest = new Float32Array(cells).fill(Infinity)
  const cell = new Int32Array(count), depth = new Float32Array(count)
  const p = new THREE.Vector3()
  const across = (v: number): number => Math.min(GRID - 2, Math.max(1, Math.floor((v / PICTURE + 1) * 0.5 * GRID)))
  for (let n = 0; n < count; n++) {
    p.fromArray(many, n * 3)
    cell[n] = across(p.dot(up)) * GRID + across(p.dot(right))
    depth[n] = p.dot(sight)
    nearest[cell[n]] = Math.min(nearest[cell[n]], depth[n])
  }
  // A cell is on an edge when a neighbour shows open sky or something well behind it.
  const seen = new Uint16Array(cells), edge = new Uint8Array(cells)
  for (let n = 0; n < count; n++) if (depth[n] <= nearest[cell[n]] + SKIN) seen[cell[n]]++
  let edges = 0, faces = 0
  for (let k = GRID + 1; k < cells - GRID - 1; k++) {
    if (seen[k] === 0) continue
    for (const by of [-1, 1, -GRID, GRID]) if (nearest[k + by] > nearest[k] + STEP_BACK) edge[k] = 1
    if (edge[k]) edges++; else faces++
  }
  // Every cell of one sort is equally likely, however many points the mesh gave it.
  const sum = new Float64Array(count)
  let total = 0
  for (let n = 0; n < count; n++) {
    const k = cell[n]
    if (depth[n] <= nearest[k] + SKIN) total += (edge[k] ? EDGE_SHARE / edges : (1 - EDGE_SHARE) / Math.max(1, faces)) / seen[k]
    sum[n] = total
  }
  const points = new Float32Array(SHAPE_POINTS * 3)
  for (let n = 0; n < SHAPE_POINTS; n++) {
    const want = random() * total
    let lo = 0, hi = count - 1
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sum[mid] < want) lo = mid + 1; else hi = mid }
    points.set(many.subarray(lo * 3, lo * 3 + 3), n * 3)
  }
  return points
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
    if (random() < 0.85) {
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
