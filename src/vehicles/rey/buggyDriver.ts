import * as T from 'three/webgpu'
import type { MiraBuggy } from '../MiraBuggy'
import type { Vehicle } from '../Vehicle'
import { registerVehicleDetail } from '../skins/mergeStatic'
import type { ReyRig } from './ReyRig'
import { BuggyClimb, BUGGY_ENTRY_SECONDS } from './buggyClimb'
import { BuggyExit, BUGGY_EXIT_SECONDS } from './buggyExit'
import { boardingFloor, type Boarding, type Ground } from './buggyBoarding'
import { reyWalkSpeed } from './params'

type Presentation = { isHeld(vehicle: Vehicle): boolean; permitted(): boolean }

const up = new T.Vector3(0, 1, 0)
const { smoothstep } = T.MathUtils

/** A visual passenger on the actual car. The active controller receives all
 * input from the first frame, even while Rey is still on the step. */
export class BuggyDriver {
  private climb?: BuggyClimb | BuggyExit
  private finished = false
  private unregister?: () => void
  private mounted = false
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
  private readonly contact = { point: new T.Vector3(), normal: new T.Vector3() }
  private readonly forward = new T.Vector3()

  constructor(
    private readonly rig: ReyRig, readonly car: MiraBuggy,
    private readonly terrain: Ground, private readonly presentation: Presentation,
    private readonly entering: boolean, private readonly plan?: Boarding,
  ) {
    this.rotations = rig.skeleton.bones.map(bone => bone.quaternion.clone())
    this.home = rig.object.parent!
    this.position = rig.object.position.clone()
    this.facing = rig.object.quaternion.clone()
    this.pelvis = rig.pelvis.position.clone()
    this.detail = rig.detail
    this.board = rig.boardAnchor.visible
    if (plan) this.mount()
  }

  private mount() {
    const { rig, car, plan } = this
    const entry = car.getEntryPoints()
    if (!entry) return
    this.mounted = true
    rig.setDetail(0)
    rig.boardAnchor.visible = false
    rig.head.userData.rideDriver = rig.object.userData.rideDriver = true
    car.object.attach(rig.object)
    this.turn.copy(rig.object.quaternion)
    this.refreshRide()
    entry.open(true)
    if (plan && this.entering) return
    const floor = plan?.ground ?? [boardingFloor(car, this.terrain, -1.11, -.155), boardingFloor(car, this.terrain, -1.12, .16)]
    this.climb = this.entering ? new BuggyClimb(rig, entry, floor) : new BuggyExit(rig, entry, floor)
    this.climb.pose(0, 0)
  }

  private approach(dt: number) {
    const { rig, plan, leg } = this
    if (!plan) return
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
      terrain: plan.rey.footProbe,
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

  update(dt: number): void {
    const { car, rig, presentation, plan } = this
    if (this.finished || !(dt > 0) || car.detached) return
    const active = plan && !this.entering ? plan.rey : car
    if (presentation.isHeld(active)) return
    if (!this.mounted) this.mount()
    if (!this.mounted) return
    const { x, y, z, w, fire, special, zorb, brakes } = active.input
    const speed = active.body.linvel(), spin = active.body.angvel()
    const skip = !presentation.permitted() || x || y || z || w || brakes || fire || special || zorb
      || Math.hypot(speed.x, speed.z) > .22 || Math.abs(spin.y) > .3
    if (skip && !this.entering) { this.detach(); return }
    const previous = this.elapsed
    this.elapsed += dt
    if (!this.climb && plan) {
      if (!skip) { this.approach(dt); return }
      this.climb = new BuggyClimb(rig, plan.entry, plan.ground)
    }
    if (!this.climb) return
    const duration = this.entering ? BUGGY_ENTRY_SECONDS : BUGGY_EXIT_SECONDS
    const t = skip ? 1 : Math.min(1, this.elapsed / duration)
    this.climb.pose(t, dt)
    if (!this.entering && plan) {
      for (const side of [-1, 1] as const) {
        const contact = side < 0 ? .782 : .797
        if (previous >= contact * duration || t < contact) continue
        const leg = side < 0 ? rig.leftLeg : rig.rightLeg
        leg.ankle.localToWorld(this.contact.point.set(0, -.109, -.039))
        const q = leg.ankle.getWorldQuaternion(this.heading)
        this.contact.normal.copy(up).applyQuaternion(q)
        this.forward.set(0, 0, -1).applyQuaternion(q)
        rig.exitPlant(side, this.contact, this.forward)
      }
    }
    if (t < 1) return
    if (!this.entering) {
      rig.releaseLook()
      this.detach()
      return
    }
    car.getEntryPoints()?.open(false)
    this.finished = true
    this.unregister = registerVehicleDetail(car.object, distance => {
      const level = distance > 12 ? 1 : 0
      if (rig.detail === level) return
      rig.setDetail(level)
      this.climb?.pose(1, 0)
    })
  }

  private refreshRide() {
    const data = this.car.object.userData
    data.ridePartsVersion = (data.ridePartsVersion ?? 0) + 1
  }

  detach(): void {
    if (!this.mounted) return
    const { rig } = this
    this.finished = true
    this.mounted = false
    this.unregister?.()
    this.unregister = undefined
    this.car.getEntryPoints()?.open(false)
    this.home.add(rig.object)
    rig.object.position.copy(this.position)
    rig.object.quaternion.copy(this.facing)
    rig.pelvis.position.copy(this.pelvis)
    rig.skeleton.bones.forEach((bone, i) => bone.quaternion.copy(this.rotations[i]))
    delete rig.head.userData.rideDriver
    delete rig.object.userData.rideDriver
    rig.boardAnchor.visible = this.board
    rig.setDetail(this.detail)
    rig.syncPose(0)
    this.refreshRide()
    this.climb = undefined
  }
}
