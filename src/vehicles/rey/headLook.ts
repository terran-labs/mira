import { MathUtils, Quaternion, Vector3, type Camera, type Object3D } from 'three/webgpu'

const { clamp, degToRad, smoothstep } = MathUtils
export const maxYaw = degToRad(60), minPitch = degToRad(-26), maxPitch = degToRad(22)
const rearStart = degToRad(110), rearEnd = degToRad(175)

export interface Bearing { right: number; up: number }

/** Two identical first-order filters in series give a critically damped
 * response. Integrate both exactly for a constant target over this frame. */
class Spring {
  lead = 0
  value = 0
  step(target: number, t: number, decay: number) {
    this.value = target + (this.value - target + (this.lead - target) * t) * decay
    this.lead = target + (this.lead - target) * decay
  }
}

/** Track in rider space, independently of the stride, bank and steering wheel. */
export class ReyHeadLook {
  private readonly inverse = new Quaternion()
  private readonly direction = new Vector3()
  private readonly yaw = new Spring()
  private readonly pitch = new Spring()
  private readonly chest = new Spring()

  get turn() { return this.yaw.value }
  get nod() { return this.pitch.value }
  get eyes() { return -this.yaw.lead / maxYaw }
  get elevation() { return this.pitch.lead * 2 }

  update(step: number, root: Object3D, camera: Camera, look?: Bearing, tow?: Readonly<Vector3>, idle = false) {
    let angle: number, up: number
    if (look && Number.isFinite(look.right + look.up)) {
      angle = -look.right
      up = look.up
    } else {
      const dir = tow ? this.direction.copy(tow).normalize() : camera.getWorldDirection(this.direction)
      const { x, y, z } = dir.applyQuaternion(root.getWorldQuaternion(this.inverse).invert())
      angle = Math.atan2(-x, -z)
      up = Math.atan2(y, Math.hypot(x, z))
    }
    // Release yaw before atan2 changes sides behind us, and at the vertical poles.
    const weight = (1 - smoothstep(Math.abs(angle), rearStart, rearEnd)) * smoothstep(Math.cos(up), 0, .25)
    const yaw = Number.isFinite(weight) ? clamp(angle, -maxYaw, maxYaw) * weight : 0
    const pitch = Number.isFinite(up) ? clamp(up, minPitch, maxPitch) : 0
    // One continuous response across target changes, 90% of the way in 0.28 s.
    const t = 14 * step, decay = Math.exp(-t)
    this.yaw.step(yaw, t, decay)
    this.pitch.step(pitch, t, decay)
    this.chest.step(idle ? .12 * yaw : 0, t, decay)
  }

  followChest(torso: Object3D, boardBlend: number) {
    // A sideways stance uses almost the entire neck range just facing forward.
    // Unwind the chest with the turn, keeping both boots on the deck.
    const unwind = Number.isFinite(boardBlend) ? boardBlend * Math.min(0, this.turn) * .55 : 0
    torso.rotation.y += this.chest.value + unwind
  }

  /** Apply after posing the shoulders. Limit the actual neck as well as
   * the requested bearing, especially in the sideways board stance. */
  apply(head: Object3D, torso: Object3D, pelvis: Object3D, nod = 0) {
    this.inverse.multiplyQuaternions(pelvis.quaternion, torso.quaternion).invert()
    const c = Math.cos(this.nod)
    const { x, y, z } = this.direction.set(-Math.sin(this.turn) * c, Math.sin(this.nod), -Math.cos(this.turn) * c)
      .applyQuaternion(this.inverse)
    const horizontal = Math.hypot(x, z)
    const yaw = Math.atan2(-x, -z)
    const weight = (1 - smoothstep(Math.abs(yaw), rearStart, rearEnd)) * smoothstep(horizontal, 0, .25)
    head.rotation.set(clamp(Math.atan2(y, horizontal) - nod, minPitch, maxPitch),
      clamp(yaw, -maxYaw, maxYaw) * weight, -.055 * this.turn, 'YXZ')
  }
}
