
import { Matrix4, Object3D, Quaternion, Vector3 } from 'three/webgpu'
import type { ReyPoseInput } from './ReyRig'
import { REY_BOARD_Y, REY_BOARD_CAMBER } from './boardContact'
import { ReyFootGait, type ReyGroundContact, type ReyTerrainProbe } from './footGait'
import { REY_REST_HEIGHT } from './params'

export type { ReyGroundContact, ReyTerrainProbe } from './footGait'

export interface ReyMotionInput {
  readonly terrain?: ReyTerrainProbe
  readonly root?: Object3D
  readonly boardActive?: boolean
  /** True when the interpolated root already carries Rapier's board bank. */
  readonly physicalBank?: boolean
  readonly reset?: boolean
}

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
const DOWN = new Vector3(0, -1, 0)
const UP = new Vector3(0, 1, 0)
const mix = (a: number, b: number, t: number) => a + (b - a) * t

/** Procedural poses for the existing two-joint legs. The rig retains mesh and secondary motion ownership. */
export class ReyMotion {
  private readonly gait = new ReyFootGait()
  private readonly pose: ReyMotionPose = { gaitPhase: 0, boardBlend: 0, bankRad: 0, crouch: 0, grounded: false }
  private groundWeight = 0
  private strideWeight = 0
  private headYaw = 0
  private readonly rootPosition = new Vector3()
  private readonly rootScale = new Vector3()
  private readonly rootRotation = new Quaternion()
  private readonly inverseRoot = new Quaternion()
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

  update(p: ReyPoseInput & ReyMotionInput, rig: ReyMotionRig): Readonly<ReyMotionPose> {
    const dt = Number.isFinite(p.dt) ? Math.max(0, Math.min(p.dt, 0.1)) : 0
    const board = Math.max(0, Math.min(1, p.boardBlend))
    const blend = board * board * (3 - 2 * board)
    const grounded = p.grounded && (p.boardActive || p.verticalSpeed < 3)
    const root = p.root ?? rig.object
    root.updateWorldMatrix(true, false)
    root.matrixWorld.decompose(this.rootPosition, this.rootRotation, this.rootScale)
    this.inverseRoot.copy(this.rootRotation).invert()
    if (p.reset) this.gait.reset()
    if (grounded && board < 0.98) this.gait.update(dt, this.rootPosition, this.rootRotation, p.terrain)
    else this.gait.reset()
    this.groundWeight = p.reset ? Number(grounded) : mix(this.groundWeight, Number(grounded), 1 - Math.exp(-24 * dt))
    this.strideWeight = mix(this.strideWeight, Math.min(1, p.speed / 4) * Number(grounded), 1 - Math.exp(-12 * dt))

    const phase = this.gait.phase
    const swing = Math.sin(phase) * this.strideWeight * (1 - blend)
    const stanceYaw = blend * 0.98
    const carve = blend * p.bankRad
    const steer = Math.max(-1, Math.min(1, p.steer))
    const glide = p.glideBlend * (1 - blend)
    rig.boardAnchor.position.set(0, REY_BOARD_Y, 0)
    rig.boardAnchor.rotation.set(0, 0, p.physicalBank ? 0 : -carve)

    // Lower the pelvis into reach before solving the soles. The body remains owned by physics.
    rig.pelvis.position.y = -0.047 - blend * 0.12 - p.crouch * 0.12
      - this.strideWeight * (1 - blend) * (0.11 - 0.022 * Math.abs(Math.sin(phase)))
    rig.pelvis.position.x = -carve * 0.16
    rig.pelvis.position.z = blend * 0.04 * Math.max(-1, Math.min(1, -p.verticalSpeed / 5))
    rig.pelvis.rotation.set(glide * 1.05 + (1 - blend) * Math.min(0.18, Math.max(-0.14, p.forwardSpeed * 0.016)),
      stanceYaw, -carve * 0.23 + swing * 0.036)
    this.inversePelvis.copy(rig.pelvis.quaternion).invert()

    this.solveLeg(rig, rig.leftLeg, this.gait.left.sole, this.gait.left.facing, -1, blend, glide)
    this.solveLeg(rig, rig.rightLeg, this.gait.right.sole, this.gait.right.facing, 1, blend, glide)

    const tow = p.towed ? 1 : 0
    const balance = blend * (1 - tow * 0.6)
    const armX = -tow * 1.15 - glide * 0.35
    const armZ = 0.14 + balance * 0.76 + glide * 1.15
    const elbow = -0.22 - Math.abs(swing) * 0.35 - tow * 0.35 - blend * 0.28
    rig.leftArm.shoulder.rotation.set(armX - swing * 0.58 + blend * steer * 0.22, 0, -armZ)
    rig.rightArm.shoulder.rotation.set(armX + swing * 0.58 - blend * steer * 0.22, 0, armZ)
    rig.leftArm.elbow.rotation.set(elbow, 0, 0)
    rig.rightArm.elbow.rotation.set(elbow, 0, 0)
    this.headYaw = mix(this.headYaw, -stanceYaw * 0.86 - steer * 0.32, 1 - Math.exp(-9 * dt))
    rig.head.rotation.set(-glide * 0.78, this.headYaw, carve * 0.3)

    this.pose.gaitPhase = phase
    this.pose.boardBlend = blend
    this.pose.bankRad = p.bankRad
    this.pose.crouch = p.crouch
    this.pose.grounded = grounded
    return this.pose
  }

  private solveLeg(rig: ReyMotionRig, leg: Leg, planted: ReyGroundContact, facing: Vector3, side: -1 | 1, board: number, glide: number): void {
    this.sole.copy(planted.point).sub(this.rootPosition).applyQuaternion(this.inverseRoot)
    // Mix to a tucked leg airborne. In stance, the normal and centre of the sole are world contacts.
    this.sole.lerp(this.target.set(side * 0.16, -REY_REST_HEIGHT + 0.18 + glide * 0.12, -0.16 + glide * 0.27), 1 - this.groundWeight)
    this.up.copy(planted.normal).applyQuaternion(this.inverseRoot).lerp(UP, 1 - this.groundWeight)
    // The deck centreline carries both soles, longitudinally staggered and angled across the board.
    this.deck.set(side * 0.033, REY_BOARD_CAMBER, -side * 0.31)
      .applyQuaternion(rig.boardAnchor.quaternion).add(rig.boardAnchor.position)
    this.sole.lerp(this.deck, board)
    this.up.lerp(this.right.copy(UP).applyQuaternion(rig.boardAnchor.quaternion), board).normalize()
    const footYaw = 1.12 - side * 0.16
    this.forward.copy(facing).applyQuaternion(this.inverseRoot).lerp(this.right.set(0, 0, -1), 1 - this.groundWeight)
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
    const length = this.target.length()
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
