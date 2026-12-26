import { GROUP_VEHICLE, type RAPIER } from '../../core/physics'

/** Only chassis contacts need a second body. Moving terrain already has its own reference frame. */
export function supportingVehicle(collider: RAPIER.Collider | null): RAPIER.RigidBody | null {
  const membership = (collider?.collisionGroups?.() ?? 0) >>> 16
  return membership === GROUP_VEHICLE ? collider!.parent() : null
}

/**
 * A light chassis under a truck can move faster than the spring can extend. Limit the
 * impact part of the load by the closing momentum of the two masses, shared across
 * the wheels. Keep enough static load for an axle to carry the whole vehicle.
 */
export function vehicleLoad(target: RAPIER.RigidBody | null, load: number, speed: number,
  mass: number, wheels: number, dt: number, gravity: number): number {
  if (!target?.isDynamic()) return load
  const reduced = 1 / (1 / mass + target.invMass())
  const limit = (2 * mass * gravity + reduced * Math.max(0, -speed) / dt) / wheels
  return Math.max(0, Math.min(load, limit))
}

/** A force would be erased if the lower vehicle resets its forces later in the same tick.
 * An impulse survives either update order. Kinematic snapshots can carry but never recoil. */
export function reactAt(target: RAPIER.RigidBody | null, point: RAPIER.Vector,
  fx: number, fy: number, fz: number, dt: number): void {
  if (!target?.isDynamic() || !Number.isFinite(fx + fy + fz)) return
  target.applyImpulseAtPoint({ x: -fx * dt, y: -fy * dt, z: -fz * dt }, point, true)
}
