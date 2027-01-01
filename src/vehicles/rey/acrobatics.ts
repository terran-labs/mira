import { MathUtils, Quaternion, Vector3 } from 'three/webgpu'
import type { ReyRig } from './ReyRig'
import type { RAPIER } from '../../core/physics'
import { ContactIK } from './contactIK'
import { reyStrafeSpeed } from './params'

const { clamp, lerp, smoothstep } = MathUtils
const tau = Math.PI * 2
export type Aerial = 'front' | 'back' | 'aerial' | 'corkscrew' | 'tuck' | 'pike' | 'layout' | 'handspring'

export function chooseAerial(x: number, y: number, w: number, duck: boolean): Aerial {
  if (Math.abs(w) > .4) return 'corkscrew'
  if (Math.abs(x) > .4) return 'aerial'
  if (duck) return y > .25 ? 'pike' : 'tuck'
  return y < -.25 ? 'back' : y > .25 ? 'front' : 'layout'
}

/** Keep the spring open on launch and spot the landing before the feet
 * finish coming around. Only the rig spins, never the camera or capsule. */
export function airPose(rig: ReyRig, move: Aerial, side: number, u: number, held: boolean) {
  const turn = tau * smoothstep(u, 0, 1)
  const envelope = smoothstep(u, 0, .18) * (1 - smoothstep(u, .71, 1))
  const fold = held && u >= 1 ? 1 : envelope
  const twist = move === 'corkscrew'
  const aerial = move === 'aerial'
  const spring = move === 'handspring'
  const pike = move === 'pike'
  const tuck = move === 'tuck' || (held && u >= 1)
  const extension = spring || move === 'layout' || twist
  const { pelvis, torso, head } = rig
  if (u < 1) {
    if (aerial) pelvis.rotation.z -= side * turn
    else if (twist) {
      pelvis.rotation.y -= side * turn
      pelvis.rotation.x -= envelope * .88
      pelvis.rotation.z += side * .42 * envelope
    } else pelvis.rotation.x += (move === 'back' ? 1 : -1) * turn
  }
  pelvis.position.y += .09 * fold
  torso.rotation.x += (tuck ? -.77 : pike ? -.93 : extension ? .24 : -.46) * fold
  head.rotation.x -= (tuck ? .44 : .17) * fold
  for (const sign of [-1, 1]) {
    const leg = sign < 0 ? rig.leftLeg : rig.rightLeg
    const arm = sign < 0 ? rig.leftArm : rig.rightArm
    const lead = sign === side
    const split = aerial ? (lead ? 1.24 : -.93) : twist ? (lead ? .6 : -.27) : 0
    leg.hip.rotation.x = lerp(leg.hip.rotation.x, tuck ? 2.57 : pike ? 1.98 : extension || aerial ? .05 + split : 1.75, fold)
    leg.hip.rotation.z = lerp(leg.hip.rotation.z, sign * (aerial ? 1.02 : .09), fold)
    leg.knee.rotation.x = lerp(leg.knee.rotation.x, tuck ? -2.52 : extension || pike || aerial ? -.1 : -1.86, fold)
    leg.ankle.rotation.x = lerp(leg.ankle.rotation.x, -.46, fold)
    arm.shoulder.rotation.x = lerp(arm.shoulder.rotation.x, pike ? 1.93 : extension ? 2.87 : .95, fold)
    arm.shoulder.rotation.z = lerp(arm.shoulder.rotation.z, sign * (aerial ? 1.38 : twist && lead ? 1.1 : .25), fold)
    arm.elbow.rotation.x = lerp(arm.elbow.rotation.x, tuck ? 1.38 : extension || pike ? .14 : .83, fold)
  }
}

const wheelTime = .66

export class Cartwheel {
  private readonly travel = new Vector3()
  private readonly palms = [new Vector3(), new Vector3()]
  private readonly planted = [false, false]
  private readonly contact = new ContactIK()
  private readonly shoulder = new Quaternion()
  private readonly elbow = new Quaternion()
  private readonly pole = new Vector3()
  private yaw = 0
  private buffered = false
  private side = 1
  private u = 0
  get finished() { return this.u === 1 }

  reset() {
    this.buffered = false
    this.planted.fill(false)
    this.u = 0
  }

  start(side: number, fx: number, fz: number, v: RAPIER.Vector, bearing: number) {
    this.reset()
    this.side = Math.sign(side)
    const ahead = clamp(v.x * fx + v.z * fz, -reyStrafeSpeed.value, reyStrafeSpeed.value)
    const right = this.side * Math.max(3, reyStrafeSpeed.value * .68)
    this.travel.set(fx * ahead - fz * right, 0, fz * ahead + fx * right)
    this.yaw = bearing + Math.atan2(ahead * this.side, Math.abs(right))
    // A half-turn of the roll axis is equivalent to reversing the spin.
    if (Math.cos(this.yaw) < 0) {
      this.yaw -= Math.sign(this.yaw) * Math.PI
      this.side *= -1
    }
  }

  /** Only a supported takeoff may boost. Leaving a lip carries momentum
   * and finishes the rotation, but supplies no new purchase in midair. */
  step(dt: number, press: boolean, grounded: boolean, v: RAPIER.Vector, delta: Vector3) {
    this.u = Math.min(1, this.u + dt / wheelTime + Number.EPSILON)
    this.buffered ||= press
    if (grounded) {
      const gain = 1 - Math.exp(-18 * dt)
      delta.set((this.travel.x - v.x) * gain, 0, (this.travel.z - v.z) * gain)
    }
    return grounded && this.buffered && this.finished
  }

  pose(rig: ReyRig, floor: (p: Vector3) => boolean) {
    const { u, side, yaw } = this
    const w = smoothstep(u, 0, .22) * (1 - smoothstep(u, .75, 1))
    const split = Math.sin(Math.PI * u) ** 2
    const { pelvis, torso } = rig
    pelvis.rotation.set(-.1 * w, yaw * w, -side * tau * smoothstep(u, 0, 1))
    pelvis.position.y += .11 * split - .09 * Math.sin(tau * u) ** 2
    torso.rotation.set(-.08 * w, 0, -.14 * side * Math.sin(tau * u))
    for (let i = 0; i < 2; i++) {
      const sign = i ? 1 : -1
      const lead = sign === side
      const leg = i ? rig.rightLeg : rig.leftLeg
      const arm = i ? rig.rightArm : rig.leftArm
      leg.hip.rotation.z = lerp(leg.hip.rotation.z, sign * 1.28, split)
      leg.hip.rotation.x = lerp(leg.hip.rotation.x, lead ? -.22 : .22, w)
      leg.knee.rotation.x = lerp(leg.knee.rotation.x, -.1, w)
      leg.ankle.rotation.x = lerp(leg.ankle.rotation.x, -.48, w)
      const reach = smoothstep(u, lead ? .02 : .11, .35) * (1 - smoothstep(u, lead ? .56 : .65, .97))
      arm.shoulder.rotation.z = lerp(arm.shoulder.rotation.z, sign * 2.96, reach)
      arm.elbow.rotation.x = lerp(arm.elbow.rotation.x, .07, reach)
      const centre = lead ? .44 : .56
      const grip = 1 - smoothstep(Math.abs(u - centre), .04, .113)
      if (!grip) continue
      const target = this.palms[i]
      if (!this.planted[i]) {
        rig.object.getWorldPosition(target).addScaledVector(this.travel, (centre - u) * wheelTime)
        if (!floor(target)) continue
        this.planted[i] = true
      }
      const { shoulder, elbow, wrist } = arm
      this.shoulder.copy(shoulder.quaternion)
      this.elbow.copy(elbow.quaternion)
      this.contact.solve(shoulder, elbow, target, this.pole.set(sign, -.3, .6), wrist.position.length())
      shoulder.quaternion.slerp(this.shoulder, 1 - grip)
      elbow.quaternion.slerp(this.elbow, 1 - grip)
    }
  }
}
