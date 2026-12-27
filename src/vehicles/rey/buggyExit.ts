import * as T from 'three/webgpu'
import { type BuggyEntry, buggyRim } from '../buggygen/entry'
import { ContactIK } from './contactIK'
import type { ReyRig } from './ReyRig'

const { smoothstep, lerp } = T.MathUtils
const xAxis = new T.Vector3(1, 0, 0)
const offset = new T.Vector3(0, .109, .039)
export const BUGGY_EXIT_SECONDS = 2.2
export const EXIT_YAW = .82
export const EXIT_Z = .028

/** Brace on both sides, step onto the deck and spring away. All coordinates
 * are in the parked car's frame until each sole reaches the ground. */
export class BuggyExit {
  private readonly ik = new ContactIK()
  private readonly pole = new T.Vector3()
  private readonly a = new T.Vector3()
  private readonly b = new T.Vector3()
  private readonly q = new T.Quaternion()
  private readonly to = new T.Quaternion()
  private readonly angles = new T.Euler()
  private readonly press = [-1, 1].map(side => buggyRim(side, -.08).position)
  private readonly seatLean: number

  constructor(private readonly rig: ReyRig, private readonly entry: BuggyEntry,
    readonly ground: readonly [number, number], private readonly exitX: number) {
    this.seatLean = this.angles.setFromQuaternion(entry.seat.rotation).x
    for (const joint of rig.transferJoints) joint.quaternion.identity()
    rig.pelvis.position.set(0, -.02, 0)
  }

  pose(t: number, dt: number): void {
    const { rig, entry, ground, a, b, q, to, angles, pole } = this
    const sit = 1 - smoothstep(t, .008, .188)
    const press = smoothstep(t, .006, .133)
    const rise = smoothstep(t, .115, .308)
    const across = smoothstep(t, .26, .479)
    const hop = T.MathUtils.clamp((t - .492) / .258, 0, 1)
    const drive = smoothstep(t, .432, .491) * (1 - smoothstep(t, .491, .633))
    const air = smoothstep(hop, 0, .53) * (1 - smoothstep(t, .74, .824))
    const flutter = smoothstep(hop, .09, .72) * (1 - smoothstep(t, .767, .866))
      - .52 * Math.sin(Math.PI * smoothstep(t, .866, .994))
    const reach = smoothstep(hop, 0, 1)
    const landing = smoothstep(t, .749, .811) * (1 - smoothstep(t, .811, .92))
    const look = smoothstep(t, .834, .984)
    const seat = entry.seat.position, y = (ground[0] + ground[1]) * .5
    const yaw = smoothstep(t, .222, .47) * 1.53 + (EXIT_YAW - 1.53) * reach
    const push = Math.sin(Math.PI * smoothstep(t, .39, .474))
    const root = rig.object.position
    root.set(
      lerp(-.648 * across - .098 * drive, this.exitX, hop),
      lerp(lerp(seat.y + .595 * rise, 1.438, across), y + .865, hop)
        + 4.905 * (.258 * BUGGY_EXIT_SECONDS) ** 2 * hop * (1 - hop) - .124 * push - .253 * landing,
      lerp(lerp(seat.z, .008, rise), EXIT_Z, hop),
    )
    rig.object.rotation.set(0, yaw, 0)
    const lean = this.seatLean * sit - (1 - sit) * (.38 + .55 * rise) * (1 - smoothstep(t, .31, .468))
      - .20 * push - .54 * drive - .16 * air - .77 * landing
    rig.pelvis.rotation.x = .65 * sit
    rig.torso.rotation.set(lean - rig.pelvis.rotation.x, -.31 * look, 0)
    rig.head.rotation.set(-lean - .215 * Math.sin(Math.PI * smoothstep(t, .092, .725)),
      -1.24 * smoothstep(t, .801, .926), -.044 * look)
    rig.object.updateWorldMatrix(true, false)
    for (const side of [-1, 1]) {
      const left = side < 0, index = left ? 0 : 1
      const leg = left ? rig.leftLeg : rig.rightLeg
      const step = smoothstep(t, left ? .204 : .298, left ? .386 : .458)
      const heel = entry.heel
      a.set(heel.x * side, heel.y, heel.z)
      q.setFromEuler(angles.set(1.23, -side * .13, 0, 'YXZ'))
      const flat = smoothstep(t, .033, .234)
      a.lerp(b.set(side * .118, heel.y - .111, -.148), flat)
      // Roll off the heel before drawing it back under the knee.
      a.y += .026 * Math.sin(Math.PI * flat)
      q.slerp(to.identity(), flat)
      const over = smoothstep(step, .265, 1)
      a.x = lerp(a.x, left ? -.66 : -.484, over)
      a.z = lerp(a.z, left ? .163 : -.166, step)
      a.y = lerp(a.y, left ? .639 : .72, step) + (left ? .24 : .353) * Math.sin(Math.PI * step)
      q.slerp(to.setFromEuler(angles.set(0, 1.53, 0)), step)
      // The leading toes touch before the heel rolls down. The trailing
      // boot folds under the thigh and lands just after the first one.
      const toe = smoothstep(t, left ? .49 : .455, left ? .75 : .776)
      const tip = smoothstep(t, .636, .74) * (1 - smoothstep(t, .75, left ? .782 : .797))
      const dx = side * .128 * Math.cos(EXIT_YAW), dz = -side * .128 * Math.sin(EXIT_YAW)
      a.x = lerp(a.x, this.exitX + dx, toe)
      a.z = lerp(a.z, EXIT_Z + dz, toe)
      a.y = lerp(a.y, ground[index], hop) + 4.905 * (.258 * BUGGY_EXIT_SECONDS) ** 2 * hop * (1 - hop)
        + (left ? .122 : .255) * Math.sin(Math.PI * toe) + .045 * tip
      q.slerp(to.setFromEuler(angles.set(0, EXIT_YAW, 0)), toe)
      q.multiply(to.setFromAxisAngle(xAxis, -.44 * Math.sin(Math.PI * toe) - .293 * tip))
      a.add(b.copy(offset).applyQuaternion(q))
      rig.object.parent!.localToWorld(a)
      pole.set(side * .57, .72, .616)
        .lerp(b.set(side * .56, .72, -.62), flat)
        .lerp(b.set(side, .22, -.08), Math.sin(Math.PI * smoothstep(t, .096, .265)))
        .lerp(b.set(side * .42, .27, -.94), Math.sin(Math.PI * step))
        .lerp(b.set(side * .09, 0, -1), reach).applyAxisAngle(xAxis, -rig.pelvis.rotation.x)
      this.ik.solve(leg.hip, leg.knee, a, pole, leg.ankle.position.length())
      leg.ankle.quaternion.copy(leg.knee.getWorldQuaternion(to).invert())
        .multiply(rig.object.parent!.getWorldQuaternion(to)).multiply(q)

      const arm = left ? rig.leftArm : rig.rightArm
      const leave = smoothstep(t, left ? .26 : .216, left ? .468 : .421)
      const sweep = Math.sin(Math.PI * hop)
      a.set(side * .293, buggyRimY, -.304)
        .lerp(b.copy(this.press[index]).add(bias[index]), press)
      a.y += .032 * Math.sin(Math.PI * press)
      b.set(side * (.285 + .28 * air + .08 * landing), -.012 + .251 * air - .085 * landing,
        .228 * drive + .052 * sweep - .376 * landing - .025)
        .applyQuaternion(rig.object.quaternion).add(root)
      a.lerp(b, leave)
      rig.object.parent!.localToWorld(a)
      // Lead outward with the elbow as the palm moves from the front lip
      // to the side rail. A rearward pole crosses the upper arm during the turn.
      pole.set(-side * .24, -1, .05).applyAxisAngle(xAxis, -lean)
        .lerp(b.set(side * 1.2, -.65, .05), smoothstep(t, .09, .20))
        .lerp(b.set(side * .24, -.15, 1), leave)
      this.ik.solve(arm.shoulder, arm.elbow, a, pole, arm.wrist.position.length())
      q.setFromEuler(angles.set(1.93, -side * .805, 0, 'YXZ'))
        .slerp(to.setFromEuler(angles.set(1.74, -side * 1.46, 0)), press)
      arm.wrist.quaternion.copy(arm.elbow.getWorldQuaternion(to).invert())
        .multiply(rig.object.parent!.getWorldQuaternion(to)).multiply(q).slerp(to.identity(), leave)
    }
    rig.syncPose(dt, 1 - smoothstep(t, .432, .661), .43 * Math.sin(Math.PI * across) - .21 * Math.sin(Math.PI * hop),
      -look, 1 - smoothstep(t, .134, .443), .9 * air, 1 - rise, flutter)
  }
}
const buggyRimY = buggyRim(1, -.37).position.y - .005
const bias = [-1, 1].map(side => new T.Vector3(-side * .06, .019, 0))
