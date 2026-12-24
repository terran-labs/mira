/**
 * The nose tip of a vehicle: where its bumper winch is (issue 452). The Energy Grapple leaves
 * from here, its cord is tied here and its pull acts toward here, so a tow looks and feels like
 * a winch on the front bumper, not a line out of the driver's seat. Other gear (Plasma Thunder,
 * Yoink) still leaves the cockpit (cockpit.ts); nothing there is changed.
 *
 * Plain maths on the body's simulated pose: no renderer.
 */
import type * as THREE from 'three/webgpu'

/** A vehicle with no nose of its own: a little ahead of a small body's middle (the body frame: -Z forward, +Y up). */
export const NOSE_FALLBACK: readonly [number, number, number] = [0, 0.30, -1.90]
/** A vehicle with no rear tow-hitch receiver of its own: rear bumper on the centre line (+Z rear, #475). */
export const HITCH_FALLBACK: readonly [number, number, number] = [0, 0.25, 1.90]

export interface Nosed {
  body: { translation(): { x: number; y: number; z: number }; rotation(): { x: number; y: number; z: number; w: number } }
  /** The foremost point of the body in its own frame (Vehicle.noseLocal). */
  noseLocal?(out: THREE.Vector3): THREE.Vector3
  /** The rear tow-hitch receiver in the body's own frame (Vehicle.towHitchLocal, #475). */
  towHitchLocal?(out: THREE.Vector3): THREE.Vector3
}

function localToWorld(vehicle: Nosed, out: THREE.Vector3): THREE.Vector3 {
  const r = vehicle.body.rotation(), t = vehicle.body.translation()
  const vx = out.x, vy = out.y, vz = out.z
  const qx = r.x, qy = r.y, qz = r.z, qw = r.w
  const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx)
  out.x = vx + qw * tx + (qy * tz - qz * ty) + t.x
  out.y = vy + qw * ty + (qz * tx - qx * tz) + t.y
  out.z = vz + qw * tz + (qx * ty - qy * tx) + t.z
  return out
}

/** The nose tip in the world, from the body's simulated pose, into `out`. */
export function noseWorld(vehicle: Nosed, out: THREE.Vector3): THREE.Vector3 {
  if (vehicle.noseLocal) vehicle.noseLocal(out); else out.set(NOSE_FALLBACK[0], NOSE_FALLBACK[1], NOSE_FALLBACK[2])
  return localToWorld(vehicle, out)
}

/** The rear tow-hitch receiver in the world, from the body's simulated pose, into `out` (#475). */
export function towHitchWorld(vehicle: Nosed, out: THREE.Vector3): THREE.Vector3 {
  if (vehicle.towHitchLocal) vehicle.towHitchLocal(out); else out.set(HITCH_FALLBACK[0], HITCH_FALLBACK[1], HITCH_FALLBACK[2])
  return localToWorld(vehicle, out)
}

/**
 * How much of the way from the centre of mass to the nose the winch's pull acts at. At the nose
 * itself (1) a pull from the side spins a light craft round its own middle and whips it; at the
 * centre of mass (0) the vehicle is dragged sideways and never turns to face the load. Part way,
 * the nose lifts over a ledge and the vehicle swings round to follow, without the whip.
 */
export const NOSE_LEVER = 0.4

/** The point a pull acts at: `lever` of the way from the centre of mass to the nose. */
export function pullPoint(com: { x: number; y: number; z: number }, nose: { x: number; y: number; z: number }, lever: number, out: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  const k = Number.isFinite(lever) ? Math.min(1, Math.max(0, lever)) : 0
  out.x = com.x + (nose.x - com.x) * k; out.y = com.y + (nose.y - com.y) * k; out.z = com.z + (nose.z - com.z) * k
  return out
}

/** The velocity of a point of a body: its centre's, plus its spin's share there (linear + angular cross arm). */
export function pointVelocity(linear: { x: number; y: number; z: number }, angular: { x: number; y: number; z: number }, com: { x: number; y: number; z: number }, point: { x: number; y: number; z: number }, out: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  const rx = point.x - com.x, ry = point.y - com.y, rz = point.z - com.z
  out.x = linear.x + angular.y * rz - angular.z * ry
  out.y = linear.y + angular.z * rx - angular.x * rz
  out.z = linear.z + angular.x * ry - angular.y * rx
  return out
}
