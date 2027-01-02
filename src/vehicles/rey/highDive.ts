import { Euler, MathUtils, Quaternion, type Object3D } from 'three/webgpu'
import type { ReyRig } from './ReyRig'

const { lerp, smoothstep } = MathUtils

/** Time until the hands touch the local surface, assuming ballistic
 * flight. The rationalized form stays accurate on a very fast descent. */
export function entryTime(height: number, vertical: number, gravity: number) {
  if (!Number.isFinite(height + vertical + gravity) || gravity <= 0 || vertical >= 0) return Infinity
  const gap = Math.max(0, height - 1.05)
  return 2 * gap / (Math.sqrt(vertical * vertical + 2 * gravity * gap) - vertical)
}

export class HighDive {
  private readonly target = new Quaternion()
  private readonly parent = new Quaternion()
  private readonly angles = new Euler()
  private bearing?: number
  private wet = false
  private splash = 0
  private blend = 0
  private phase = 0
  private pike = 0
  private tuck = 0
  weight = 0
  cape = 0
  breath = 0
  active = false

  reset() {
    this.bearing = undefined
    this.wet = this.active = false
    this.splash = this.blend = 0
    this.phase = this.pike = this.tuck = this.weight = this.cape = this.breath = 0
  }

  step(dt: number, height: number, vy: number, gravity: number, clearWater: boolean, busy: boolean,
    vx = 0, vz = 0) {
    const time = entryTime(height, vy, gravity)
    const eligible = clearWater && time < Infinity && !this.wet
    // A late crossing from a beach cannot buy the half second needed
    // for the hand to seat the valve. Stay feet first in that case.
    if (eligible && time >= .56) this.active = true
    if (!clearWater || vy >= 0) this.active = false
    if (this.active && height < .5) {
      this.active = false
      this.wet = true
      this.splash = .46
    }
    if (!clearWater || height > 1) this.wet = false
    this.splash = this.wet ? Math.max(0, this.splash - dt) : 0
    // Reach for the belt early enough for the full hand path. Hold the
    // bite valve through the splash until the swimmer takes over.
    const approach = this.active ? 1 - smoothstep(time, .22, .94) : 0
    this.breath = this.splash > 0 ? 1 : approach
    this.cape = this.wet ? 1 : this.active ? 1 - smoothstep(time, .09, .62) : 0
    const enter = this.active && (!busy || time < .32)
    // A cartwheel can leave the cliff sideways. Pick the flight direction
    // at takeoff and keep it as the water slows the capsule.
    if (enter && !this.weight) this.bearing = Math.hypot(vx, vz) > .5 ? Math.atan2(-vx, -vz) : undefined
    // Stay in line until the hips pass through. Ease both ends of the
    // turn so the first swimming tick does not do most of the rotation.
    if (enter) this.blend = Math.min(1, this.blend + dt / .26)
    else if (this.splash <= .36) this.blend = Math.max(0, this.blend - dt / .42)
    this.weight = smoothstep(this.blend, 0, 1)
    if (enter) {
      this.phase = 1 - smoothstep(time, .01, .94)
      this.pike = (1 - smoothstep(time, .46, .84)) * smoothstep(time, .25, .51)
      this.tuck = (1 - smoothstep(time, .20, .44)) * smoothstep(time, .015, .19)
    }
  }

  private set(joint: Object3D, x: number, y = 0, z = 0) {
    this.target.setFromEuler(this.angles.set(x, y, z, 'XYZ'))
    joint.quaternion.slerp(this.target, this.weight)
  }

  /** Swan, pike, compact tuck, then a narrow hands-first line. Once in
   * water the stroke beneath this overlay takes the joints back. */
  pose(rig: ReyRig) {
    if (!this.weight) return
    const { pike, tuck, phase } = this
    const reach = smoothstep(phase, .83, 1)
    const pitch = lerp(-1.18, -3.04, phase)
    if (this.bearing === undefined) this.set(rig.pelvis, pitch)
    else {
      this.target.setFromEuler(this.angles.set(pitch, this.bearing, 0, 'YXZ'))
      this.target.premultiply(rig.object.getWorldQuaternion(this.parent).invert())
      rig.pelvis.quaternion.slerp(this.target, this.weight)
    }
    this.set(rig.torso, .12 - .61 * pike - .72 * tuck)
    this.set(rig.head, .57 * (1 - phase) - .35 * tuck)
    for (const side of [-1, 1]) {
      const arm = side < 0 ? rig.leftArm : rig.rightArm
      const leg = side < 0 ? rig.leftLeg : rig.rightLeg
      this.set(arm.shoulder, lerp(.32 + 1.25 * pike + .84 * tuck, 3.06, reach),
        0, side * lerp(1.52, .12, Math.max(phase, tuck)))
      this.set(arm.elbow, .09 + 1.23 * tuck)
      this.set(leg.hip, .04 + 1.32 * pike + 2.34 * tuck, 0, side * (.12 - .08 * phase))
      this.set(leg.knee, -.07 - 2.27 * tuck)
      this.set(leg.ankle, -.44)
    }
  }
}
