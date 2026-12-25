import * as T from 'three/webgpu'
import { type BuggyEntry, buggyRim } from '../buggygen/entry'
import { ContactIK } from './contactIK'
import type { ReyRig } from './ReyRig'

const { smoothstep, lerp } = T.MathUtils
const down = new T.Vector3(0, -1, 0)
const xAxis = new T.Vector3(1, 0, 0)
const entryYaw = -Math.PI / 2
const pushAt = .72, holdPush = .1
export const BUGGY_ENTRY_SECONDS = 1.85 + holdPush
const sole = new T.Vector3(0, .109, .039)
const sideGrip = new T.Quaternion().setFromEuler(new T.Euler(1.68, entryYaw, 0, 'YXZ'))

/** Positions are relative to the vehicle. A planted boot or palm has its own
 * interval, independent of the hips, so the weight can pass over the contact. */
export class BuggyClimb {
  private readonly ik = new ContactIK()
  private readonly target = new T.Vector3()
  private readonly pole = new T.Vector3()
  private readonly offset = new T.Vector3()
  private readonly rotation = new T.Quaternion()
  private readonly turn = new T.Euler()
  private readonly lean: number
  private readonly approach?: { bone: T.Bone; from: T.Quaternion }[]
  private blending = false
  private readonly palms = [-1, 1].map(side => {
    const p = buggyRim(side, -.37).position
    // Keep the three pads just over the sloping crown, the wrist inside.
    return {
      wrist: new T.Vector3(side * .293, p.y - .005, p.z + .066),
      q: new T.Quaternion().setFromEuler(new T.Euler(1.93, -side * .805, 0, 'YXZ')),
    }
  })

  constructor(readonly rig: ReyRig, readonly entry: BuggyEntry, readonly ground: readonly [number, number], walking = false) {
    this.lean = new T.Euler().setFromQuaternion(entry.seat.rotation).x
    if (walking) this.approach = rig.skeleton.bones.map(bone => ({ bone, from: bone.quaternion.clone() }))
    for (const joint of rig.skeleton.bones) joint.quaternion.identity()
    rig.pelvis.position.set(0, -.02, 0)
  }

  pose(phase: number, dt: number): void {
    // A short hold with both palms loaded. Ease into and out of the hold
    // instead of stopping the limbs at full speed.
    const clock = phase * BUGGY_ENTRY_SECONDS
    const local = clock > pushAt ? Math.max(pushAt, clock - holdPush) : clock
    const r = T.MathUtils.clamp((local - pushAt) / .11, -1, 1)
    const t = (local - .11 * r * (1 - Math.abs(r)) ** 2) / (BUGGY_ENTRY_SECONDS - holdPush)
    const { rig, entry, ground } = this
    if (this.blending && this.approach) {
      for (const { bone } of this.approach) bone.quaternion.identity()
      this.blending = false
    }
    const lift = smoothstep(t, .25, .49)
    const across = smoothstep(t, .45, .71)
    const sit = smoothstep(t, .65, .878)
    const rest = smoothstep(t, .784, .982)
    const step = smoothstep(t, .113, .278)
    const seat = entry.seat.position
    const root = rig.object.position
    const push = Math.sin(Math.PI * across)
    const startY = lerp((ground[0] + ground[1]) * .5 + .866, ground[1] + .881, step)
    root.set(
      lerp(lerp(lerp(-.997 + .023 * step, -.755, lift), -.197, across), seat.x, sit),
      lerp(lerp(lerp(startY, .759, lift), 1.029, across) + .092 * push, seat.y, sit),
      lerp(.013 + .116 * push, seat.z, sit),
    )
    rig.object.rotation.set(0, entryYaw * (1 - smoothstep(t, .47, .783)), 0)
    const forward = .18 + .30 * smoothstep(t, 0, .11) + .09 * step + .42 * lift + .21 * push
    const lean = lerp(-forward, -.04, smoothstep(t, .64, .855)) + (this.lean + .04) * rest
    rig.pelvis.rotation.x = .65 * rest
    rig.torso.rotation.x = lean - rig.pelvis.rotation.x
    rig.neck.rotation.x = -lean * lerp(.21, .64, rest)
    rig.nape.rotation.x = -lean * .18 * rest
    rig.head.rotation.x = -lean * lerp(.42, .18, rest) - .22 * (1 - lift + push)
    // All targets are solved in the car frame, including when the car is pitched.
    rig.object.updateWorldMatrix(true, false)
    this.foot(-1, t)
    this.foot(1, t)
    this.hand(-1, t)
    this.hand(1, t)
    if (this.approach && t < .11) {
      this.blending = true
      const weight = 1 - smoothstep(t, 0, .11)
      for (const { bone, from } of this.approach) bone.quaternion.slerp(from, weight)
    }
    rig.syncPose(dt, smoothstep(t, .12, .58), -.58 * push, smoothstep(t, .66, .865), smoothstep(t, .64, 1))
  }

  private foot(side: number, t: number): void {
    const { rig, entry, ground, rotation, target, offset, turn, pole } = this
    const left = side < 0
    const leg = left ? rig.leftLeg : rig.rightLeg
    const plant = left ? smoothstep(t, .114, .278) : 0
    const swing = left ? smoothstep(t, .495, .80) : smoothstep(t, .25, .613)
    const land = left ? smoothstep(t, .733, .915) : smoothstep(t, .535, .787)
    target.set(left ? -1.11 : -1.12, ground[left ? 0 : 1], left ? -.155 : .16)
    rotation.setFromEuler(turn.set(0, left ? -1.56 : -1.38, 0))
    target.lerp(entry.foot.position, plant)
    target.y += .092 * Math.sin(plant * Math.PI)
    rotation.slerp(entry.foot.rotation, plant)
    // Lift before swinging across the wall, clearing it with the sole and the heel.
    const high = left ? .868 : .873
    const clear = left ? -.191 : -.299
    const delay = smoothstep(swing, left ? .275 : .19, 1)
    target.x = lerp(target.x, left ? -.189 : -.235, delay)
    target.y = lerp(target.y, high, Math.min(1, swing / .88)) + Math.sin(swing * Math.PI) * .067
    target.z = lerp(target.z, clear, swing) + (left ? -.112 : .339) * Math.sin(Math.PI * swing)
    target.lerp(offset.set(.13 * side, entry.seat.position.y + .004, -.474), land)
    rotation.slerp(offsetRotation.setFromEuler(turn.set(-.28, -.43, 0, 'YXZ')), swing)
    rotation.slerp(offsetRotation.setFromEuler(turn.set(1.23, -side * .13, 0, 'YXZ')), land)
    target.add(offset.copy(sole).applyQuaternion(rotation))
    rig.object.parent!.localToWorld(target)
    const out = left ? plant * (1 - swing) : 0
    // Guide the knee around the outside of the heel. A forward pole alone
    // goes parallel to the shin twice, snapping the knee over between frames.
    pole.set(side * (.12 + .81 * out), .1 * out, -1 + .66 * out)
    const up = left ? swing : smoothstep(t, .273, .51)
    pole.lerp(offset.set(side * (left ? .48 : .83), .72, -.09), up)
    pole.lerp(offset.set(side * .57, .72, .616), smoothstep(t, left ? .625 : .723, .873))
      .applyAxisAngle(xAxis, -rig.pelvis.rotation.x)
    this.ik.solve(leg.hip, leg.knee, target, pole, leg.ankle.position.length())
    leg.ankle.quaternion.copy(leg.knee.getWorldQuaternion(worldQ).invert())
      .multiply(rig.object.parent!.getWorldQuaternion(parentQ)).multiply(rotation)
  }

  private hand(side: number, t: number): void {
    const { rig, entry, rotation, target, offset, pole } = this
    const left = side < 0
    const arm = left ? rig.leftArm : rig.rightArm
    const grip = left ? entry.leftHand : entry.rightHand
    const reach = smoothstep(t, 0, left ? .14 : .148)
    const release = smoothstep(t, left ? .478 : .595, left ? .68 : .764)
    const drive = smoothstep(t, left ? .705 : .726, left ? .927 : .947)
    const front = this.palms[left ? 0 : 1]
    const hold = reach * (1 - release)
    // Solve the wrist, then curl the distal pads onto the far side of the lip.
    rotation.identity().slerp(sideGrip, reach)
    rotation.slerp(front.q, release)
    target.copy(grip.position).add(offset.copy(down).applyQuaternion(sideGrip).multiplyScalar(-.054))
    target.y += .03
    if (reach < 1) target.lerp(offset.set(-.78, .292, side * .263), 1 - reach)
    target.lerp(offset.set(side * .264, .759, -.28), release)
    target.y += .082 * Math.sin(Math.PI * release)
    target.lerp(front.wrist, drive)
    target.y += .014 * Math.sin(Math.PI * drive)
    rig.object.parent!.localToWorld(target)
    const flare = .7 + .29 * (1 - smoothstep(t, .38, .49)) + .4 * (1 - smoothstep(t, .10, .21))
    pole.set(side * flare, -.32, .98).lerp(offset.set(-side * .24, -1, .05)
      .applyAxisAngle(xAxis, -rig.pelvis.rotation.x - rig.torso.rotation.x), release)
    this.ik.solve(arm.shoulder, arm.elbow, target, pole, arm.wrist.position.length())
    arm.wrist.quaternion.copy(arm.elbow.getWorldQuaternion(worldQ).invert())
      .multiply(rig.object.parent!.getWorldQuaternion(parentQ)).multiply(rotation)
    for (const [i, finger] of arm.fingers.entries()) {
      finger.rotation.x = -.19 - hold * (.28 + .05 * (i === 1 ? 1 : 0)) - drive * (.22 + .02 * i)
    }
  }
}

const worldQ = new T.Quaternion()
const parentQ = new T.Quaternion()
const offsetRotation = new T.Quaternion()
