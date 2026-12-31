import { MathUtils, Quaternion, Euler } from 'three/webgpu'
import type { YetiLook } from './yeti'
import type { YetiSkeleton } from './yetiSkeleton'

const { lerp, smoothstep } = MathUtils
const turn = new Quaternion(), angle = new Euler()

/** One entrance clock for the family, staggered by seat, including the baby.
 * Pose the free hand last so a seated palm does not stay glued to a knee. */
export class CampHello {
  age = 0
  x = 0
  z = 0
  private near = false
  private fade = 0

  update(dt: number, near: boolean, x: number, z: number) {
    if (near) {
      if (!this.near && !this.fade) this.age = 0
      this.x = x
      this.z = z
    }
    this.near = near
    this.age += dt
    this.fade = MathUtils.clamp(this.fade + (near ? 2 : -1.4) * dt, 0, 1)
  }

  attention(index: number) {
    const t = this.age - ((index * 7) % 11) * .083
    return this.fade * smoothstep(t, 0, .58) * (1 - smoothstep(t, 12, 15))
  }

  face(index: number, look: YetiLook, bearing: number) {
    const w = look.welcome = this.attention(index)
    look.alert = Math.max(look.alert, w)
    return lerp(bearing, Math.atan2(Math.sin(bearing), Math.cos(bearing)), w)
  }

  wave(index: number, b: YetiSkeleton, warmth: number) {
    if (!warmth) return
    const t = this.age - ((index * 7) % 11) * .083
    const w = warmth * (1 - smoothstep(t, 5.3, 7.2))
    if (!w) return
    const s = index % 2 ? -1 : 1
    const a = b.arms[s > 0 ? 1 : 0]
    const beat = Math.sin(t * (5 + .27 * (index % 4)) + index)
    a.clavicle.quaternion.slerp(turn.setFromEuler(angle.set(-s * .45, 0, .08)), w)
    a.upper.quaternion.slerp(turn.setFromEuler(angle.set(-s * 1.18, 0, .53)), w)
    a.lower.quaternion.slerp(turn.setFromEuler(angle.set(-s * (1.18 + .35 * beat), 0, .46)), w)
    a.foot.quaternion.slerp(turn.setFromEuler(angle.set(-s * .25 * beat, -s * .32, .15)), w)
    a.fingers.rotation.z = lerp(a.fingers.rotation.z, .08 + .035 * beat, w)
  }
}
