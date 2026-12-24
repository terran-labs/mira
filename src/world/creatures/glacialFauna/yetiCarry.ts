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

const V = THREE.Vector3, toesDown = new THREE.Quaternion().setFromAxisAngle(new V(0, 0, 1), -1.22)
const seat = new V(), hip = new V(), feet = new V(), ribs = new V(), goal = new V()
const carried = new THREE.Quaternion(), hood = new THREE.Quaternion(), head = new V()
const rest = new V(), local = new V(), away = new THREE.Quaternion()
const palm = new V(), fingers = new V(), pole = new V(), turn = new THREE.Quaternion()
const { lerp } = THREE.MathUtils

/** Lower the carrier first. Leave time at both ends to close or open the hands. */
export function carryPose(look: YetiLook, pose: CreaturePose, travelling: boolean) {
  const down = pose.moving || travelling ? 0 : smooth(pose.since, 2, 8) * smooth(pose.until, 2, 8)
  const release = smooth(down, .84, .94)
  look.carry = 1 - smooth(down, .19, .48)
  look.glance = smooth(down, .36, .51) * (1 - smooth(down, .58, .75))
  look.lower = smooth(down, .32, .76) * (1 - release)
  look.sit = Math.max(look.sit, smooth(down, 0, .25) * (1 - smooth(down, .94, 1)))
  return down
}

/** Both feet change from hanging astride the shoulders to standing on their own.
 * Solve to their ground angles before the hands release, even on a cross slope. */
export function ride(adult: Yeti, c: CreaturePose, child: Yeti, member: CreatureMember, pose: CreaturePose,
  look: YetiLook, down: number, ground: CreatureGround, t: number, warmth = 0) {
  const b = adult.bones, small = child.bones, scale = b.root.scale.x, ratio = member.spec.scale / scale
  const across = smooth(down, .26, .57), forward = smooth(down, .4, .71)
  const lower = smooth(down, .49, .83), stand = smooth(down, .3, .7)
  const lift = smooth(down, .23, .4) * (1 - smooth(down, .55, .69))
  const ahead = .57, side = .95
  const gx = c.x + (c.hx * ahead - c.hz * side) * scale
  const gz = c.z + (c.hz * ahead + c.hx * side) * scale
  standPose(member, { x: gx, z: gz, hx: c.hx, hz: c.hz }, ground, pose)
  settlePose(member, ground, pose)
  const off = 1 - lower, groundY = pose.y
  placeOf(adult.seat, b.root, seat, carried)
  hip.set(lerp(seat.x, ahead, forward), lerp(seat.y + .065, (groundY - c.y) / scale + 1.05 * ratio, lower) + .35 * lift,
    lerp(seat.z, side, across) + .18 * lift * across)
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
  child.animate(t + 7.3, look)
  // Take each foot's landing angle and height from the snow below it. Solving
  // both to a level plane leaves a step at touchdown on a cross slope.
  if (stand) applyCreatureLegs(child.rig, member, pose)
  if (off) for (const [i, limb] of small.limbs.entries()) {
    const spec = member.spec.species.legs[i], s = Math.sign(spec.hipZ)
    feet.set(.564, -.82, .933 * s).applyQuaternion(carried)
    feet.y += spec.hipY
    if (stand) {
      placeOf(limb.foot, small.root, local, turn)
      const height = (pose.feet[i].y - groundY) / member.spec.scale
      feet.lerp(local.set(spec.footX, height, spec.footZ), stand)
      turn.slerp(toesDown, 1 - stand)
    } else turn.copy(toesDown)
    pole.set(1, .44 * (1 - stand), s * .64 * (1 - stand))
    solveLimb(limb, small.root, spec, { at: feet, turn, pole })
  }
  // Little hands settle on the hood, away from the parent's eyes. Let go
  // before the seat rises so the child's shoulders are free during the lift.
  const hangingOn = 1 - smooth(down, .12, .25)
  if (hangingOn) {
    placeOf(b.skull, b.root, head, hood)
    for (const arm of small.arms) {
      const { s } = arm
      goal.set(.09, .224, s * .255).applyQuaternion(hood).add(head).sub(hip).divideScalar(ratio)
      goal.y += 1.05
      palm.set(-.16, -.72, -s * .8).applyQuaternion(hood)
      padTurn(fingers.set(-.94, .32, s * .22), palm, turn)
      hold(small, arm, goal, turn, pole.set(-.41, -.38, s), hangingOn)
    }
  }
  if (down >= .94) return 0
  placeOf(small.ribs, small.root, ribs)
  ribs.y -= 1.05
  ribs.multiplyScalar(ratio).add(hip)
  let miss = 0
  for (const arm of b.arms) {
    const { s } = arm, take = s > 0 ? smooth(down, .13, .24) : 0
    // One hand can swing on an easy walk. At a stop the supporting hand
    // moves from the shin under the seat before the other lets go.
    const free = smooth(c.speed, .08, .63) * (1 - smooth(Math.abs(c.roll), .03, .13))
    const grasp = 1 - (s > 0 ? smooth(down, .84, .94) : Math.max(free, smooth(down, .24, .53)))
    if (!grasp) continue
    const boot = small.limbs[s > 0 ? 0 : 1]
    placeOf(boot.foot, small.root, feet)
    placeOf(boot.cannon, small.root, local)
    // Cup the low end of the shin. The fingers wrap forward across it,
    // leaving the child's toes visible and the adult's cheek clear.
    feet.lerp(local, .16)
    feet.z += s * .17
    feet.y -= 1.05
    goal.copy(feet).multiplyScalar(ratio).add(hip)
    if (s < 0) goal.z -= .84 * across
    const cradle = smooth(down, .49, .75)
    if (take) {
      seat.copy(hip).addScaledVector(palm.set(0, -.14, .21), ratio)
      ribs.z += .32 * ratio
      ribs.x -= .33 * ratio
      goal.lerp(seat.lerp(ribs, cradle), take)
    }
    const cup = s > 0 ? take : 0
    fingers.set(lerp(-.86, -.64, cup), lerp(-.32, -.92 + .98 * cradle, cup), s * .26)
    palm.set(lerp(-.21, .39, cup) + .52 * cradle, lerp(.05, .74, cup) - .63 * cradle, -s * lerp(1, .66, cup))
    padTurn(fingers, palm, turn)
    pole.set(-.27, lerp(-1, -.51, cup), s * lerp(.27, 1.33, cup)).applyQuaternion(carried)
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
