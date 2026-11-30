/**
 * Where gear leaves a vehicle: the middle of its cockpit (owner, 30 November 2026: "All lasers
 * and other gear should be fired from the center of the cockpit of each vehicle"). It was a
 * fixed point 2.4 m ahead of the body's centre, which on the buggy is up by the nose.
 *
 * Each vehicle registers its cockpit as a point in its body's own frame (Vehicle, from the
 * ride camera's seat). Gear asks by body handle, so it needs no vehicle class, and a body with
 * nothing registered falls back to the old fixed muzzle the caller passes.
 */
import * as THREE from 'three/webgpu'

/** The cockpit centre sits this far below the driver's eye, metres. */
export const COCKPIT_BELOW_EYE = 0.15

const cockpits = new Map<number, (out: THREE.Vector3) => THREE.Vector3>()

/** Register a body's cockpit: `local` writes the point in the body's frame (forward is -Z). */
export function setCockpit(handle: number, local: (out: THREE.Vector3) => THREE.Vector3): void {
  cockpits.set(handle, local)
}
export function clearCockpit(handle: number): void {
  cockpits.delete(handle)
}

const q = new THREE.Quaternion()

/**
 * The muzzle in the body's frame: its cockpit if registered, else `up` metres above and
 * `ahead` metres in front of its centre.
 */
export function muzzleLocal(handle: number, out: THREE.Vector3, up = 0.4, ahead = 2.4): THREE.Vector3 {
  const local = cockpits.get(handle)
  return local ? local(out) : out.set(0, up, -ahead)
}

/** The muzzle in the world, from the body's simulated pose. */
export function muzzleWorld(body: { handle: number; translation(): { x: number; y: number; z: number }; rotation(): { x: number; y: number; z: number; w: number } }, out: THREE.Vector3, up = 0.4, ahead = 2.4): THREE.Vector3 {
  const r = body.rotation(), t = body.translation()
  return muzzleLocal(body.handle, out, up, ahead).applyQuaternion(q.set(r.x, r.y, r.z, r.w)).add(t as THREE.Vector3Like)
}
