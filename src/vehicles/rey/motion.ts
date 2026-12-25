
import { MathUtils, Matrix4, Object3D, Quaternion, Vector3 } from 'three/webgpu'
import { dayNow } from '../../world/sky/dayCycle'
import type { ReyPoseInput } from './ReyRig'
import { REY_BOARD_Y, REY_BOARD_CAMBER } from './boardContact'
import { ReyFootGait, type ReyGaitFoot, type ReyGroundContact, type ReyTerrainProbe } from './footGait'
import { REY_REST_HEIGHT, reyEyeMotion, reyFingerCurl, reyTurnLead, reyWeightShift } from './params'
import type { ReySkeleton } from './skeleton'
import { ContactIK } from './contactIK'
import { PASS_CHEST_LIMIT, PASS_HEAD_LIMIT } from './passing'

export type { ReyGroundContact, ReyTerrainProbe } from './footGait'

export interface ReyMotionInput {
  readonly riderName?: string
  /** A just passed rider, in the shoulder frame. The quiet interval follows the same room clock. */
  readonly passing?: { readonly direction: Vector3; readonly age: number }
  /** A point relative to the rider, sampled when attention shifts. */
  readonly lookAside?: (out: Vector3, now: number) => boolean
  /** Explicit world-space focal point for a directed look. */
  readonly attention?: Readonly<Vector3>
  readonly terrain?: ReyTerrainProbe
  readonly root?: Object3D
  readonly boardActive?: boolean
  /** True when the interpolated root already carries Rapier's board bank. */
  readonly physicalBank?: boolean
  readonly reset?: boolean
  /** The lower body is buoyant and cannot hold a terrain plant. */
  readonly swimming?: boolean
  /** World-space direction from the rider toward the grapple anchor. */
  readonly towDirection?: Readonly<Vector3>
  /** True while the rider waves (#889): the right arm goes up and sways until this is false. */
  readonly waving?: boolean
}

/**
 * The wave (#889). Arms hang along -Y and a positive roll lifts the right arm out to the side,
 * so WAVE_RAISE radians puts the hand above the shoulder. The arm sways WAVE_SWAY either side
 * of that, WAVE_RATE radians a second, with the elbow bent a little toward the front.
 */
const WAVE_RAISE = 2.45, WAVE_SWAY = 0.3, WAVE_RATE = 15, WAVE_ELBOW = 0.4, WAVE_PITCH = -0.12

type Leg = ReySkeleton['leftLeg']
type Arm = ReySkeleton['leftArm']

export interface ReyMotionRig extends ReySkeleton {
  readonly detail?: number
}

export interface ReyMotionPose {
  gaitPhase: number
  boardBlend: number
  bankRad: number
  crouch: number
  grounded: boolean
}

const SOLE_Y = -0.109
const SOLE_Z = -0.039
const MIN_PELVIS_Y = -0.27
const TOE_OFF_REACH_MARGIN = 0.055
const TOE_OFF_LOOKAHEAD = 0.10
const DOWN = new Vector3(0, -1, 0)
const UP = new Vector3(0, 1, 0)
const mix = (a: number, b: number, t: number) => a + (b - a) * t

// Jitter one event inside each four-second window. Sampling room time directly
// keeps a rider's blinks in phase across joins, dropped frames and detail changes.
function jitter(seed: number): number {
  const h = Math.imul(seed ^ (seed >>> 16), 0x7feb352d)
  return (Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0) / 4294967296
}

function blinkAt(t: number): number {
  return MathUtils.smoothstep(t, 0, .058) * (1 - MathUtils.smoothstep(t, .073, .165))
}

class FootPose {
  readonly point = new Vector3()
  readonly up = new Vector3(0, 1, 0)
  readonly facing = new Vector3(0, 0, -1)
}

/** Procedural poses for the existing two-joint legs. The rig retains mesh and secondary motion ownership. */
export class ReyMotion {
  readonly eyes = { blink: 0, gaze: 0, elevation: 0 }
  private rider = ''
  private eyeSeed = 0
  private lookSlot = -1
  private readonly focus = new Vector3()
  private readonly sight = new Vector3()
  private headPitch = 0
  private neckYaw = 0
  private neckPitch = 0
  private chestYaw = 0
  private effort = 0
  private breath = 0
  get inhalation(): number { return Math.sin(this.breath) }

  private look(p: ReyMotionInput, steer: number, dt: number, looking: boolean): void {
    const name = p.riderName ?? ''
    if (this.rider !== name) {
      this.rider = name
      this.eyeSeed = 0
      for (let i = 0; i < name.length; i++) this.eyeSeed = Math.imul(31, this.eyeSeed) + name.charCodeAt(i)
      this.lookSlot = -1
    }
    const now = dayNow()
    const slot = Math.floor(now / 4)
    const seed = this.eyeSeed ^ Math.imul(slot, 31)
    const local = now - slot * 4
    const t = local - (1 + jitter(seed) * 2)
    this.eyes.blink = blinkAt(t) + (jitter(seed + 1) < .14 ? blinkAt(t - .24) : 0)

    const pass = p.attention ? undefined : p.passing
    const glance = pass ? pass.age : local - (.4 + 2 * jitter(seed + 2))
    const hold = pass ? .55 : .35 + .55 * jitter(seed + 3)
    const attention = !looking ? 0 : p.attention ? 1 :
      MathUtils.smoothstep(glance, 0, .12) * (1 - MathUtils.smoothstep(glance, hold, hold + .24))
    if (attention && !pass && !p.attention && (this.lookSlot !== slot || p.reset)) {
      this.lookSlot = slot
      if (!p.lookAside?.(this.focus, now)) {
        this.focus.set((jitter(seed + 4) - .5) * 6, jitter(seed + 5) * 2, -6)
      }
      this.focus.applyQuaternion(this.rootRotation).add(this.rootPosition)
    }
    const target = pass ? pass.direction : this.sight.copy(p.attention ?? this.focus).sub(this.rootPosition).applyQuaternion(this.inverseRoot)
    const influence = Number.isFinite(target.lengthSq()) ? attention * (1 - Math.abs(steer)) : 0
    const limit = pass ? PASS_HEAD_LIMIT : 1.88
    const yaw = -steer * MathUtils.degToRad(reyTurnLead.value) - (influence ?
      influence * MathUtils.clamp(Math.atan2(target.x, -target.z), -limit, limit) : 0)
    const pitch = influence ? influence * MathUtils.clamp(Math.atan2(target.y - .74, Math.hypot(target.x, target.z)), -.99, .68) : 0
    // Solve in sight order. The pupils keep the residual as the skull catches up.
    // Each slower stage follows the previous one, never the raw steering signal.
    const ease = (rate: number) => p.reset ? 1 : 1 - Math.exp(-rate * dt)
    this.eyes.gaze = mix(this.eyes.gaze, MathUtils.clamp((this.headYaw - yaw) * 3 - yaw * .25, -1, 1), ease(44))
    this.eyes.elevation = mix(this.eyes.elevation, MathUtils.clamp((pitch - this.headPitch) * 3 + pitch * .25, -1, 1), ease(44))
    this.headYaw = mix(this.headYaw, yaw, ease(12))
    this.headPitch = mix(this.headPitch, pitch, ease(12))
    this.neckYaw = mix(this.neckYaw, this.headYaw, ease(9))
    this.neckPitch = mix(this.neckPitch, this.headPitch, ease(9))
    this.chestYaw = mix(this.chestYaw, this.neckYaw, ease(7))
  }

  private readonly gait = new ReyFootGait()
  get follow() { return this.gait.follow }
  exitPlant(side: -1 | 1, contact: ReyGroundContact, facing: Vector3, root: Object3D): void {
    this.strideWeight = 0
    this.gait.exitPlant(side, contact, facing, root.position, root.quaternion)
  }
  /** Boots that have come down so far, for the footstep sound (#883). */
  get footfalls(): number { return this.gait.footfalls }
  /** Where the newest of them landed, for the print it leaves (#887). */
  get footfall(): ReyFootGait['footfall'] { return this.gait.footfall }
  private readonly pose: ReyMotionPose = { gaitPhase: 0, boardBlend: 0, bankRad: 0, crouch: 0, grounded: false }
  private readonly leftFoot = new FootPose()
  private readonly rightFoot = new FootPose()
  private groundWeight = 0
  private strideWeight = 0
  private headYaw = 0
  /** How far the right arm has gone from its own pose into the wave, 0 to 1, and the wave's clock. */
  private waveWeight = 0
  private waveClock = 0
  private readonly rootPosition = new Vector3()
  private readonly rootScale = new Vector3()
  private readonly rootRotation = new Quaternion()
  private readonly inverseRoot = new Quaternion()
  private readonly uphillAdvance = new Vector3()
  private readonly sole = new Vector3()
  private readonly deck = new Vector3()
  private readonly up = new Vector3()
  private readonly forward = new Vector3()
  private readonly right = new Vector3()
  private readonly target = new Vector3()
  private readonly inversePelvis = new Quaternion()
  private readonly bend = new Vector3()
  private readonly knee = new Vector3()
  private readonly jointDirection = new Vector3()
  private readonly upper = new Quaternion()
  private readonly lower = new Quaternion()
  private readonly ankle = new Quaternion()
  private readonly basis = new Matrix4()
  private readonly aim = new Vector3()
  private readonly aimRotation = new Quaternion()
  private readonly armIK = new ContactIK()
  private readonly skull = new Quaternion()
  private readonly parentFrame = new Quaternion()
  private readonly riderToParent = new Quaternion()

  update(p: ReyPoseInput & ReyMotionInput, rig: ReyMotionRig): Readonly<ReyMotionPose> {
    const dt = Number.isFinite(p.dt) ? Math.max(0, Math.min(p.dt, 0.1)) : 0
    const speed = Number.isFinite(p.speed) ? Math.max(0, p.speed) : 0
    const forwardSpeed = Number.isFinite(p.forwardSpeed) ? p.forwardSpeed : 0
    const lateralSpeed = Number.isFinite(p.lateralSpeed) ? p.lateralSpeed : 0
    const verticalSpeed = Number.isFinite(p.verticalSpeed) ? p.verticalSpeed : 0
    const bankRad = Number.isFinite(p.bankRad) ? p.bankRad : 0
    const crouch = Number.isFinite(p.crouch) ? Math.max(0, Math.min(1, p.crouch)) : 0
    const board = Math.max(0, Math.min(1, Number.isFinite(p.boardBlend) ? p.boardBlend : 0))
    const blend = board * board * (3 - 2 * board)
    const grounded = p.grounded && !p.swimming && (p.boardActive || verticalSpeed < 3)
    const onFoot = grounded && board < 0.98
    const root = p.root ?? rig.object
    root.updateWorldMatrix(true, false)
    root.matrixWorld.decompose(this.rootPosition, this.rootRotation, this.rootScale)
    this.inverseRoot.copy(this.rootRotation).invert()
    if (p.reset) this.gait.reset()
    if (onFoot) {
      this.gait.update(dt, speed, this.rootPosition, this.rootRotation, p.terrain, forwardSpeed, lateralSpeed)
      this.groundWeight = 1
    } else {
      this.gait.reset()
      // On takeoff, carry the last pose in the rider frame. Old world contacts are invalid.
      this.groundWeight = p.reset ? 0 : this.groundWeight * Math.exp(-16 * dt)
    }
    const activity = Math.min(1, speed / 4) * Number(onFoot)
    this.strideWeight = mix(this.strideWeight, activity, p.reset ? 1 : 1 - Math.exp(-12 * dt))

    const phase = this.gait.phase
    const swing = Math.cos(phase) * this.strideWeight * (1 - blend)
    const twist = Math.sin(phase) * this.strideWeight * (1 - blend)
    const stanceYaw = blend * 0.98
    const carve = blend * bankRad
    const steer = Math.max(-1, Math.min(1, Number.isFinite(p.steer) ? p.steer : 0))
    const glide = Math.max(0, Math.min(1, Number.isFinite(p.glideBlend) ? p.glideBlend : 0)) * (1 - blend)
    const run = this.gait.runBlend
    const walkLoad = -Math.sin(phase + .32) * Math.sqrt(this.strideWeight) * (1 - .55 * run)
    const support = (walkLoad + this.gait.pivotLoad * (1 - this.strideWeight)) * (1 - blend)
    const glance = Math.abs(steer) > Math.abs(this.gait.pivotTurn) ? steer : -this.gait.pivotTurn
    const follow = this.follow
    const carry = follow.sample() * (1 - blend) * (1 - glide)
    const brace = Math.max(0, carry, follow.sample(.12)) * (1 - blend)
    // Keep steering and explicit targets. Defer a wandering glance through the catch.
    this.look(p, glance, dt, rig.detail !== 2 && reyEyeMotion.value && !p.towed && !glide && (!!p.attention || brace < .02))
    rig.boardAnchor.position.set(0, REY_BOARD_Y, 0)
    rig.boardAnchor.rotation.set(0, 0, p.physicalBank ? 0 : -carve)

    // Lower the pelvis into reach before solving the soles. The body remains owned by physics.
    // Keep some knee travel in reserve even at speed. Lean into the nose
    // and draw the hips back over the deck rather than hinging at the feet.
    const load = blend * Math.min(1, speed / 10 + Math.abs(carve) * 0.75)
    const boardLean = blend * 0.14 + load * 0.18
    const braking = this.gait.compression * (1 - blend)
    rig.pelvis.position.y = -0.047 - blend * 0.16 - load * 0.065 - crouch * 0.095 - braking * .072
      - this.strideWeight * (1 - blend) * (.117 - (.021 + .031 * run) * Math.sin(phase - .24) ** 2)
    rig.pelvis.position.x = -carve * .16 + support * reyWeightShift.value * .01
    rig.pelvis.position.z = boardLean * 0.21 + blend * 0.04 * Math.max(-1, Math.min(1, -verticalSpeed / 5))
    // The torso extends along +Y, so negative pitch brings the chest toward -Z.
    const walkLean = Math.min(0.18, Math.max(-0.14, forwardSpeed * 0.016))
    rig.pelvis.rotation.set(-boardLean - glide * 1.05 - (1 - blend) * (1 - glide) * walkLean,
      stanceYaw - swing * .09 + this.gait.pivotTurn * .095 * (1 - blend), -carve * .23 + support * .052)
    this.inversePelvis.copy(rig.pelvis.quaternion).invert()
    if (onFoot && board === 0) {
      // Forecast a short segment of the measured climb while the planted foot eases into swing.
      const step = this.gait.rootStep
      const travel = Math.hypot(step.x, step.z)
      const advance = step.y > 0 && travel > 0.001 ? Math.min(2, TOE_OFF_LOOKAHEAD / travel) : 0
      this.uphillAdvance.copy(step).multiplyScalar(advance).applyQuaternion(this.inverseRoot)
      const shortStep = 2 * travel < TOE_OFF_LOOKAHEAD
      this.lowerToContact(rig, rig.leftLeg, this.gait.left, shortStep && this.gait.right.blendingFromIdle)
      this.lowerToContact(rig, rig.rightLeg, this.gait.right, shortStep && this.gait.left.blendingFromIdle)
    }

    this.solveLeg(rig, rig.leftLeg, this.gait.left, this.leftFoot, blend, glide, onFoot)
    this.solveLeg(rig, rig.rightLeg, this.gait.right, this.rightFoot, blend, glide, onFoot)

    // Counter-rotate the shoulders against the leading leg. Keep breath in the
    // ribs, independent of the load carried by each planted boot.
    this.effort = mix(this.effort, activity, 1 - Math.exp(-(activity > this.effort ? 1.8 : .46) * dt))
    this.breath = (this.breath + dt * (1.85 + this.effort * 2.4)) % (2 * Math.PI)
    const inhale = this.inhalation * (.009 + this.effort * .014)
    const glanceTurn = p.passing && !p.attention
      ? MathUtils.clamp(this.chestYaw * .24, -PASS_CHEST_LIMIT, PASS_CHEST_LIMIT) : this.chestYaw * .24
    const turn = glanceTurn + swing * .19 - stanceYaw * (p.towed ? 1 : .31)
      - follow.side * carry * follow.forward * .20
    const bow = -crouch * .115 - run * this.strideWeight * .075 - braking * .10 - carry * follow.forward * .31
    const tilt = -support * .082 - carry * follow.across * .23
    rig.torso.rotation.set(bow * .32, turn * .24, tilt * .29)
    rig.back.rotation.set(bow * .43 + inhale * .36, turn * .36, tilt * .44)
    rig.chest.rotation.set(bow * .25 + inhale, turn * .40, tilt * .27)
    rig.jaw.rotation.x = -.022 * this.effort * (1 - Math.cos(this.breath))
    rig.leftArm.clavicle.rotation.set(0, -swing * .06, -twist * .07)
    rig.rightArm.clavicle.rotation.set(0, -swing * .06, -twist * .07 + this.waveWeight * .14)

    if (p.towed) {
      this.aim.set(0, 0, -1)
      if (p.towDirection && Number.isFinite(p.towDirection.x) && Number.isFinite(p.towDirection.y) && Number.isFinite(p.towDirection.z)) {
        this.aim.copy(p.towDirection).applyQuaternion(this.inverseRoot)
      }
      // Keep the hands in front of the rider while reaching across toward a side anchor.
      this.aim.z = Math.min(-0.22, this.aim.z)
      if (this.aim.lengthSq() < 1e-8) this.aim.set(0, 0, -1)
      else this.aim.normalize()
      this.reach(rig, rig.leftArm, -1)
      this.reach(rig, rig.rightArm, 1)
    } else {
      const strafe = lateralSpeed / Math.max(1, speed)
      const longitudinal = forwardSpeed / Math.max(1, speed)
      // The opposite hand overtakes the braking knee. Its return lags the ribs.
      const through = follow.sample(.07) * (1 - blend) * (1 - glide)
      const armSwing = swing * longitudinal * (0.38 + this.strideWeight * 0.25)
        - through * follow.side * follow.forward * .77
      const armX = (1 - blend) * 0.07 + glide * 0.35 + through * follow.forward * .31
      const armZ = 0.14 + blend * 0.94 + load * 0.29 + glide * 1.15 + Math.abs(strafe) * this.strideWeight * 0.16
      // Arms extend along -Y. Positive pitch swings the hands toward -Z.
      const elbow = 0.22 + this.strideWeight * 0.38 + blend * 0.28 + brace * .38
      rig.leftArm.shoulder.rotation.set(armX - armSwing + blend * steer * 0.22, 0, -armZ + twist * strafe * 0.12)
      rig.rightArm.shoulder.rotation.set(armX + armSwing - blend * steer * 0.22, 0, armZ + twist * strafe * 0.12)
      rig.leftArm.elbow.rotation.set(elbow - twist * .23 + run * .24, 0, 0)
      rig.rightArm.elbow.rotation.set(elbow + twist * .23 + run * .24, 0, 0)
    }

    // A wave eases the right arm from whatever it was doing up over the shoulder, sways it and
    // eases it back (#889). A towed rider keeps both hands on the line.
    const waving = Boolean(p.waving) && !p.towed
    this.waveWeight = mix(this.waveWeight, waving ? 1 : 0, 1 - Math.exp(-(waving ? 11 : 7) * dt))
    if (this.waveWeight > 0.003) {
      this.waveClock += dt
      const w = this.waveWeight
      const shoulder = rig.rightArm.shoulder.rotation, elbowBend = rig.rightArm.elbow.rotation
      shoulder.set(mix(shoulder.x, WAVE_PITCH, w), mix(shoulder.y, 0, w),
        mix(shoulder.z, WAVE_RAISE + WAVE_SWAY * Math.sin(this.waveClock * WAVE_RATE), w))
      elbowBend.set(mix(elbowBend.x, WAVE_ELBOW, w), mix(elbowBend.y, 0, w), mix(elbowBend.z, 0, w))
    } else {
      this.waveWeight = 0
      this.waveClock = 0
    }

    this.hand(rig.leftArm, twist, 0, p.towed)
    this.hand(rig.rightArm, -twist, this.waveWeight, p.towed)

    // Decide the skull's rider-space orientation first. Let the neck catch up
    // without pulling the gaze off target when the shoulders roll or twist.
    const steady = p.attention || p.towed ? 0 : Math.min(1, brace * 1.7)
    rig.head.rotation.set(this.headPitch - .08 * (1 - steady) - boardLean * .4 - walkLean * .2,
      this.headYaw + stanceYaw * .14 - steady * follow.across * .48, carve * .07, 'YXZ')
    this.skull.copy(rig.head.quaternion)
    if (p.towed || glide > 0) {
      if (!p.towed) {
        this.aim.set(lateralSpeed, verticalSpeed, -Math.max(0.1, forwardSpeed)).normalize()
      }
      this.right.crossVectors(this.aim, UP)
      if (this.right.lengthSq() < 1e-8) this.right.set(1, 0, 0)
      else this.right.normalize()
      this.up.crossVectors(this.right, this.aim)
      this.aimRotation.setFromRotationMatrix(this.basis.makeBasis(this.right, this.up, this.forward.copy(this.aim).negate()))
      this.skull.slerp(this.aimRotation, p.towed ? 1 : glide)
    }
    const neckYaw = this.neckYaw - (p.towed ? 0 : .55 * stanceYaw)
    const neckPitch = this.neckPitch + boardLean * .6 + glide * .76 - bow
    rig.neck.rotation.set(neckPitch * .21, neckYaw * .18, 0)
    rig.nape.rotation.set(neckPitch * .39, neckYaw * .31, 0)
    rig.head.quaternion.copy(this.jointParentFrame(rig.head)).multiply(this.skull)

    this.pose.gaitPhase = phase
    this.pose.boardBlend = blend
    this.pose.bankRad = bankRad
    this.pose.crouch = crouch
    this.pose.grounded = grounded
    return this.pose
  }

  /** Convert rider-frame directions into the posed torso frame. */
  private jointParentFrame(joint: Object3D): Quaternion {
    this.riderToParent.copy(this.rootRotation)
    if (joint.parent) {
      joint.parent.getWorldQuaternion(this.parentFrame)
      this.riderToParent.premultiply(this.parentFrame.invert())
    }
    return this.riderToParent
  }

  private hand(arm: Arm, swing: number, wave: number, grip: boolean): void {
    arm.wrist.rotation.set(grip ? .28 : -.09 + .18 * swing, 0, .34 * wave * Math.sin(this.waveClock * WAVE_RATE - .8))
    arm.fingers.forEach((finger, i) => {
      const outward = Math.sign(arm.shoulder.position.x) * (i - 1)
      const relaxed = .31 + .10 * outward + .055 * outward * outward - .11 * swing
      finger.rotation.x = grip ? 1.13 - .08 * i : (1 - wave) * relaxed * reyFingerCurl.value
    })
  }

  private reach(rig: ReyMotionRig, arm: Arm, side: number): void {
    // Aim at two grips on a short bar across the line. Keep the elbows below it.
    this.target.copy(this.aim).multiplyScalar(.42)
    this.target.y += .34
    this.target.x += side * .108
    rig.object.localToWorld(this.target)
    this.armIK.solve(arm.shoulder, arm.elbow, this.target, DOWN, .263)
  }

  private lowerToContact(rig: ReyMotionRig, leg: Leg, foot: ReyGaitFoot, openingSupport: boolean): void {
    if (!foot.planted && foot.takeoffPhase === undefined && this.gait.placing !== foot) return
    this.up.copy(foot.sole.normal).applyQuaternion(this.inverseRoot)
    this.forward.copy(foot.facing).applyQuaternion(this.inverseRoot)
    this.forward.addScaledVector(this.up, -this.forward.dot(this.up)).normalize()
    this.target.copy(foot.sole.point).sub(this.rootPosition).applyQuaternion(this.inverseRoot)
      .addScaledVector(this.up, -SOLE_Y).addScaledVector(this.forward, SOLE_Z)
    const hip = this.jointDirection.copy(leg.hip.position).applyQuaternion(rig.pelvis.quaternion)
    const dx = this.target.x - hip.x - rig.pelvis.position.x, dz = this.target.z - hip.z - rig.pelvis.position.z
    const length = leg.knee.position.length() + leg.ankle.position.length() - 0.003
    const lengthSq = length * length
    const reachY = Math.sqrt(Math.max(0, lengthSq - dx * dx - dz * dz))
    const limit = this.target.y + reachY - hip.y
    rig.pelvis.position.y = Math.min(rig.pelvis.position.y, Math.max(MIN_PELVIS_Y, limit))
    // During the uphill handoff the incoming sole has a nearer touchdown. Keep the outgoing
    // plant while it fits. solveLeg still releases it if the actual ankle reaches full extension.
    if (!foot.planted || !foot.stance || this.gait.handingOffUphill) return
    // Keep the ankle reachable during the first steps of the blend, when it is still near the plant.
    const releaseY = MIN_PELVIS_Y + TOE_OFF_REACH_MARGIN
    if (limit < releaseY) {
      foot.release()
      return
    }
    if (this.uphillAdvance.lengthSq() === 0) return
    const nextX = dx - this.uphillAdvance.x, nextZ = dz - this.uphillAdvance.z
    // At a gentle start, keep the idle support while the other sole is still easing away.
    // The current reach reserve still applies, and the forecast still checks the pelvis floor.
    const nextPelvisY = openingSupport ? MIN_PELVIS_Y : releaseY
    const nextY = Math.min(0, this.target.y - hip.y - nextPelvisY - this.uphillAdvance.y)
    if (nextX * nextX + nextY * nextY + nextZ * nextZ > lengthSq) foot.release()
  }

  private solveLeg(rig: ReyMotionRig, leg: Leg, foot: ReyGaitFoot, localPose: FootPose,
    board: number, glide: number, onFoot: boolean): void {
    const side = foot.side
    leg.toes.rotation.x = !onFoot || foot.planted ? 0 : .26 * (1 - board) * Math.sin(foot.phase * Math.PI) ** 2
    if (onFoot) {
      localPose.point.copy(foot.sole.point).sub(this.rootPosition).applyQuaternion(this.inverseRoot)
      localPose.up.copy(foot.sole.normal).applyQuaternion(this.inverseRoot)
      localPose.facing.copy(foot.facing).applyQuaternion(this.inverseRoot)
    }
    this.sole.copy(localPose.point)
      .lerp(this.target.set(side * 0.16, -REY_REST_HEIGHT + 0.18 + glide * 0.12, -0.16 + glide * 0.27), 1 - this.groundWeight)
    this.up.copy(localPose.up).lerp(UP, 1 - this.groundWeight)
    // The deck centreline carries both soles, longitudinally staggered and angled across the board.
    this.deck.set(side * 0.033, REY_BOARD_CAMBER, -side * 0.31)
      .applyQuaternion(rig.boardAnchor.quaternion).add(rig.boardAnchor.position)
    this.sole.lerp(this.deck, board)
    this.up.lerp(this.right.copy(UP).applyQuaternion(rig.boardAnchor.quaternion), board).normalize()
    const footYaw = 1.12 - side * 0.16
    this.forward.copy(localPose.facing).lerp(this.right.set(0, 0, -1), 1 - this.groundWeight)
    this.right.set(-Math.sin(footYaw), 0, -Math.cos(footYaw)).applyQuaternion(rig.boardAnchor.quaternion)
    this.forward.lerp(this.right, board).normalize()
    this.right.crossVectors(this.forward, this.up)
    if (this.right.lengthSq() < 1e-5) this.right.crossVectors(this.forward.set(0, 0, -1), this.up)
    this.right.normalize()
    this.forward.crossVectors(this.up, this.right).normalize()
    this.ankle.setFromRotationMatrix(this.basis.makeBasis(this.right, this.up, this.forward.negate()))
    this.target.set(0, SOLE_Y, SOLE_Z).applyQuaternion(this.ankle)
    this.target.copy(this.sole.sub(this.target)).sub(rig.pelvis.position).applyQuaternion(this.inversePelvis).sub(leg.hip.position)

    // Cosine rule for the knee, with a bend pole pointing forward in the pelvis frame.
    const thigh = leg.knee.position.length()
    const shin = leg.ankle.position.length()
    // An abrupt ledge or pivot can still exhaust reach before a step can clear it.
    const length = this.target.length()
    if (foot.planted && length >= thigh + shin - 0.001) foot.release()
    if (length > 1e-5) this.target.multiplyScalar(1 / length)
    else this.target.copy(DOWN)
    const reach = Math.max(Math.abs(thigh - shin) + 0.001, Math.min(thigh + shin - 0.001, length))
    this.bend.set(side * board * 0.24, 0, -1)
    this.bend.addScaledVector(this.target, -this.bend.dot(this.target))
    if (this.bend.lengthSq() < 1e-5) this.bend.crossVectors(this.target, this.right.set(1, 0, 0))
    this.bend.normalize()
    const along = (thigh * thigh - shin * shin + reach * reach) / (2 * reach)
    this.knee.copy(this.target).multiplyScalar(along).addScaledVector(this.bend, Math.sqrt(Math.max(0, thigh * thigh - along * along)))
    this.jointDirection.copy(this.target).multiplyScalar(reach).sub(this.knee).normalize()
    this.upper.setFromUnitVectors(DOWN, this.knee.normalize())
    this.lower.setFromUnitVectors(DOWN, this.jointDirection)
    leg.hip.quaternion.copy(this.upper)
    leg.knee.quaternion.copy(this.upper.invert()).multiply(this.lower)
    leg.ankle.quaternion.copy(this.lower.invert()).multiply(this.inversePelvis).multiply(this.ankle)
  }
}
