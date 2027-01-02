import { MathUtils, Quaternion, Vector3 } from 'three/webgpu'
import { BRACE, MUZZLE, PALM } from './axialGrapple'
import { ContactIK } from './contactIK'
import type { ReyPoseInput, ReyRig } from './ReyRig'

const FORWARD = new Vector3(0, 0, -1)
// Tool X points up, Y back and Z right. Oppose the palms about the bore.
const LEVEL = new Quaternion(.5, .5, .5, .5)
const OPPOSE = new Quaternion(0, 1, 0, 0)
const LEFT_CUFF = BRACE.clone().sub(PALM.clone().applyQuaternion(OPPOSE))
const RIGHT_CUFF = PALM.clone().negate()

type Arm = ReyRig['leftArm']

/** Pose only. No impulses or changes to the character controller.
 * Work in chest space so the elbow poles roll with the rider. */
export class GrapplePose {
  private readonly ik = new ContactIK()
  private readonly anchor = new Vector3()
  private readonly direction = new Vector3()
  private readonly centre = new Vector3()
  private readonly cuff = new Vector3()
  private readonly pole = new Vector3()
  private readonly turn = new Quaternion()
  private readonly hand = new Quaternion()
  private readonly upper = new Quaternion()
  private readonly lower = new Quaternion()
  private readonly wrist = new Quaternion()
  private readonly heldUpper = new Quaternion()
  private readonly heldLower = new Quaternion()
  private readonly heldWrist = new Quaternion()
  private demand = 0
  private lift = 0
  private progress = 0
  private weight = 0
  load = 0

  get supportGrip() { return MathUtils.smoothstep(this.weight, .55, .98) }

  /** Advance once per animation frame. The reticle, traversal and cord may all
   * query the muzzle in that frame. If the cord vanishes, finish the release. */
  advance(rig: ReyRig, p: ReyPoseInput, available: boolean) {
    const arm = rig.leftArm
    const dt = Number.isFinite(p.dt) ? MathUtils.clamp(p.dt, 0, .1) : 0
    if (p.reset || !available || p.grab) this.progress = this.demand = 0
    this.progress += MathUtils.clamp(this.demand - this.progress, -dt * 4, dt * 5)
    this.weight = MathUtils.smoothstep(this.progress, 0, 1)
    this.demand = this.load = 0
    if (!this.weight) return
    rig.torso.rotation.x -= this.weight * (.075 - .12 * this.lift)
    arm.shoulder.position.y += this.weight * (.018 + .023 * this.lift)
    rig.rightArm.shoulder.position.y += this.weight * .026 * this.lift
    this.upper.copy(arm.shoulder.quaternion)
    this.lower.copy(arm.elbow.quaternion)
    this.wrist.copy(arm.wrist.quaternion)
    this.blend(arm)
  }

  private blend(arm: Arm) {
    arm.shoulder.quaternion.slerpQuaternions(this.upper, this.heldUpper, this.weight)
    arm.elbow.quaternion.slerpQuaternions(this.lower, this.heldLower, this.weight)
    arm.wrist.quaternion.slerpQuaternions(this.wrist, this.heldWrist, this.weight)
  }

  solve(rig: ReyRig, target: Vector3) {
    const { torso, rightArm, leftArm } = rig
    const { smoothstep, lerp } = MathUtils
    // Use rider space for the bearing. The torso turns sideways on a board.
    const d = this.direction
    rig.object.worldToLocal(d.copy(target))
    d.y -= torso.position.y + rig.pelvis.position.y + rightArm.shoulder.position.y
    d.normalize()
    const elevation = smoothstep(d.y, .32, .94)
    const central = 1 - smoothstep(Math.abs(d.x), .22, .68)
    const ahead = 1 - smoothstep(d.z, .05, .55)
    // A steep line supports body weight. A level one needs a harder tug.
    const start = lerp(.42, .035, elevation)
    const effort = central * ahead * smoothstep(this.load, start, lerp(1.25, .32, elevation))
    // Commit to the grasp to avoid hovering halfway there under steady
    // moderate load. A lower release threshold filters spring oscillations.
    this.demand = effort > (this.progress > .5 ? .24 : .62) ? 1 : 0
    if (this.demand || !this.weight) this.lift = elevation

    torso.worldToLocal(this.anchor.copy(target))
    const shoulder = rightArm.shoulder.position
    d.subVectors(this.anchor, shoulder).normalize()
    const w = this.weight
    const pivot = this.centre.copy(shoulder).addScaledVector(d, .49)
    // Keep the rising spars ahead of the visor. Bring the rear grip inward
    // as the left hand arrives, reserving reach for the forward collar.
    pivot.z = Math.min(pivot.z, -.30 * smoothstep(d.y, .46, .94))
    pivot.lerp(this.cuff.set(.035, shoulder.y + .205 * this.lift, -.327), w)

    // Project the common grip into both arms' reachable spheres. Recompute
    // roll and aim after each correction, including on a very short cast.
    for (let remaining = 5; remaining >= 0; remaining--) {
      d.subVectors(this.anchor, pivot)
      const length = d.length()
      if (length < 1e-7) d.copy(FORWARD)
      else d.divideScalar(length)
      if (length < MUZZLE + .005) pivot.copy(this.anchor).addScaledVector(d, -MUZZLE - .005)
      this.turn.setFromUnitVectors(FORWARD, d).multiply(LEVEL)
      // Even at the iteration limit the bore must follow the corrected
      // pivot. Projecting again here would leave the previous angle in use.
      if (!remaining) break
      const left = w && this.demand && this.constrain(leftArm, LEFT_CUFF, w)
      const right = this.constrain(rightArm, RIGHT_CUFF, 1)
      if (!left && !right) break
    }
    this.plant(rig, rightArm, RIGHT_CUFF, 1)
    // Once the line goes slack, blend from the last grasp. Chasing a new
    // lateral target during release would whip the hand across the visor.
    if (w && this.demand) {
      this.plant(rig, leftArm, LEFT_CUFF, -1)
      this.heldUpper.copy(leftArm.shoulder.quaternion)
      this.heldLower.copy(leftArm.elbow.quaternion)
      this.heldWrist.copy(leftArm.wrist.quaternion)
      this.blend(leftArm)
    }
  }

  private constrain(arm: Arm, offset: Vector3, weight: number) {
    const delta = this.cuff.copy(offset).applyQuaternion(this.turn).add(this.centre).sub(arm.shoulder.position)
    const reach = arm.elbow.position.length() + arm.wrist.position.length() - .006
    const distance = delta.length()
    if (distance <= reach) return false
    this.centre.addScaledVector(delta, weight * (reach / distance - 1))
    return true
  }

  private plant(rig: ReyRig, arm: Arm, offset: Vector3, side: number) {
    const target = rig.torso.localToWorld(this.cuff.copy(offset).applyQuaternion(this.turn).add(this.centre))
    this.ik.solve(arm.shoulder, arm.elbow, target, this.pole.set(side, -.62, .35), -arm.wrist.position.y)
    this.hand.multiplyQuaternions(arm.shoulder.quaternion, arm.elbow.quaternion).invert()
    arm.wrist.quaternion.copy(this.hand).multiply(this.turn)
    if (side < 0) arm.wrist.quaternion.multiply(OPPOSE)
  }
}
