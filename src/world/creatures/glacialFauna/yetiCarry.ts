/** A reversible shoulder ride. Work in the adult's unwrapped frame throughout.
 * The scene places each root in the nearest world image once both poses are done. */
import * as THREE from 'three/webgpu'
import { placeOf } from '../chain'
import type { CreatureMember } from '../plan'
import { settlePose, standPose, type CreatureGround, type CreaturePose } from '../pose'
import { applyCreatureLegs, applyCreaturePose, padTurn, solveLimb } from '../rig'
import { smooth } from '../worldFauna/sculpt'
import type { Yeti, YetiLook } from './yeti'
import { hold, palmPad } from './yetiHands'

const V = THREE.Vector3, identity = new THREE.Quaternion()
const seat = new V(), hip = new V(), feet = new V(), ribs = new V(), goal = new V()
const carried = new THREE.Quaternion()
const rest = new V(), local = new V(), away = new THREE.Quaternion()
const palm = new V(), fingers = new V(), pole = new V(), turn = new THREE.Quaternion()
const { lerp } = THREE.MathUtils

/** Lower the carrier first. Leave time at both ends to close or open the hands. */
export function carryPose(look: YetiLook, pose: CreaturePose, travelling: boolean) {
  const down = pose.moving || travelling ? 0 : smooth(pose.since, 2, 8) * smooth(pose.until, 2, 8)
  const release = smooth(down, .84, .94)
  look.carry = 1 - smooth(down, .19, .48)
  look.lower = smooth(down, .32, .76) * (1 - release)
  look.sit = Math.max(look.sit, smooth(down, 0, .25) * (1 - smooth(down, .94, 1)))
  return down
}

/** Both feet change from hanging astride the shoulders to standing on their own.
 * Solve to their ground angles before the hands release, even on a cross slope. */
export function ride(adult: Yeti, c: CreaturePose, child: Yeti, member: CreatureMember, pose: CreaturePose,
  look: YetiLook, down: number, ground: CreatureGround, t: number) {
  const b = adult.bones, small = child.bones, scale = b.root.scale.x, ratio = member.spec.scale / scale
  const across = smooth(down, .26, .57), forward = smooth(down, .4, .71)
  const lower = smooth(down, .49, .83), stand = smooth(down, .36, .8)
  const lift = smooth(down, .23, .4) * (1 - smooth(down, .55, .69))
  const ahead = .57, side = .95
  const gx = c.x + (c.hx * ahead - c.hz * side) * scale
  const gz = c.z + (c.hz * ahead + c.hx * side) * scale
  standPose(member, { x: gx, z: gz, hx: c.hx, hz: c.hz }, ground, pose)
  settlePose(member, ground, pose)
  const off = 1 - lower
  placeOf(adult.seat, b.root, seat, carried)
  hip.set(lerp(seat.x, ahead, forward), lerp(seat.y + .172, (pose.y - c.y) / scale + 1.05 * ratio, lower) + .24 * lift,
    lerp(seat.z, side, across))
  pose.x = c.x + (c.hx * hip.x - c.hz * hip.z) * scale
  pose.z = c.z + (c.hz * hip.x + c.hx * hip.z) * scale
  pose.y = c.y + (hip.y - 1.05 * ratio) * scale
  pose.roll = lerp(c.roll, pose.roll, stand)
  look.alert = .6 * off
  look.turn = .56 * Math.sin(t * .4)
  look.tilt = .36 * Math.sin(t * .63) * off
  look.play = smooth(down, .94, 1) * Math.max(c.graze, c.look)
  child.rig.tread = ground
  applyCreaturePose(child.rig, member, pose)
  child.animate(t + 7.3, look)
  // While airborne, get the landing slope in the final stance. The feet are
  // then solved at fixed length in the child's own frame.
  applyCreatureLegs(child.rig, member, pose)
  if (off) for (const [i, limb] of small.limbs.entries()) {
    const spec = member.spec.species.legs[i], s = Math.sign(spec.hipZ)
    placeOf(limb.foot, small.root, feet, turn)
    feet.set(.23, -.48, 1.13 * s).applyQuaternion(carried)
    feet.y += 1.05
    feet.lerp(local.set(spec.footX, 0, spec.footZ), stand)
    turn.slerp(identity, 1 - stand)
    pole.set(1, .4 * (1 - stand), s * .21 * (1 - stand))
    solveLimb(limb, small.root, spec, { at: feet, turn, pole })
  }
  if (down >= .94) return 0
  placeOf(small.ribs, small.root, ribs)
  ribs.y -= 1.05
  ribs.multiplyScalar(ratio).add(hip)
  let miss = 0
  for (const arm of b.arms) {
    const { s } = arm, take = s > 0 ? smooth(down, .13, .24) : 0
    // Left hand lets go only after the other hand has cupped the seat.
    const grasp = 1 - (s > 0 ? smooth(down, .84, .94) : smooth(down, .24, .53))
    if (!grasp) continue
    placeOf(small.limbs[s > 0 ? 0 : 1].foot, small.root, feet)
    feet.y -= 1.05
    goal.copy(feet).multiplyScalar(ratio).add(hip)
    if (s < 0 && down > .22) goal.z -= .84 * across
    const cradle = smooth(down, .49, .75)
    if (take) {
      seat.copy(hip).addScaledVector(palm.set(0, -.14, .21), ratio)
      ribs.z += .32 * ratio
      ribs.x -= .33 * ratio
      goal.lerp(seat.lerp(ribs, cradle), take)
    }
    fingers.set(-.64, -.74 + .8 * cradle, s * .26)
    palm.set(.39 + .52 * cradle, .74 - .63 * cradle, -s * .66)
    padTurn(fingers, palm, turn)
    pole.set(-.27, -.51, s * 1.33).applyQuaternion(carried)
    if (grasp < 1) {
      placeOf(arm.foot, b.root, rest, away)
      rest.add(palmPad(b, local).applyQuaternion(away))
      goal.lerp(rest, 1 - grasp)
      const arc = 4 * grasp * (1 - grasp)
      goal.x += .34 * arc
      if (s < 0) goal.y += .34 * arc
      goal.z += .085 * s * arc
      turn.slerp(away, 1 - grasp)
      pole.y += .56 * arc
    }
    const short = hold(b, arm, goal, turn, pole, smooth(grasp, 0, .45))
    if (grasp === 1) miss = Math.max(miss, short)
  }
  return miss * scale
}
