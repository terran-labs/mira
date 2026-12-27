/**
 * Sea animals (issue #863): a swim pose in, joint turns out.
 *
 * An animal is named joints at a rest pose. Nothing here rewrites a vertex: a frame only turns
 * joints, as the ground animals' rig does. Axis meaning, the same on every joint: `rotation.z`
 * positive lifts the +X end, `rotation.y` positive swings it toward -Z, `rotation.x` positive
 * rolls the right side down. An animal's own rig lives beside its model.
 */
import type * as THREE from 'three/webgpu'
import type { PodMember } from '../swim/plan'
import type { SwimPose } from '../swim/pose'
import type { DolphinJoints } from './models/dolphin'
import type { TurtleJoints } from './models/turtle'
import { strokePhase, swimWave } from './swimBody'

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
  /** The guest in the same world image as the dolphin, during a visit. */
  visitor?: THREE.Vector3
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
  const speed = clamp01(pose.speed / 5)
  const drive = .24 + .76 * speed * speed * (3 - 2 * speed)
  const effort = (drive + (.64 - drive)*pose.upright) * (1 - .94*pose.air)
  const w = strokePhase(t, member.beat, member.sway)
  swimWave(j, w, effort, pose.roll, look.glance, .12*pose.breath + .08*pose.air, .35*pose.air)
  j.look(t, member.sway, look.glance, look.visitor)
  // Fold round the strand on the left. The outer blades follow the chest late.
  const tuck = .46*pose.air - .09*drive, steer = pose.roll*.62
  const sweep = .33*pose.air + .26*drive, trail = .17*effort*Math.sin(w - 1.1)
  j.left.arm.rotation.set(-.13 - steer - tuck - .68*look.carry, sweep + .25*look.carry, 0)
  j.right.arm.rotation.set(.13 - steer + tuck, -sweep, 0)
  j.left.tip.rotation.x = -trail - .25*look.carry - .25*steer
  j.right.tip.rotation.x = trail - .25*steer
}

/** Where a dolphin holds the strand, in its root frame at unit scale: under the left flipper. */
export const STRAND_HOLD = { x: 0.16, y: -0.2, z: -0.16 } as const

export interface TurtleLook {
  /** Head turn in radians. With a visitor, its magnitude limits the turn to either side. */
  glance: number
  visitor?: THREE.Vector3
}

/** How far a breathing turtle tips nose up, radians: with the neck's reach it puts the head out of the water. */
export const TURTLE_BREATH_TILT = 0.42

/**
 * A green sea turtle. It flies with its fore flippers: a slow figure of eight, down and back
 * then up and forward, the blade trailing the arm; the hind flippers only steer. Between
 * strokes it glides. At the surface it stretches its neck up for each breath of a bout.
 */
export function poseTurtle(root: THREE.Object3D, j: TurtleJoints, pose: SwimPose, member: PodMember, t: number, x: number, z: number, look: TurtleLook): void {
  const { visitor } = look
  const weight = visitor ? clamp01(2 * Math.abs(look.glance)) * (1 - pose.rest) : 0
  let turn = look.glance, tilt = 0
  if (visitor) {
    const dx = visitor.x - x, dz = visitor.z - z
    const across = dx * Math.sin(pose.yaw) + dz * Math.cos(pose.yaw)
    const distance = Math.hypot(dx, dz)
    // A guest crossing directly behind the shell never flips the neck.
    const ease = clamp01(weight / .68)
    const follow = ease * ease * (3 - 2 * ease)
    turn = -.49 * follow * across / Math.max(.3, distance)
    tilt = .28 * follow * Math.atan2(visitor.y - pose.y, Math.max(.3, distance)) * (1 - pose.breath)
  }
  placeRoot(root, pose, x, z, (pose.pitch * 0.8 + TURTLE_BREATH_TILT * pose.breath) * (1 - pose.rest),
    (pose.roll * .6 + .16 * turn * weight) * (1 - pose.rest))
  // A few strokes, then a glide: the stroke's strength comes and goes on a slower rhythm.
  const rate = member.beat * 0.27
  const w = strokePhase(t, rate, member.sway)
  const glide = 0.5 + 0.5 * Math.sin(TAU * (member.sway * 3 + rate * 0.21 * t))
  // Fold early in the descent. The plan already moves the body down
  // to the shelf, or leaves it just under the surface to drift.
  const settling = clamp01(pose.rest / .4)
  const rest = settling * settling * (3 - 2 * settling)
  const a = clamp01(.25 + pose.speed / 1.1) * (.3 + .7 * glide) * (1 - .6 * pose.breath) * (1 - rest)
  const slow = strokePhase(t, .11, member.sway)
  const correct = .065 * rest * Math.max(0, Math.cos(slow)) ** 4
  const flap = .85 * a * Math.sin(w) + correct
  const sweep = .5 * a * Math.cos(w) - .7 * correct
  const trail = .45 * a * Math.sin(w - .9)
  // The left blade runs to -Z: its tip goes down on a negative roll, back on a positive yaw.
  const fold = .68 * rest - .045 * pose.afloat
  j.foreL.arm.rotation.set(-flap, sweep + 0.12 + fold, 0)
  j.foreR.arm.rotation.set(flap, -sweep - 0.12 - fold, 0)
  // The elbow finishes the sweep after the shoulder. Turn the leading
  // edge up on the return, then flatten the blade for the glide.
  const elbow = (.28 + .18 * Math.cos(w - .8)) * a + .34 * rest
  const feather = .74 * a * Math.max(0, -Math.cos(w - .45)) ** 2
  j.foreL.tip.rotation.set(-trail, elbow, feather)
  j.foreR.tip.rotation.set(trail, -elbow, feather)
  // Trail both hind paddles in the slipstream. A bank fans them out
  // and presents the broad face of the inside blade to the water.
  const bank = pose.roll * (1 - rest)
  const spread = 1 - Math.exp(-10 * Math.abs(bank))
  const tuck = .29 + .1 * rest - .52 * spread
  const rudder = .26 * bank
  const featherHind = .12 + .11 * a * Math.sin(w + 1.2)
  j.hindL.arm.rotation.set(-featherHind, tuck + rudder, .51 * bank)
  j.hindR.arm.rotation.set(featherHind, -tuck + rudder, -.51 * bank)
  const paddle = .08 * a * Math.sin(w + .6)
  j.hindL.tip.rotation.set(-paddle, -.09 * spread, .48 * bank)
  j.hindR.tip.rotation.set(paddle, .09 * spread, -.48 * bank)
  // A bout of breaths: the head comes up, dips, and comes up again while the body stays at the top.
  const lift = pose.breath * (0.6 + 0.4 * Math.sin(1.9 * t + member.sway * TAU))
  const sway = .05 * Math.sin(strokePhase(t, rate * .5, member.sway * .5)) * (1 - rest)
  j.spine[2].rotation.set(0, turn*.24, .31*lift + sway + .24*tilt)
  j.spine[1].rotation.set(0, turn*.37, .29*lift + .37*tilt)
  j.spine[0].rotation.set(0, turn*.39, .25*lift - .6*sway + .39*tilt)
  j.look(t, member.sway, weight, visitor)
}
