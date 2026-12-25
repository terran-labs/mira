/**
 * Tropic lagoon cast (issue #863): a swim pose in, joint turns out.
 *
 * The modeller's animals are named joints at a rest pose (the part contract). Nothing here
 * rewrites a vertex: a frame only turns joints, as the ground animals' rig does. Axis meaning,
 * the same on every joint: `rotation.z` positive lifts the +X end, `rotation.y` positive
 * swings it toward -Z, `rotation.x` positive rolls the right side down.
 */
import type * as THREE from 'three/webgpu'
import type { PodMember } from '../swim/plan'
import type { SwimPose } from '../swim/pose'
import type { DolphinJoints, TurtleJoints } from './models'

const TAU = Math.PI * 2
const clamp01 = (v: number): number => v < 0 ? 0 : v > 1 ? 1 : v

/** Place a root on a pose: heading, then climb, then bank and spin about the body's own axis. */
export function placeRoot(root: THREE.Object3D, pose: SwimPose, x: number, z: number, pitch: number, roll: number): void {
  root.position.set(x, pose.y, z)
  root.rotation.set(roll, pose.yaw, pitch, 'YZX')
}

/** Nose-up angle of a dolphin standing on its tail to look, radians: all but vertical. */
const SPYHOP_PITCH = 1.5

export interface DolphinLook {
  /** 0 to 1: holding the strand of seaweed against the body with a flipper. */
  carry: number
  /** Head turn toward something of interest, radians, left positive. */
  glance: number
  /**
   * Standing up to look, a turn about its own length, radians: which way its belly faces, measured
   * from its heading in the sense of `rotation.y`. 0, or absent, leaves the belly facing ahead.
   */
  face?: number
}

/**
 * A spinner dolphin. The stroke is a wave that runs from the chest to the flukes, each joint a
 * little behind the one ahead and swinging wider, as a dolphin's does; it works harder the
 * faster the animal goes and rests in the air. A spy-hop stands the body on its tail.
 */
export function poseDolphin(root: THREE.Object3D, j: DolphinJoints, pose: SwimPose, member: PodMember, t: number, x: number, z: number, look: DolphinLook): void {
  // Standing up to look: the track's own climb gives way to nose-to-the-sky.
  const pitch = pose.pitch + (SPYHOP_PITCH - pose.pitch) * pose.upright
  placeRoot(root, pose, x, z, pitch, pose.roll * (1 - pose.upright) + pose.spin + (look.face ?? 0) * pose.upright)
  const effort = clamp01(0.22 + pose.speed / 5) * (1 - 0.85 * pose.air)
  // One beat at every speed, and more or less of it: on a clock that counts from 1970 a rate that changes throws the tail anywhere, every frame.
  const w = TAU * (member.sway + member.beat * t)
  // Holding itself up out of the water on its tail alone is the hardest work it does: the deepest strokes.
  const a = effort + (0.95 - effort) * pose.upright
  j.chest.rotation.z = a * 0.09 * Math.sin(w)
  j.tail1.rotation.z = a * 0.24 * Math.sin(w - 0.9)
  // The stock is rigid rings: a sharp turn at one joint shows as a step right round the body.
  // The two stock joints share the bend evenly and the flukes, which hide theirs, take the rest.
  j.tail2.rotation.z = a * 0.25 * Math.sin(w - 1.8)
  j.fluke.rotation.z = a * 0.6 * Math.sin(w - 2.7)
  // The head holds still against the stroke, lifts for a breath, and arches a little in the air.
  j.head.rotation.z = -a * 0.07 * Math.sin(w) + 0.12 * pose.breath + 0.1 * pose.air
  j.head.rotation.y = look.glance
  // Flippers: spread to steer into a bank, tucked in the air, one folded round the seaweed.
  const steer = pose.roll * 0.5
  const tuck = 0.5 * pose.air
  j.flipperL.rotation.x = -0.18 - steer - tuck - 0.7 * look.carry
  j.flipperR.rotation.x = 0.18 - steer + tuck
  // Swept back: positive on the left, whose blade runs to -Z, negative on the right.
  j.flipperL.rotation.y = 0.2 + 0.3 * pose.air + 0.25 * look.carry
  j.flipperR.rotation.y = -0.2 - 0.3 * pose.air
}

/** Where a dolphin holds the strand, in its root frame at unit scale: under the left flipper. */
export const STRAND_HOLD = { x: 0.16, y: -0.2, z: -0.16 } as const

export interface TurtleLook {
  /** Head turn toward a visitor, radians, left positive. */
  glance: number
}

/** How far a breathing turtle tips nose up, radians: with the neck's reach it puts the head out of the water. */
export const TURTLE_BREATH_TILT = 0.42

/**
 * A green sea turtle. It flies with its fore flippers: a slow figure of eight, down and back
 * then up and forward, the blade trailing the arm; the hind flippers only steer. Between
 * strokes it glides. At the surface it stretches its neck up for each breath of a bout.
 */
export function poseTurtle(root: THREE.Object3D, j: TurtleJoints, pose: SwimPose, member: PodMember, t: number, x: number, z: number, look: TurtleLook): void {
  placeRoot(root, pose, x, z, (pose.pitch * 0.8 + TURTLE_BREATH_TILT * pose.breath) * (1 - pose.rest), pose.roll * 0.6 * (1 - pose.rest))
  // A few strokes, then a glide: the stroke's strength comes and goes on a slower rhythm.
  const rate = member.beat * 0.27
  const w = TAU * (member.sway + rate * t)
  const glide = 0.5 + 0.5 * Math.sin(TAU * (member.sway * 3 + rate * 0.21 * t))
  // Settled on the bed, the flippers are still and laid back along the shell.
  const a = clamp01(0.25 + pose.speed / 1.1) * (0.3 + 0.7 * glide) * (1 - 0.6 * pose.breath) * (1 - pose.rest)
  const flap = 0.85 * a * Math.sin(w), sweep = 0.5 * a * Math.cos(w), trail = 0.45 * a * Math.sin(w - 0.9)
  // The left blade runs to -Z: its tip goes down on a negative roll, back on a positive yaw.
  const fold = 0.55 * (pose.rest - 0.7 * pose.afloat)
  j.foreL.rotation.set(-flap, sweep + 0.12 + fold, 0)
  j.foreR.rotation.set(flap, -sweep - 0.12 - fold, 0)
  j.foreBladeL.rotation.set(-trail, 0.2 * a, 0)
  j.foreBladeR.rotation.set(trail, -0.2 * a, 0)
  const rudder = pose.roll * 0.6
  j.hindL.rotation.set(-0.1 - 0.12 * a * Math.sin(w + 1.2), rudder, 0)
  j.hindR.rotation.set(0.1 + 0.12 * a * Math.sin(w + 1.2), rudder, 0)
  // A bout of breaths: the head comes up, dips, and comes up again while the body stays at the top.
  const lift = pose.breath * (0.6 + 0.4 * Math.sin(1.9 * t + member.sway * TAU))
  j.neck.rotation.set(0, look.glance * 0.5, 0.6 * lift + 0.05 * Math.sin(w * 0.5))
  j.head.rotation.set(0, look.glance * 0.5, 0.25 * lift)
}
