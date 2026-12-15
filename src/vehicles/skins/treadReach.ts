import { Matrix4, Vector3, type BufferGeometry, type Object3D } from 'three/webgpu'
import { ConvexHull } from 'three/addons/math/ConvexHull.js'

/**
 * How far a drawn wheel reaches from its hub toward the ground, read from the wheel's own drawn
 * vertices (issue 592). Every seated vehicle answers with this one measure, so a tyre of any shape
 * (a sculpted model, a generated stand-in, lugs, a wider or taller build) touches the drawn ground
 * as it is drawn, at its current steer, spin and size.
 */

const POINTS = new WeakMap<BufferGeometry, Float32Array>()

/** How many hulls have been found this session: a test's view of whether one was found in play. */
export const treadStats = { hulls: 0 }

/**
 * The vertices of a drawn wheel that can touch a support plane: its convex hull's (issue 592). The
 * farthest reach in any direction is always at a hull vertex, so this is exact, and a tyre of a few
 * thousand vertices keeps a few hundred: seating walks those each draw instead of the whole mesh.
 * Found once per geometry and kept for as long as it lives; geometries are shared, so every
 * vehicle of a build pays once, when its wheels are mounted. Checked against the full walk in
 * tests/vehicles2/wheel-seating.test.ts on the stock tyres.
 */
export function treadPoints(geometry: BufferGeometry): Float32Array {
  let points = POINTS.get(geometry)
  if (points) return points
  const position = geometry.attributes.position
  const all: Vector3[] = []
  for (let i = 0; i < position.count; i++) all.push(new Vector3(position.getX(i), position.getY(i), position.getZ(i)))
  const kept = new Set<Vector3>()
  try {
    for (const face of new ConvexHull().setFromPoints(all).faces) {
      let edge = face.edge
      do { kept.add(edge.head().point); edge = edge.next } while (edge !== face.edge)
    }
  } catch { /* A degenerate wheel (flat, or a line) has no hull: walk every vertex. */ }
  const list = kept.size >= 4 ? [...kept] : all
  treadStats.hulls++
  points = new Float32Array(list.length * 3)
  list.forEach((p, i) => { points![i * 3] = p.x; points![i * 3 + 1] = p.y; points![i * 3 + 2] = p.z })
  POINTS.set(geometry, points)
  return points
}

/**
 * The farthest any of `points` reaches along `-normal`, once `meshToHub` has placed them in the
 * vehicle's frame with the hub at the origin. `normal` is the support plane's normal in that frame.
 * The normal is turned into the mesh's own frame once, so each vertex costs three multiply-adds.
 */
export function treadReach(points: Float32Array, normal: Vector3, meshToHub: Matrix4): number {
  const e = meshToHub.elements
  const nx = -normal.x, ny = -normal.y, nz = -normal.z
  const ax = e[0] * nx + e[1] * ny + e[2] * nz
  const ay = e[4] * nx + e[5] * ny + e[6] * nz
  const az = e[8] * nx + e[9] * ny + e[10] * nz
  let best = -Infinity
  for (let i = 0; i < points.length; i += 3) {
    const d = ax * points[i] + ay * points[i + 1] + az * points[i + 2]
    if (d > best) best = d
  }
  return best + e[12] * nx + e[13] * ny + e[14] * nz
}

const LOCAL = new Matrix4()
const ZERO = new Vector3(0, 0, 0)

/**
 * The matrix from `mesh` up to `hub`'s parent, leaving out the hub's own position: its steer and
 * everything below it (size, mirroring, spin, pod rock) as last set. Composed into a scratch
 * matrix rather than calling `updateMatrix()` on scene nodes, so a read made between `update()`
 * and seating cannot overwrite `hub.matrix` behind `VehicleMatrixWalk`'s PRS cache (#639). Null
 * when `mesh` is no longer under `hub` (it was removed or replaced), so a stale mesh is never
 * measured.
 */
export function meshToHubMatrix(mesh: Object3D, hub: Object3D, out: Matrix4): Matrix4 | null {
  out.identity()
  let o: Object3D | null = mesh
  for (; o && o !== hub; o = o.parent) {
    if (o.matrixAutoUpdate) LOCAL.compose(o.position, o.quaternion, o.scale)
    else LOCAL.copy(o.matrix)
    out.premultiply(LOCAL)
  }
  if (!o) return null
  if (hub.matrixAutoUpdate) {
    LOCAL.compose(ZERO, hub.quaternion, hub.scale)
    out.premultiply(LOCAL)
  } else {
    const e = out.premultiply(hub.matrix).elements
    e[12] -= hub.position.x; e[13] -= hub.position.y; e[14] -= hub.position.z
  }
  return out
}
