import * as T from 'three/webgpu'
import type { Terrain } from '../../world/Terrain'
import type { MiraBuggy } from '../MiraBuggy'
import type { Vehicle } from '../Vehicle'
import type { ReyRig } from './ReyRig'
import { BuggyClimb } from './buggyClimb'
import { reyEntryCamera } from './params'
import { TRANSFER_SECONDS } from './omegaTransfer'

type Presentation = {
  isHeld(vehicle: Vehicle): boolean
  permitted(): boolean
  entryView?(vehicle: Vehicle): ((phase: number) => void) | undefined
}

/** The cached walking rig stays with the driver until the next swap. Mount
 * only after materialization has finished scanning the car's own surfaces. */
export class BuggyDriver {
  private climb?: BuggyClimb
  private frame?: (phase: number) => void
  private finished = false
  private elapsed = 0
  private settled = 0
  private readonly rotations: T.Quaternion[]
  private readonly home: T.Object3D
  private readonly position: T.Vector3
  private readonly facing: T.Quaternion
  private readonly pelvis: T.Vector3
  private readonly detail: ReyRig['detail']
  private readonly board: boolean

  constructor(
    private readonly rig: ReyRig, private readonly car: MiraBuggy,
    private readonly terrain: Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'supportBelow'>,
    private readonly presentation: Presentation, private animate: boolean,
  ) {
    this.rotations = rig.skeleton.bones.map(bone => bone.quaternion.clone())
    this.home = rig.object.parent!
    this.position = rig.object.position.clone()
    this.facing = rig.object.quaternion.clone()
    this.pelvis = rig.pelvis.position.clone()
    this.detail = rig.detail
    this.board = rig.boardAnchor.visible
  }

  private floor(x: number, z: number): number {
    const car = this.car.object
    const point = new T.Vector3()
    let y = 0
    const up = new T.Vector3(0, 1, 0).applyQuaternion(car.quaternion).y
    if (up < .96) return NaN
    for (let pass = 0; pass < 3; pass++) {
      car.localToWorld(point.set(x, y, z))
      const ground = this.terrain.supportBelow?.(point.x, car.position.y, point.z) ?? this.terrain.heightAt(point.x, point.z)
      if ((this.terrain.liquidHeightAt?.(point.x, point.z) ?? -Infinity) > ground + .015) return NaN
      y += (ground - point.y) / up
    }
    return y
  }

  update(dt: number): void {
    const { car, rig, presentation } = this
    if (this.finished || car.detached || !car.isLocal) return
    const entry = car.getEntryPoints()
    if (!entry || presentation.isHeld(car) || !car.object.visible) return
    const { x, y, z, w, fire, special, zorb, brakes } = car.input
    const speed = car.body.linvel(), spin = car.body.angvel()
    if (!presentation.permitted() || Math.max(Math.abs(x), Math.abs(y), Math.abs(z), Math.abs(w)) > .05
        || brakes || fire || special || zorb || Math.hypot(speed.x, speed.z) > .22 || Math.abs(spin.y) > .3) {
      this.animate = false
    }
    this.elapsed += dt
    if (!this.climb) {
      if (this.elapsed > 6) this.animate = false
      this.settled = car.wheelsGrounded && Math.abs(speed.y) <= .26 ? this.settled + Math.min(dt, .05) : 0
      if (this.animate && this.settled < .2) return
      const left = this.floor(-1.11, -.155), right = this.floor(-1.12, .16)
      if (!Number.isFinite(left + right) || Math.abs(left - right) > .09 || Math.abs(right + .69) > .15) this.animate = false
      rig.setDetail(0)
      rig.boardAnchor.visible = false
      rig.head.userData.rideDriver = true
      car.object.add(rig.object)
      this.refreshRide()
      this.climb = new BuggyClimb(rig, entry, this.animate ? [left, right] : [0, 0])
      this.elapsed = 0
      entry.open(this.animate)
      if (this.animate && reyEntryCamera.value) this.frame = presentation.entryView?.(car)
    }
    const t = this.animate ? Math.min(1, this.elapsed / TRANSFER_SECONDS) : 1
    this.climb.pose(t, dt)
    this.frame?.(reyEntryCamera.value ? t : 1)
    if (t === 1) {
      entry.open(false)
      this.finished = true
    }
  }

  private refreshRide() {
    const data = this.car.object.userData
    data.ridePartsVersion = (data.ridePartsVersion ?? 0) + 1
  }

  detach(): void {
    const { rig, climb } = this
    if (!climb) return
    this.frame?.(1)
    climb.entry.open(false)
    this.home.add(rig.object)
    rig.object.position.copy(this.position)
    rig.object.quaternion.copy(this.facing)
    rig.pelvis.position.copy(this.pelvis)
    rig.skeleton.bones.forEach((bone, i) => bone.quaternion.copy(this.rotations[i]))
    delete rig.head.userData.rideDriver
    rig.boardAnchor.visible = this.board
    rig.setDetail(this.detail)
    rig.syncPose(0)
    this.refreshRide()
    this.climb = undefined
  }
}
