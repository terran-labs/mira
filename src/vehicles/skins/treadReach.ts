import type { BufferGeometry, Matrix4, Object3D, Vector3 } from 'three/webgpu'

/**
 * How far a drawn wheel reaches from its hub toward the ground, read from the wheel's own drawn
 * vertices (issue 592). Every seated vehicle answers with this one measure, so a tyre of any shape
 * (a sculpted model, a generated stand-in, lugs, a wider or taller build) touches the drawn ground
 * as it is drawn, at its current steer, spin and size.
 */

const POINTS = new WeakMap<BufferGeometry, Float32Array>()

/** A geometry's vertex positions as a flat array, read once and kept for as long as the geometry lives. */
export function treadPoints(geometry: BufferGeometry): Float32Array {
  let points = POINTS.get(geometry)
  if (points) return points
  const position = geometry.attributes.position
  points = new Float32Array(position.count * 3)
  for (let i = 0; i < position.count; i++) {
    points[i * 3] = position.getX(i)
    points[i * 3 + 1] = position.getY(i)
    points[i * 3 + 2] = position.getZ(i)
  }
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

/**
 * The matrix from `mesh` up to `hub`'s parent, leaving out the hub's own position: its steer and
 * everything below it (size, mirroring, spin) as last set. Local matrices are refreshed on the way
 * up, since a wheel is posed after the scene last updated its matrices. Null when `mesh` is no
 * longer under `hub` (it was removed or replaced), so a stale mesh is never measured.
 */
export function meshToHubMatrix(mesh: Object3D, hub: Object3D, out: Matrix4): Matrix4 | null {
  out.identity()
  let o: Object3D | null = mesh
  for (; o && o !== hub; o = o.parent) {
    o.updateMatrix()
    out.premultiply(o.matrix)
  }
  if (!o) return null
  hub.updateMatrix()
  const e = out.premultiply(hub.matrix).elements
  e[12] -= hub.position.x; e[13] -= hub.position.y; e[14] -= hub.position.z
  return out
}
