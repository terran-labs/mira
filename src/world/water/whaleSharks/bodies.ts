/**
 * Whale shark bodies in the physics world (issue #717).
 *
 * A shark near this player has a kinematic body: rounded capsules along its spine, moved each
 * fixed step to the place its pose says (`setNextKinematicTranslation`/`Rotation`, so Rapier
 * knows its velocity and contacts are soft and continuous). A kinematic body takes no impulse,
 * so a vehicle that meets a shark is the one that slides off, by ordinary contact; the shark
 * keeps its course. Nothing a vehicle does reaches the pose.
 *
 * The colliders are registered here, so gear can tell a shark from the ground:
 * - lasers and tag shots pass through every shark (`isWhaleSharkCollider`), so a shot has no
 *   impact on the animal at all, not even a spark;
 * - the grapple attaches to an adult and passes through a young one (`whaleSharkOf`).
 *
 * Only this module and the system it serves create or move these bodies.
 */
import { RAPIER } from '../../../core/physics'
import type { WhaleSharkPose } from './pose'

export interface WhaleSharkRef {
  family: number
  member: number
  adult: boolean
  length: number
}

const byCollider = new Map<number, WhaleSharkRef>()
const byBody = new Map<number, WhaleSharkRef>()

/** The shark a collider belongs to, if any. */
export function whaleSharkOf(colliderHandle: number): WhaleSharkRef | null {
  return byCollider.get(colliderHandle) ?? null
}
/** The shark a rigid body belongs to, if any. */
export function whaleSharkOfBody(bodyHandle: number): WhaleSharkRef | null {
  return byBody.get(bodyHandle) ?? null
}
/** True for any shark's collider: shots pass through these. */
export function isWhaleSharkCollider(colliderHandle: number): boolean {
  return byCollider.has(colliderHandle)
}
/** May the grapple attach here? Adults yes; a young shark never (the hook passes through it). */
export function grappleMayHook(colliderHandle: number): boolean {
  const ref = byCollider.get(colliderHandle)
  return !ref || ref.adult
}

/** Spine capsules, as (centre along, half length, radius) in fractions of body length. */
const ADULT_CAPSULES: readonly [number, number, number][] = [
  [0.26, 0.13, 0.105],
  [0.0, 0.12, 0.095],
  [-0.24, 0.1, 0.06],
]
const YOUNG_CAPSULES: readonly [number, number, number][] = [[0.05, 0.28, 0.1]]

/** Low friction, no bounce: a glancing vehicle slides along the flank. */
const FRICTION = 0.05

interface Slot {
  body: RAPIER.RigidBody
  colliders: RAPIER.Collider[]
  ref: WhaleSharkRef | null
  /** Set when the slot was given a pose this step. */
  used: boolean
}

/** Rotation from the capsule's own axis (+y) onto the body's forward (+z). */
const CAPSULE_ROT = { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 }

export class WhaleSharkBodies {
  private readonly slots: Slot[] = []
  private readonly bySlotKey = new Map<string, Slot>()

  constructor(private readonly world: RAPIER.World, readonly capacity = 8) {}

  /** Bodies currently placed, for tests and diagnostics. */
  get placed(): number {
    let n = 0
    for (const s of this.slots) if (s.ref) n++
    return n
  }

  /** Start a step: every slot is free unless placed again. */
  begin(): void {
    for (const s of this.slots) s.used = false
  }

  /**
   * Place shark (family, member) at `pose` for the coming physics step. Returns false when the
   * pool is full (the caller places the nearest first).
   */
  place(ref: WhaleSharkRef, pose: WhaleSharkPose): boolean {
    if (!Number.isFinite(pose.x + pose.y + pose.z + pose.yaw + pose.pitch + pose.bank)) return false
    const key = `${ref.family}:${ref.member}`
    let slot = this.bySlotKey.get(key)
    if (slot && (slot.ref?.adult !== ref.adult || slot.ref?.length !== ref.length)) {
      this.release(slot)
      slot = undefined
    }
    if (!slot) {
      slot = this.slots.find(s => !s.ref && !s.used)
      if (!slot) {
        if (this.slots.length >= this.capacity) return false
        const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased())
        slot = { body, colliders: [], ref: null, used: false }
        this.slots.push(slot)
      }
      this.fill(slot, ref)
      this.bySlotKey.set(key, slot)
      // A new body starts where it is: no sweep from the last place this slot was used.
      slot.body.setTranslation({ x: pose.x, y: pose.y, z: pose.z }, true)
      slot.body.setRotation(rotationOf(pose), true)
    }
    slot.used = true
    slot.body.setNextKinematicTranslation({ x: pose.x, y: pose.y, z: pose.z })
    slot.body.setNextKinematicRotation(rotationOf(pose))
    return true
  }

  /** End a step: slots not placed this step are emptied and parked. */
  end(): void {
    for (const s of this.slots) if (s.ref && !s.used) this.release(s)
  }

  private fill(slot: Slot, ref: WhaleSharkRef): void {
    for (const c of slot.colliders) {
      byCollider.delete(c.handle)
      this.world.removeCollider(c, false)
    }
    slot.colliders = []
    const caps = ref.adult ? ADULT_CAPSULES : YOUNG_CAPSULES
    for (const [along, half, radius] of caps) {
      const desc = RAPIER.ColliderDesc.capsule(half * ref.length, radius * ref.length)
        .setTranslation(0, 0, along * ref.length)
        .setRotation(CAPSULE_ROT)
        .setFriction(FRICTION)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setRestitution(0)
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
      const c = this.world.createCollider(desc, slot.body)
      slot.colliders.push(c)
      byCollider.set(c.handle, ref)
    }
    slot.ref = ref
    byBody.set(slot.body.handle, ref)
  }

  private release(slot: Slot): void {
    if (slot.ref) this.bySlotKey.delete(`${slot.ref.family}:${slot.ref.member}`)
    for (const c of slot.colliders) {
      byCollider.delete(c.handle)
      this.world.removeCollider(c, false)
    }
    slot.colliders = []
    byBody.delete(slot.body.handle)
    slot.ref = null
    // Parked far below the world, asleep, until reused.
    slot.body.setTranslation({ x: 0, y: -1e4, z: 0 }, false)
  }

  dispose(): void {
    for (const s of this.slots) {
      this.release(s)
      this.world.removeRigidBody(s.body)
    }
    this.slots.length = 0
    this.bySlotKey.clear()
  }
}

/** The body rotation of a pose: yaw about y, then pitch nose up, then bank about forward. */
export function rotationOf(p: Pick<WhaleSharkPose, 'yaw' | 'pitch' | 'bank'>): { x: number; y: number; z: number; w: number } {
  // q = qYaw(y) * qPitch(-x: nose up turns +z toward +y) * qBank(z).
  const hy = p.yaw / 2, hp = -p.pitch / 2, hb = p.bank / 2
  const cy = Math.cos(hy), sy = Math.sin(hy)
  const cp = Math.cos(hp), sp = Math.sin(hp)
  const cb = Math.cos(hb), sb = Math.sin(hb)
  // qYaw = (0, sy, 0, cy); qPitch = (sp, 0, 0, cp); qBank = (0, 0, sb, cb)
  // a = qYaw * qPitch
  const ax = cy * sp, ay = sy * cp, az = -sy * sp, aw = cy * cp
  // a * qBank
  return {
    x: ax * cb + ay * sb,
    y: ay * cb - ax * sb,
    z: aw * sb + az * cb,
    w: aw * cb - az * sb,
  }
}
