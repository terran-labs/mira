/** How the laboratory's camera takes a model into its picture. The page and the test that nothing is cut off use the same lines. */
import * as THREE from 'three/webgpu'
import type { View } from './types'

/** Where a model is first looked at from, and the lens it is looked at through. */
export const FIRST: View = { yaw: -.68, pitch: .52, lens: 34 }
/** Half a picture over the half of it a model fills at most: rather more than a tenth stays free on every side. */
const ROOM = 1.14

const right = new THREE.Vector3(), up = new THREE.Vector3()

/** The corners of a box, seen from its middle. */
export function cornersOf(box: THREE.Box3): THREE.Vector3[] {
  const middle = box.getCenter(new THREE.Vector3()), corners: THREE.Vector3[] = []
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z).sub(middle))
  return corners
}

/** The unit vector towards somebody who looks from this far round and this far up, radians. */
export const towards = (yaw: number, pitch: number, out: THREE.Vector3) => out.setFromSphericalCoords(1, Math.PI / 2 - pitch, yaw)

/** How far off, that way, a camera has all of these corners in its picture. */
export function holdsFrom(corners: readonly THREE.Vector3[], direction: THREE.Vector3, camera: THREE.PerspectiveCamera): number {
  right.crossVectors(camera.up, direction).normalize()
  up.crossVectors(direction, right)
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
  let distance = 0
  for (const corner of corners) {
    const across = Math.max(Math.abs(corner.dot(right)) / camera.aspect, Math.abs(corner.dot(up)))
    distance = Math.max(distance, corner.dot(direction) + ROOM * across / tan)
  }
  return distance
}
