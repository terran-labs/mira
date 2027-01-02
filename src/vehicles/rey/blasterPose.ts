import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import { ContactIK } from './contactIK'
import type { BlasterMode } from './laserBlaster'
import type { ReyPoseInput, ReyRig } from './ReyRig'

/** Hold duration after each shot so rapid taps stay smoothly in stance without jitter (0.45..0.65 s). */
export const BLASTER_HOLD_SECONDS = 0.56
/** Target sideways torso+pelvis blade angle in radians (~68 degrees, presenting the slimmest side profile). */
export const BLASTER_BLADE_RAD = 1.18

const UP = new Vector3(0, 1, 0)
const FORWARD = new Vector3(0, 0, -1)

// Left off-hand tactical counterbalance pose: relaxed & tucked naturally behind rear hip/ribcage (NEVER two-handed).
const OFF_SHOULDER = new Quaternion().setFromEuler(new Euler(-0.22, -0.18, -0.34, 'XYZ'))
const OFF_ELBOW = new Quaternion().setFromEuler(new Euler(0.94, 0, 0.10, 'XYZ'))
const OFF_WRIST = new Quaternion().setFromEuler(new Euler(-0.16, 0.14, 0.12, 'XYZ'))

/**
 * One-handed tactical space-gecko bladed shooting stance for Rey's compact sci-fi Nerf blaster (#2122).
 *
 * - Blades pelvis + torso ~68 degrees sideways (dominant right shoulder leading toward the shot line)
 *   so Rey presents the slimmest possible target silhouette.
 * - Aims strictly ONE-HANDED with the dominant right arm extended cleanly along the shot line
 *   (full pitch + yaw support without awkward wrist twist) plus crisp vertical/axial recoil kick.
 * - Keeps the left off-hand completely free and tucked behind the hip/ribcage as counterbalance.
 * - Aligns head/neck down the shot axis and eases smoothly back after BLASTER_HOLD_SECONDS,
 *   with instant release on climb/swim/glider/board-transition and graceful degradation while moving.
 */
export class BlasterPose {
  private readonly ik = new ContactIK()
  private readonly aimLocal = new Vector3(0, 0, -1)
  private readonly aimTorso = new Vector3(0, 0, -1)
  private readonly shotDir = new Vector3(0, 0, -1)
  private readonly refUp = new Vector3(0, 1, 0)
  private readonly toolX = new Vector3()
  private readonly toolY = new Vector3()
  private readonly toolZ = new Vector3()
  private readonly wristTarget = new Vector3()
  private readonly wristWorld = new Vector3()
  private readonly pole = new Vector3()
  private readonly basis = new Matrix4()
  private readonly invRoot = new Quaternion()
  private readonly invTorso = new Quaternion()
  private readonly toolQuat = new Quaternion()
  private readonly handInv = new Quaternion()
  private readonly prevUpper = new Quaternion()
  private readonly prevLower = new Quaternion()
  private readonly prevWrist = new Quaternion()
  private readonly tmpEuler = new Euler()
  private readonly tmpQuat = new Quaternion()

  private holdTimer = 0
  private activeAim = false
  private stanceWeight = 0
  private recoilKick = 0
  private glowPulse = 0
  private chargeLevel = 0
  private currentMode: BlasterMode = 'beam'
  private prevBoardActive: boolean | undefined

  /** Current bladed tactical stance blend (0 idle/locomotion .. 1 full tactical blade). */
  get weight(): number { return this.stanceWeight }
  /** Current shot recoil kick (0..1, decays smoothly after each bolt). */
  get recoil(): number { return this.recoilKick }
  /** Current muzzle & energy-drum glow pulse (0..1). */
  get pulse(): number { return this.glowPulse }
  /** Active laser gear mode ('beam' Plasma Tag cyan, 'red' Plasma Thunder amber). */
  get mode(): BlasterMode { return this.currentMode }
  /** Current Plasma Thunder charge level (0..1). */
  get charge(): number { return this.chargeLevel }
  /** True when aiming, charging, or within the post-shot hold window. */
  get active(): boolean { return this.activeAim || this.holdTimer > 0 || this.chargeLevel > 0 }

  reset(): void {
    this.holdTimer = 0
    this.activeAim = false
    this.stanceWeight = 0
    this.recoilKick = 0
    this.glowPulse = 0
    this.chargeLevel = 0
  }

  /** Record a live aim/charge signal (world-space unit direction optional; defaults to forward). */
  setAim(rig: ReyRig, aiming: boolean, dirWorld?: Vector3, charge = 0, mode?: BlasterMode): void {
    this.activeAim = Boolean(aiming)
    this.chargeLevel = Number.isFinite(charge) ? MathUtils.clamp(charge, 0, 1) : 0
    if (mode) this.currentMode = mode
    if (dirWorld) this.storeWorldDirection(rig, dirWorld)
  }

  /** Trigger a shot recoil kick, muzzle glow pulse, and hold timer refresh. */
  triggerShot(rig: ReyRig, dirWorld?: Vector3, red = false): void {
    this.currentMode = red ? 'red' : 'beam'
    this.holdTimer = BLASTER_HOLD_SECONDS
    this.recoilKick = 1
    this.glowPulse = 1
    if (dirWorld) this.storeWorldDirection(rig, dirWorld)
  }

  private storeWorldDirection(rig: ReyRig, dirWorld: Vector3): void {
    if (!Number.isFinite(dirWorld.x + dirWorld.y + dirWorld.z)) return
    const lenSq = dirWorld.lengthSq()
    if (lenSq < 1e-8) return
    rig.object.updateWorldMatrix(true, false)
    rig.object.getWorldQuaternion(this.invRoot).invert()
    this.aimLocal.copy(dirWorld).divideScalar(Math.sqrt(lenSq)).applyQuaternion(this.invRoot)
    if (!Number.isFinite(this.aimLocal.lengthSq()) || this.aimLocal.lengthSq() < 1e-8) {
      this.aimLocal.copy(FORWARD)
      return
    }
    this.aimLocal.normalize()
    // Keep aim within natural front-hemisphere shooting arc (~115 deg off forward) so Rey
    // never breaks his spine trying to shoot straight behind his own cape.
    if (this.aimLocal.z > 0.42) {
      const horiz = Math.hypot(this.aimLocal.x, this.aimLocal.z)
      if (horiz > 1e-5) {
        const s = Math.sqrt(Math.max(0, 1 - 0.42 * 0.42)) / horiz
        this.aimLocal.x *= s
        this.aimLocal.z = 0.42
      } else {
        this.aimLocal.set(0, 0, -1)
      }
      this.aimLocal.normalize()
    }
  }

  /** Step timers and apply the bladed one-handed stance onto the posed skeleton. */
  advance(rig: ReyRig, p: ReyPoseInput, available: boolean): void {
    const dt = Number.isFinite(p.dt) ? MathUtils.clamp(p.dt, 0, 0.1) : 0
    const boardActive = Boolean(p.boardActive)
    const boardTransition = this.prevBoardActive !== undefined && this.prevBoardActive !== boardActive
    this.prevBoardActive = boardActive

    const blocked =
      p.reset
      || !available
      || boardTransition
      || Boolean(p.swimming)
      || Boolean(p.climb)
      || Boolean(p.towed)
      || Boolean(p.waving)
      || Boolean(p.transferring)
      || (p.grab ?? 0) > 0.02
      || (p.tuck ?? 0) > 0.05
      || (p.glider ? p.glider.swing > 0.02 : p.glideBlend > 0.05)

    if (blocked) {
      this.reset()
      return
    }

    if (this.holdTimer > 0) this.holdTimer = Math.max(0, this.holdTimer - dt)
    if (this.recoilKick > 0) {
      this.recoilKick *= Math.exp(-16 * dt)
      if (this.recoilKick < 0.002) this.recoilKick = 0
    }
    if (this.glowPulse > 0) {
      this.glowPulse *= Math.exp(-11 * dt)
      if (this.glowPulse < 0.002) this.glowPulse = 0
    }

    const want = this.active ? 1 : 0
    const rate = want > this.stanceWeight ? 18 : 7.5
    this.stanceWeight = MathUtils.lerp(this.stanceWeight, want, 1 - Math.exp(-rate * dt))
    if (this.stanceWeight < 0.002 && want === 0) {
      this.stanceWeight = 0
      return
    }
    if (this.stanceWeight > 0.998 && want === 1) this.stanceWeight = 1

    this.applyPose(rig, p, this.stanceWeight, this.recoilKick)
  }

  /**
   * Immediately align torso & right arm for shot #1 when `getBlasterMuzzleWorld` is queried
   * before the next animation frame, so the bolt exits directly from the aimed nozzle tip.
   */
  solveImmediate(rig: ReyRig, p: ReyPoseInput | undefined, dirWorld?: Vector3): void {
    if (dirWorld) this.storeWorldDirection(rig, dirWorld)
    const w = Math.max(this.stanceWeight, 1)
    this.stanceWeight = w
    this.applyPose(rig, p, w, 0)
  }

  private applyPose(rig: ReyRig, p: ReyPoseInput | undefined, w: number, recoil: number): void {
    const { clamp, lerp, smoothstep } = MathUtils
    const board = clamp(p && Number.isFinite(p.boardBlend) ? p.boardBlend : 0, 0, 1)
    const speed = p && Number.isFinite(p.speed) ? Math.max(0, p.speed) : 0
    const stride = smoothstep(speed, 0.35, 2.6) * (1 - board)
    const stationaryFoot = (1 - stride) * (1 - board)

    // Horizontal aim yaw in rider space: 0 straight ahead (-Z), negative right (+X), positive left (-X).
    const aimYaw = clamp(Math.atan2(-this.aimLocal.x, -this.aimLocal.z), -1.05, 1.05)

    // --- 1. Blade pelvis + torso sideways (~68 deg) with dominant right shoulder leading ---
    if (board > 0.05) {
      // Hoverboard already blades the pelvis sideways (~0.98 rad); align upper torso cleanly.
      const wantTorsoY = clamp(aimYaw + BLASTER_BLADE_RAD - rig.pelvis.rotation.y, -0.95, 0.95)
      rig.torso.rotation.y = lerp(rig.torso.rotation.y, wantTorsoY, w)
    } else {
      // Stationary on foot: split blade across pelvis (~39 deg) + torso (~29 deg) = ~68 deg slim profile!
      // While running/walking: keep pelvis aligned with legs so stride stays natural and blade upper torso!
      const standPelvisY = clamp(aimYaw * 0.42 + 0.68, -1.25, 1.32)
      const movePelvisY = clamp(rig.pelvis.rotation.y + 0.18 + aimYaw * 0.25, -0.85, 0.95)
      const targetPelvisY = lerp(standPelvisY, movePelvisY, stride)
      rig.pelvis.rotation.y = lerp(rig.pelvis.rotation.y, targetPelvisY, w)

      const targetTorsoY = clamp(aimYaw + BLASTER_BLADE_RAD - rig.pelvis.rotation.y, -1.02, 1.08)
      rig.torso.rotation.y = lerp(rig.torso.rotation.y, targetTorsoY, w)

      // Subtle athletic settle & poise toward the leading right shoulder when planted on foot.
      rig.pelvis.position.y -= 0.032 * w * stationaryFoot
      rig.torso.rotation.x = lerp(rig.torso.rotation.x, -0.045, w * stationaryFoot * 0.55)
      rig.torso.rotation.z = lerp(rig.torso.rotation.z, -0.055, w * stationaryFoot)
    }

    // Refresh world transforms so torso-space aim & IK see the bladed chest.
    rig.object.updateMatrixWorld(true)

    // Convert rider-space aim direction & rider-up into bladed torso local space.
    rig.object.getWorldQuaternion(this.tmpQuat)
    rig.torso.getWorldQuaternion(this.invTorso).invert().multiply(this.tmpQuat)
    this.aimTorso.copy(this.aimLocal).applyQuaternion(this.invTorso).normalize()
    this.refUp.copy(UP).applyQuaternion(this.invTorso).normalize()

    // --- 2. Head & neck alignment: sight straight down the blaster line over leading shoulder ---
    const headYaw = clamp(Math.atan2(-this.aimTorso.x, -this.aimTorso.z), -1.42, 1.42)
    const headPitch = Math.asin(clamp(this.aimTorso.y, -0.75, 0.75))
    this.tmpEuler.set(headPitch, headYaw, -0.075, 'YXZ')
    this.tmpQuat.setFromEuler(this.tmpEuler)
    rig.head.quaternion.slerp(this.tmpQuat, w)

    // --- 3. Left off-hand free & tucked naturally behind hip/ribcage (NEVER two-handed!) ---
    const offWeight = w * (1 - 0.45 * stride)
    rig.leftArm.shoulder.quaternion.slerp(OFF_SHOULDER, offWeight)
    rig.leftArm.elbow.quaternion.slerp(OFF_ELBOW, offWeight)
    rig.leftArm.wrist.quaternion.slerp(OFF_WRIST, offWeight)

    // --- 4. Strictly ONE-HANDED right arm aim + snappy vertical/axial recoil kick ---
    const { shoulder, elbow, wrist } = rig.rightArm
    this.prevUpper.copy(shoulder.quaternion)
    this.prevLower.copy(elbow.quaternion)
    this.prevWrist.copy(wrist.quaternion)

    // Apply crisp upward pitch kick on shot recoil while keeping aim stable between taps.
    this.shotDir.copy(this.aimTorso)
    if (recoil > 0.001) {
      this.shotDir.addScaledVector(this.refUp, recoil * 0.20).normalize()
    }

    // Build orthonormal right-handed tool frame in torso space:
    //   tool -Y = shotDir (bore forward), tool +X = up (cooling fins/sight), tool +Z = right.
    this.toolY.copy(this.shotDir).negate()
    this.toolZ.crossVectors(this.shotDir, this.refUp)
    if (this.toolZ.lengthSq() < 1e-6) {
      // Aiming straight up or down: fall back cleanly to torso +X/+Z.
      this.toolZ.crossVectors(this.shotDir, FORWARD)
      if (this.toolZ.lengthSq() < 1e-6) this.toolZ.set(1, 0, 0)
    }
    this.toolZ.normalize()
    this.toolX.crossVectors(this.toolY, this.toolZ).normalize()
    this.basis.makeBasis(this.toolX, this.toolY, this.toolZ)
    this.toolQuat.setFromRotationMatrix(this.basis)

    // Extended athletic one-handed shooting reach (slight natural elbow bend + axial/vertical recoil kick).
    const maxReach = elbow.position.length() + Math.abs(wrist.position.y) - 0.008
    const targetReach = Math.min(maxReach, 0.452 - 0.034 * recoil)
    this.wristTarget
      .copy(shoulder.position)
      .addScaledVector(this.aimTorso, targetReach)
      .addScaledVector(this.refUp, 0.012 + 0.028 * recoil)

    // Keep the wrist comfortably outside the chest envelope even on extreme cross-body angles.
    const fromShoulder = this.wristWorld.subVectors(this.wristTarget, shoulder.position)
    const dist = fromShoulder.length()
    if (dist > maxReach) {
      this.wristTarget.copy(shoulder.position).addScaledVector(fromShoulder, maxReach / dist)
    }

    // Solve two-bone IK in torso space with natural down-and-out elbow pole.
    rig.torso.localToWorld(this.wristWorld.copy(this.wristTarget))
    this.pole.set(0.52, -0.82, 0.24)
    this.ik.solve(shoulder, elbow, this.wristWorld, this.pole, -wrist.position.y)

    // Orient wrist so the blaster bore (-Y) aligns cleanly with shotDir without awkward wrist twist.
    this.handInv.multiplyQuaternions(shoulder.quaternion, elbow.quaternion).invert()
    wrist.quaternion.copy(this.handInv).multiply(this.toolQuat)

    if (w < 1) {
      shoulder.quaternion.slerpQuaternions(this.prevUpper, shoulder.quaternion, w)
      elbow.quaternion.slerpQuaternions(this.prevLower, elbow.quaternion, w)
      wrist.quaternion.slerpQuaternions(this.prevWrist, wrist.quaternion, w)
    }
    rig.object.updateMatrixWorld(true)
  }
}
