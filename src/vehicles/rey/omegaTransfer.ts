import { ContactIK } from './contactIK'
/** Local, render-only choreography for the existing Rey rig. Coordinates are in Omega's body frame. */
import * as T from 'three/webgpu'
import { REY_REST_HEIGHT, reyBootSize, reyStepDown } from './params'
import type { Terrain } from '../../world/Terrain'
import type { Omega } from '../omega/Omega'
import { OMEGA_SEAT } from '../omega/omegaBody'
import type { PlayerSwapPose } from '../swap'
import type { Vehicle } from '../Vehicle'
import type { Rey } from './Rey'

type Point = readonly [number, number, number]
type Leg = Rey['rig']['leftLeg']
type TerrainSample = Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'supportBelow'>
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

export const TRANSFER_SECONDS = 1.85
const DURATION = TRANSFER_SECONDS
const LANDING_SETTLE_SECONDS = .2
const EXIT_WALK_SECONDS = 1
const EXIT_JOIN_SECONDS = .32
const ELBOW_TO_PALM = .263
const SOLE_TO_ANKLE = new T.Vector3(0, .109, .039)
const UP = new T.Vector3(0, 1, 0)
const FORWARD = new T.Vector3(0, 0, -1)
const BACK = new T.Vector3(0, 0, 1)
const RIGHT = new T.Vector3(1, 0, 0)

// The driver's front window has a lowered pane, a fixed roof rail and a black belt moulding.
// Rocker pad at z = -.346 and y = -.502 (stockTrim.ts). Contacts describe soles and palm centres.
const ROCKER: Point = [-1.06, -.502, -.346]
// The black belt cap tops out at .479; leave room for the palm below its center.
const LEDGE_FRONT: Point = [-.93, .52, -.48]
const LEDGE_REAR: Point = [-.93, .52, .025]
const FLOOR_LEFT: Point = [-.59, -.49, -.49]
const FLOOR_RIGHT: Point = [-.32, -.49, -.49]
const PUSH_OFF: Point = [-1.06, -.502, -.105]
const RELEASE = .49
const HOP_CONTACT = .12

function landing() {
  return { point: new T.Vector3(), normal: new T.Vector3(), facing: new T.Vector3(),
    rotation: new T.Quaternion(), planted: false }
}
type Landing = ReturnType<typeof landing>

const LEFT_INBOARD: Point = [-.58, .12, -.32]
const RIGHT_LIFT: Point = [-1.06, .06, -.13]
const RIGHT_INBOARD: Point = [-.54, .15, -.09]
const RIGHT_LOWERED: Point = [-.35, -.31, -.29]

type BootBeat = { time: number; sole: Point; toeDown?: number }
// Lift outside the sill, carry the whole boot over the moulding, then lower
// it inboard and below the cape. The same track is sampled in reverse on exit.
const LEFT_SILL: readonly BootBeat[] = [
  { time: .49, sole: ROCKER },
  { time: .64, sole: [-1.10, .54, -.38] },
  { time: .78, sole: [-.76, .54, -.36] },
  { time: .98, sole: LEFT_INBOARD },
]
const RIGHT_SILL: readonly BootBeat[] = [
  { time: .72, sole: RIGHT_LIFT },
  { time: .84, sole: [-1.12, .55, -.13], toeDown: .24 },
  { time: .96, sole: [-.67, .55, -.10], toeDown: .45 },
  { time: 1.07, sole: [-.56, .25, -.09], toeDown: .24 },
  { time: 1.19, sole: RIGHT_INBOARD },
  // Once inside, keep lowering into the footwell as the body turns.
  { time: 1.44, sole: RIGHT_LOWERED },
  { time: DURATION, sole: FLOOR_RIGHT },
]

function transferBeats(leftGround: Point, rightGround: Point): readonly Beat[] {
  const [, groundLeft] = leftGround, [, groundRight] = rightGround
  const x = (leftGround[0] + rightGround[0]) / 2 - .01
  const z = (leftGround[2] + rightGround[2]) / 2 + .015
  return [
    { time: 0, hips: [x, (groundLeft + groundRight) / 2 + .84, z], yaw: -1.35, duck: .04,
      leftBoot: leftGround, rightBoot: rightGround, leftHand: [-1.51, groundLeft + .81, -.54], rightHand: [-1.48, groundRight + .83, .02] },
    { time: .25, hips: [-1.38, (groundLeft + groundRight) / 2 + .85, -.24], yaw: -1.48, duck: .2,
      leftBoot: ROCKER, rightBoot: rightGround, leftHand: LEDGE_FRONT, rightHand: LEDGE_REAR },
    { time: .49, hips: [-1.18, .29, -.21], yaw: -1.56, duck: .72,
      leftBoot: ROCKER, rightBoot: PUSH_OFF, leftHand: LEDGE_FRONT, rightHand: LEDGE_REAR },
    // Stay square to the side opening until the cape follows the shoulders through.
    // The fixed windshield header and B-pillar bow remain across the opened roof.
    { time: .72, hips: [-.96, .61, -.25], yaw: -Math.PI / 2, duck: 1.04,
      leftBoot: [-.92, .48, -.38], rightBoot: RIGHT_LIFT, leftHand: LEDGE_FRONT, rightHand: LEDGE_REAR },
    { time: .98, hips: [-.49, .46, -.25], yaw: -Math.PI / 2, duck: .87,
      leftBoot: LEFT_INBOARD, rightBoot: RIGHT_INBOARD, leftHand: [-.48, .56, -.44], rightHand: [-.68, .55, -.02] },
    // Lower inboard before turning. Keep the knees and palms aft of the dash as they come down.
    { time: 1.19, hips: [-.17, .25, -.23], yaw: -Math.PI / 2, duck: .58,
      leftBoot: [-.37, -.26, -.34], rightBoot: RIGHT_INBOARD, leftHand: [-.18, .45, -.42], rightHand: [-.22, .46, -.02] },
    { time: 1.44, hips: [-.27, .09, .04], yaw: -.58, duck: .21,
      leftBoot: FLOOR_LEFT, rightBoot: RIGHT_LOWERED, leftHand: [-.48, .38, -.20], rightHand: [-.26, .38, -.14] },
    { time: DURATION, hips: OMEGA_SEAT, yaw: 0, duck: 0,
      leftBoot: FLOOR_LEFT, rightBoot: FLOOR_RIGHT, leftHand: [-.59, .37, -.16], rightHand: [-.32, .37, -.16] },
  ]
}

function dryGround(terrain: TerrainSample, x: number, z: number, exitY?: number): number {
  const ground = exitY === undefined ? terrain.heightAt(x, z)
    : terrain.supportBelow?.(x, exitY, z) ?? terrain.heightAt(x, z)
  const liquid = terrain.liquidHeightAt?.(x, z)
  const depth = exitY === undefined ? .015 : REY_REST_HEIGHT - .55
  return liquid !== undefined && liquid > ground + depth ? NaN : ground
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
    && Number.isFinite(dryGround(terrain, position.x, position.z, vehicle.kind === 'omega' ? position.y : undefined))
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
  private readonly exitStart = new T.Vector3()
  private readonly exitFacing = new T.Quaternion()
  private readonly walkFacing = new T.Quaternion()
  private readonly livePosition = new T.Vector3()
  private readonly liveFacing = new T.Quaternion()
  private readonly soleOffset = new T.Vector3()
  private readonly bootRotation = new T.Quaternion()
  private readonly bootPitch = new T.Quaternion()
  private readonly left = landing()
  private readonly right = landing()
  private readonly floor = landing()
  private flight = 0
  private duration = DURATION
  private capeGather = 0
  private tailDeflection = 0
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

  static start(scene: T.Scene, rey: Rey, omega: Omega, entering: boolean, terrain: TerrainSample): OmegaTransfer | null {
    if (!omega.craft.sculpted || omega.craft.level !== 0 || omega.underwaterSeal || (!entering && !omega.object.visible)) return null
    const transfer = new OmegaTransfer(rey, omega, entering, terrain)
    // Validate both foot positions now. Check rocker reach once an arriving truck has landed.
    if (!transfer.sampleGround(!entering)) return null
    if (!entering) scene.add(omega.object)
    // Draw just one rider, independent of the active body during the hold.
    // On entry the arriving truck still gets its scan before the climb.
    scene.add(rey.rig.object)
    rey.rig.boardAnchor.visible = false
    omega.craft.setTransferDriverHidden(true)
    transfer.draw(0, 0)
    return transfer
  }

  private constructor(
    readonly rey: Rey,
    readonly omega: Omega,
    readonly entering: boolean,
    private readonly terrain: TerrainSample,
  ) {
    const { pelvis } = this.rig
    this.joints = this.rig.skeleton.bones
      .map(joint => ({ joint, rotation: joint.quaternion.clone() }))
    this.pelvisPosition = pelvis.position.clone()
    this.rootPosition = this.rig.object.position.clone()
    this.rootRotation = this.rig.object.quaternion.clone()
    this.boardVisible = this.rig.boardAnchor.visible
    this.launchPosition = new T.Vector3().copy(this.active.body.translation())
  }

  private get rig(): Rey['rig'] { return this.rey.rig }

  get active(): Vehicle { return this.entering ? this.omega : this.rey }

  /** Return true when the swapper can release its animation reference. */
  update(dt: number, current: Vehicle, arrivalHeld: boolean): boolean {
    if (this.closed || current !== this.active || current.detached || !current.isLocal || !quiet(current.input)) {
      this.cancel()
      return true
    }
    const body = current.body, p = body.translation(), v = body.linvel(), spin = body.angvel(), q = body.rotation()
    const angularSpeed = Math.hypot(spin.x, spin.y, spin.z)
    const waitingForLanding = this.entering && !this.started
    if (!Number.isFinite(p.y + v.y + q.y + q.w + angularSpeed)
      || !(1 - 2 * (q.x * q.x + q.z * q.z) > .94)
      || Math.abs(p.y - this.launchPosition.y) > 6
      || !(Math.hypot(p.x - this.launchPosition.x, p.z - this.launchPosition.z) <= .25)
      || !(Math.hypot(v.x, v.z) <= .22)
      || Math.abs(spin.y) > .3 || angularSpeed > (waitingForLanding ? 1.5 : .3)
      || !Number.isFinite(this.entering ? dryGround(this.terrain, p.x, p.z) : this.rey.exitFloor(p.x, p.z, p.y, this.floor))
      || (this.entering && this.omega.underwaterSeal)) {
      this.cancel()
      return true
    }

    if (waitingForLanding) {
      this.waiting += dt
      // A moment of low vertical speed at the top of a suspension bounce can still have wheel
      // contact. Require quiet support across several frames before lifting either boot.
      const supported = !arrivalHeld && this.omega.object.visible && this.omega.wheelsGrounded > 0
      this.settled = supported && Math.abs(v.y) <= .26 && angularSpeed <= .3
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
    if (this.time < this.duration) {
      this.draw(this.time, dt)
      return false
    }
    if (this.entering) {
      this.cancel()
      return true
    }

    this.draw(this.duration, dt)
    const root = this.rig.object
    this.exitStart.copy(root.position)
    this.exitFacing.copy(root.quaternion)
    this.exitRootHeight = root.position.y - this.rey.exitFloor(root.position.x, root.position.z, root.position.y, this.floor)
    if (!Number.isFinite(this.exitRootHeight)) {
      this.cancel()
      return true
    }
    this.exitWalk = true
    this.parkTruckLook()
    return false
  }

  private parkTruckLook(): void {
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
    const ground = this.rey.exitFloor(x, z, root.position.y, this.floor)
    const previousGround = root.position.y - this.exitRootHeight
    if (!Number.isFinite(ground) || (!this.joinTime && Math.abs(ground - previousGround) > .28)) {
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
    this.walkFacing.setFromAxisAngle(UP, Math.atan2(-dx, -dz))
    root.quaternion.copy(this.exitFacing)
      .slerp(this.walkFacing, T.MathUtils.smoothstep(progress, 0, .22))
      .slerp(this.liveFacing, T.MathUtils.smoothstep(progress, .65, 1))

    const speed = dt > 0 ? Math.hypot(dx, dz) * (blend - T.MathUtils.smoothstep(previous, 0, 1)) / dt : 0
    rig.update({
      dt, speed, forwardSpeed: speed, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
      grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0, terrain: this.rey.footProbe,
    })
    if (join < 1) return false
    this.restore(true)
    return true
  }

  cancel(): void { this.restore(false) }

  private restore(finished: boolean): void {
    if (this.closed) return
    this.closed = true
    if (!this.exitWalk) this.parkTruckLook()
    this.rey.object.add(this.rig.object)
    this.rig.object.position.copy(this.rootPosition)
    this.rig.object.quaternion.copy(this.rootRotation)
    this.rig.boardAnchor.visible = this.boardVisible
    if (finished) {
      this.rey.resumeExitWalk()
      return
    }
    this.rig.pelvis.position.copy(this.pelvisPosition)
    for (const { joint, rotation } of this.joints) joint.quaternion.copy(rotation)
    this.rig.syncPose(0, this.entering ? 0 : this.capeGather, this.entering ? 0 : this.tailDeflection)
  }

  private groundAt(x: number, z: number, contact: Landing): number {
    const truck = this.omega.object
    const upY = this.groundPoint.copy(UP).applyQuaternion(truck.quaternion).y
    let y = 0
    // Iterate the tilted truck column, but always cast from above the floor.
    for (let pass = 0; pass < 3; pass++) {
      const point = truck.localToWorld(this.groundPoint.set(x, y, z))
      const floor = this.entering ? dryGround(this.terrain, point.x, point.z)
        : this.rey.exitFloor(point.x, point.z, truck.position.y, contact)
      if (!Number.isFinite(floor)) return NaN
      y += (floor - point.y) / upY
      if (Math.abs(floor - point.y) < 1e-5) break
    }
    return y
  }

  private sampleGround(requireReach: boolean): boolean {
    // At a rim, bring the outside boot inward first. Then try neighbouring
    // pairs along the running board. Never put a support over empty space.
    const sites = this.entering ? [[-1.58, 0]] : [[-1.58, 0], [-1.31, 0], [-1.31, .17], [-1.31, -.17]]
    for (const [x, dz] of sites) {
      const left = this.groundAt(-1.36, -.39 + dz, this.left)
      const right = this.groundAt(x, -.12 + dz, this.right)
      if (!Number.isFinite(left + right) || Math.abs(left - right) > .18) continue
      const low = Math.min(left, right)
      if (requireReach && (low < (this.entering ? -1.35 : -2.15) || Math.max(left, right) > -.55)) continue
      this.poses = transferBeats([-1.36, left, -.39 + dz], [x, right, -.12 + dz])
      if (this.entering) return true
      const truck = this.omega.object
      truck.getWorldQuaternion(this.heading)
      const yaw = this.bootPitch.setFromAxisAngle(UP, this.poses[0].yaw)
      for (const foot of [this.left, this.right]) {
        foot.facing.copy(FORWARD).applyQuaternion(yaw).applyQuaternion(this.heading).setY(0).normalize()
        const across = this.point.crossVectors(foot.facing, foot.normal).normalize()
        const back = this.groundPoint.crossVectors(across, foot.normal)
        foot.rotation.setFromRotationMatrix(new T.Matrix4().makeBasis(across, foot.normal, back))
      }
      if (ROCKER[1] - low > reyStepDown.value) {
        // Leave the rail with a small upward push. Flight, unlike the
        // supported climb, lasts longer in low gravity.
        const g = Math.max(.5, -this.omega.worldGravityY)
        const drop = this.poses[2].hips[1] - this.poses[0].hips[1] + .09
        this.flight = (.48 + Math.sqrt(.48 ** 2 + 2 * g * drop)) / g
        this.duration = DURATION - RELEASE + this.flight + HOP_CONTACT
      }
      return true
    }
    return false
  }

  private draw(elapsed: number, dt: number): void {
    const rig = this.rig
    const truck = this.omega.object
    const beats = this.poses
    let time = this.entering ? elapsed : DURATION - elapsed
    const hop = this.flight > 0 && time < RELEASE
    if (hop) {
      const left = this.duration - elapsed
      time = left <= HOP_CONTACT ? left : HOP_CONTACT + (RELEASE - HOP_CONTACT) * (left - HOP_CONTACT) / this.flight
    }
    let end = 1
    while (end < beats.length - 1 && beats[end].time <= time) end++
    const from = beats[end - 1], to = beats[end]
    const t = T.MathUtils.smoothstep(time, from.time, to.time)

    const airborne = 1 - T.MathUtils.clamp((time - HOP_CONTACT) / (RELEASE - HOP_CONTACT), 0, 1)
    const arc = hop ? .5 * Math.max(.5, -this.omega.worldGravityY) * this.flight ** 2 * airborne * (1 - airborne) : 0
    const catchWeight = hop ? airborne * T.MathUtils.smoothstep(time, 0, HOP_CONTACT) : 0
    if (hop) this.target(beats[2].hips, beats[0].hips, airborne, arc - .09 * catchWeight)
    else this.target(from.hips, to.hips, t)
    rig.object.position.copy(this.point)
    truck.getWorldQuaternion(this.heading)
    rig.object.quaternion.setFromAxisAngle(UP, T.MathUtils.lerp(from.yaw, to.yaw, t)).premultiply(this.heading)
    rig.pelvis.position.copy(this.pelvisPosition)
    if (!this.entering && time < RELEASE) {
      // Leave knee travel in reserve on the downhill leg until the normal
      // gait takes over. Do not move the vehicle or the grounded sole.
      const lower = 1 - T.MathUtils.smoothstep(time, .25, RELEASE)
      rig.pelvis.position.y = T.MathUtils.lerp(this.pelvisPosition.y, -.092, lower)
    }
    // The authored climb solves from the standing bind pose, even after a wave.
    for (const { joint } of this.joints) joint.quaternion.identity()
    const duck = hop ? T.MathUtils.lerp(beats[2].duck, beats[0].duck, airborne) + .28 * catchWeight
      : T.MathUtils.lerp(from.duck, to.duck, t)
    rig.torso.rotation.set(-duck, 0, 0)
    rig.head.rotation.set(.18 * duck, 0, 0)
    this.omega.craft.setRoofOpen(Math.max(this.omega.roofOpen, T.MathUtils.smoothstep(time, 0, .3)))

    if (hop) {
      // The first sole stays put while the trailing knee unfolds.
      const delay = Math.min(1, time / HOP_CONTACT)
      const trail = airborne * (1 - .19 * delay)
      this.foot(rig.rightLeg, PUSH_OFF, beats[0].rightBoot, airborne, 0, 0, this.right, airborne, arc)
      this.foot(rig.leftLeg, ROCKER, beats[0].leftBoot, trail, 0, 0, this.left, trail, arc)
    } else if (!this.entering && time <= RELEASE) {
      const first = 1 - T.MathUtils.smoothstep(time, .25, RELEASE)
      const second = 1 - T.MathUtils.smoothstep(time, 0, .25)
      this.foot(rig.rightLeg, PUSH_OFF, beats[0].rightBoot, first, 0, .11, this.right, first)
      this.foot(rig.leftLeg, ROCKER, beats[0].leftBoot, second, 0, .11, this.left, second)
    } else {
      if (!this.sillFoot(rig.leftLeg, LEFT_SILL, time)) this.foot(rig.leftLeg, from.leftBoot, to.leftBoot, t)
      if (!this.sillFoot(rig.rightLeg, RIGHT_SILL, time)) this.foot(rig.rightLeg, from.rightBoot, to.rightBoot, t)
    }
    // Reach for the rim before committing the hips to the window. On a hop
    // the palms push away when the boots leave the running board.
    const grip = this.entering ? 0 : T.MathUtils.smoothstep(time, .25, RELEASE)
      * (1 - T.MathUtils.smoothstep(time, .98, 1.19))
    this.hand(from.leftHand, to.leftHand, t, LEDGE_FRONT, beats[0].leftHand, grip, hop, airborne)
    this.ik.solve(rig.leftArm.shoulder, rig.leftArm.elbow, this.point, BACK, ELBOW_TO_PALM)
    this.hand(from.rightHand, to.rightHand, t, LEDGE_REAR, beats[0].rightHand, grip, hop, airborne)
    this.ik.solve(rig.rightArm.shoulder, rig.rightArm.elbow, this.point, BACK, ELBOW_TO_PALM)
    // Gather before the sill swing and leave room while the legs turn into the seat.
    // The free drop settles again at either end of the reversible clip.
    this.capeGather = T.MathUtils.smoothstep(time, .28, .69) * (1 - T.MathUtils.smoothstep(time, 1.47, DURATION))
    // With the rider still sideways, a positive pelvis-local roll carries the
    // hanging tail rearward in the cab as the trailing toe turns inboard.
    // A larger boot (rey.bootSize) needs more room both times it passes the tail (#862). Over the
    // sill its cuff brushes the hanging tail, which swings the other way to let it by. In the turn
    // the same rearward roll goes further and holds longer. At the shipped size neither changes.
    const big = Math.max(0, (Number(reyBootSize.value) - 1) / .2)
    this.tailDeflection = (.38 + .3 * big) * T.MathUtils.smoothstep(time, 1.14 - .1 * big, 1.23)
      * (1 - T.MathUtils.smoothstep(time, 1.33, 1.44 + .1 * big))
      - .3 * big * T.MathUtils.smoothstep(time, .55, .68) * (1 - T.MathUtils.smoothstep(time, .80, .95))
    rig.syncPose(dt, this.capeGather, this.tailDeflection)
  }

  private target(from: Point, to: Point, blend: number, lift = 0): void {
    this.point.set(T.MathUtils.lerp(from[0], to[0], blend), T.MathUtils.lerp(from[1], to[1], blend) + lift,
      T.MathUtils.lerp(from[2], to[2], blend))
    this.omega.object.localToWorld(this.point)
  }

  private hand(from: Point, to: Point, t: number, edge: Point, rest: Point, grip: number, hop: boolean, airborne: number): void {
    if (hop) this.target(edge, rest, airborne)
    else {
      this.target(from, to, t)
      if (grip) this.point.lerp(this.omega.object.localToWorld(this.groundPoint.fromArray(edge)), grip)
    }
  }

  private sillFoot(leg: Leg, beats: readonly BootBeat[], time: number): boolean {
    if (time < beats[0].time || time > beats[beats.length - 1].time) return false
    let end = 1
    while (end < beats.length - 1 && time > beats[end].time) end++
    const from = beats[end - 1], to = beats[end]
    const t = T.MathUtils.smoothstep(time, from.time, to.time)
    this.foot(leg, from.sole, to.sole, t, T.MathUtils.lerp(from.toeDown ?? 0, to.toeDown ?? 0, t), 0)
    return true
  }

  private foot(leg: Leg, from: Point, to: Point, t: number, toeDown = 0, swingHeight = .11,
    contact?: Landing, alignment = 0, lift = 0): void {
    const swing = from === to ? 0 : swingHeight * Math.sin(Math.PI * t)
    this.target(from, to, t, swing + lift)
    // Pitch about the sole target so the tuck does not move established contacts.
    this.bootRotation.copy(this.rig.object.quaternion).multiply(this.bootPitch.setFromAxisAngle(RIGHT, -toeDown))
    if (contact) {
      this.bootRotation.slerp(contact.rotation, alignment)
      if (alignment === 1) {
        this.point.copy(contact.point)
        if (!contact.planted) {
          contact.planted = true
          this.rig.exitPlant(contact === this.right ? 1 : -1, contact, contact.facing)
        }
      }
    }
    this.point.add(this.soleOffset.copy(SOLE_TO_ANKLE).applyQuaternion(this.bootRotation))
    this.ik.solve(leg.hip, leg.knee, this.point, FORWARD, leg.ankle.position.length())
    leg.knee.getWorldQuaternion(this.inverse).invert()
    leg.ankle.quaternion.copy(this.inverse).multiply(this.bootRotation)
  }
}
