import { GROUP_VEHICLE, GROUP_WHEEL, RAPIER, groups } from '../../core/physics'

const WHEEL_SURFACE = groups(GROUP_VEHICLE, GROUP_WHEEL)

// A wheel query has its own collision groups, independent of its chassis mask.
const held = new WeakSet<RAPIER.RigidBody>()

export function holdWheelContacts(body: RAPIER.RigidBody, active: boolean): void {
  if (active) held.add(body)
  else held.delete(body)
}

class SpillContacts {
  readonly peers = new Set<RAPIER.RigidBody>()
  readonly supports = (collider: RAPIER.Collider): boolean => {
    if (!wheelSupport(collider)) return false
    const parent = collider.parent()
    return !parent || !this.peers.has(parent)
  }
}

const spilling = new WeakMap<RAPIER.RigidBody, SpillContacts>()

/** A parked vehicle can have several arrivals spilling off it at once. */
export function spillWheelContacts(a: RAPIER.RigidBody, b: RAPIER.RigidBody, active: boolean): void {
  for (const [body, other] of [[a, b], [b, a]]) {
    let contacts = spilling.get(body)
    if (active) {
      if (!contacts) spilling.set(body, contacts = new SpillContacts())
      contacts.peers.add(other)
    } else if (contacts?.peers.delete(other) && !contacts.peers.size) spilling.delete(body)
  }
}

/** Probes may stand on the canopy sensors, never on a trigger or a plant's pressure field. */
export function wheelSupport(collider: RAPIER.Collider): boolean {
  return !collider.isSensor() || collider.collisionGroups() === WHEEL_SURFACE
}

function groundOnly(collider: RAPIER.Collider): boolean {
  return !collider.isSensor() && !(collider.collisionGroups() >>> 16 & GROUP_VEHICLE)
}

export function wheelSupportFor(body: RAPIER.RigidBody | undefined): typeof wheelSupport {
  if (!body) return wheelSupport
  if (held.has(body)) return groundOnly
  return spilling.get(body)?.supports ?? wheelSupport
}

/** A probe surface must not enter physical chassis sweeps, guard contacts or CCD. */
export function addWheelSurface(world: RAPIER.World, body: RAPIER.RigidBody, points: Float32Array): void {
  const hull = RAPIER.ColliderDesc.convexHull(points)
  if (!hull) throw new Error('Invalid vehicle support surface')
  world.createCollider(hull.setSensor(true).setDensity(0).setCollisionGroups(WHEEL_SURFACE), body)
}

/** Only chassis contacts need a second body. Moving terrain already has its own reference frame. */
export function supportingVehicle(collider: RAPIER.Collider | null): RAPIER.RigidBody | null {
  if (!collider) return null
  const membership = (collider.collisionGroups?.() ?? 0) >>> 16
  return membership === GROUP_VEHICLE ? collider.parent() : null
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
