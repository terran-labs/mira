/**
 * A vehicle body's position, rotation and velocities, read from Rapier at most once per change.
 *
 * Every Rapier read (translation(), rotation(), linvel(), angvel()) crosses into wasm and
 * allocates: a raw vector, freed at once, and a new plain object. With nine bots the game made
 * about 320 of them per physics step, most of them the same body read again by another system
 * (the bots' minds reading every vehicle, the weather, rams, the bot gear) before anything
 * could have changed it.
 *
 * A body's state changes only when the world steps, or when something calls a method on the
 * body that sets it (setTranslation, setLinvel, applyImpulse, setBodyType, sleep...). So:
 * - each world counts its steps (World.step and its physics pipeline's step, which
 *   Game.stepPhysicsWorld calls directly) and its body removals in one epoch;
 * - every method of the body that is not a pure read, or a force or torque only applied at the
 *   next step, marks this body's copies stale;
 * - a copy is read from Rapier again when its epoch or the body has moved on.
 * The numbers are the same Rapier returns: nothing about the simulation changes.
 *
 * The objects returned are reused: read them now, never keep or change them. A caller that
 * keeps a position across steps must copy it, or call the body itself.
 *
 * Rapier reads into them in place (its getters take a target and copy from one shared buffer),
 * so a read from Rapier allocates nothing either. A stand-in body that ignores the target and
 * returns its own object is copied from as before.
 */
import type RAPIER from '@dimforge/rapier3d-compat'

export interface Vec3Read { readonly x: number; readonly y: number; readonly z: number }
export interface QuatRead { readonly x: number; readonly y: number; readonly z: number; readonly w: number }

/** Bumped by every step and body removal of every watched world. */
let epoch = 0
/** For tests and diagnostics: how many reads were answered from a copy, and how many went to Rapier. */
export const bodyStateCounts = { cached: 0, read: 0 }

const watchedWorlds = new WeakSet<object>()
type Stepper = { step?: (...args: unknown[]) => unknown }
function countCalls(target: Record<string, unknown> | undefined, name: string): void {
  const original = target?.[name]
  if (!target || typeof original !== 'function') return
  target[name] = function (this: unknown, ...args: unknown[]) {
    epoch++
    try { return (original as (...a: unknown[]) => unknown).apply(this, args) } finally { epoch++ }
  }
}
/** Count `world`'s steps and body removals, however they are made. Idempotent. */
export function watchWorld(world: RAPIER.World): void {
  if (watchedWorlds.has(world)) return
  watchedWorlds.add(world)
  const w = world as unknown as Record<string, unknown> & { physicsPipeline?: Stepper }
  countCalls(w, 'step')
  countCalls(w.physicsPipeline as Record<string, unknown> | undefined, 'step')
  countCalls(w, 'removeRigidBody')
}

/**
 * Methods that leave the body's current position, rotation and velocities as they are: pure
 * reads, and forces, torques and kinematic targets that only act when the world next steps.
 * Every other method (anything that sets, applies an impulse, sleeps, switches type, changes
 * mass or is added to Rapier later) marks the copies stale.
 */
const UNCHANGING = new Set([
  'constructor', 'translation', 'rotation', 'linvel', 'angvel', 'isValid', 'handle', 'mass', 'invMass', 'localCom', 'worldCom',
  'principalInertia', 'invPrincipalInertia', 'principalInertiaLocalFrame', 'effectiveInvMass', 'effectiveAngularInertia',
  'effectiveWorldInvInertia', 'bodyType', 'isDynamic', 'isFixed', 'isKinematic', 'isMoving', 'isSleeping', 'isEnabled',
  'isCcdEnabled', 'isSoftFrame', 'numColliders', 'collider', 'gravityScale', 'linearDamping', 'angularDamping', 'dominanceGroup',
  'softCcdPrediction', 'nextTranslation', 'nextRotation', 'userForce', 'userTorque', 'velocityAtPoint', 'enabledTranslations',
  'enabledRotations', 'additionalSolverIterations', 'additionalPgsIterations', 'softBody', 'softCluster',
  'addForce', 'addTorque', 'addForceAtPoint', 'resetForces', 'resetTorques', 'wakeUp',
  'setNextKinematicTranslation', 'setNextKinematicRotation',
])

export class BodyState {
  private readonly pos = { x: 0, y: 0, z: 0 }
  private readonly rot = { x: 0, y: 0, z: 0, w: 1 }
  private readonly vel = { x: 0, y: 0, z: 0 }
  private readonly ang = { x: 0, y: 0, z: 0 }
  // The epoch each copy was read in, NaN when stale.
  private posAt = NaN
  private rotAt = NaN
  private velAt = NaN
  private angAt = NaN

  constructor(private readonly body: RAPIER.RigidBody, world: RAPIER.World) {
    watchWorld(world)
    // Wrap, on this body only, every method that can change what the copies hold.
    const own = body as unknown as Record<string, unknown>
    const stale = () => { this.posAt = this.rotAt = this.velAt = this.angAt = NaN }
    for (let proto = Object.getPrototypeOf(body); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (UNCHANGING.has(name) || Object.prototype.hasOwnProperty.call(own, name)) continue
        const descriptor = Object.getOwnPropertyDescriptor(proto, name)
        if (!descriptor || typeof descriptor.value !== 'function') continue
        const original = descriptor.value as (...a: unknown[]) => unknown
        own[name] = function (this: unknown, ...args: unknown[]) { stale(); try { return original.apply(this, args) } finally { stale() } }
      }
    }
  }

  /** Mark the copies stale: for a caller that changed the body some other way. */
  invalidate(): void { this.posAt = this.rotAt = this.velAt = this.angAt = NaN }

  /** body.translation(), reused: read it now, do not keep it. */
  translation(): Vec3Read {
    if (this.posAt === epoch) { bodyStateCounts.cached++; return this.pos }
    const t = this.body.translation(this.pos); bodyStateCounts.read++
    if (t !== this.pos) { this.pos.x = t.x; this.pos.y = t.y; this.pos.z = t.z }
    this.posAt = epoch
    return this.pos
  }
  /** body.rotation(), reused: read it now, do not keep it. */
  rotation(): QuatRead {
    if (this.rotAt === epoch) { bodyStateCounts.cached++; return this.rot }
    const q = this.body.rotation(this.rot); bodyStateCounts.read++
    if (q !== this.rot) { this.rot.x = q.x; this.rot.y = q.y; this.rot.z = q.z; this.rot.w = q.w }
    this.rotAt = epoch
    return this.rot
  }
  /** body.linvel(), reused: read it now, do not keep it. */
  linvel(): Vec3Read {
    if (this.velAt === epoch) { bodyStateCounts.cached++; return this.vel }
    const v = this.body.linvel(this.vel); bodyStateCounts.read++
    if (v !== this.vel) { this.vel.x = v.x; this.vel.y = v.y; this.vel.z = v.z }
    this.velAt = epoch
    return this.vel
  }
  /** body.angvel(), reused: read it now, do not keep it. */
  angvel(): Vec3Read {
    if (this.angAt === epoch) { bodyStateCounts.cached++; return this.ang }
    const w = this.body.angvel(this.ang); bodyStateCounts.read++
    if (w !== this.ang) { this.ang.x = w.x; this.ang.y = w.y; this.ang.z = w.z }
    this.angAt = epoch
    return this.ang
  }
}
