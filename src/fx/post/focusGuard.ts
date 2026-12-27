/**
 * The murk focus's guard round the watched vehicle, sized from the vehicle's own bounds (issue 501).
 *
 * A sight line passing within the guard's core of its centre is never softened, and the
 * softening returns over the feather beyond it. The guard was a fixed sphere 3.6 m round the
 * vehicle's origin, sharp within 2.16 m. With the beta focus sharp only within 9 m of water and
 * the chase camera about 9 m back, the far half of the hull lay beyond the ramp's start, and any
 * of it more than 2.16 m from the origin was softened: in the round 2 browser check the
 * hovercraft's settled sharpness fell to 0.72 of main's. Omega reaches about 2.9 m from its
 * centre to a corner and the tank about 3.7 m, past even the old edge.
 *
 * So the core is the sphere round the vehicle's visible meshes (centre and radius from their
 * bounding boxes, refreshed twice a second as parts move or swap), never smaller than the old
 * core, and the feather keeps the old 1.44 m width beyond it. Every sight line that touches the
 * vehicle passes within its bounding sphere of the sphere's centre, so the whole silhouette is
 * sharp. The blur itself reaches about 7 pixels of a 900 pixel picture, about 0.1 m at 8.5 m
 * with the 80 degree chase view (63 pixels a metre), so it does not need a margin of its own.
 */
import * as THREE from 'three/webgpu'

/** The smallest core and the feather beyond it, metres: the guard that shipped before (3.6 m, sharp within 0.6 of it). */
export const GUARD_MIN_CORE = 3.6 * 0.6, GUARD_FEATHER = 3.6 * 0.4
/** Seconds between refreshes of a vehicle's bounds. */
const REFRESH_SECONDS = 0.5

interface Bounds { centre: THREE.Vector3; halfExtents: THREE.Vector3; radius: number; at: number }
const known = new WeakMap<THREE.Object3D, Bounds>()
const box = new THREE.Box3(), part = new THREE.Box3(), inverse = new THREE.Matrix4(), toRoot = new THREE.Matrix4(), sphere = new THREE.Sphere(), centreView = new THREE.Vector3()

/** The sphere round `root`'s visible meshes, in `root`'s own space. */
export function localBounds(root: THREE.Object3D, out: { centre: THREE.Vector3; halfExtents?: THREE.Vector3; radius: number }): { centre: THREE.Vector3; radius: number } {
  root.updateWorldMatrix(true, true)
  inverse.copy(root.matrixWorld).invert()
  box.makeEmpty()
  root.traverseVisible(o => {
    const geometry = (o as THREE.Mesh).geometry
    if (!(o as THREE.Mesh).isMesh || !geometry || (o as THREE.InstancedMesh).isInstancedMesh) return
    if (!geometry.boundingBox) geometry.computeBoundingBox()
    if (!geometry.boundingBox || geometry.boundingBox.isEmpty()) return
    toRoot.multiplyMatrices(inverse, o.matrixWorld)
    box.union(part.copy(geometry.boundingBox).applyMatrix4(toRoot))
  })
  if (out.halfExtents) box.getSize(out.halfExtents).multiplyScalar(0.5)
  if (box.isEmpty()) { out.centre.set(0, 0, 0); out.radius = 0; return out }
  box.getBoundingSphere(sphere)
  out.centre.copy(sphere.center); out.radius = sphere.radius
  return out
}

/** Share the mesh walk between motion blur and underwater focus. */
export function subjectBounds(subject: THREE.Object3D, now: number): Bounds {
  let b = known.get(subject)
  if (!b || now - b.at > REFRESH_SECONDS || now < b.at) {
    b = b ?? { centre: new THREE.Vector3(), halfExtents: new THREE.Vector3(), radius: 0, at: now }
    localBounds(subject, b); b.at = now
    known.set(subject, b)
  }
  return b
}

/** Write the view-space centre and edge radius, returning the sharp core radius. */
export function focusGuard(subject: THREE.Object3D, camera: THREE.Camera, guard: THREE.Vector4, now: number): number {
  const b = subjectBounds(subject, now)
  const core = Math.max(GUARD_MIN_CORE, b.radius * subject.matrixWorld.getMaxScaleOnAxis())
  const at = centreView.copy(b.centre).applyMatrix4(subject.matrixWorld).applyMatrix4(camera.matrixWorldInverse)
  guard.set(at.x, at.y, at.z, core + GUARD_FEATHER)
  return core
}
