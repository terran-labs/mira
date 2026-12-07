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

/** The cockpit centre aligns with the driver's eye, metres. */
export const COCKPIT_BELOW_EYE = 0

const cockpits = new Map<number, (out: THREE.Vector3) => THREE.Vector3>()
let lastHandle = NaN
let lastLocal: ((out: THREE.Vector3) => THREE.Vector3) | undefined

/** Register a body's cockpit: `local` writes the point in the body's frame (forward is -Z). */
export function setCockpit(handle: number, local: (out: THREE.Vector3) => THREE.Vector3): void {
  cockpits.set(handle, local)
  if (handle === lastHandle) lastLocal = local
}
export function clearCockpit(handle: number): void {
  cockpits.delete(handle)
  if (handle === lastHandle) { lastHandle = NaN; lastLocal = undefined }
}

/**
 * The muzzle in the body's frame: its cockpit if registered, else `up` metres above and
 * `ahead` metres in front of its centre.
 */
export function muzzleLocal(handle: number, out: THREE.Vector3, up = 0.4, ahead = 2.4): THREE.Vector3 {
  if (cockpits.size === 0) return out.set(0, up, -ahead)
  let local: ((out: THREE.Vector3) => THREE.Vector3) | undefined
  if (handle === lastHandle) {
    local = lastLocal
  } else {
    local = cockpits.get(handle)
    lastHandle = handle
    lastLocal = local
  }
  return local ? local(out) : out.set(0, up, -ahead)
}

/** The muzzle in the world, from the body's simulated pose. */
export function muzzleWorld(body: { handle: number; translation(): { x: number; y: number; z: number }; rotation(): { x: number; y: number; z: number; w: number } }, out: THREE.Vector3, up = 0.4, ahead = 2.4): THREE.Vector3 {
  muzzleLocal(body.handle, out, up, ahead)
  const r = body.rotation(), t = body.translation()
  const vx = out.x, vy = out.y, vz = out.z
  const qx = r.x, qy = r.y, qz = r.z, qw = r.w
  const tx = 2 * (qy * vz - qz * vy)
  const ty = 2 * (qz * vx - qx * vz)
  const tz = 2 * (qx * vy - qy * vx)
  out.x = vx + qw * tx + (qy * tz - qz * ty) + t.x
  out.y = vy + qw * ty + (qz * tx - qx * tz) + t.y
  out.z = vz + qw * tz + (qx * ty - qy * tx) + t.z
  return out
}
