/** Local, render-only choreography for the existing Rey rig. Coordinates are in Omega's body frame. */
import * as T from 'three/webgpu'
import type { Terrain } from '../../world/Terrain'
import type { Omega } from '../omega/Omega'
import { OMEGA_SEAT } from '../omega/omegaBody'
import type { PlayerSwapPose } from '../swap'
import type { Vehicle } from '../Vehicle'
import type { Rey } from './Rey'

type Point = readonly [number, number, number]
type Leg = { hip: T.Group; knee: T.Group; ankle: T.Group }
type Arm = { shoulder: T.Group; elbow: T.Group }
// The base rig declares these limbs private in TypeScript. They are ordinary object fields.
// Keep the dependency structural so a rig without the expected joints can use the standard swap.
type TransferRig = Pick<Rey['rig'], 'object' | 'pelvis' | 'torso' | 'head' | 'boardAnchor'> & { leftLeg: Leg; rightLeg: Leg; leftArm: Arm; rightArm: Arm }
type TerrainSample = Pick<Terrain, 'heightAt' | 'liquidHeightAt'>
type Beat = {
  time: number
  hips: Point
  yaw: number
  duck: number
  leftBoot: Point
  rightBoot: Point
  leftHand: Point
  rightHand: Point
}

const DURATION = 1.85
const UP = new T.Vector3(0, 1, 0)
const DOWN = new T.Vector3(0, -1, 0)
const FORWARD = new T.Vector3(0, 0, -1)
const BACK = new T.Vector3(0, 0, 1)

// The driver's front window has a lowered pane, a fixed roof rail and a black belt moulding.
// Rocker pad at z = -.346 and y = -.502 (stockTrim.ts). Contacts describe soles and palm centres.
const ROCKER: Point = [-1.06, -.502, -.346]
const LEDGE_FRONT: Point = [-.93, .495, -.48]
const LEDGE_REAR: Point = [-.93, .495, .025]
const FLOOR_LEFT: Point = [-.59, -.49, -.49]
const FLOOR_RIGHT: Point = [-.32, -.49, -.49]

function transferBeats(groundLeft: number, groundRight: number): readonly Beat[] {
  const leftGround: Point = [-1.36, groundLeft, -.39]
  const rightGround: Point = [-1.58, groundRight, -.12]
  return [
    { time: 0, hips: [-1.48, (groundLeft + groundRight) / 2 + .84, -.24], yaw: -1.35, duck: .04,
      leftBoot: leftGround, rightBoot: rightGround, leftHand: [-1.51, groundLeft + .81, -.54], rightHand: [-1.48, groundRight + .83, .02] },
    { time: .25, hips: [-1.38, (groundLeft + groundRight) / 2 + .85, -.24], yaw: -1.48, duck: .2,
      leftBoot: ROCKER, rightBoot: rightGround, leftHand: LEDGE_FRONT, rightHand: LEDGE_REAR },
    { time: .49, hips: [-1.18, .29, -.21], yaw: -1.56, duck: .72,
      leftBoot: ROCKER, rightBoot: [-1.06, -.502, -.105], leftHand: LEDGE_FRONT, rightHand: LEDGE_REAR },
    { time: .72, hips: [-.96, .61, -.17], yaw: -1.25, duck: 1.18,
      leftBoot: [-.92, .48, -.38], rightBoot: [-1.06, .06, -.13], leftHand: LEDGE_FRONT, rightHand: LEDGE_REAR },
    { time: 1.03, hips: [-.62, .56, -.16], yaw: -.82, duck: 1.13,
      leftBoot: [-.58, .32, -.31], rightBoot: [-.94, .48, -.08], leftHand: [-.66, .39, -.52], rightHand: LEDGE_REAR },
    { time: 1.32, hips: [-.48, .32, .05], yaw: -.25, duck: .54,
      leftBoot: FLOOR_LEFT, rightBoot: [-.46, .05, -.44], leftHand: [-.59, .38, -.19], rightHand: [-.33, .34, -.16] },
    { time: DURATION, hips: OMEGA_SEAT, yaw: 0, duck: 0,
      leftBoot: FLOOR_LEFT, rightBoot: FLOOR_RIGHT, leftHand: [-.59, .37, -.16], rightHand: [-.32, .37, -.16] },
  ]
}

function dryGround(terrain: TerrainSample, x: number, z: number): number {
  const ground = terrain.heightAt(x, z)
  const liquid = terrain.liquidHeightAt?.(x, z)
  return liquid !== undefined && liquid > ground + .015 ? NaN : ground
}

function quiet({ x, y, z, w, zorb, fire, special }: Vehicle['input']): boolean {
  return Math.max(Math.abs(x), Math.abs(y), Math.abs(z), Math.abs(w)) < .05 && !zorb && !fire && !special
}

export function canTransfer(pose: PlayerSwapPose, vehicle: Vehicle, terrain: TerrainSample, held: boolean): boolean {
  const { position, rotation, linvel, angvel } = pose
  const { x, y, z, w } = rotation
  return !held && vehicle.isLocal && !vehicle.zorbed && !vehicle.body.isKinematic() && quiet(vehicle.input)
    && (pose.atRest || vehicle.wheelsGrounded > 0)
    && Math.hypot(linvel.x, linvel.y, linvel.z) < .16
    && Math.hypot(angvel.x, angvel.y, angvel.z) < .15
    && Number.isFinite(y) && Number.isFinite(w) && 1 - 2 * (x * x + z * z) > .96
    && Number.isFinite(dryGround(terrain, position.x, position.z))
}

/** Aim a pair of bones at a contact with the elbow/knee bending toward the supplied pole. */
class ContactIK {
  private readonly direction = new T.Vector3()
  private readonly bend = new T.Vector3()
  private readonly upper = new T.Vector3()
  private readonly lower = new T.Vector3()
  private readonly inverse = new T.Quaternion()

  solve(first: T.Group, second: T.Group, target: T.Vector3, pole: T.Vector3, lowerLength: number): void {
    first.parent!.worldToLocal(this.direction.copy(target)).sub(first.position)
    const upperLength = second.position.length()
    const reach = T.MathUtils.clamp(this.direction.length(), .02, upperLength + lowerLength - .001)
    if (this.direction.lengthSq() < 1e-8) this.direction.copy(DOWN)
    else this.direction.normalize()
    this.bend.copy(pole).addScaledVector(this.direction, -pole.dot(this.direction))
    if (this.bend.lengthSq() < 1e-8) this.bend.set(1, 0, 0).addScaledVector(this.direction, -this.direction.x)
    this.bend.normalize()
    const along = (reach * reach + upperLength * upperLength - lowerLength * lowerLength) / (2 * reach)
    this.upper.copy(this.direction).multiplyScalar(along)
      .addScaledVector(this.bend, Math.sqrt(Math.max(0, upperLength * upperLength - along * along)))
    this.lower.copy(this.direction).multiplyScalar(reach).sub(this.upper)
    first.quaternion.setFromUnitVectors(DOWN, this.upper.normalize())
    this.lower.applyQuaternion(this.inverse.copy(first.quaternion).invert())
    second.quaternion.setFromUnitVectors(DOWN, this.lower.normalize())
  }
}

/** The cached truck or rider is still owned by the swapper throughout the pose. */
export class OmegaTransfer {
  private readonly ik = new ContactIK()
  private readonly point = new T.Vector3()
  private readonly groundPoint = new T.Vector3()
  private readonly heading = new T.Quaternion()
  private readonly inverse = new T.Quaternion()
  private readonly joints: { joint: T.Object3D; rotation: T.Quaternion }[]
  private readonly pelvisPosition: T.Vector3
  private readonly rootPosition: T.Vector3
  private readonly rootRotation: T.Quaternion
  private readonly boardVisible: boolean
  private readonly launchPosition: T.Vector3
  private poses: readonly Beat[] = []
  private started = false
  private time = 0
  private waiting = 0
  private closed = false

  static start(scene: T.Scene, rey: Rey, omega: Omega, entering: boolean, terrain: TerrainSample): OmegaTransfer | null {
    if (!omega.craft.sculpted || omega.craft.level !== 0 || omega.underwaterSeal || (!entering && !omega.object.visible)) return null
    const rig = rey.rig as unknown as TransferRig
    if (!rig.leftLeg?.ankle || !rig.rightLeg?.ankle || !rig.leftArm?.elbow || !rig.rightArm?.elbow) return null
    const transfer = new OmegaTransfer(rey, omega, entering, terrain, rig)
    // Validate both foot positions before exposing the parked render root.
    if (!transfer.sampleGround()) return null
    if (!entering) scene.add(omega.object)
    scene.add(rig.object)
    rig.boardAnchor.visible = false
    omega.craft.setTransferDriverHidden(true)
    transfer.draw(0)
    return transfer
  }

  private constructor(
    readonly rey: Rey,
    readonly omega: Omega,
    readonly entering: boolean,
    private readonly terrain: TerrainSample,
    private readonly rig: TransferRig,
  ) {
    const { pelvis, torso, head, leftLeg, rightLeg, leftArm, rightArm } = rig
    this.joints = [pelvis, torso, head, leftLeg.hip, leftLeg.knee, leftLeg.ankle, rightLeg.hip, rightLeg.knee,
      rightLeg.ankle, leftArm.shoulder, leftArm.elbow, rightArm.shoulder, rightArm.elbow]
      .map(joint => ({ joint, rotation: joint.quaternion.clone() }))
    this.pelvisPosition = pelvis.position.clone()
    this.rootPosition = rig.object.position.clone()
    this.rootRotation = rig.object.quaternion.clone()
    this.boardVisible = rig.boardAnchor.visible
    this.launchPosition = new T.Vector3().copy(this.active.body.translation())
  }

  get active(): Vehicle { return this.entering ? this.omega : this.rey }

  /** Return true when the swapper can release its animation reference. */
  update(dt: number, current: Vehicle, arrivalHeld: boolean): boolean {
    if (this.closed || current !== this.active || current.detached || !current.isLocal || !quiet(current.input)) {
      this.cancel()
      return true
    }
    const body = current.body, p = body.translation(), v = body.linvel(), spin = body.angvel()
    if (Math.abs(p.y - this.launchPosition.y) > 6
      || Math.hypot(p.x - this.launchPosition.x, p.z - this.launchPosition.z) > .25
      || Math.hypot(v.x, v.z) > .22 || Math.hypot(spin.x, spin.y, spin.z) > .3
      || !Number.isFinite(dryGround(this.terrain, p.x, p.z))) {
      this.cancel()
      return true
    }
    // At rest the usual scan can hold Omega well above the step's reachable height.
    // Wait on the ground during the scan and let the normal suspension land before climbing.
    if (this.entering && !this.started && (arrivalHeld || !this.omega.object.visible || this.omega.wheelsGrounded === 0 || Math.abs(v.y) > .26)) {
      this.waiting += dt
      if (this.waiting > 6) { this.cancel(); return true }
      return false
    }
    if (!this.started) {
      if (this.entering && !this.sampleGround()) { this.cancel(); return true }
      this.started = true
    }
    this.time += dt
    if (this.time >= DURATION || (this.entering && (this.omega.underwaterSeal || Math.abs(v.y) > .5))) {
      this.cancel()
      return true
    }
    this.draw(this.time)
    return false
  }

  cancel(): void {
    if (this.closed) return
    this.closed = true
    if (!this.entering) this.omega.object.removeFromParent()
    this.omega.craft.setRoofOpen(this.omega.roofOpen)
    this.omega.craft.setTransferDriverHidden(false)
    this.rey.object.add(this.rig.object)
    this.rig.object.position.copy(this.rootPosition)
    this.rig.object.quaternion.copy(this.rootRotation)
    this.rig.boardAnchor.visible = this.boardVisible
    this.rig.pelvis.position.copy(this.pelvisPosition)
    for (const { joint, rotation } of this.joints) joint.quaternion.copy(rotation)
  }

  private groundAt(x: number, z: number): number {
    const root = this.omega.object
    const ground = root.localToWorld(this.groundPoint.set(x, 0, z))
    ground.y = dryGround(this.terrain, ground.x, ground.z)
    return root.worldToLocal(ground).y
  }

  private sampleGround(): boolean {
    const left = this.groundAt(-1.36, -.39), right = this.groundAt(-1.58, -.12)
    if (!Number.isFinite(left + right) || Math.abs(left - right) > .18 || left < -1.35 || left > -.55) return false
    this.poses = transferBeats(left, right)
    return true
  }

  private draw(elapsed: number): void {
    const rig = this.rig
    const truck = this.omega.object
    const beats = this.poses
    const time = this.entering ? elapsed : DURATION - elapsed
    let end = 1
    while (end < beats.length - 1 && beats[end].time <= time) end++
    const from = beats[end - 1], to = beats[end]
    const t = T.MathUtils.smoothstep(time, from.time, to.time)

    this.target(from.hips, to.hips, t)
    rig.object.position.copy(this.point)
    truck.getWorldQuaternion(this.heading)
    rig.object.quaternion.setFromAxisAngle(UP, T.MathUtils.lerp(from.yaw, to.yaw, t)).premultiply(this.heading)
    rig.pelvis.position.copy(this.pelvisPosition)
    rig.pelvis.quaternion.identity()
    const duck = T.MathUtils.lerp(from.duck, to.duck, t)
    rig.torso.rotation.set(-duck, 0, 0)
    rig.head.rotation.set(.18 * duck, 0, 0)
    this.omega.craft.setRoofOpen(Math.max(this.omega.roofOpen, T.MathUtils.smoothstep(time, 0, .3)))

    this.foot(rig.leftLeg, from.leftBoot, to.leftBoot, t)
    this.foot(rig.rightLeg, from.rightBoot, to.rightBoot, t)
    this.target(from.leftHand, to.leftHand, t)
    this.ik.solve(rig.leftArm.shoulder, rig.leftArm.elbow, this.point, BACK, .25)
    this.target(from.rightHand, to.rightHand, t)
    this.ik.solve(rig.rightArm.shoulder, rig.rightArm.elbow, this.point, BACK, .25)
  }

  private target(from: Point, to: Point, blend: number, lift = 0): void {
    this.point.set(T.MathUtils.lerp(from[0], to[0], blend), T.MathUtils.lerp(from[1], to[1], blend) + lift,
      T.MathUtils.lerp(from[2], to[2], blend))
    this.omega.object.localToWorld(this.point)
  }

  private foot(leg: Leg, from: Point, to: Point, t: number): void {
    const swing = from === to ? 0 : .11 * Math.sin(Math.PI * t)
    this.target(from, to, t, .109 + swing)
    this.ik.solve(leg.hip, leg.knee, this.point, FORWARD, leg.ankle.position.length())
    // Keep the boot's sole parallel to the contact surface while the knee bends.
    leg.knee.getWorldQuaternion(this.inverse).invert()
    leg.ankle.quaternion.copy(this.inverse).multiply(this.rig.object.quaternion)
  }
}
