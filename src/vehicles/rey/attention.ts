import { Quaternion, Vector3 } from 'three/webgpu'
import { wrapDelta } from '../../../shared/wrap'
import { forEachWildlifeNear } from '../../world/wildlifeRegistry'
import type { Vehicle } from '../Vehicle'
import { reyLookRange } from './params'

/** Look from eye height. Keep the point in world space between searches so
 * a turning rider can still follow a visitor without scanning every frame. */
export class ReyAttention {
  private readonly eye = new Vector3()
  private readonly point = new Vector3()
  private readonly local = new Vector3()
  private readonly inverse = new Quaternion()
  private wrap = 0
  private wait = 0
  private score = Infinity
  private focusTime = 0
  private away = 0
  private returning = false
  private near = false
  greet = false
  right = 0
  up = 0

  private direction(x: number, y: number, z: number) {
    const eye = this.eye
    return this.local.set(this.wrap ? wrapDelta(eye.x, x, this.wrap) : x - eye.x, y - eye.y,
      this.wrap ? wrapDelta(eye.z, z, this.wrap) : z - eye.z).applyQuaternion(this.inverse)
  }

  private consider(x: number, y: number, z: number, waving = false) {
    const v = this.direction(x, y, z)
    const d2 = v.lengthSq()
    if (!(d2 > .04 && d2 < reyLookRange.value ** 2) || v.z > .52 * Math.sqrt(d2)) return
    // Prefer the current subject over another crossing its path. A wave wins.
    const same = this.near && (this.point.x - x) ** 2 + (this.point.y - y) ** 2 + (this.point.z - z) ** 2 < 1
    const score = (1 + d2) * (same ? .66 : 1) * (waving ? .001 : 1)
    if (score >= this.score) return
    this.score = score
    this.candidate.set(x, y, z)
  }

  private readonly candidate = new Vector3()
  private readonly animal = (x: number, y: number, z: number) => this.consider(x, y, z)

  update(dt: number, rider: Vehicle, vehicles: Iterable<Vehicle>, wrap: number, reset: boolean) {
    this.greet = false
    this.wrap = wrap
    const { position, quaternion } = rider.object
    this.eye.copy(position).y += .83
    this.inverse.copy(quaternion).invert()
    this.wait -= dt
    if (reset || this.wait <= 0 || this.returning !== rider.waving) {
      this.returning = rider.waving
      this.wait = .125
      this.score = Infinity
      for (const other of vehicles) {
        if (other === rider || other.object.parent !== rider.object.parent || !other.object.visible || (other.body && !other.body.isEnabled())) continue
        const at = other.object.position
        this.consider(at.x, at.y + (other.kind === 'rey' ? .83 : .32), at.z, other.waving)
      }
      forEachWildlifeNear(position.x, position.z, reyLookRange.value, this.animal, wrap)
      const found = this.score < Infinity
      if (reset || !found || !this.near || this.point.distanceToSquared(this.candidate) > 4) this.focusTime = 0
      this.greet = found && !this.near && this.away > 3 && !reset
      if (found) this.point.copy(this.candidate)
      this.near = found
    }
    this.away = this.near || reset ? 0 : this.away + dt
    if (!this.near) return
    // Release the stare periodically. Keep eye contact through a deliberate reply.
    this.focusTime = (this.focusTime + dt) % 5.4
    if (!rider.waving && this.focusTime > 3.25) return
    const v = this.direction(this.point.x, this.point.y, this.point.z)
    if (v.z > .55 * v.length()) return
    this.right = Math.atan2(v.x, -v.z)
    this.up = Math.atan2(v.y, Math.hypot(v.x, v.z))
    return this
  }
}
