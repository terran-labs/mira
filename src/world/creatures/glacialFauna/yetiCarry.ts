/** From the woven seat to the snow and back. Work in the adult's unwrapped frame throughout.
 * The scene places each root in the nearest world image once both poses are done. */
import * as THREE from 'three/webgpu'
import { placeOf } from '../chain'
import type { CreatureMember } from '../plan'
import { settlePose, standPose, type CreatureGround, type CreaturePose } from '../pose'
import { applyCreatureLegs, applyCreaturePose, padTurn, solveLimb } from '../rig'
import { smooth } from '../worldFauna/sculpt'
import type { Yeti, YetiLook } from './yeti'
import { hold, palmPad } from './yetiHands'

const V = THREE.Vector3, toesDown = new THREE.Quaternion().setFromAxisAngle(new V(0, 0, 1), -1.22)
const seat = new V(), hip = new V(), feet = new V(), ribs = new V(), goal = new V()
const carried = new THREE.Quaternion(), lean = new THREE.Quaternion().setFromAxisAngle(new V(0, 0, 1), -.143)
const rest = new V(), local = new V(), away = new THREE.Quaternion()
const palm = new V(), fingers = new V(), pole = new V(), turn = new THREE.Quaternion()
const { lerp } = THREE.MathUtils

/** Lower the carrier first. Leave time at both ends to close or open the hands. */
export function carryPose(look: YetiLook, pose: CreaturePose, travelling: boolean) {
  const down = pose.moving || travelling ? 0 : smooth(pose.since, 2, 8) * smooth(pose.until, 2, 8)
  const release = smooth(down, .84, .94)
  look.down = down
  look.carry = smooth(down, .092, .237) * (1 - release)
  look.wave *= 1 - smooth(down, 0, .08) * (1 - release)
  look.glance = smooth(down, .36, .51) * (1 - smooth(down, .58, .75))
  look.lower = smooth(down, .32, .76) * (1 - release)
  look.sit = Math.max(look.sit, smooth(down, 0, .25) * (1 - smooth(down, .94, 1)))
  return down
}

/** Both feet change from hanging through the two openings to standing on their own.
 * Solve to their ground angles before the hands release, even on a cross slope. */
export function ride(adult: Yeti, c: CreaturePose, child: Yeti, member: CreatureMember, pose: CreaturePose,
  look: YetiLook, down: number, ground: CreatureGround, t: number, warmth = 0) {
  const b = adult.bones, small = child.bones, scale = b.root.scale.x, ratio = member.spec.scale / scale
  const across = smooth(down, .32, .55), forward = smooth(down, .39, .59)
  const lower = smooth(down, .49, .83), stand = smooth(down, .3, .7)
  const lift = smooth(down, .24, .365) * (1 - smooth(down, .46, .64))
  const ahead = .57, side = .95
  const gx = c.x + (c.hx * ahead - c.hz * side) * scale
  const gz = c.z + (c.hz * ahead + c.hx * side) * scale
  standPose(member, { x: gx, z: gz, hx: c.hx, hz: c.hz }, ground, pose)
  settlePose(member, ground, pose)
  const off = 1 - lower, groundY = pose.y
  placeOf(adult.seat, b.root, seat, carried)
  hip.set(lerp(seat.x, ahead, forward), lerp(seat.y, (groundY - c.y) / scale + 1.05 * ratio, lower) + .59 * lift,
    lerp(seat.z, side, across) + .085 * lift * across)
  pose.x = c.x + (c.hx * hip.x - c.hz * hip.z) * scale
  pose.z = c.z + (c.hz * hip.x + c.hx * hip.z) * scale
  pose.y = c.y + (hip.y - 1.05 * ratio) * scale
  pose.roll = lerp(c.roll, pose.roll, stand)
  look.glance = -smooth(down, .36, .51) * (1 - smooth(down, .58, .75))
  // The parent has the child's attention during the transfer.
  const peek = warmth * (1 - Math.abs(look.glance))
  look.alert = lerp(.6 * off, 1, peek)
  look.tilt = lerp(.36 * Math.sin(t * .63) * off, -.77 * look.turn, peek)
  look.play = smooth(down, .94, 1) * Math.max(c.graze, c.look)
  child.rig.tread = ground
  applyCreaturePose(child.rig, member, pose)
  // Keep the belly against the upper back, including when the parent bends
  // to sit. Straighten in the lifting hand only as the hips leave the seat.
  const riding = 1 - smooth(down, .24, .38)
  if (riding) small.trunk.quaternion.slerp(turn.copy(carried).multiply(lean), riding)
  child.animate(t + 7.3, look)
  // Take each foot's landing angle and height from the snow below it. Solving
  // both to a level plane leaves a step at touchdown on a cross slope.
  if (stand) applyCreatureLegs(child.rig, member, pose)
  if (off) for (const [i, limb] of small.limbs.entries()) {
    const spec = member.spec.species.legs[i], s = Math.sign(spec.hipZ)
    feet.set(.49 + .15 * riding, -.87 + .20 * riding + .33 * lift, (.94 + .095 * riding) * s).applyQuaternion(carried)
    feet.y += spec.hipY
    if (stand) {
      placeOf(limb.foot, small.root, local, turn)
      const height = (pose.feet[i].y - groundY) / member.spec.scale
      feet.lerp(local.set(spec.footX, height, spec.footZ), stand)
      turn.slerp(toesDown, 1 - stand)
    } else turn.copy(toesDown)
    pole.set(1, .44 * (1 - stand), s * (.64 + .35 * riding) * (1 - stand))
    solveLimb(limb, small.root, spec, { at: feet, turn, pole })
  }
  // The small hands rest on the two shoulder bands until the parent lifts.
  const hangingOn = 1 - smooth(down, .12, .24)
  if (hangingOn) for (const arm of small.arms) {
    const { s } = arm
    goal.set(.89, .42, s * .95).applyQuaternion(carried)
    goal.y += 1.05
    padTurn(fingers.set(-.92, .18, s * .24), palm.set(.25, -.87, -s * .46), turn)
    hold(small, arm, goal, turn, pole.set(-.22, .18, s), hangingOn)
  }

  // Both adult hands are free on a walk. Come round the outside of the
  // shoulder to the child's ribs before lifting the child clear of the roll.
  const grasp = smooth(down, .092, .237) * (1 - smooth(down, .84, .94))
  if (!grasp) return 0
  const arm = b.arms[1]
  placeOf(small.ribs, small.root, ribs)
  ribs.y -= 1.05
  ribs.multiplyScalar(ratio).add(hip)
  const cradle = smooth(down, .37, .48)
  const settle = smooth(down, .49, .75)
  goal.copy(hip).addScaledVector(local.set(0, -.14, .21), ratio)
  ribs.z += .36 * ratio
  ribs.x -= .22 * ratio * settle
  goal.lerp(ribs, 1 - cradle * (1 - settle))
  fingers.set(-.58, -.84 + .90 * settle, .27)
  palm.set(.12 + .36 * cradle + .39 * settle, .34 + .4 * cradle - .63 * settle, -.83)
  padTurn(fingers, palm, turn)
  pole.set(-.27, -.51, 1.33).applyQuaternion(carried)
  if (grasp < 1) {
    placeOf(arm.foot, b.root, rest, away)
    rest.add(palmPad(b, local).applyQuaternion(away))
    goal.lerp(rest, 1 - grasp)
    const arc = 4 * grasp * (1 - grasp)
    if (down < .24) {
      goal.z += .83 * arc
      goal.y += .12 * arc
      // Keep the elbow low as the hand goes out and back. A pole pointing
      // out here can line up with the wrist on the uphill side of a bank.
      pole.x -= .38 * arc
      pole.y -= 1.18 * arc
      pole.z -= .81 * arc
    } else {
      goal.x += .34 * arc
      goal.z += .085 * arc
      pole.y += .56 * arc
    }
    turn.slerp(away, 1 - grasp)
  }
  const short = hold(b, arm, goal, turn, pole, smooth(grasp, 0, .45))
  return grasp === 1 ? short * scale : 0
}
