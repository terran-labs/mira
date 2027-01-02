import { Euler, MathUtils, type Object3D, Quaternion, Vector3 } from 'three/webgpu'
import type { ReyPoseInput, ReyRig } from './ReyRig'
import { diveSpeed, reyTailWave, swimSpeed } from './params'

const { clamp, lerp, smoothstep } = MathUtils
const finite = (n: number) => Number.isFinite(n) ? n : 0

/** Rig space is upright, with the nose along -Z. Pitch the +Y spine
 * into the path of travel. The capsule and its velocity stay untouched. */
export class SwimPose {
  weight = 0
  phase = 0
  tow = 0
  private pitch = 0
  private yaw = 0
  private submerged = 0
  private drive = 0
  private turn = 0
  private plunge = 0
  private hipBend = 0
  private readonly angles = new Euler()
  private readonly rotation = new Quaternion()
  private readonly root = new Quaternion()
  private readonly towFrame = new Quaternion()
  private readonly line = new Vector3()
  private readonly previous = new Vector3()

  apply(p: ReyPoseInput, rig: ReyRig): void {
    const dt = clamp(finite(p.dt), 0, .1)
    const follow = p.reset ? 1 : 1 - Math.exp(-9 * dt)
    this.weight = lerp(this.weight, Number(!!p.swimming), follow)
    if (this.weight < .001 && !p.swimming) {
      this.weight = this.pitch = this.yaw = this.submerged = this.tow = this.turn = this.drive = this.plunge = 0
      return
    }
    const depth = finite(p.waterDepth ?? 0)
    const speed = Math.max(0, finite(p.speed)), vy = finite(p.verticalSpeed)
    const under = this.submerged = lerp(this.submerged, smoothstep(depth, .34, .93), follow)
    const dive = smoothstep(-vy, .55, 2.6) * (1 - smoothstep(depth, .68, 2.25))
    const rise = smoothstep(vy, .55, 2.6) * (1 - smoothstep(depth, .32, 1.6))
    this.plunge = lerp(this.plunge, dive, follow)
    // At the surface the wave lifts the swimmer. It must not accelerate the paddle.
    const effort = Math.hypot(speed / swimSpeed.value, vy * under / diveSpeed.value)
    this.drive = lerp(this.drive, smoothstep(effort, .04, .9), follow)
    this.turn = lerp(this.turn, clamp(finite(p.steer), -1, 1), follow)
    this.alignTow(p, dt, depth)
    const free = 1 - this.tow
    const drive = this.drive, turn = this.turn * drive
    const glide = under * drive
    this.phase = (this.phase + dt * lerp(2.45 - 1.18 * under, 5.25 + .62 * under, drive)) % (2 * Math.PI)
    const beat = this.phase
    const path = Math.atan2(vy, Math.max(.38, speed))
    const surface = -.21 - .69 * drive - .52 * this.plunge + .22 * rise
    const cruise = lerp(-.68, -Math.PI / 2 + path, drive)
    this.pitch = lerp(this.pitch, lerp(surface, cruise, under), follow)
    // The camera can turn before the capsule does. Follow the transverse
    // velocity, fading to centre when the swimmer stops or goes vertical.
    const slip = Math.atan2(-finite(p.lateralSpeed), Math.max(.38, finite(p.forwardSpeed)))
    this.yaw = lerp(this.yaw, glide * slip, follow)

    // The chest leads. A lateral bend reaches the pelvis a fraction of a
    // stroke later and continues into the links below with the same clock.
    const wave = (.025 + .105 * glide) * free
    const chest = wave * Math.sin(beat)
    this.hipBend = wave * Math.sin(beat - 1.12)
    const bank = -.48 * turn + (.045 + .11 * drive) * Math.sin(beat - .3) * (1 - .72 * under)
    const bob = (.022 - .013 * under) * Math.sin(2 * beat - .6)
    const hips = rig.pelvis
    hips.position.y = lerp(hips.position.y, free * (bob - .018 + .045 * rise), this.weight)
    hips.position.x *= 1 - this.weight
    hips.position.z *= 1 - this.weight
    this.rotation.setFromEuler(this.angles.set(this.pitch, bank, this.hipBend, 'XYZ'))
    this.rotation.premultiply(this.root.setFromAxisAngle(this.previous.set(0, 1, 0), this.yaw))
    if (this.tow) {
      rig.object.getWorldQuaternion(this.root).invert().multiply(this.towFrame)
      this.rotation.slerp(this.root, this.tow)
    }
    hips.quaternion.slerp(this.rotation, this.weight)
    const flex = .056 * Math.cos(beat) - .23 * this.plunge + .12 * rise
    this.bend(rig.torso, free * (flex + .065 * (1 - under)),
      free * (.09 * Math.sin(beat + .35) * (1 - glide)), chest - this.hipBend - .12 * turn * free)
    // Stabilise the eye line instead of counter-rotating the entire dive.
    const lift = lerp(-this.pitch * .92, .59 + .74 * drive, under)
    this.bend(rig.head, lerp(lift - .65 * flex, 1.34, this.tow),
      -free * (.3 * turn + .09 * Math.sin(beat) * (1 - glide)), -chest)
    this.stroke(rig.leftArm, rig.leftLeg, -1)
    this.stroke(rig.rightArm, rig.rightLeg, 1)
  }

  /** Keep the frame in world space as the upright chassis turns. Transport
   * the last roll through vertical pulls, where compass yaw is undefined. */
  private alignTow(p: ReyPoseInput, dt: number, depth: number): void {
    const dir = p.towDirection
    const taut = p.swimming && p.towed && depth > .15 && dir &&
      Number.isFinite(dir.x + dir.y + dir.z) && this.line.copy(dir).lengthSq() > 1e-8 &&
      (p.towPull === undefined || p.towPull > 0 || p.speed > swimSpeed.value)
    if (taut) {
      this.line.normalize()
      if (p.reset || !this.tow) {
        const yaw = Math.atan2(-this.line.x, -this.line.z)
        this.towFrame.setFromEuler(this.angles.set(-Math.acos(clamp(this.line.y, -1, 1)), yaw, 0, 'YXZ'))
      } else {
        this.previous.set(0, 1, 0).applyQuaternion(this.towFrame)
        this.towFrame.premultiply(this.rotation.setFromUnitVectors(this.previous, this.line)).normalize()
      }
    }
    this.tow = p.reset ? Number(!!taut) : clamp(this.tow + (taut ? 1 : -1) * dt / .32, 0, 1)
  }

  /** Direction, in pelvis space, of a constant-length piece of tail. */
  tailTangent(t: number, out: Vector3): Vector3 {
    const phase = this.phase - 1.12 - 4.1 * t
    const wave = (.09 + .29 * this.drive) * (.54 + 1.48 * t)
    const sway = reyTailWave.value * wave * Math.sin(phase) - this.hipBend
    const yaw = lerp(sway - .46 * this.turn * t, .046 * t * Math.sin(phase), this.tow)
    // Clear the heels at the root, then flatten into the slipstream.
    // A restrained vertical stroke keeps the wave visible in profile.
    const arch = .15 + this.drive * (.24 - .4 * t)
    const lift = lerp(arch + (.07 + .18 * t) * Math.cos(phase) + .24 * this.plunge,
      .04 + .028 * Math.cos(phase), this.tow)
    return out.set(Math.sin(yaw), -Math.cos(yaw), lift).normalize()
  }

  private bend(joint: Object3D, x: number, y = 0, z = 0): void {
    joint.quaternion.slerp(this.rotation.setFromEuler(this.angles.set(x, y, z, 'XYZ')), this.weight)
  }

  /** Start with the dry hand pose every frame, including on the way out. */
  featherHands(rig: ReyRig): void {
    if (!this.weight) return
    const loose = 1 - this.tow
    const sweep = .29 * Math.sin(this.phase - .7)
    const angle = .28 - .18 * this.drive
    const roll = .16 * Math.sin(this.phase) * loose
    this.bend(rig.leftArm.wrist, (-.29 - sweep) * loose, -angle, roll)
    this.bend(rig.rightArm.wrist, (-.29 + sweep) * loose, angle, roll)
  }

  private stroke(arm: ReyRig['leftArm'], leg: ReyRig['leftLeg'], side: number): void {
    const swim = this.drive, under = this.submerged, tow = this.tow
    const beat = this.phase + (side < 0 ? Math.PI : 0)
    // Reach narrowly, pull wide, then fold the elbow on the return.
    // At cruising speed propulsion moves aft and the palms feather flat.
    const reach = Math.cos(beat), pull = Math.sin(beat)
    const scull = .5 + .5 * Math.sin(beat - .42)
    const paddle = .65 + swim * .78 + reach * (.21 + .52 * swim)
    const sweep = lerp(.68 + .32 * pull, .12 + .04 * pull, swim)
    const shoulder = lerp(paddle, .34 + (.26 - .17 * swim) * reach - .43 * swim, under)
    const out = lerp(.64 + .4 * pull, sweep, under)
    const elbow = lerp(.48 + .69 * scull - .23 * reach, .52 + .19 * pull - .36 * swim, under)
    this.bend(arm.shoulder, lerp(shoulder, Math.PI - .095, tow),
      side * (.26 * scull * (1 - under) - .09 * under) * (1 - tow), side * lerp(out, -.08, tow))
    this.bend(arm.elbow, lerp(elbow, .07, tow), 0, -.24 * side * tow)
    // Draw up the heel before pushing down. At depth a smaller pair of
    // kicks trails the hips. A taut line brings the boots together.
    const kick = Math.sin(beat - 1.12)
    const heel = .5 + .5 * Math.sin(beat - 1.84)
    const tuck = this.plunge * .48
    const thigh = lerp(.27 + .33 * kick, .16 + .15 * kick - .12 * swim, under) + tuck
    const knee = lerp(-.29 - .72 * heel, -.33 - .21 * heel + .27 * swim, under) - tuck
    this.bend(leg.hip, lerp(thigh, .025, tow), 0, side * lerp(.16 + .08 * kick - .095 * swim, -.05, tow))
    this.bend(leg.knee, lerp(knee, -.04, tow))
    this.bend(leg.ankle, lerp(-.36 - .56 * under * swim + .15 * kick, -1.02, tow))
  }
}
