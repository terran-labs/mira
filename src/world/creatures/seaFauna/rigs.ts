/**
 * Sea animals (issue #863): a swim pose in, joint turns out.
 *
 * An animal is named joints at a rest pose. Nothing here rewrites a vertex: a frame only turns
 * joints, as the ground animals' rig does. Axis meaning, the same on every joint: `rotation.z`
 * positive lifts the +X end, `rotation.y` positive swings it toward -Z, `rotation.x` positive
 * rolls the right side down. An animal's own rig lives beside its model.
 */
import type * as THREE from 'three/webgpu'
import type { SwimPose } from '../swim/pose'

/** Place a root on a pose: heading, then climb, then bank and spin about the body's own axis. */
export function placeRoot(root: THREE.Object3D, pose: SwimPose, x: number, z: number, pitch: number, roll: number): void {
  root.position.set(x, pose.y, z)
  root.rotation.set(roll, pose.yaw, pitch, 'YZX')
}
