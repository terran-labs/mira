/** Coordinates are in Omega's body frame. The player slot stays authoritative. */
import * as T from 'three/webgpu'
import { wrapDelta } from '../../../shared/wrap'
import { ContactIK } from './contactIK'
import { RAPIER, WALKER_ONLY_GROUPS } from '../../core/physics'
import type { Materialize } from '../effects/Materialize'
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
type TerrainSample = Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'supportBelow'> & Partial<Pick<Terrain, 'normalAt'>>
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

export const OMEGA_TRANSFER_SECONDS = 2.82
const DURATION = OMEGA_TRANSFER_SECONDS
const MIN_TRANSFER_UP = .94
const MIN_PARKED_UP = .96
// Stand behind the latch's arc, then step into the wedge between door and seat.
const STEP_X = -1.71, STEP_Z = .36
const LEFT_MARK = [-1.64, .215], RIGHT_MARK = [-1.702, .462]
const APPROACH = [-1.42, .045], SUPPORT = [-1.53, .185]
const LANDING_SETTLE_SECONDS = .2
const EXIT_WALK_SECONDS = 1
const EXIT_TURN_SECONDS = .32
const EXIT_JOIN_SECONDS = .32
const PARKED_OMEGA_REENTER_RANGE = 6
const PARKED_OMEGA_DOOR_STEP_RANGE = 1.5
const ELBOW_TO_PALM = .263
const SOLE_TO_ANKLE = new T.Vector3(0, .109, .039)
const UP = new T.Vector3(0, 1, 0)

// A single reversible track. Plant on the exterior step, pull against the
// rear jamb, fold under the rail, then rotate into the driver's footwell.
const ROCKER: Point = [-1.06, -.502, -.346]
const HANDLE: Point = [-1.073, .335, -.069]
const JAMB: Point = [-.905, .40, .108]
const FLOOR_LEFT: Point = [-.59, -.49, -.49]
const FLOOR_RIGHT: Point = [-.32, -.49, -.49]
const INSIDE: Point = [-.62, -.36, -.395]
const TRAILING: Point = [-1.09, -.49, -.11]
const HEEL: Point = [-.32, -.49, -.14]
const WHEEL_LEFT: Point = [-.62, .36, -.16]
const WHEEL_RIGHT: Point = [-.28, .36, -.16]

function transferBeats(leftGround: Point, rightGround: Point, approach: Point, support: Point): readonly Beat[] {
  const ground = (leftGround[1] + rightGround[1]) / 2
  const highStep = T.MathUtils.smoothstep(-ground, 1, 1.4)
  return [
    { time: 0, hips: [STEP_X, ground + .84, STEP_Z], yaw: -.45, duck: .04,
      leftBoot: leftGround, rightBoot: rightGround, leftHand: [-1.83, ground + .81, .16], rightHand: [-1.45, ground + .83, .46] },
    { time: .28, hips: [-1.51, ground + .79 + .055 * highStep, .29], yaw: -1.20 - .26 * highStep, duck: .31 + .09 * highStep,
      leftBoot: leftGround, rightBoot: rightGround, leftHand: HANDLE, rightHand: [-1.28, ground + .83, .50] },
    { time: .54, hips: [-1.74, ground + .79 + .06 * highStep, .33], yaw: -.95 - .18 * highStep, duck: .18 + .04 * highStep,
      leftBoot: leftGround, rightBoot: rightGround, leftHand: [-1.96, .30, -.08], rightHand: [-1.49, ground + .86, .38] },
    { time: .83, hips: [-1.65, ground + .76, .26], yaw: -1.18, duck: .26,
      leftBoot: approach, rightBoot: rightGround, leftHand: [-1.77, .25, -.08], rightHand: [-1.25, .17, .27] },
    { time: 1.04, hips: [-1.47, support[1] + .75, .115], yaw: -1.37, duck: .34,
      leftBoot: approach, rightBoot: support, leftHand: [-1.50, .26, -.145], rightHand: [-1.05, .32, .105] },
    { time: 1.25, hips: [-1.39, support[1] + .69, -.048], yaw: -1.51, duck: .42,
      leftBoot: ROCKER, rightBoot: support, leftHand: [-1.17, .29, -.40], rightHand: JAMB },
    { time: 1.48, hips: [-1.13, -.07, -.152], yaw: -Math.PI / 2, duck: .46,
      leftBoot: ROCKER, rightBoot: TRAILING, leftHand: [-.72, .31, -.44], rightHand: JAMB },
    // Lead with the hips once the head clears the rail. Sitting back before
    // squaring the shoulders keeps the neck and chin behind the steering rim.
    { time: 1.68, hips: [-.935, -.075, -.235], yaw: -1.53, duck: .14,
      leftBoot: INSIDE, rightBoot: TRAILING, leftHand: WHEEL_LEFT, rightHand: JAMB },
    { time: 1.91, hips: [-.46, -.09, -.22], yaw: -1.57, duck: -.47,
      leftBoot: FLOOR_LEFT, rightBoot: HEEL, leftHand: WHEEL_LEFT, rightHand: [-.41, .27, -.12] },
    { time: 2.11, hips: OMEGA_SEAT, yaw: 0, duck: .08,
      leftBoot: FLOOR_LEFT, rightBoot: FLOOR_RIGHT, leftHand: [-.90, .21, -.12], rightHand: WHEEL_RIGHT },
    { time: 2.34, hips: OMEGA_SEAT, yaw: 0, duck: .21,
      leftBoot: FLOOR_LEFT, rightBoot: FLOOR_RIGHT, leftHand: [-1.06, .16, -.1], rightHand: WHEEL_RIGHT },
    { time: DURATION, hips: OMEGA_SEAT, yaw: 0, duck: 0,
      leftBoot: FLOOR_LEFT, rightBoot: FLOOR_RIGHT, leftHand: WHEEL_LEFT, rightHand: WHEEL_RIGHT },
  ]
}

function dryGround(terrain: TerrainSample, x: number, z: number): number {
  const ground = terrain.heightAt(x, z)
  const liquid = terrain.liquidHeightAt?.(x, z)
  return liquid !== undefined && liquid > ground + .015 ? NaN : ground
}

// The climb samples the exterior heightfield throughout. Under a hill it can
// put both feet on the roof. Reject the mark and keep the in-place swap.
export function boardingGround(terrain: TerrainSample, x: number, y: number, z: number): number {
  const ground = dryGround(terrain, x, z)
  const support = terrain.supportBelow?.(x, y, z) ?? ground
  return Math.abs(ground - support) <= .5 && Math.abs(y - ground) <= 2 ? ground : NaN
}

/** Invert the same step offset on the return trip. Reject a bank or wet
 * patch before committing either camera or the network to the new pose. */
export function boardingPosition(pose: PlayerSwapPose, rotation: T.Quaternion, entering: boolean,
  height: number, terrain: TerrainSample): T.Vector3 | null {
  const origin = new T.Vector3().copy(pose.position)
  const step = new T.Vector3(STEP_X, 0, STEP_Z).applyQuaternion(rotation)
  const target = origin.clone().addScaledVector(step, entering ? -1 : 1)
  const ground = boardingGround(terrain, target.x, origin.y, target.z)
  const start = boardingGround(terrain, origin.x, origin.y, origin.z)
  if (!Number.isFinite(start + ground)) return null
  const truck = entering ? target : origin
  // On exit the door already tilts with the chassis. On entry Rey is upright,
  // so predict the rise to the door on the plane the truck will align to.
  const up = entering && terrain.normalAt?.(truck.x, truck.z, new T.Vector3())
  if (up && !(up.y > MIN_TRANSFER_UP)) return null
  // Only compensate for a cross-slope when the parked truck would allow an exit.
  const rise = up && up.y > MIN_PARKED_UP ? -(step.x * up.x + step.z * up.z) / up.y : step.y
  const toDoor = entering ? start - ground : ground - start
  if (!(Math.abs(toDoor - rise) <= .28)) return null
  const sole = new T.Vector3()
  let last = entering ? start : ground
  for (const [x, z] of [LEFT_MARK, RIGHT_MARK, APPROACH, SUPPORT]) {
    sole.set(x, 0, z).applyQuaternion(rotation).add(truck)
    const floor = boardingGround(terrain, sole.x, origin.y, sole.z)
    if (!Number.isFinite(floor) || Math.abs(floor - last) > .18) return null
    last = floor
  }
  return target.setY(ground + height)
}

function quiet({ x, y, z, w, zorb, fire, special, brakes }: Vehicle['input']): boolean {
  return Math.max(Math.abs(x), Math.abs(y), Math.abs(z), Math.abs(w)) < .05 && !zorb && !fire && !special && !brakes
}

export function canTransfer(pose: PlayerSwapPose, vehicle: Vehicle, terrain: TerrainSample, held: boolean, coastLimit = .16): boolean {
  const { position, rotation, linvel, angvel } = pose
  const { x, y, z, w } = rotation
  return !held && vehicle.isLocal && !vehicle.zorbed && !vehicle.body.isKinematic() && quiet(vehicle.input)
    && (pose.atRest || vehicle.wheelsGrounded > 0)
    && Math.abs(linvel.y) < .16 && Math.hypot(linvel.x, linvel.y, linvel.z) < coastLimit
    && Math.hypot(angvel.x, angvel.y, angvel.z) < .15
    && Number.isFinite(y) && Number.isFinite(w) && 1 - 2 * (x * x + z * z) > MIN_PARKED_UP
    && Math.abs(position.y - vehicle.restHeight() - boardingGround(terrain, position.x, position.y, position.z)) <= .5
}

/** Keeps an exited Omega physically visible, solid to walkers, and empty-cabbed while Rey is on foot (#1613). */
export class ParkedOmega {
  readonly boundary: RAPIER.Collider[]
  readonly position: T.Vector3
  readonly rotation: T.Quaternion
  private readonly supportMarks: { x: number; y: number; z: number }[] = []
  private disposed = false

  constructor(
    readonly omega: Omega,
    private readonly world: RAPIER.World,
    scene: T.Scene,
    private readonly rey: Rey,
    private readonly terrain: TerrainSample,
  ) {
    this.position = new T.Vector3().copy(omega.body.translation())
    this.rotation = new T.Quaternion().copy(omega.body.rotation())
    omega.object.position.copy(this.position)
    omega.object.quaternion.copy(this.rotation)
    omega.object.updateMatrixWorld(true)
    scene.add(omega.object)
    omega.craft.setTransferDriverHidden(true)

    const markAt = (wx: number, wz: number) => {
      const h = boardingGround(terrain, wx, this.position.y, wz)
      if (Number.isFinite(h)) this.supportMarks.push({ x: wx, y: h, z: wz })
    }
    markAt(this.position.x, this.position.z)
    const wheelPos = new T.Vector3()
    for (const w of omega.getWaterWheels()) {
      wheelPos.set(w.x, 0, w.z).applyQuaternion(this.rotation).add(this.position)
      markAt(wheelPos.x, wheelPos.z)
    }

    const pos = new T.Vector3()
    const rot = new T.Quaternion()
    const localRot = new T.Quaternion()
    this.boundary = []
    for (let i = 0; i < omega.body.numColliders(); i++) {
      const part = omega.body.collider(i)
      if (part.isSensor()) continue
      const offset = part.translationWrtParent()
      const local = part.rotationWrtParent()
      pos.set(0, 0, 0)
      if (offset) pos.copy(offset).applyQuaternion(this.rotation)
      pos.add(this.position)
      rot.copy(this.rotation)
      if (local) rot.multiply(localRot.set(local.x, local.y, local.z, local.w))
      this.boundary.push(world.createCollider(
        new RAPIER.ColliderDesc(part.shape)
          .setTranslation(pos.x, pos.y, pos.z)
          .setRotation(rot)
          .setCollisionGroups(WALKER_ONLY_GROUPS),
      ))
    }
    rey.parkedSupport = this.boundary
  }

  /** False once the ground or liquid underneath the parked truck has shifted away. */
  supported(): boolean {
    if (this.disposed || this.omega.detached || this.omega.object.parent === null || this.supportMarks.length === 0) return false
    for (const m of this.supportMarks) {
      const h = boardingGround(this.terrain, m.x, this.position.y, m.z)
      if (!Number.isFinite(h) || Math.abs(h - m.y) > .35) return false
    }
    return true
  }

  /** Whether Rey is close enough to re-enter this parked truck in place (climbing in when by the driver door). */
  canReenter(pose: PlayerSwapPose, wrapSize = 0): 'climb' | 'instant' | null {
    if (!this.supported()) return null
    const dx = wrapSize > 0 ? wrapDelta(this.position.x, pose.position.x, wrapSize) : pose.position.x - this.position.x
    const dy = pose.position.y - this.position.y
    const dz = wrapSize > 0 ? wrapDelta(this.position.z, pose.position.z, wrapSize) : pose.position.z - this.position.z
    if (!Number.isFinite(dx + dy + dz) || dx * dx + dz * dz > PARKED_OMEGA_REENTER_RANGE ** 2 || Math.abs(dy) > 3.5) return null
    const local = new T.Vector3(dx, dy, dz).applyQuaternion(this.rotation.clone().invert())
    if (local.x <= -1.05 && Math.hypot(local.x - STEP_X, local.z - STEP_Z) <= PARKED_OMEGA_DOOR_STEP_RANGE && Math.abs(dy) <= .9) {
      return 'climb'
    }
    return 'instant'
  }

  shiftBy(dx: number, dz: number): void {
    if (this.disposed) return
    this.position.x += dx
    this.position.z += dz
    this.omega.object.position.x += dx
    this.omega.object.position.z += dz
    this.omega.object.updateMatrixWorld(true)
    if (!this.omega.detached && this.omega.body.isValid()) {
      const t = this.omega.body.translation()
      this.omega.body.setTranslation({ x: t.x + dx, y: t.y, z: t.z + dz }, false)
    }
    for (const m of this.supportMarks) {
      m.x += dx
      m.z += dz
    }
    for (const part of this.boundary) {
      if (!part.isValid() || this.world.getCollider(part.handle) !== part) continue
      const t = part.translation()
      part.setTranslation({ x: t.x + dx, y: t.y, z: t.z + dz })
    }
  }

  private removeBoundary(): void {
    if (this.rey.parkedSupport === this.boundary) this.rey.parkedSupport = undefined
    for (const part of this.boundary) {
      if (part.isValid() && this.world.getCollider(part.handle) === part) this.world.removeCollider(part, false)
    }
  }

  /** Hand the parked mesh back to the live Omega without removing it from the scene. */
  releaseForEntry(): void {
    if (this.disposed) return
    this.disposed = true
    this.removeBoundary()
  }

  /** Fully stow the left-behind Omega, freeing walker colliders and restoring cab state. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.removeBoundary()
    if (!this.omega.detached) {
      this.omega.craft.setDriverDoor(0)
      this.omega.craft.setTransferDriverHidden(false)
    }
    this.omega.object.removeFromParent()
  }
}

export interface OmegaTransferOptions {
  /** Re-entering an Omega that is already grounded and parked in-world (skip arrival landing wait). */
  alreadyParked?: boolean
  /** Keep the exited Omega visible and empty-cabbed in-world after Rey steps out. */
  keepParked?: boolean
}

/** The cached truck or rider is still owned by the swapper throughout the pose. */
export class OmegaTransfer {
  private readonly ik = new ContactIK()
  private readonly point = new T.Vector3()
  private readonly pole = new T.Vector3()
  private readonly groundPoint = new T.Vector3()
  private readonly heading = new T.Quaternion()
  private readonly inverse = new T.Quaternion()
  private readonly joints: { joint: T.Object3D; rotation: T.Quaternion; landing: T.Quaternion }[]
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
  private readonly normal = new T.Vector3()
  private readonly contact = new T.Vector3()
  private readonly groundRotation = new T.Quaternion()
  private readonly bootRotation = new T.Quaternion()
  private capeGather = 0
  private tailDeflection = 0
  private tailLift = 0
  private exitRootHeight = 0
  private walkTime = 0
  private walkDuration = EXIT_WALK_SECONDS
  private settleTime = 0
  private joinTime = 0
  private exitWalk = false
  private readonly groundMarks = new Set<Point>()
  private poses: readonly Beat[] = []
  private started = false
  private time = 0
  private waiting = 0
  private settled = 0
  private closed = false
  private readonly alreadyParked: boolean
  private readonly keepParked: boolean

  static start(
    scene: T.Scene,
    rey: Rey,
    omega: Omega,
    entering: boolean,
    terrain: TerrainSample,
    effect?: TransferEffect,
    options?: OmegaTransferOptions,
  ): OmegaTransfer | null {
    if (!omega.craft.sculpted || omega.craft.level !== 0 || omega.underwaterSeal || (!entering && !omega.object.visible)) return null
    const alreadyParked = entering && Boolean(options?.alreadyParked)
    const keepParked = !entering && (options?.keepParked ?? true)
    const transfer = new OmegaTransfer(rey, omega, entering, terrain, effect, alreadyParked, keepParked)
    // Validate both foot positions now. Check rocker reach immediately for exit or an already-parked truck.
    if (!transfer.sampleGround(!entering || alreadyParked)) return null
    if (!entering) {
      scene.add(omega.object)
    } else if (effect || alreadyParked) {
      omega.boarding = true
      omega.standHold = true
    }
    // The independent arrival cloud stays on the active slot. Keep the actual
    // climber out of its scan so a second rider never appears beside the truck.
    if (entering && (effect || alreadyParked)) scene.attach(rey.rig.object)
    else scene.add(rey.rig.object)
    // Always render full LOD0 head + drape throughout transfer and suppress disembodied rey.object headlights (#1613).
    rey.rig.setDetail(0)
    rey.rig.head.visible = true
    rey.rig.pelvis.visible = true
    rey.object.userData.transferring = true
    rey.rig.boardAnchor.visible = false
    omega.craft.setTransferDriverHidden(true)
    if (!entering && omega.craft.driver instanceof ReyDriver) {
      rey.rig.copyExpression(omega.craft.driver.rig)
    }
    if (alreadyParked) transfer.started = true
    // Keep Rey in the last playable pose throughout an arriving scan; begin immediately on exit or parked re-entry.
    if (!entering || !effect || alreadyParked) transfer.draw(0, 0)
    return transfer
  }

  private constructor(
    readonly rey: Rey,
    readonly omega: Omega,
    readonly entering: boolean,
    private readonly terrain: TerrainSample,
    private readonly effect: TransferEffect | undefined,
    alreadyParked: boolean,
    keepParked: boolean,
  ) {
    this.alreadyParked = alreadyParked
    this.keepParked = keepParked
    const { pelvis, torso, head, leftLeg, rightLeg, leftArm, rightArm } = this.rig
    this.joints = [pelvis, torso, head, leftLeg.hip, leftLeg.knee, leftLeg.ankle, rightLeg.hip, rightLeg.knee,
      rightLeg.ankle, leftArm.shoulder, leftArm.elbow, rightArm.shoulder, rightArm.elbow]
      .map(joint => ({ joint, rotation: joint.quaternion.clone(), landing: new T.Quaternion() }))
    this.pelvisPosition = pelvis.position.clone()
    this.rootPosition = this.rig.object.position.clone()
    this.rootRotation = this.rig.object.quaternion.clone()
    this.boardVisible = this.rig.boardAnchor.visible
    this.launchPosition = new T.Vector3().copy(this.active.body.translation())
    if (entering && (effect || alreadyParked)) {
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
      || !(1 - 2 * (q.x * q.x + q.z * q.z) > MIN_TRANSFER_UP)
      || Math.abs(p.y - this.launchPosition.y) > 6
      || !(Math.hypot(p.x - this.launchPosition.x, p.z - this.launchPosition.z) <= .25)
      // Let the foot controller bleed off a slow coast while he reaches for the latch.
      || !Number.isFinite(horizontalSpeed) || (!waitingForLanding && (this.entering || this.time > .25) && horizontalSpeed > .22)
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
    for (const { joint, landing } of this.joints) landing.copy(joint.quaternion)
    this.exitStart.copy(root.position)
    this.exitFacing.copy(root.quaternion)
    this.exitRootHeight = root.position.y - dryGround(this.terrain, root.position.x, root.position.z)
    if (!Number.isFinite(this.exitRootHeight)) {
      this.cancel()
      return true
    }
    this.exitWalk = true
    this.livePosition.copy(this.rootPosition)
    this.rey.object.localToWorld(this.livePosition)
    const walkDist = Math.hypot(this.livePosition.x - this.exitStart.x, this.livePosition.z - this.exitStart.z)
    this.walkDuration = walkDist < .08 ? EXIT_TURN_SECONDS : EXIT_WALK_SECONDS
    this.parkTruckLook()
    return false
  }

  private parkTruckLook(): void {
    this.omega.boarding = false
    this.omega.craft.setDriverDoor(0)
    if (this.entering || !this.keepParked) {
      if (!this.entering) this.omega.object.removeFromParent()
      this.omega.craft.setTransferDriverHidden(false)
    }
  }

  private walkToRey(dt: number, arrivalHeld: boolean): boolean {
    const rig = this.rig, root = rig.object
    const previous = this.walkTime / this.walkDuration
    const walkDt = Math.min(dt, this.walkDuration - this.walkTime)
    this.walkTime += walkDt
    const progress = this.walkTime / this.walkDuration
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
    const prevYaw = Math.atan2(
      2 * (root.quaternion.y * root.quaternion.w + root.quaternion.x * root.quaternion.z),
      1 - 2 * (root.quaternion.y * root.quaternion.y + root.quaternion.z * root.quaternion.z),
    )
    root.position.set(x, T.MathUtils.lerp(walkY, this.livePosition.y, join), z)
    if (this.effect || Math.hypot(dx, dz) < .08) this.walkFacing.copy(this.liveFacing)
    else this.walkFacing.setFromAxisAngle(UP, Math.atan2(-dx, -dz))
    root.quaternion.copy(this.exitFacing)
      .slerp(this.walkFacing, T.MathUtils.smoothstep(progress, 0, .22))
      .slerp(this.liveFacing, T.MathUtils.smoothstep(progress, .65, 1))
    const nextYaw = Math.atan2(
      2 * (root.quaternion.y * root.quaternion.w + root.quaternion.x * root.quaternion.z),
      1 - 2 * (root.quaternion.y * root.quaternion.y + root.quaternion.z * root.quaternion.z),
    )
    const dYaw = Math.atan2(Math.sin(nextYaw - prevYaw), Math.cos(nextYaw - prevYaw))
    const steer = dt > 0 ? T.MathUtils.clamp(-dYaw / (dt * 4.5), -1, 1) : 0

    const speed = dt > 0 ? Math.hypot(dx, dz) * (blend - T.MathUtils.smoothstep(previous, 0, 1)) / dt : 0
    rig.update({
      dt, speed, forwardSpeed: speed, lateralSpeed: 0, verticalSpeed: 0, steer,
      grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
      wind: this.rey.wind,
    })
    // Carry the last planted pose into the ordinary gait instead of
    // snapping to the saved walk cycle on the first frame of the step.
    const planted = 1 - T.MathUtils.smoothstep(this.walkTime, 0, .18)
    if (planted) {
      for (const { joint, landing } of this.joints) joint.quaternion.slerp(landing, planted)
      rig.syncPose(0)
    }
    if (join < 1) return false
    this.cancel()
    return true
  }

  cancel(): void {
    if (this.closed) return
    this.closed = true
    delete this.rey.object.userData.transferring
    this.parkTruckLook()
    this.rey.object.add(this.rig.object)
    this.rig.object.position.copy(this.rootPosition)
    this.rig.object.quaternion.copy(this.rootRotation)
    this.rig.head.visible = true
    this.rig.pelvis.visible = true
    this.rig.boardAnchor.visible = this.boardVisible
    if (this.exitWalk && this.joinTime >= EXIT_JOIN_SECONDS) {
      if (!this.entering) this.rey.noteExitTransfer()
      return
    }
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
    const mark = ([x, z]: number[]): Point => [x, this.groundAt(x, z), z]
    const left = mark(LEFT_MARK), right = mark(RIGHT_MARK), approach = mark(APPROACH), support = mark(SUPPORT)
    const heights = [left[1], right[1], approach[1], support[1]]
    const low = Math.min(...heights), high = Math.max(...heights)
    if (!Number.isFinite(low + high) || high - low > .24) return false
    if (requireReach && (low < -1.62 || high > -.55)) return false
    this.groundMarks.clear()
    for (const point of [left, right, approach, support]) this.groundMarks.add(point)
    this.poses = transferBeats(left, right, approach, support)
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
    rig.pelvis.position.set(0, -.02, 0)
    rig.pelvis.quaternion.identity()
    const duck = T.MathUtils.lerp(from.duck, to.duck, t)
    // The shoulders tip toward the seat first. Leave the pelvis side-on
    // until the tail has passed the rear jamb, then unwind into the seat.
    const ease = T.MathUtils.smoothstep
    const pulse = (start: number, peak: number, end: number) => ease(time, start, peak) * (1 - ease(time, peak, end))
    const lean = .50 * ease(time, 1.68, 1.91) * (1 - ease(time, 1.96, 2.11))
    const stretch = ease(-beats[0].leftBoot[1], 1, 1.4) * pulse(0, .32, .63)
    const reach = pulse(2.07, 2.31, 2.65)
    const weight = pulse(.56, .83, 1.04) - pulse(.83, 1.04, 1.29)
    const look = pulse(0, .29, .76) - pulse(.78, 1.18, 1.46) + pulse(2.05, 2.38, 2.73)
    const turn = .37 * pulse(1.925, 2.02, 2.11)
    // Carry the inside hip across the cushion before settling back at
    // the wheel. The gathered hem follows it past the rear door lining.
    rig.object.position.add(this.contact.set(.11 * pulse(1.91, 1.995, 2.14), 0, 0).applyQuaternion(this.heading))
    rig.pelvis.rotation.z = .045 * weight
    rig.torso.rotation.set(-duck, .14 * weight + turn + .14 * reach, -lean - .1 * weight + .03 * reach - .29 * stretch)
    rig.head.rotation.set(.18 * duck - .13 * pulse(.55, .94, 1.39), .33 * look - turn, .65 * lean - .07 * reach)
    // Take the handle before unlatching. Ease onto the check strap, hold
    // through the trailing heel, then take up the last degrees at the latch.
    const check = 1 - .012 * ease(time, .69, .81) * (1 - ease(time, 2.05, 2.18))
    const open = check * ease(time, .28, .69) * (1 - ease(time, 2.18, 2.62))
    this.omega.craft.setDriverDoor(open)

    const seated = ease(time, 1.68, 2.11)
    this.pole.set(-.2 * (1 - seated), 0, -1)
    this.foot(rig.leftLeg, from.leftBoot, to.leftBoot, t)
    this.pole.set(.18 * (1 - seated), 0, -1)
    this.foot(rig.rightLeg, from.rightBoot, to.rightBoot, t)
    this.target(from.leftHand, to.leftHand, t)
    const exterior = ease(time, .06, .28) * (1 - ease(time, .43, .59))
    const interior = ease(time, 2.12, 2.33) * (1 - ease(time, 2.63, 2.8))
    const door = this.omega.craft.driverDoorMatrix
    if (door && (exterior || interior)) {
      if (exterior) this.contact.set(...HANDLE)
      else this.contact.set(-.634, .17, -.165)
      this.point.lerp(truck.localToWorld(this.contact.applyMatrix4(door)), exterior + interior)
    }
    this.ik.solve(rig.leftArm.shoulder, rig.leftArm.elbow, this.point, elbowPole(this.pole, -1, seated), ELBOW_TO_PALM)
    this.target(from.rightHand, to.rightHand, t)
    this.ik.solve(rig.rightArm.shoulder, rig.rightArm.elbow, this.point, elbowPole(this.pole, 1, seated), ELBOW_TO_PALM)
    // Fold the cape against the spine. Trail the tail through the opening
    // above the rear heel, then curl it beside the seat before the door shuts.
    this.capeGather = ease(time, .61, 1.09)
    this.tailDeflection = 1.32 * ease(time, 1.80, 1.95)
    this.tailLift = (1.6 * ease(time, 1.20, 1.60) + .4 * ease(time, 1.68, 1.83))
      * (1 - ease(time, 1.93, 2.09))
    if (this.entering && (this.effect || this.alreadyParked) && time < .25) {
      // Turn toward the step while reaching for the ledge. At first contact
      // the IK pose owns both hands and the planted foot completely.
      const rest = 1 - T.MathUtils.smoothstep(time, 0, .25)
      rig.object.position.lerp(this.livePosition, rest)
      rig.object.quaternion.slerp(this.liveFacing, rest)
      for (const { joint, rotation } of this.joints) joint.quaternion.slerp(rotation, rest)
    }
    const holdSill = ease(time, .98, 1.25) * (1 - seated)
    rig.syncPose(dt, this.capeGather, this.tailDeflection, -look, Math.max(exterior, seated, holdSill * .65), this.tailLift, 0, 0, this.rey.wind)
  }

  private target(from: Point, to: Point, blend: number, lift = 0): void {
    this.point.set(T.MathUtils.lerp(from[0], to[0], blend), T.MathUtils.lerp(from[1], to[1], blend) + lift,
      T.MathUtils.lerp(from[2], to[2], blend))
    this.omega.object.localToWorld(this.point)
  }

  private foot(leg: Leg, from: Point, to: Point, t: number): void {
    // Sweep the trailing heel under the tail before the hips rotate onto
    // the seat. The usual high step would bring the cuff up into the tail.
    const crossing = from === TRAILING && to !== from
    const reach = crossing ? 1 - (1 - t) ** 2 : t
    const swing = from === to ? 0 : (crossing || from === HEEL ? .045 : .16) * Math.sin(Math.PI * reach)
    this.target(from, to, reach, swing)
    this.bootRotation.copy(this.rig.object.quaternion)
    // The chassis may still be pitched or settling. Match the terrain
    // under the actual sole and release the ankle as the foot lifts.
    const onGround = (p: Point) => this.groundMarks.has(p)
    const plant = from === to ? Number(onGround(from))
      : (onGround(from) ? 1 - T.MathUtils.smoothstep(reach, 0, .35) : 0)
        + (onGround(to) ? T.MathUtils.smoothstep(reach, .65, 1) : 0)
    if (plant) {
      const { x, z } = this.point
      const ground = dryGround(this.terrain, x, z)
      if (Number.isFinite(ground)) this.point.y = from === to ? ground : Math.max(ground, this.point.y)
      const normal = this.terrain.normalAt?.(x, z, this.normal) ?? UP
      if (normal.y > .7) {
        this.soleOffset.copy(UP).applyQuaternion(this.bootRotation)
        this.groundRotation.setFromUnitVectors(this.soleOffset, normal).multiply(this.bootRotation)
        this.bootRotation.slerp(this.groundRotation, plant)
      }
    }
    this.point.add(this.soleOffset.copy(SOLE_TO_ANKLE).applyQuaternion(this.bootRotation))
    this.ik.solve(leg.hip, leg.knee, this.point, this.pole, leg.ankle.position.length())
    leg.knee.getWorldQuaternion(this.inverse).invert()
    leg.ankle.quaternion.copy(this.inverse).multiply(this.bootRotation)
  }
}
