
import { MathUtils, Matrix4, Object3D, Quaternion, Vector3 } from 'three/webgpu'
import type { ReyPoseInput } from './ReyRig'
import { CUSHION_TOP, type NpcContact } from '../../world/npcContact'
import { REY_BOARD_Y, REY_BOARD_CAMBER } from './boardContact'
import { projectPole } from './contactIK'
import { ReyFootGait, type ReyGaitFoot, type ReyTerrainProbe } from './footGait'
import { REY_REST_HEIGHT, REY_SHOULDER_Y } from './params'

export type { ReyGroundContact, ReyTerrainProbe } from './footGait'

export interface ReyMotionInput {
  /** Sustained low stance on foot, separate from a board load or impact. */
  readonly duck?: number
  readonly nearWall?: boolean
  readonly terrain?: ReyTerrainProbe
  readonly root?: Object3D
  readonly boardActive?: boolean
  /** Optional live deck transform when carried away from the normal board anchor. */
  readonly clothBoard?: Object3D
  /**
   * The overhead glider (#1753). `swing` runs 0 with the board at the boots to 1 with it held
   * overhead; `bankRad` and `pitchRad` are the wing's own roll and nose-up pitch. The cape
   * hangs in the wing's lee, so it streams behind the back and stays below the raised arms.
   */
  readonly glider?: Readonly<{ deployed: boolean; swing: number; bankRad: number; pitchRad: number }>
  /**
   * The air tuck on the board, 0 to 1 (#1753): hips down onto the heels, chest over the knees
   * and the arms drawn in, while the board flips or spins.
   */
  readonly tuck?: number
  /** True when the interpolated root already carries Rapier's board bank. */
  readonly physicalBank?: boolean
  readonly reset?: boolean
  /** The lower body is buoyant and cannot hold a terrain plant. */
  readonly swimming?: boolean
  /** World-space direction from the rider toward the grapple anchor. */
  readonly towDirection?: Readonly<Vector3>
  /** True while the rider waves (#889): the right arm goes up and sways until this is false. */
  readonly waving?: boolean
  /** World position of the cushion base, once the carrier releases it. */
  readonly cushion?: Readonly<Vector3>
  /** Blend into a cross-legged hearth seat. */
  readonly hearth?: number
  /** Includes the walk and turn before the face-to-face gesture starts. */
  readonly greeting?: boolean
  /** Smooth 0..1 face-to-face Yeti greeting gesture blend (#1672). */
  readonly greet?: number
  /** Monotonic seconds in social greeting/hearth state for rhythmic sway and warm gestures. */
  readonly socialClock?: number
}

/**
 * The wave (#889). Arms hang along -Y and a positive roll lifts the right arm out to the side,
 * so WAVE_RAISE radians puts the hand above the shoulder. The arm sways WAVE_SWAY either side
 * of that, WAVE_RATE radians a second, with the elbow bent a little toward the front.
 */
const WAVE_RAISE = 2.45, WAVE_SWAY = 0.3, WAVE_RATE = 15, WAVE_ELBOW = 0.4, WAVE_PITCH = -0.12

interface Leg {
  readonly hip: Object3D
  readonly knee: Object3D
  readonly ankle: Object3D
}

interface Arm {
  readonly shoulder: Object3D
  readonly elbow: Object3D
}

export interface ReyMotionRig {
  readonly object: Object3D
  readonly pelvis: Object3D
  readonly torso: Object3D
  readonly head: Object3D
  readonly boardAnchor: Object3D
  readonly leftLeg: Leg
  readonly rightLeg: Leg
  readonly leftArm: Arm
  readonly rightArm: Arm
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

class FootPose {
  readonly point = new Vector3()
  readonly up = new Vector3(0, 1, 0)
  readonly facing = new Vector3(0, 0, -1)
}

/** Procedural poses for the existing two-joint legs. The rig retains mesh and secondary motion ownership. */
export class ReyMotion {
  private readonly gait = new ReyFootGait()
  /** Boots that have come down so far, for the footstep sound (#883). */
  get footfalls(): number { return this.gait.footfalls }
  /** Where the newest of them landed, for the print it leaves (#887). */
  get footfall(): ReyFootGait['footfall'] { return this.gait.footfall }
  /** The boarding pose drives both soles directly, outside the stride cycle. */
  recordLanding(side: -1 | 1, point: Vector3, facing: Vector3): void {
    this.gait.footfalls++
    this.gait.footfall.side = side
    this.gait.footfall.point.copy(point)
    this.gait.footfall.facing.copy(facing)
  }
  private readonly pose: ReyMotionPose = { gaitPhase: 0, boardBlend: 0, bankRad: 0, crouch: 0, grounded: false }
  private readonly leftFoot = new FootPose()
  private readonly rightFoot = new FootPose()
  private pelvisDrop = 0
  private groundWeight = 0
  private strideWeight = 0
  private headYaw = 0
  private clock = 0
  private pace = 0
  private turn = 0
  private airborne = 0
  private flightArc = 0
  private landing = 0
  private descent = 0
  private launch = 0
  private readonly roll = new Quaternion()
  private readonly edge = new Vector3()
  private guard = 0
  private climbing = 0
  private climbTime = 0
  private grab = 0
  private tucked = 0
  /** How far the right arm has gone from its own pose into the wave, 0 to 1, and the wave's clock. */
  private waveWeight = 0
  private waveClock = 0
  private readonly rootPosition = new Vector3()
  private readonly seatOffset = new Vector3()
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
  private readonly parentFrame = new Quaternion()
  private readonly riderToParent = new Quaternion()

  update(p: ReyPoseInput & ReyMotionInput, rig: ReyMotionRig, contact?: NpcContact): Readonly<ReyMotionPose> {
    const dt = Number.isFinite(p.dt) ? Math.max(0, Math.min(p.dt, 0.1)) : 0
    const speed = Number.isFinite(p.speed) ? Math.max(0, p.speed) : 0
    const forwardSpeed = Number.isFinite(p.forwardSpeed) ? p.forwardSpeed : 0
    const lateralSpeed = Number.isFinite(p.lateralSpeed) ? p.lateralSpeed : 0
    const verticalSpeed = Number.isFinite(p.verticalSpeed) ? p.verticalSpeed : 0
    const bankRad = Number.isFinite(p.bankRad) ? p.bankRad : 0
    const crouch = Number.isFinite(p.crouch) ? Math.max(0, Math.min(1, p.crouch)) : 0
    const board = Math.max(0, Math.min(1, Number.isFinite(p.boardBlend) ? p.boardBlend : 0))
    const blend = board * board * (3 - 2 * board)
    this.climbTime = p.climb?.time ?? 0
    const t = this.climbTime, ease = MathUtils.smoothstep
    this.climbing = ease(t, 0, .14) * (1 - ease(t, 1.25, 1.63))
    const brace = p.nearWall || p.climb && t < .2 ? 1 : 0
    this.guard = p.reset ? brace : mix(this.guard, brace, 1 - Math.exp(-(brace ? 39 : 16) * dt))
    const grounded = (p.grounded || t > 1.29) && !p.swimming && (p.boardActive || verticalSpeed < 3)
    const onFoot = grounded && board < 0.98
    const root = p.root ?? rig.object
    root.updateWorldMatrix(true, false)
    root.matrixWorld.decompose(this.rootPosition, this.rootRotation, this.rootScale)
    this.inverseRoot.copy(this.rootRotation).invert()
    if (p.reset) this.gait.reset()
    if (onFoot) {
      // The capsule stops at arm's length. Solve the last two steps relative
      // to the drawn hips. Only the vertical lift should carry both boots.
      const hug = contact?.hug ?? 0
      if (contact && hug) {
        this.rootPosition.x += contact.embrace.x
        this.rootPosition.z += contact.embrace.z
      }
      this.gait.update(dt, speed, this.rootPosition, this.rootRotation, p.terrain, forwardSpeed, lateralSpeed,
        p.greeting, contact)
      this.groundWeight = 1
    } else {
      this.gait.reset()
      // On takeoff, carry the last pose in the rider frame. Old world contacts are invalid.
      this.groundWeight = p.reset ? 0 : this.groundWeight * Math.exp(-16 * dt)
    }
    this.strideWeight = mix(this.strideWeight, Math.min(1, speed / 1.65) * Number(onFoot), p.reset ? 1 : 1 - Math.exp(-12 * dt))

    const phase = this.gait.phase
    const stride = this.strideWeight * (1 - blend)
    const run = this.gait.runBlend
    const swing = Math.cos(phase + .65 * run) * stride
    // Elbows trail the shoulder reversal. The hands stay loose through mid-stride.
    const follow = Math.sin(phase + .65 * run) * stride
    const twist = Math.sin(phase) * stride
    const stanceYaw = blend * 0.98
    const carve = blend * bankRad
    const steer = Math.max(-1, Math.min(1, Number.isFinite(p.steer) ? p.steer : 0))
    const glide = Math.max(0, Math.min(1, Number.isFinite(p.glideBlend) ? p.glideBlend : 0)) * (1 - blend)
    this.clock += dt
    const free = (1 - blend) * (1 - glide) * Number(!p.towed && !p.swimming)
    this.turn = mix(this.turn, steer, p.reset ? 1 : 1 - Math.exp(-13 * dt))
    this.pace = mix(this.pace, speed, p.reset ? 1 : 1 - Math.exp(-6 * dt))
    this.airborne = mix(this.airborne, Number(!grounded), p.reset ? 1 : 1 - Math.exp(-15 * dt))
    const drive = free * Math.max(-1, Math.min(1, (speed - this.pace) / 4))
    const bank = this.turn * free
    const duck = free * (p.duck ?? 0)
    const air = free * this.airborne
    // Carry the knee up on launch. Open both hands and reach down with
    // the boots as vertical momentum reverses, even on an unplanned fall.
    this.flightArc = air * Math.tanh(verticalSpeed / 4)
    const idle = free * (1 - this.strideWeight) * (1 - this.airborne)
    const hearth = free * MathUtils.clamp(Number.isFinite(p.hearth) ? p.hearth! : 0, 0, 1) * (1 - this.strideWeight) * (1 - this.airborne)
    const greet = free * MathUtils.clamp(Number.isFinite(p.greet) ? p.greet! : 0, 0, 1) * (1 - this.airborne)
    const socialClock = Number.isFinite(p.socialClock) ? p.socialClock! : this.clock
    const hearthSway = hearth * Math.sin(socialClock * 1.15)
    const hearthBreath = hearth * Math.sin(socialClock * 2.15)
    const breath = idle * Math.sin(2.32 * this.clock + .48 * Math.sin(.91 * this.clock))
    // Settle over a boot for several breaths before shifting to the other.
    const balance = idle * (p.greeting || contact ? .25 : 1 - hearth * .8) * Math.tanh(2.8 * Math.sin(.84 * this.clock + .55 * Math.cos(this.clock * .51)))
    if (p.reset || !free) this.descent = this.landing = this.launch = 0
    if (grounded && this.descent > 0) this.landing = this.descent
    this.descent = grounded ? 0 : free * Math.min(1, Math.max(0, -verticalSpeed / 7))
    this.landing *= Math.exp(-8 * dt)
    this.launch = mix(this.launch, !grounded && verticalSpeed > 0 ? air : 0, 1 - Math.exp(-18 * dt))
    // The input pulse compresses the legs as the impulse fires. Let the
    // trailing ankle extend before both knees recover for the apex.
    const extension = this.launch * Math.max(0, this.flightArc)
    const absorb = free * Math.max(this.landing, grounded ? crouch : 0)
    const support = -Math.sin(phase + .32 + .72 * run) * stride
    const push = Math.sin(phase - .38 + .5 * run) ** 2
    rig.boardAnchor.position.set(0, REY_BOARD_Y, 0)
    rig.boardAnchor.rotation.set(0, 0, p.physicalBank ? 0 : -carve)

    // Lower the pelvis into reach before solving the soles. The body remains owned by physics.
    // Keep some knee travel in reserve even at speed. Lean into the nose
    // and draw the hips back over the deck rather than hinging at the feet.
    const load = blend * Math.min(1, speed / 10 + Math.abs(carve) * 0.75)
    const boardLean = blend * 0.14 + load * 0.18
    const slope = Math.min(this.gait.left.sole.normal.y, this.gait.right.sole.normal.y)
    const rise = .038 * (1 - run) * Math.max(0, Math.min(1, (slope - .90) * 10))
    rig.pelvis.position.y = -0.047 - blend * 0.16 - load * 0.065 - crouch * 0.095
      - stride * (.083 - rise + .023 * run - (.035 + .053 * run) * push)
      - idle * .032 + .024 * Math.abs(balance) - .046 * Math.abs(drive) - .03 * Math.abs(bank)
      + extension * .052 - .046 * absorb - .42 * duck
    rig.pelvis.position.x = -carve * .16 + support * (.042 - .025 * run) + balance * .087 + bank * .038 + hearthSway * .026
    rig.pelvis.position.z = boardLean * .21 + idle * .033 + balance * .047 + absorb * .05 + hearth * .065 + blend * .04 * Math.max(-1, Math.min(1, -verticalSpeed / 5))
    const walkLean = (1 - blend) * (1 - glide) * Math.min(.19, Math.max(-.1, forwardSpeed * (.009 + .028 * run)))
    const sprintLean = .17 * run * stride * free
    const hips = -.115 * swing - .14 * idle * (1 - hearth) - .055 * balance + .11 * bank
    rig.pelvis.position.z += .115 * duck
    rig.pelvis.rotation.set(-boardLean - glide * 1.05 - walkLean * .54 - hearth * .12,
      stanceYaw + hips + hearthSway * .04, -carve * .23 + support * .078 - bank * .11 + .126 * balance + hearthSway * .035)
    // Counter-rotate the shoulder girdle, then let the neck stabilize the gaze.
    const chest = swing * (.22 + .095 * run) - follow * .046 - bank * .29 + idle * (1 - hearth) * .16 + balance * .165 + hearthSway * .055
    rig.torso.rotation.set(-walkLean * .88 - sprintLean - drive * .15 - crouch * free * .14 - .74 * duck
        - idle * .199 * (1 - hearth) + breath * .031 - absorb * .14 - air * .105 - hearth * .035 - greet * .075 + hearthBreath * .022,
      chest, -support * .115 - bank * .14 - balance * .205 + hearthSway * .042)
    if (onFoot && (p.greeting || contact)) {
      // Look up at the greeter without folding into the idle slouch as
      // speed drops. Keep the shoulder counter-swing and weight transfer.
      rig.pelvis.rotation.x = -walkLean * .3
      rig.torso.rotation.x = -.035 - walkLean * .4 + breath * .015
    }
    const shoulderY = REY_SHOULDER_Y - idle * .018 + breath * .004
    rig.leftArm.shoulder.position.y = shoulderY + balance * .007
    rig.rightArm.shoulder.position.y = shoulderY - balance * .007
    const grab = this.grab = Number.isFinite(p.grab) ? MathUtils.clamp(p.grab!, 0, 1) : 0
    if (grab) {
      // Load the rear hip and bow diagonally between the knees. Solve
      // the boots against the original board after changing the pelvis.
      rig.pelvis.position.lerp(this.target.set(.055, -.547, -.005), grab)
      rig.pelvis.rotation.x = mix(rig.pelvis.rotation.x, -.27, grab)
      rig.torso.rotation.set(mix(rig.torso.rotation.x, -1.07, grab),
        mix(rig.torso.rotation.y, -.22, grab), mix(rig.torso.rotation.z, .77, grab))
    }
    // The tuck folds what the grab has not already folded.
    const tucked = this.tucked = (Number.isFinite(p.tuck) ? MathUtils.clamp(p.tuck!, 0, 1) : 0) * blend * (1 - grab)
    if (tucked) {
      rig.pelvis.position.y = mix(rig.pelvis.position.y, -.5, tucked)
      rig.pelvis.position.z = mix(rig.pelvis.position.z, .03, tucked)
      rig.pelvis.rotation.x = mix(rig.pelvis.rotation.x, -.3, tucked)
      rig.torso.rotation.x = mix(rig.torso.rotation.x, -.86, tucked)
    }
    if (p.climb) {
      const pull = ease(t, .32, .93)
      const push = ease(t, 1.045, 1.38)
      const tuck = pull * (1 - push)
      const weight = this.climbing
      this.edge.copy(p.climb.lip).sub(this.rootPosition).applyQuaternion(this.inverseRoot)
      rig.pelvis.position.lerp(this.target.set(-.065 * tuck, -.04 - .59 * tuck, .055 - .12 * tuck), weight)
      rig.pelvis.rotation.set(mix(rig.pelvis.rotation.x, -.20 * tuck, weight),
        mix(rig.pelvis.rotation.y, .15 * tuck, weight), mix(rig.pelvis.rotation.z, .1 * tuck, weight))
      rig.torso.rotation.set(mix(rig.torso.rotation.x, -.17 - 1.02 * tuck * ease(t, .39, .85), weight),
        mix(rig.torso.rotation.y, -.18 * tuck, weight), mix(rig.torso.rotation.z, -.08 * tuck, weight))
    }
    this.inversePelvis.copy(rig.pelvis.quaternion).invert()
    // Follow the lower support gradually. The exact reach check below
    // still catches an abrupt drop before the smoothing can catch up.
    const supportY = this.rootPosition.y - REY_REST_HEIGHT
    const drop = onFoot && !board && !p.climb ? Math.min(.24, Math.max(0,
      this.gait.left.planted ? supportY - this.gait.left.sole.point.y : 0,
      this.gait.right.planted ? supportY - this.gait.right.sole.point.y : 0)) : 0
    this.pelvisDrop = mix(this.pelvisDrop, drop, p.reset || !onFoot ? 1 : 1 - Math.exp(-14 * dt))
    if (onFoot && board === 0) {
      if (!p.climb) rig.pelvis.position.y -= Math.min(this.pelvisDrop, Math.max(0, rig.pelvis.position.y - MIN_PELVIS_Y))
      // Forecast a short segment of the measured climb while the planted foot eases into swing.
      const step = this.gait.rootStep
      const travel = Math.hypot(step.x, step.z)
      const advance = step.y > 0 && travel > 0.001 ? Math.min(2, TOE_OFF_LOOKAHEAD / travel) : 0
      this.uphillAdvance.copy(step).multiplyScalar(advance).applyQuaternion(this.inverseRoot)
      const shortStep = 2 * travel < TOE_OFF_LOOKAHEAD
      this.lowerToContact(rig, rig.leftLeg, this.gait.left, shortStep && this.gait.right.blendingFromIdle)
      this.lowerToContact(rig, rig.rightLeg, this.gait.right, shortStep && this.gait.left.blendingFromIdle)
    }

    const offset = this.seatOffset.set(0, 0, 0)
    if (hearth && p.cushion) {
      // The centre tuft is the contact point, even on a tilted root.
      offset.subVectors(p.cushion, this.rootPosition)
      offset.y += CUSHION_TOP + .149
      offset.applyQuaternion(this.inverseRoot)
    }
    const seatY = p.cushion ? offset.y - .149 : -REY_REST_HEIGHT
    if (hearth) {
      // The suit extends .149 m below the pelvis. Let the centre tuft
      // carry the weight while the ribs and head continue to breathe.
      rig.pelvis.position.y = mix(rig.pelvis.position.y, seatY + .149, hearth)
      rig.pelvis.position.x = mix(rig.pelvis.position.x, offset.x, hearth)
      rig.pelvis.position.z = mix(rig.pelvis.position.z, p.cushion ? offset.z : .044, hearth)
    }
    this.solveLeg(rig, rig.leftLeg, this.gait.left, this.leftFoot, blend, glide, onFoot, hearth, seatY)
    this.solveLeg(rig, rig.rightLeg, this.gait.right, this.rightFoot, blend, glide, onFoot, hearth, seatY)

    if (p.towed) {
      this.aim.set(0, 0, -1)
      if (p.towDirection && Number.isFinite(p.towDirection.x) && Number.isFinite(p.towDirection.y) && Number.isFinite(p.towDirection.z)) {
        this.aim.copy(p.towDirection).applyQuaternion(this.inverseRoot)
      }
      // Keep the hands in front of the rider while reaching across toward a side anchor.
      this.aim.z = Math.min(-0.22, this.aim.z)
      if (this.aim.lengthSq() < 1e-8) this.aim.set(0, 0, -1)
      else this.aim.normalize()
      this.reach(rig.leftArm, -1)
      this.reach(rig.rightArm, 1, grab)
    } else {
      const strafe = lateralSpeed / Math.max(1, speed)
      const longitudinal = forwardSpeed / Math.max(1, speed)
      const armSwing = (swing + .13 * follow) * longitudinal * (.34 + run * .65) + air * .58 + .44 * this.flightArc + .051 * balance
      const armX = (1 - blend) * .07 + glide * .35 - stride * (.14 + .17 * run) - drive * .21 - breath * .028 + idle * .023 - absorb * .27 + air * .18
      const armZ = .14 - .075 * idle + .26 * absorb + .66 * air - .31 * this.flightArc + .19 * Math.abs(bank) + blend * 0.94 + load * 0.29 + glide * 1.15 + Math.abs(strafe) * this.strideWeight * 0.16
      // Arms extend along -Y. Positive pitch swings the hands toward -Z.
      const elbow = .22 + .355 * idle + .18 * absorb + stride * (.14 + run * 1.06) + blend * .28 + air * .52 + .27 * this.flightArc
      rig.leftArm.shoulder.rotation.set(armX - armSwing + blend * steer * 0.22, 0, -armZ + twist * strafe * 0.12)
      rig.rightArm.shoulder.rotation.set(armX + armSwing - blend * steer * 0.22, 0, armZ + twist * strafe * 0.12)
      rig.leftArm.elbow.rotation.set(elbow - .21 * armSwing + .16 * follow - .05 * balance, 0, 0)
      rig.rightArm.elbow.rotation.set(elbow + .21 * armSwing - .16 * follow + .05 * balance, 0, 0)
      if (tucked) {
        // Arms round the knees. Positive pitch swings the hands forward.
        for (const arm of [rig.leftArm, rig.rightArm]) {
          const side = arm === rig.leftArm ? -1 : 1
          arm.shoulder.rotation.x = mix(arm.shoulder.rotation.x, .95, tucked)
          arm.shoulder.rotation.z = mix(arm.shoulder.rotation.z, side * .22, tucked)
          arm.elbow.rotation.x = mix(arm.elbow.rotation.x, 1.35, tucked)
        }
      }
      if (this.guard > .001) {
        for (const arm of [rig.leftArm, rig.rightArm]) {
          arm.shoulder.rotation.x = mix(arm.shoulder.rotation.x, -.2, this.guard)
          arm.elbow.rotation.x = mix(arm.elbow.rotation.x, 2.47, this.guard)
        }
      }
      // Warm campfire hand-warming pose (#1673): both hands held out toward the flames with soft rubbing rhythm.
      if (hearth > 0.003) {
        const rubL = Math.sin(socialClock * 2.35)
        const rubR = Math.sin(socialClock * 2.35 + 0.95)
        rig.leftArm.shoulder.rotation.set(
          mix(rig.leftArm.shoulder.rotation.x, 0.86 + 0.055 * rubL, hearth),
          mix(rig.leftArm.shoulder.rotation.y, 0.24, hearth),
          mix(rig.leftArm.shoulder.rotation.z, -0.14 - 0.03 * rubL, hearth),
        )
        rig.rightArm.shoulder.rotation.set(
          mix(rig.rightArm.shoulder.rotation.x, 0.86 + 0.055 * rubR, hearth),
          mix(rig.rightArm.shoulder.rotation.y, -0.24, hearth),
          mix(rig.rightArm.shoulder.rotation.z, 0.14 + 0.03 * rubR, hearth),
        )
        rig.leftArm.elbow.rotation.x = mix(rig.leftArm.elbow.rotation.x, 0.92 + 0.08 * rubL, hearth)
        rig.rightArm.elbow.rotation.x = mix(rig.rightArm.elbow.rotation.x, 0.92 + 0.08 * rubR, hearth)
      }
      // Warm face-to-face Yeti greeting gesture (#1672): friendly raised open-palm wave + warm posture.
      if (greet > 0.003 && !p.waving) {
        const sway = Math.sin(socialClock * 7.8)
        const lift = MathUtils.smoothstep(socialClock, 0, 0.35) * (1 - 0.32 * MathUtils.smoothstep(socialClock, 2.8, 3.8))
        const gw = greet * lift
        if (gw > 0.003) {
          rig.rightArm.shoulder.rotation.set(
            mix(rig.rightArm.shoulder.rotation.x, 0.22, gw),
            mix(rig.rightArm.shoulder.rotation.y, -0.14, gw),
            mix(rig.rightArm.shoulder.rotation.z, 2.38 + 0.28 * sway, gw),
          )
          rig.rightArm.elbow.rotation.x = mix(rig.rightArm.elbow.rotation.x, 0.48 + 0.14 * Math.cos(socialClock * 7.8), gw)
        }
        rig.leftArm.shoulder.rotation.x = mix(rig.leftArm.shoulder.rotation.x, 0.24, greet * 0.65)
        rig.leftArm.elbow.rotation.x = mix(rig.leftArm.elbow.rotation.x, 0.52, greet * 0.65)
      }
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

    this.headYaw = mix(this.headYaw, -stanceYaw * 0.86 - steer * 0.32, 1 - Math.exp(-9 * dt))
    const glance = Math.sin(this.clock * 1.6 - .22)
    const curious = (idle + .64 * stride * (1 - run)) * (1 - Math.max(hearth, greet)) * Math.sign(glance) * Math.max(0, Math.abs(glance) - .75)
    const greetNod = greet * 0.13 * Math.sin(socialClock * 3.1) * (1 - MathUtils.smoothstep(socialClock, 2.6, 3.8))
    rig.head.rotation.set(boardLean * .6 - .06 + walkLean * 1.1 + sprintLean * .8 + this.flightArc * .20 + drive * .1 + .165 * idle - breath * .021 + .12 * absorb + hearth * .16 + greetNod + .55 * duck,
      this.headYaw - (chest + hips) * .8 - curious * .69, carve * .3 + bank * .15 - curious * .31 + .13 * balance + hearthSway * .04)
    if (p.towed || glide > 0) {
      if (!p.towed) {
        this.aim.set(lateralSpeed, verticalSpeed, -Math.max(0.1, forwardSpeed)).normalize()
      }
      this.right.crossVectors(this.aim, UP)
      if (this.right.lengthSq() < 1e-8) this.right.set(1, 0, 0)
      else this.right.normalize()
      this.up.crossVectors(this.right, this.aim)
      this.aimRotation.setFromRotationMatrix(this.basis.makeBasis(this.right, this.up, this.forward.copy(this.aim).negate()))
      this.aimRotation.premultiply(this.jointParentFrame(rig.head))
      rig.head.quaternion.slerp(this.aimRotation, p.towed ? 1 : glide)
    }

    if (p.climb) {
      const lift = .36 + .51 * ease(t, .27, .81) - .77 * ease(t, 1, 1.4)
      rig.head.rotation.x = mix(rig.head.rotation.x, lift, this.climbing)
      rig.head.rotation.y *= 1 - this.climbing
    }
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

  private reach(arm: Arm, side: -1 | 1, grab = 0): void {
    this.forward.copy(this.aim)
    this.forward.x -= side * 0.24
    this.forward.y -= 0.12
    if (grab > 0) this.forward.lerp(this.target.set(.16, .4, -1), grab)
    this.forward.applyQuaternion(this.jointParentFrame(arm.shoulder)).normalize()
    arm.shoulder.quaternion.setFromUnitVectors(DOWN, this.forward)
    arm.elbow.rotation.set(0.16, 0, 0)
  }

  private lowerToContact(rig: ReyMotionRig, leg: Leg, foot: ReyGaitFoot, openingSupport: boolean): void {
    if (!foot.planted && foot.takeoffPhase === undefined) return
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
    board: number, glide: number, onFoot: boolean, hearth: number, seatY: number): void {
    const side = foot.side
    if (onFoot) {
      localPose.point.copy(foot.sole.point).sub(this.rootPosition).applyQuaternion(this.inverseRoot)
      localPose.up.copy(foot.sole.normal).applyQuaternion(this.inverseRoot)
      localPose.facing.copy(foot.facing).applyQuaternion(this.inverseRoot)
    }
    const down = Math.max(0, -this.flightArc)
    const tuck = .18 + glide * .12 - side * .105 * (1 - glide) + this.flightArc * (.04 - side * .075)
      + (1 - down) * this.airborne * (1 - glide) * .065 - down * .077
    const flightReach = -.055 + side * .22 + glide * (.165 - side * .22) + this.flightArc * .09 - side * down * .12
    this.sole.copy(localPose.point)
      .lerp(this.target.set(side * .16, -REY_REST_HEIGHT + tuck, flightReach), 1 - this.groundWeight)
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
    if (!onFoot) {
      const pointToe = (1 - this.groundWeight) * (1 - board) * (1 - glide) * (.34 + side * .18) * (1 - down)
      this.ankle.multiply(this.roll.setFromAxisAngle(this.right.set(1, 0, 0), -pointToe))
    }
    if (onFoot && foot.pitch) {
      // Keep the loaded edge fixed while the rest of the sole rolls over it.
      const pitch = foot.pitch * (1 - board)
      const edge = pitch > 0 ? .103 : -.128
      this.sole.add(this.target.set(0, 0, edge).applyQuaternion(this.ankle))
      this.ankle.multiply(this.roll.setFromAxisAngle(this.right.set(1, 0, 0), pitch))
      this.sole.sub(this.target.set(0, 0, edge).applyQuaternion(this.ankle))
    }
    if (this.guard > .001) this.sole.z = mix(this.sole.z, .04, this.guard)
    if (this.climbing) {
      // Brace the left boot first. Lift it clear before swinging over
      // the edge and keep its print in place while the hips pass it.
      const lead = side < 0
      const t = this.climbTime
      const up = lead ? MathUtils.smoothstep(t, .58, .85) : MathUtils.smoothstep(t, .77, 1.15)
      const plant = lead ? MathUtils.smoothstep(t, .83, 1.04) : MathUtils.smoothstep(t, 1.08, 1.46)
      const height = this.edge.y + .13 * (1 - plant)
      this.target.set(side * .17, mix(lead ? -.60 : -.86, height, up),
        mix(lead ? -.12 : .085, this.edge.z - (lead ? .235 : .45), plant))
      this.sole.lerp(this.target, this.climbing)
      this.ankle.slerp(this.roll.setFromAxisAngle(this.right.set(1, 0, 0), -.42 * (1 - up)), this.climbing)
    }
    // Lift one boot over the other before crossing. Stagger both height
    // and depth so the shins stack without sharing a line.
    const fold = MathUtils.smoothstep(hearth, side > 0 ? .12 : 0, side > 0 ? 1 : .88)
    if (hearth) {
      const arc = Math.sin(Math.PI * fold)
      this.sole.lerp(this.target.set(this.seatOffset.x - side * .083, seatY + (side > 0 ? .145 : .029),
        this.seatOffset.z - .33 + side * .066), fold)
      this.sole.y += arc * (side > 0 ? .24 : .155)
      this.ankle.slerp(this.roll.setFromAxisAngle(this.up.set(0, 1, 0), side * 1.32), fold)
    }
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
    this.bend.set(side * (board * .24 + this.guard * 1.5), 0, -1)
    if (onFoot && board < 1) {
      // Bisect pelvis forward and the actual toe heading in pelvis space.
      const toe = this.jointDirection.set(0, 0, -1).applyQuaternion(this.ankle).applyQuaternion(this.inversePelvis)
      toe.setY(0).normalize()
      if (toe.z < .999) this.bend.addScaledVector(toe, 1 - board).normalize()
    }
    // Open the rear knee away from the forearm cupping the board.
    if (this.grab && side < 0) this.bend.lerp(this.up.set(-.72, .25, .86).applyQuaternion(this.inversePelvis), this.grab)
    if (this.climbing) {
      const lift = MathUtils.smoothstep(this.climbTime, side < 0 ? .78 : .99, side < 0 ? .92 : 1.18)
      this.bend.lerp(this.up.set(side * 1.3, 1.2 * lift, -.45 - lift).applyQuaternion(this.inversePelvis), this.climbing)
    }
    if (hearth) this.bend.lerp(this.up.set(side, .31, -.28).applyQuaternion(this.inversePelvis), hearth)
    projectPole(this.bend, this.target)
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
