import * as T from 'three/webgpu'
import { STEERING_AXIS, STEERING_PIVOT } from '../omega/omegaGlb'
import { ContactIK } from '../rey/contactIK'
import { ReyRig } from '../rey/ReyRig'
import { vehiclePartsMissing } from '../../core/lateVehicleParts'

/** Tuck the elbows under the rim so the left sleeve clears the door card. */
export function elbowPole(target: T.Vector3, side: number, seated: number): T.Vector3 {
  return target.set(-.07 * side * seated, -seated, 1 - seated).normalize()
}
const front = new T.Vector3(0, 0, -1)
const pivot = new T.Vector3(...STEERING_PIVOT)
const safe = (v: number) => Number.isFinite(v) ? T.MathUtils.clamp(v, -1, 1) : 0
const { clamp, degToRad, smoothstep } = T.MathUtils
const maxYaw = degToRad(60), minPitch = degToRad(-26), maxPitch = degToRad(22)
const rearStart = degToRad(110), rearEnd = degToRad(175)

/** The sculpted cabin uses the playable skeleton at full size. All contacts
 * are measured from the cabin, including the actual rake of the column. */
export class ReyDriver {
  readonly rig = new ReyRig()
  readonly object = this.rig.object
  readonly head = this.rig.head
  readonly pose = { wheel: 0, head: 0, pitch: 0 }
  private readonly ik = new ContactIK()
  private readonly target = new T.Vector3()
  private readonly pole = new T.Vector3()
  private readonly inverse = new T.Quaternion()
  private readonly facing = new T.Quaternion()
  private lean = 0
  private breath = 0
  private readonly cloth: T.Object3D | undefined
  private clothWaits = false

  constructor(seat: readonly [number, number, number]) {
    this.object.position.set(...seat)
    this.object.userData.rideDriver = true
    this.object.userData.hideInRide = true
    delete this.head.userData.hideInRide
    this.rig.boardAnchor.visible = false
    // The gathered cape and tucked tail sit behind the seat. Only the
    // exposed head and suit need to contribute to Omega's shadow passes.
    this.cloth = this.object.getObjectByName('rey-drape')
    if (this.cloth) this.cloth.castShadow = false
    this.update(0, 0, 0)
  }

  update(steer: number, accel: number, dt: number, bump = 0, camera?: T.Camera): void {
    const step = Number.isFinite(dt) ? T.MathUtils.clamp(dt, 0, .1) : 0
    const turn = safe(steer)
    this.pose.wheel += (-turn * 1.1 - this.pose.wheel) * (1 - Math.exp(-14 * step))
    // Remote poses carry steering but no camera. Keep their existing glance into a turn.
    let yaw = -turn * .38, elevation = 0, gaze = turn
    this.object.getWorldQuaternion(this.facing)
    if (camera?.isCamera) {
      // Read the view in the seat frame, including the truck's bank and climb.
      const { x, y, z } = camera.getWorldDirection(this.target).applyQuaternion(this.inverse.copy(this.facing).invert())
      const horizontal = Math.hypot(x, z)
      const angle = Math.atan2(-x, -z)
      // Release the turn before atan2 changes sides behind us, and at the vertical poles.
      const weight = (1 - smoothstep(Math.abs(angle), rearStart, rearEnd)) * smoothstep(horizontal, 0, .25)
      yaw = Number.isFinite(weight) ? clamp(angle, -maxYaw, maxYaw) * weight : 0
      elevation = Number.isFinite(y + horizontal) ? clamp(Math.atan2(y, horizontal), minPitch, maxPitch) : 0
      gaze = -yaw / maxYaw
    }
    const follow = 1 - Math.exp(-6 * step)
    this.pose.head += clamp((yaw - this.pose.head) * follow, -4 * step, 4 * step)
    this.pose.pitch += (elevation - this.pose.pitch) * follow
    this.lean += (.055 * safe(accel) - .032 * safe(bump) - this.lean) * (1 - Math.exp(-5 * step))
    // Whole or not yet: never a rider whose head is still to come (#1477). The rig itself belongs to the ride camera and the roof.
    // The rider of a parked Omega looks as well, and must not put its shaders before what the player is driving to.
    const waits = vehiclePartsMissing('omega')
    this.rig.pelvis.visible = !waits
    if (this.cloth && waits !== this.clothWaits && (this.clothWaits || this.cloth.visible)) {
      this.clothWaits = waits
      this.cloth.visible = !waits
    }
    if (!this.object.visible) return
    // Follow the filtered wheel angle so an input reversal cannot snap
    // the shoulders. Let the chest move subtly under a steady sight line.
    this.breath = (this.breath + step * 1.55) % (2 * Math.PI)
    const pitch = this.lean + .012 * Math.sin(this.breath)
    this.rig.torso.rotation.set(pitch, .045 * this.pose.wheel, .036 * this.pose.wheel)
    if (camera?.isCamera) {
      // Cancel the whole shoulder rotation so steering cannot drag the sight line.
      this.head.rotation.set(this.pose.pitch, this.pose.head, 0, 'YXZ')
      this.head.quaternion.premultiply(this.inverse.copy(this.rig.torso.quaternion).invert())
    } else {
      this.head.rotation.set(-.5 * pitch, this.pose.head - .045 * this.pose.wheel, -.018 * this.pose.wheel, 'XYZ')
    }
    for (const side of [-1, 1]) {
      const arm = side < 0 ? this.rig.leftArm : this.rig.rightArm
      const leg = side < 0 ? this.rig.leftLeg : this.rig.rightLeg
      this.target.set(side * .17, 0, 0).applyAxisAngle(STEERING_AXIS, this.pose.wheel)
        .add(pivot).sub(this.object.position)
      this.object.localToWorld(this.target)
      this.ik.solve(arm.shoulder, arm.elbow, this.target, elbowPole(this.pole, side, 1), .263)
      // Keep the entire sole on the floor as the shoulders rock.
      this.target.set(side < 0 ? -.59 : -.32, -.49 + .109, -.49 + .039).sub(this.object.position)
      this.object.localToWorld(this.target)
      this.ik.solve(leg.hip, leg.knee, this.target, front, leg.ankle.position.length())
      leg.knee.getWorldQuaternion(this.inverse).invert()
      leg.ankle.quaternion.multiplyQuaternions(this.inverse, this.facing)
    }
    this.rig.syncPose(step, 1, 1.32, gaze, 1)
  }
}
