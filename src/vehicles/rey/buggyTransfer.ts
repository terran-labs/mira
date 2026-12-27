import * as T from 'three/webgpu'
import type { Vehicle } from '../Vehicle'
import { registerVehicleDetail } from '../skins/mergeStatic'
import type { ReyRig } from './ReyRig'
import { BuggyClimb, BUGGY_ENTRY_SECONDS } from './buggyClimb'
import { BuggyExit, BUGGY_EXIT_SECONDS } from './buggyExit'
import type { Boarding } from './buggyBoarding'
import { reyWalkSpeed } from './params'

const up = new T.Vector3(0, 1, 0)
const { smoothstep } = T.MathUtils

/** A visual passenger on the actual car. The active controller receives all
 * input from the first frame, even while Rey is still on the step. */
export class BuggyTransfer {
  private climb?: BuggyClimb | BuggyExit
  private finished = false
  private unregister?: () => void
  private closed = false
  private elapsed = 0
  private leg = 1
  private readonly turn = new T.Quaternion()
  private readonly heading = new T.Quaternion()
  private readonly rotations: T.Quaternion[]
  private readonly home: T.Object3D
  private readonly position: T.Vector3
  private readonly facing: T.Quaternion
  private readonly pelvis: T.Vector3
  private readonly detail: ReyRig['detail']
  private readonly board: boolean
  private readonly contact = new T.Vector3()
  private readonly forward = new T.Vector3()

  get entering() { return this.plan.entering }
  get supported() {
    return this.finished || this.plan.supported(this.climb ? undefined : this.rig.object.position)
  }
  get active() { return this.entering ? this.plan.car : this.plan.rey }
  private get car() { return this.plan.car }
  private get rig() { return this.plan.rey.rig }

  constructor(private readonly plan: Boarding) {
    const { rig, car } = this
    this.rotations = rig.transferJoints.map(joint => joint.quaternion.clone())
    this.home = rig.object.parent!
    this.position = rig.object.position.clone()
    this.facing = rig.object.quaternion.clone()
    this.pelvis = rig.pelvis.position.clone()
    this.detail = rig.detail
    this.board = rig.boardAnchor.visible
    rig.setDetail(0)
    rig.boardAnchor.visible = false
    rig.object.userData.rideDriver = true
    car.object.attach(rig.object)
    // On exit Rey already owns the controls and updates the rig directly.
    if (this.entering) car.boardedDriver = rig
    this.turn.copy(rig.object.quaternion)
    this.refreshRide()
    plan.entry.open(true)
    if (!this.entering) {
      this.climb = new BuggyExit(rig, plan.entry, plan.ground, plan.exitX)
      this.climb.pose(0, 0)
    }
  }

  private approach(dt: number) {
    const { rig, plan, leg } = this
    const a = plan.route[leg - 1], b = plan.route[leg]
    const last = leg === plan.route.length - 1
    const length = a.distanceTo(b)
    const duration = Math.max(.36, length * 1.4 / Math.min(2.6, reyWalkSpeed.value))
    const progress = this.elapsed / duration
    const u = smoothstep(progress, 0, 1)
    const speed = Math.max(0, 6 * progress * (1 - progress) * length / duration)
    rig.object.position.lerpVectors(a, b, u)
    this.heading.setFromAxisAngle(up, Math.atan2(a.x - b.x, a.z - b.z))
    rig.object.quaternion.copy(this.turn).slerp(this.heading, smoothstep(progress, 0, .45))
    if (last) rig.object.quaternion.slerp(this.heading.setFromAxisAngle(up, -Math.PI / 2), smoothstep(progress, .5, 1))
    rig.update({
      dt, speed, forwardSpeed: speed, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
      grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
      root: rig.object, reset: leg === 1 && this.elapsed === dt,
    })
    if (progress < 1) return
    this.elapsed = 0
    this.turn.copy(rig.object.quaternion)
    this.leg++
    if (last) {
      this.climb = new BuggyClimb(rig, plan.entry, plan.ground, true)
      this.climb.pose(0, dt)
    }
  }

  /** Switching to Ride hides the driver, but he is still there on return to chase. */
  finish(): void {
    this.update(1 / 60, this.active, false, true)
  }

  update(dt: number, current: Vehicle, arrivalHeld: boolean, interrupt = false): boolean {
    if (this.closed) return true
    const { car, rig, plan, active } = this
    if (active !== current || car.detached) { this.cancel(); return true }
    if (!(dt > 0) || arrivalHeld || this.finished) return false
    const { x, y, z, w, fire, special, zorb, brakes } = active.input
    const v = active.body.linvel(), spin = active.body.angvel()
    const skip = interrupt || x || y || z || w || brakes || fire || special || zorb
      || Math.hypot(v.x, v.z) > .22 || Math.hypot(spin.x, spin.y, spin.z) > .3
    if (skip && !this.entering) { this.cancel(); return true }
    const previous = this.elapsed
    this.elapsed += dt
    if (!this.climb) {
      if (!skip) { this.approach(dt); return false }
      this.climb = new BuggyClimb(rig, plan.entry, plan.ground)
    }
    const duration = this.entering ? BUGGY_ENTRY_SECONDS : BUGGY_EXIT_SECONDS
    const t = skip ? 1 : Math.min(1, this.elapsed / duration)
    this.climb.pose(t, dt)
    if (!this.entering) {
      for (const side of [-1, 1] as const) {
        const contact = side < 0 ? .782 : .797
        if (previous >= contact * duration || t < contact) continue
        const leg = side < 0 ? rig.leftLeg : rig.rightLeg
        leg.ankle.localToWorld(this.contact.set(0, -.109, -.039))
        const q = leg.ankle.getWorldQuaternion(this.heading)
        this.forward.set(0, 0, -1).applyQuaternion(q)
        rig.recordLanding(side, this.contact, this.forward)
      }
    }
    if (t < 1) return false
    if (!this.entering) { this.cancel(); return true }
    plan.entry.open(false)
    this.finished = true
    this.unregister = registerVehicleDetail(car.object, distance => {
      const level = distance > 12 ? 1 : 0
      if (rig.detail === level) return
      rig.setDetail(level)
      this.climb?.pose(1, 0)
    })
    return false
  }

  private refreshRide() {
    const data = this.car.object.userData
    data.ridePartsVersion = (data.ridePartsVersion ?? 0) + 1
  }

  cancel(): void {
    if (this.closed) return
    this.closed = true
    const { rig } = this
    this.unregister?.()
    this.unregister = undefined
    this.plan.entry.open(false)
    if (this.car.boardedDriver === rig) this.car.boardedDriver = undefined
    this.home.add(rig.object)
    rig.object.position.copy(this.position)
    rig.object.quaternion.copy(this.facing)
    rig.pelvis.position.copy(this.pelvis)
    rig.transferJoints.forEach((bone, i) => bone.quaternion.copy(this.rotations[i]))
    delete rig.object.userData.rideDriver
    rig.boardAnchor.visible = this.board
    rig.setDetail(this.detail)
    rig.syncPose(0)
    this.refreshRide()
    this.climb = undefined
  }
}
