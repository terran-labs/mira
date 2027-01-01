import { MathUtils, Object3D } from 'three/webgpu'
import type { ReyPoseInput, ReyRig } from './ReyRig'

const { lerp, smoothstep } = MathUtils

/** Keep the collider upright. Pitch the skeleton about the hips so the
 * shoulder sockets, cape, tail and eye all follow the same stroke. */
export class SwimPose {
  weight = 0
  phase = 0
  private pitch = 0
  private submerged = 0

  apply(p: ReyPoseInput, rig: ReyRig): void {
    const dt = Number.isFinite(p.dt) ? MathUtils.clamp(p.dt, 0, .1) : 0
    const follow = p.reset ? 1 : 1 - Math.exp(-10 * dt)
    this.weight = lerp(this.weight, Number(!!p.swimming), follow)
    if (this.weight < .001 && !p.swimming) {
      this.weight = this.pitch = this.submerged = 0
      return
    }
    const depth = p.waterDepth ?? 0
    const under = this.submerged = lerp(this.submerged, smoothstep(depth, .38, .94), follow)
    const speed = Math.hypot(p.speed, p.verticalSpeed)
    const work = smoothstep(speed, .08, 3)
    this.phase = (this.phase + dt * (2.5 + 3.7 * work)) % (2 * Math.PI)
    const roll = Math.sin(this.phase) * (.05 + .15 * work)
    const path = Math.atan2(p.verticalSpeed, Math.max(1, p.speed))
    const pitch = lerp(-.27, lerp(-.92, -1.48 + .84 * path, under), work)
    this.pitch = lerp(this.pitch, pitch, follow)
    rig.pelvis.position.y = lerp(rig.pelvis.position.y, -.015 + .018 * Math.sin(2 * this.phase), this.weight)
    this.bend(rig.pelvis, this.pitch, roll * .38, 0)
    this.bend(rig.torso, .09, roll, .08 * p.steer)
    this.bend(rig.head, lerp(.7, .36, under) * -this.pitch, -.7 * roll, 0)
    this.stroke(rig.leftArm, rig.leftLeg, -1, work)
    this.stroke(rig.rightArm, rig.rightLeg, 1, work)
  }

  private bend(joint: Object3D, x: number, y = 0, z = 0): void {
    const r = joint.rotation, w = this.weight
    r.set(lerp(r.x, x, w), lerp(r.y, y, w), lerp(r.z, z, w))
  }

  private stroke(arm: ReyRig['leftArm'], leg: ReyRig['leftLeg'], side: number, work: number): void {
    // Open the palm on the catch, sweep wide and bend the elbow on recovery.
    const reach = side * Math.cos(this.phase), sweep = side * Math.sin(this.phase)
    const kick = side * Math.sin(2 * this.phase + .55)
    this.bend(arm.shoulder, .73 + work * .58 + reach * (.27 + work * 1.06),
      -.25 * side * sweep, side * (.65 + .37 * sweep))
    this.bend(arm.elbow, .68 - .35 * reach - .24 * sweep)
    this.bend(arm.wrist, -.2 + .21 * sweep, side * .18)
    this.bend(leg.hip, .18 + kick * (.18 + .19 * work), 0, side * .12)
    this.bend(leg.knee, -.47 + .31 * side * Math.cos(2 * this.phase))
    this.bend(leg.ankle, -.36 + .17 * kick)
  }
}
