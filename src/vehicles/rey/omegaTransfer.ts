/** Coordinates are in Omega's body frame. The player slot stays authoritative. */
import * as T from 'three/webgpu'
import { ContactIK } from './contactIK'
import { reyBootSize } from './params'
import { RAPIER } from '../../core/physics'
import type { Materialize } from '../effects/Materialize'
import { hullOf } from '../../world/terrain/seaShaft'
import type { Terrain } from '../../world/Terrain'
import type { Omega } from '../omega/Omega'
import { ReyDriver, elbowPole } from '../drivers/ReyDriver'
import { OMEGA_SEAT } from '../omega/omegaBody'
import type { PlayerSwapPose } from '../swap'
import type { Vehicle } from '../Vehicle'
import type { Rey } from './Rey'

type TransferEffect = Pick<Materialize, 'depart' | 'cancel'>
type Point = readonly [number, number, number]
type Leg = Rey['rig']['leftLeg']
type TerrainSample = Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'supportBelow' | 'meetClear'>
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
const STEP_X = -1.48, STEP_Z = -.24
const LANDING_SETTLE_SECONDS = .2
const EXIT_WALK_SECONDS = 1
const EXIT_JOIN_SECONDS = .32
const ELBOW_TO_PALM = .263
const SOLE_TO_ANKLE = new T.Vector3(0, .109, .039)
const UP = new T.Vector3(0, 1, 0)
const RIGHT = new T.Vector3(1, 0, 0)

// The driver's front window has a lowered pane, a fixed roof rail and a black belt moulding.
// Rocker pad at z = -.346 and y = -.502 (stockTrim.ts). Contacts describe soles and palm centres.
const ROCKER: Point = [-1.06, -.502, -.346]
// The black belt cap tops out at .479; leave room for the palm below its center.
const LEDGE_FRONT: Point = [-.93, .52, -.48]
const LEDGE_REAR: Point = [-.93, .52, .025]
const FLOOR_LEFT: Point = [-.59, -.49, -.49]
const FLOOR_RIGHT: Point = [-.32, -.49, -.49]

const LEFT_INBOARD: Point = [-.58, .12, -.32]
// Sweep the trailing heel behind the tail root as the pelvis clears the door.
const RIGHT_LIFT: Point = [-1.06, .06, -.09]
// Drop below the raised tail as soon as the trailing heel clears the door.
const RIGHT_INBOARD: Point = [-.54, -.12, -.09]
const RIGHT_LOWERED: Point = [-.35, -.31, -.29]

type BootBeat = { time: number; sole: Point; toeDown?: number }
// Lift outside the sill, carry the whole boot over the moulding, then lower
// it inboard and below the cape. The same track is sampled in reverse on exit.
const LEFT_SILL: readonly BootBeat[] = [
  { time: .49, sole: ROCKER },
  { time: .64, sole: [-1.10, .54, -.36] },
  { time: .765, sole: [-.625, .54, -.33] },
  { time: .93, sole: LEFT_INBOARD },
  { time: .98, sole: LEFT_INBOARD },
]
const RIGHT_SILL: readonly BootBeat[] = [
  { time: .72, sole: RIGHT_LIFT },
  { time: .865, sole: [-1.12, .55, -.065], toeDown: .24 },
  { time: .96, sole: [-.67, .55, -.10], toeDown: .45 },
  { time: 1.07, sole: [-.56, .17, -.09], toeDown: .24 },
  { time: 1.19, sole: RIGHT_INBOARD },
  // Once inside, keep lowering into the footwell as the body turns.
  { time: 1.44, sole: RIGHT_LOWERED },
  { time: DURATION, sole: FLOOR_RIGHT },
]

function transferBeats(groundLeft: number, groundRight: number): readonly Beat[] {
  const leftGround: Point = [-1.36, groundLeft, -.39]
  const rightGround: Point = [-1.58, groundRight, -.12]
  return [
    { time: 0, hips: [STEP_X, (groundLeft + groundRight) / 2 + .84, STEP_Z], yaw: -1.35, duck: .04,
      leftBoot: leftGround, rightBoot: rightGround, leftHand: [-1.51, groundLeft + .81, -.54], rightHand: [-1.48, groundRight + .83, .02] },
    { time: .25, hips: [-1.38, (groundLeft + groundRight) / 2 + .85, -.24], yaw: -1.48, duck: .2,
      leftBoot: ROCKER, rightBoot: rightGround, leftHand: LEDGE_FRONT, rightHand: LEDGE_REAR },
    { time: .49, hips: [-1.18, .29, -.21], yaw: -1.56, duck: .72,
      leftBoot: ROCKER, rightBoot: [-1.06, -.502, -.105], leftHand: LEDGE_FRONT, rightHand: LEDGE_REAR },
    // Stay square to the side opening until the cape follows the shoulders through.
    // The fixed windshield header and B-pillar bow remain across the opened roof.
    { time: .72, hips: [-1.16, .70, -.25], yaw: -Math.PI / 2, duck: 1.04,
      leftBoot: [-.92, .48, -.38], rightBoot: RIGHT_LIFT, leftHand: LEDGE_FRONT, rightHand: LEDGE_REAR },
    { time: .98, hips: [-.49, .63, -.25], yaw: -Math.PI / 2, duck: .87,
      leftBoot: LEFT_INBOARD, rightBoot: RIGHT_INBOARD, leftHand: [-.48, .56, -.44], rightHand: [-.68, .55, -.02] },
    // Lower inboard before turning. Keep the knees and palms aft of the dash as they come down.
    { time: 1.19, hips: [-.09, .28, -.23], yaw: -Math.PI / 2, duck: .58,
      leftBoot: [-.37, -.26, -.34], rightBoot: RIGHT_INBOARD, leftHand: [-.18, .45, -.42], rightHand: [-.22, .46, -.02] },
    { time: 1.44, hips: [-.27, .09, .04], yaw: -.58, duck: .21,
      leftBoot: FLOOR_LEFT, rightBoot: RIGHT_LOWERED, leftHand: [-.48, .38, -.20], rightHand: [-.26, .38, -.14] },
    { time: DURATION, hips: OMEGA_SEAT, yaw: 0, duck: 0,
      leftBoot: FLOOR_LEFT, rightBoot: FLOOR_RIGHT, leftHand: [-.62, .36, -.16], rightHand: [-.28, .36, -.16] },
  ]
}

function dryGround(terrain: TerrainSample, x: number, z: number): number {
  const ground = terrain.heightAt(x, z)
  const liquid = terrain.liquidHeightAt?.(x, z)
  return liquid !== undefined && liquid > ground + .015 ? NaN : ground
}

// The climb samples the exterior heightfield throughout. Under a hill it can
// put both feet on the roof. Reject the mark and keep the in-place swap.
function boardingGround(terrain: TerrainSample, x: number, y: number, z: number): number {
  const ground = dryGround(terrain, x, z)
  const support = terrain.supportBelow?.(x, y, z) ?? ground
  return Math.abs(ground - support) <= .5 && Math.abs(y - ground) <= 2 ? ground : NaN
}

/** Invert the same step offset on the return trip. Reject a bank or wet
 * patch before committing either camera or the network to the new pose. */
export function boardingPosition(pose: PlayerSwapPose, rotation: T.Quaternion, entering: boolean,
  height: number, terrain: TerrainSample, along = 0): T.Vector3 | null {
  const origin = new T.Vector3().copy(pose.position)
  const step = new T.Vector3(STEP_X, 0, STEP_Z).applyQuaternion(rotation)
  const target = origin.clone().addScaledVector(step, entering ? -1 : 1)
  if (along) target.add(new T.Vector3(0, 0, along).applyQuaternion(rotation))
  const ground = boardingGround(terrain, target.x, origin.y, target.z)
  const start = boardingGround(terrain, origin.x, origin.y, origin.z)
  if (!Number.isFinite(start + ground) || Math.abs(ground - start) > .28) return null
  const truck = entering ? target : origin
  const sole = new T.Vector3()
  let last = entering ? start : ground
  for (const [x, z] of [[-1.36, -.39], [-1.58, -.12]]) {
    sole.set(x, 0, z).applyQuaternion(rotation).add(truck)
    const floor = boardingGround(terrain, sole.x, origin.y, sole.z)
    if (!Number.isFinite(floor) || Math.abs(floor - last) > .18) return null
    last = floor
  }
  return target.setY(ground + height)
}

/** Keep the driver's step beside Rey. Turning the truck around puts the same door
 * on the other side. Farther along the trunk, use the ordinary arrival instead
 * of pulling the climber across the ground to reach a distant step. */
export function omegaBoarding(pose: PlayerSwapPose, rotation: T.Quaternion, height: number,
  terrain: TerrainSample, truck: Omega, inPlace: T.Vector3) {
  const { halfWidth, halfLength } = hullOf(truck.body)
  // Cover the hull with three overlapping discs, including the corners of the long builds.
  const third = halfLength / 3
  const radius = Math.hypot(halfWidth, third)
  const probe = new T.Vector3()
  function clear(at: T.Vector3, facing: T.Quaternion) {
    if (!terrain.meetClear) return true
    for (const z of [0, -2 * third, 2 * third]) {
      probe.set(0, 0, z).applyQuaternion(facing).add(at)
      if (!terrain.meetClear(probe.x, probe.z, radius)) return false
    }
    return true
  }
  const usual = boardingPosition(pose, rotation, true, height, terrain)
  if (usual && clear(usual, rotation)) return { at: usual, facing: rotation, climb: true }
  // Keep the original in-place swap on wet or uneven ground when it fits.
  if (!usual && clear(inPlace, rotation)) return { at: inPlace, facing: rotation, climb: false }
  const opposite = rotation.clone().premultiply(new T.Quaternion().setFromAxisAngle(UP, Math.PI))
  const other = boardingPosition(pose, opposite, true, height, terrain)
  if (other && clear(other, opposite)) return { at: other, facing: opposite, climb: true }
  for (let distance = .5; distance <= 2 * halfLength; distance += .5) {
    for (const facing of [rotation, opposite]) for (const along of [-distance, distance]) {
      const at = boardingPosition(pose, facing, true, height, terrain, along)
      if (at && clear(at, facing)) return { at, facing, climb: false }
    }
  }
  return clear(inPlace, rotation) ? { at: inPlace, facing: rotation, climb: false } : null
}

function quiet({ x, y, z, w, zorb, fire, special, brakes }: Vehicle['input']): boolean {
  return Math.max(Math.abs(x), Math.abs(y), Math.abs(z), Math.abs(w)) < .05 && !zorb && !fire && !special && !brakes
}

export function canTransfer(pose: PlayerSwapPose, vehicle: Vehicle, terrain: TerrainSample, held: boolean): boolean {
  const { position, rotation, linvel, angvel } = pose
  const { x, y, z, w } = rotation
  return !held && vehicle.isLocal && !vehicle.zorbed && !vehicle.body.isKinematic() && quiet(vehicle.input)
    && (pose.atRest || vehicle.wheelsGrounded > 0)
    && Math.hypot(linvel.x, linvel.y, linvel.z) < .16
    && Math.hypot(angvel.x, angvel.y, angvel.z) < .15
    && Number.isFinite(y) && Number.isFinite(w) && 1 - 2 * (x * x + z * z) > .96
    && Math.abs(position.y - vehicle.restHeight() - boardingGround(terrain, position.x, position.y, position.z)) <= .5
}

/** The cached truck or rider is still owned by the swapper throughout the pose. */
export class OmegaTransfer {
  private readonly ik = new ContactIK()
  private readonly point = new T.Vector3()
  private readonly pole = new T.Vector3()
  private readonly groundPoint = new T.Vector3()
  private readonly heading = new T.Quaternion()
  private readonly inverse = new T.Quaternion()
  private readonly joints: { joint: T.Object3D; rotation: T.Quaternion }[]
  private readonly pelvisPosition: T.Vector3
  private readonly rootPosition: T.Vector3
  private readonly rootRotation: T.Quaternion
  private readonly boardVisible: boolean
  private readonly launchPosition: T.Vector3
  private readonly exitStart = new T.Vector3()
  private readonly exitFacing = new T.Quaternion()
  private readonly walkFacing = new T.Quaternion()
  private readonly livePosition = new T.Vector3()
  private readonly liveFacing = new T.Quaternion()
  private readonly soleOffset = new T.Vector3()
  private readonly bootRotation = new T.Quaternion()
  private readonly bootPitch = new T.Quaternion()
  private capeGather = 0
  private tailDeflection = 0
  private tailLift = 0
  private exitRootHeight = 0
  private walkTime = 0
  private settleTime = 0
  private joinTime = 0
  private exitWalk = false
  private poses: readonly Beat[] = []
  private started = false
  private time = 0
  private waiting = 0
  private settled = 0
  private closed = false
  private parkedType?: RAPIER.RigidBodyType
  private departing = false
  private departed = false

  static start(scene: T.Scene, rey: Rey, omega: Omega, entering: boolean, terrain: TerrainSample, effect?: TransferEffect): OmegaTransfer | null {
    if (!omega.craft.sculpted || omega.craft.level !== 0 || omega.underwaterSeal || (!entering && !omega.object.visible)) return null
    const transfer = new OmegaTransfer(rey, omega, entering, terrain, effect)
    // Validate both foot positions now. Check rocker reach once an arriving truck has landed.
    if (!transfer.sampleGround(!entering)) return null
    if (!entering) {
      scene.add(omega.object)
      if (effect) {
        // Its controller is parked. A static hull can still support contacts
        // while Rey crosses the sill, without an unsprung truck falling away.
        transfer.parkedType = omega.body.bodyType()
        omega.body.setBodyType(RAPIER.RigidBodyType.Fixed, false)
        omega.body.setEnabled(true)
      }
    } else if (effect) omega.boarding = true
    // The independent arrival cloud stays on the active slot. Keep the actual
    // climber out of its scan so a second rider never appears beside the truck.
    if (entering && effect) scene.attach(rey.rig.object)
    else scene.add(rey.rig.object)
    rey.rig.boardAnchor.visible = false
    omega.craft.setTransferDriverHidden(true)
    if (!entering && omega.craft.driver instanceof ReyDriver) {
      rey.rig.copyExpression(omega.craft.driver.rig)
    }
    // Keep Rey in the last playable pose throughout the arriving scan.
    if (!entering || !effect) transfer.draw(0, 0)
    return transfer
  }

  private constructor(
    readonly rey: Rey,
    readonly omega: Omega,
    readonly entering: boolean,
    private readonly terrain: TerrainSample,
    private readonly effect?: TransferEffect,
  ) {
    const { pelvis, torso, head, leftLeg, rightLeg, leftArm, rightArm } = this.rig
    this.joints = [pelvis, torso, head, leftLeg.hip, leftLeg.knee, leftLeg.ankle, rightLeg.hip, rightLeg.knee,
      rightLeg.ankle, leftArm.shoulder, leftArm.elbow, rightArm.shoulder, rightArm.elbow]
      .map(joint => ({ joint, rotation: joint.quaternion.clone() }))
    this.pelvisPosition = pelvis.position.clone()
    this.rootPosition = this.rig.object.position.clone()
    this.rootRotation = this.rig.object.quaternion.clone()
    this.boardVisible = this.rig.boardAnchor.visible
    this.launchPosition = new T.Vector3().copy(this.active.body.translation())
    if (entering && effect) {
      this.rig.object.getWorldPosition(this.livePosition)
      this.rig.object.getWorldQuaternion(this.liveFacing)
    }
  }

  private get rig(): Rey['rig'] { return this.rey.rig }

  get active(): Vehicle { return this.entering ? this.omega : this.rey }

  /** Return true when the swapper can release its animation reference. */
  update(dt: number, current: Vehicle, arrivalHeld: boolean): boolean {
    dt = Number.isFinite(dt) && dt > 0 ? dt : 0
    if (this.closed || current !== this.active || current.detached || !current.isLocal || !quiet(current.input)) {
      this.cancel()
      return true
    }
    const body = current.body, p = body.translation(), v = body.linvel(), spin = body.angvel(), q = body.rotation()
    const angularSpeed = Math.hypot(spin.x, spin.y, spin.z)
    const waitingForLanding = this.entering && !this.started
    const horizontalSpeed = Math.hypot(v.x, v.z)
    if (!Number.isFinite(p.y + v.y + q.y + q.w + angularSpeed)
      || !(1 - 2 * (q.x * q.x + q.z * q.z) > .94)
      || Math.abs(p.y - this.launchPosition.y) > 6
      || !(Math.hypot(p.x - this.launchPosition.x, p.z - this.launchPosition.z) <= .25)
      || !Number.isFinite(horizontalSpeed) || (!waitingForLanding && horizontalSpeed > .22)
      || Math.abs(spin.y) > .3 || angularSpeed > (waitingForLanding ? 1.5 : .3)
      || !Number.isFinite(dryGround(this.terrain, p.x, p.z))
      || (this.entering && this.omega.underwaterSeal)) {
      this.cancel()
      return true
    }

    if (waitingForLanding) {
      this.waiting += dt
      // Tracks kick briefly along the ground on compression. Limit displacement
      // throughout the drop and require quiet support on all axes before boarding.
      const supported = !arrivalHeld && this.omega.object.visible && this.omega.wheelsGrounded > 0
      this.settled = supported && horizontalSpeed <= .22 && Math.abs(v.y) <= .26 && angularSpeed <= .3
        ? this.settled + Math.min(dt, .05)
        : 0
      if (this.waiting > 6) { this.cancel(); return true }
      if (this.settled < LANDING_SETTLE_SECONDS) {
        this.rig.syncPose(dt)
        return false
      }
      if (!this.sampleGround(true)) { this.cancel(); return true }
      this.started = true
      this.draw(0, dt)
      return false
    }

    if (this.entering && Math.abs(v.y) > .5) {
      this.cancel()
      return true
    }
    if (this.exitWalk) return this.walkToRey(dt, arrivalHeld)

    this.time += dt
    if (this.time < DURATION) {
      this.draw(this.time, dt)
      return false
    }
    if (this.entering) {
      if (this.omega.craft.driver instanceof ReyDriver) {
        this.omega.craft.driver.rig.copyExpression(this.rig)
      }
      this.cancel()
      return true
    }

    this.draw(DURATION, dt)
    const root = this.rig.object
    this.exitStart.copy(root.position)
    this.exitFacing.copy(root.quaternion)
    this.exitRootHeight = root.position.y - dryGround(this.terrain, root.position.x, root.position.z)
    if (!Number.isFinite(this.exitRootHeight)) {
      this.cancel()
      return true
    }
    this.exitWalk = true
    if (this.effect) {
      this.departing = true
      void this.effect.depart(this.omega).then(() => {
        if (this.closed) return
        this.departing = false
        this.departed = true
        this.parkTruckLook()
      })
    } else this.parkTruckLook()
    return false
  }

  private parkTruckLook(): void {
    this.omega.boarding = false
    if (this.parkedType !== undefined && !this.omega.detached) {
      this.omega.body.setEnabled(false)
      this.omega.body.setBodyType(this.parkedType, false)
      this.parkedType = undefined
    }
    if (!this.entering) this.omega.object.removeFromParent()
    this.omega.craft.setRoofOpen(this.omega.roofOpen)
    this.omega.craft.setTransferDriverHidden(false)
  }

  private walkToRey(dt: number, arrivalHeld: boolean): boolean {
    const rig = this.rig, root = rig.object
    const previous = this.walkTime / EXIT_WALK_SECONDS
    const walkDt = Math.min(dt, EXIT_WALK_SECONDS - this.walkTime)
    this.walkTime += walkDt
    const progress = this.walkTime / EXIT_WALK_SECONDS
    const blend = T.MathUtils.smoothstep(progress, 0, 1)

    // Follow the drawn pose through the ordinary arrival and suspension drop. Walk on
    // the ground first, then align to the live rig as the hold releases.
    this.livePosition.copy(this.rootPosition)
    this.rey.object.localToWorld(this.livePosition)
    this.rey.object.getWorldQuaternion(this.liveFacing).multiply(this.rootRotation)
    const dx = this.livePosition.x - this.exitStart.x, dz = this.livePosition.z - this.exitStart.z
    const x = this.exitStart.x + dx * blend, z = this.exitStart.z + dz * blend
    const ground = dryGround(this.terrain, x, z)
    const startGround = this.exitStart.y - this.exitRootHeight
    if (!Number.isFinite(ground) || Math.abs(ground - startGround) > .28) {
      this.cancel()
      return true
    }
    const walkY = ground + this.exitRootHeight
    if (progress === 1 && !arrivalHeld) {
      this.settleTime += dt - walkDt
      if (this.joinTime > 0 || Math.abs(this.livePosition.y - walkY) < .55 || this.settleTime > 1.3) {
        this.joinTime += dt - walkDt
      }
    }
    const join = T.MathUtils.smoothstep(this.joinTime, 0, EXIT_JOIN_SECONDS)
    root.position.set(x, T.MathUtils.lerp(walkY, this.livePosition.y, join), z)
    if (this.effect) this.walkFacing.copy(this.liveFacing)
    else this.walkFacing.setFromAxisAngle(UP, Math.atan2(-dx, -dz))
    root.quaternion.copy(this.exitFacing)
      .slerp(this.walkFacing, T.MathUtils.smoothstep(progress, 0, .22))
      .slerp(this.liveFacing, T.MathUtils.smoothstep(progress, .65, 1))

    const speed = dt > 0 ? Math.hypot(dx, dz) * (blend - T.MathUtils.smoothstep(previous, 0, 1)) / dt : 0
    rig.update({
      dt, speed, forwardSpeed: speed, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
      grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
    })
    if (join < 1 || this.departing) return false
    this.cancel()
    return true
  }

  cancel(): void {
    if (this.closed) return
    this.closed = true
    if (this.departing) this.effect?.cancel(this.omega)
    if (!this.departed && (!this.exitWalk || this.effect)) this.parkTruckLook()
    this.rey.object.add(this.rig.object)
    this.rig.object.position.copy(this.rootPosition)
    this.rig.object.quaternion.copy(this.rootRotation)
    this.rig.boardAnchor.visible = this.boardVisible
    this.rig.pelvis.position.copy(this.pelvisPosition)
    for (const { joint, rotation } of this.joints) joint.quaternion.copy(rotation)
    if (this.entering) this.rig.syncPose(0)
    else this.rig.syncPose(0, this.capeGather, this.tailDeflection, 0, 0, this.tailLift)
  }

  private groundAt(x: number, z: number): number {
    const root = this.omega.object
    const upY = this.groundPoint.copy(UP).applyQuaternion(root.quaternion).y
    let y = 0
    // Sample the same truck-local column at ground height, including when the chassis is tilted.
    for (let pass = 0; pass < 3; pass++) {
      const point = root.localToWorld(this.groundPoint.set(x, y, z))
      y += (dryGround(this.terrain, point.x, point.z) - point.y) / upY
    }
    return y
  }

  private sampleGround(requireReach: boolean): boolean {
    const left = this.groundAt(-1.36, -.39), right = this.groundAt(-1.58, -.12)
    if (!Number.isFinite(left + right) || Math.abs(left - right) > .18) return false
    if (requireReach && (Math.min(left, right) < -1.62 || Math.max(left, right) > -.55)) return false
    this.poses = transferBeats(left, right)
    return true
  }

  private draw(elapsed: number, dt: number): void {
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
    const open = T.MathUtils.smoothstep(time, 0, .3) * (1 - T.MathUtils.smoothstep(time, 1.47, DURATION))
    this.omega.craft.setRoofOpen(Math.max(this.omega.roofOpen, open))

    this.step(rig.leftLeg, LEFT_SILL, time, from.leftBoot, to.leftBoot, t)
    this.step(rig.rightLeg, RIGHT_SILL, time, from.rightBoot, to.rightBoot, t)
    const seated = T.MathUtils.smoothstep(time, 1.5, DURATION)
    this.target(from.leftHand, to.leftHand, t)
    this.ik.solve(rig.leftArm.shoulder, rig.leftArm.elbow, this.point, elbowPole(this.pole, -1, seated), ELBOW_TO_PALM)
    this.target(from.rightHand, to.rightHand, t)
    this.ik.solve(rig.rightArm.shoulder, rig.rightArm.elbow, this.point, elbowPole(this.pole, 1, seated), ELBOW_TO_PALM)
    // Gather before the sill swing and leave room while the legs turn into the seat.
    // The free drop settles again at either end of the reversible clip.
    this.capeGather = T.MathUtils.smoothstep(time, .28, .69) * (1 - T.MathUtils.smoothstep(time, 1.47, DURATION))
    // With the rider still sideways, a positive pelvis-local roll carries the
    // hanging tail rearward in the cab as the trailing toe turns inboard.
    // Oversize boots need two opposite clearances, at the cuff and then at the toe (#862).
    const big = Math.max(0, (Number(reyBootSize.value) - 1) / .2)
    this.tailDeflection = (.38 + .3 * big) * T.MathUtils.smoothstep(time, 1.14 - .1 * big, 1.23)
      * (1 - T.MathUtils.smoothstep(time, 1.33, 1.44 + .1 * big))
      - .3 * big * T.MathUtils.smoothstep(time, .55, .68) * (1 - T.MathUtils.smoothstep(time, .80, .95))
    this.capeGather = Math.max(this.capeGather, seated)
    this.tailDeflection = T.MathUtils.lerp(this.tailDeflection, 1.32, seated)
    // The tail crosses last. Lift it while the hips are still outside and
    // wait for the trailing boot to turn into the footwell before lowering it.
    this.tailLift = 1.75 * T.MathUtils.smoothstep(time, .61, .82)
      * (1 - T.MathUtils.smoothstep(time, 1.24, 1.41))
    if (this.entering && this.effect && time < .25) {
      // Turn toward the step while reaching for the ledge. At first contact
      // the IK pose owns both hands and the planted foot completely.
      const rest = 1 - T.MathUtils.smoothstep(time, 0, .25)
      rig.object.position.lerp(this.livePosition, rest)
      rig.object.quaternion.slerp(this.liveFacing, rest)
      for (const { joint, rotation } of this.joints) joint.quaternion.slerp(rotation, rest)
    }
    const holdSill = T.MathUtils.smoothstep(time, .14, .25) * (1 - T.MathUtils.smoothstep(time, .72, .98))
    rig.syncPose(dt, this.capeGather, this.tailDeflection, 0, Math.max(seated, holdSill * .65), this.tailLift)
  }

  private target(from: Point, to: Point, blend: number, lift = 0): void {
    this.point.set(T.MathUtils.lerp(from[0], to[0], blend), T.MathUtils.lerp(from[1], to[1], blend) + lift,
      T.MathUtils.lerp(from[2], to[2], blend))
    this.omega.object.localToWorld(this.point)
  }

  private step(leg: Leg, beats: readonly BootBeat[], time: number, a: Point, b: Point, blend: number): void {
    // A forward bend drives the kneecaps through the paint. Open each
    // knee along the door, then lift it above the sill before turning in.
    const left = leg === this.rig.leftLeg
    const lift = T.MathUtils.smoothstep(time, left ? .61 : .67, left ? .73 : .83)
    const side = T.MathUtils.smoothstep(time, .04, .21)
      * (1 - T.MathUtils.smoothstep(time, left ? .73 : .91, left ? .955 : 1.10))
    this.pole.set((left ? -1 : 1) * side * (1 - .64 * lift), lift * side, 1.08 * side - 1).normalize()
    if (time < beats[0].time || time > beats[beats.length - 1].time) {
      this.foot(leg, a, b, blend)
      return
    }
    let end = 1
    while (end < beats.length - 1 && time > beats[end].time) end++
    const from = beats[end - 1], to = beats[end]
    const t = T.MathUtils.smoothstep(time, from.time, to.time)
    this.foot(leg, from.sole, to.sole, t, T.MathUtils.lerp(from.toeDown ?? 0, to.toeDown ?? 0, t), 0)
  }

  private foot(leg: Leg, from: Point, to: Point, t: number, toeDown = 0, swingHeight = .11): void {
    const swing = from === to ? 0 : swingHeight * Math.sin(Math.PI * t)
    this.target(from, to, t, swing)
    // Pitch about the sole target so the tuck does not move established contacts.
    this.bootRotation.copy(this.rig.object.quaternion).multiply(this.bootPitch.setFromAxisAngle(RIGHT, -toeDown))
    this.point.add(this.soleOffset.copy(SOLE_TO_ANKLE).applyQuaternion(this.bootRotation))
    this.ik.solve(leg.hip, leg.knee, this.point, this.pole, leg.ankle.position.length())
    leg.knee.getWorldQuaternion(this.inverse).invert()
    leg.ankle.quaternion.copy(this.inverse).multiply(this.bootRotation)
  }
}
