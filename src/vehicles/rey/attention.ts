import { MathUtils, Quaternion, Vector3 } from 'three/webgpu'
import { wrapDelta } from '../../../shared/wrap'
import { forEachWildlifeNear } from '../../world/wildlifeRegistry'
import type { Vehicle } from '../Vehicle'
import { reyLookRange } from './params'

const YETI_ID = 'glacial-yeti'

/** Estimate true face/eye world Y for a wildlife visitor from its registry ground Y and shield radius. */
export function wildlifeFaceY(y: number, radius: number, id?: string): number {
  if (id === YETI_ID) {
    // Yeti registry positions sit at ground height; adult eyes sit ~1.85 m up, young ~1.05 m up.
    return y + MathUtils.clamp(radius * 1.85, 1.05, 1.98)
  }
  return y
}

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
  private readonly hook = new Vector3()
  private hasHook = false

  private away = 0
  private returning = false
  private near = false
  private candidateId: string | undefined
  subjectId: string | undefined
  subjectDistance = Infinity
  readonly subjectPoint = new Vector3()
  greet = false
  right = 0
  up = 0

  /** The cord is drawn after the rider. Consume its endpoint once on the next pose. */
  trackGrapple(point: Vector3) {
    this.hook.copy(point)
    this.hasHook = true
  }

  private direction(x: number, y: number, z: number) {
    const eye = this.eye
    return this.local.set(this.wrap ? wrapDelta(eye.x, x, this.wrap) : x - eye.x, y - eye.y,
      this.wrap ? wrapDelta(eye.z, z, this.wrap) : z - eye.z).applyQuaternion(this.inverse)
  }

  private consider(x: number, y: number, z: number, waving = false, id?: string) {
    const v = this.direction(x, y, z)
    const d2 = v.lengthSq()
    const isYeti = id === YETI_ID
    const maxRange = isYeti ? Math.max(reyLookRange.value, 14) : reyLookRange.value
    const dist = Math.sqrt(d2)
    // Allow wider peripheral notice for nearby Yetis so Rey catches approaching companions instead of staring past them.
    const backLimit = isYeti && dist < 10 ? .82 : .52
    if (!(d2 > .04 && d2 < maxRange * maxRange) || v.z > backLimit * dist) return
    // Prefer the current subject over another crossing its path. A wave wins.
    const same = this.near && (this.point.x - x) ** 2 + (this.point.y - y) ** 2 + (this.point.z - z) ** 2 < 1
    const score = (1 + d2) * (same ? .66 : 1) * (waving ? .001 : isYeti ? .45 : 1)
    if (score >= this.score) return
    this.score = score
    this.candidate.set(x, y, z)
    this.candidateId = id
  }

  private readonly candidate = new Vector3()
  private readonly animal = (x: number, y: number, z: number, radius: number, _buffer?: number, id?: string) =>
    this.consider(x, wildlifeFaceY(y, radius, id), z, false, id)

  update(dt: number, rider: Vehicle, vehicles: Iterable<Vehicle>, wrap: number, reset: boolean, seat?: Vector3) {
    this.greet = false
    this.wrap = wrap
    const { position, quaternion } = rider.object
    if (seat) this.eye.set(seat.x, seat.y + .83, seat.z).applyQuaternion(quaternion).add(position)
    else this.eye.copy(position).y += .83
    this.inverse.copy(quaternion).invert()
    this.wait -= dt
    if (reset || this.wait <= 0 || this.returning !== rider.waving) {
      this.returning = rider.waving
      this.wait = .125
      this.score = Infinity
      this.candidateId = undefined
      for (const other of vehicles) {
        if (other === rider || other.object.parent !== rider.object.parent || !other.object.visible || (other.body && !other.body.isEnabled())) continue
        const at = other.object.position
        this.consider(at.x, at.y + (other.kind === 'rey' ? .83 : .32), at.z, other.waving)
      }
      forEachWildlifeNear(position.x, position.z, Math.max(reyLookRange.value, 14), this.animal, wrap)
      const found = this.score < Infinity
      this.greet = found && !this.near && this.away > 3 && !reset
      if (found) {
        this.point.copy(this.candidate)
        this.subjectId = this.candidateId
        this.subjectPoint.copy(this.candidate)
      } else {
        this.subjectId = undefined
        this.subjectDistance = Infinity
      }
      this.near = found
    }
    this.away = this.near || reset ? 0 : this.away + dt
    if (this.hasHook) {
      this.hasHook = false
      const anchor = this.direction(this.hook.x, this.hook.y, this.hook.z)
      if (anchor.lengthSq() > .01) return this.bearing(anchor)
    }
    if (!this.near) return
    const v = this.direction(this.point.x, this.point.y, this.point.z)
    const dist = v.length()
    this.subjectDistance = dist
    const closeYeti = this.subjectId === YETI_ID && dist < 8
    if (v.z > (closeYeti ? .85 : .55) * dist) return
    return this.bearing(v)
  }

  private bearing(v: Vector3) {
    this.right = Math.atan2(v.x, -v.z)
    this.up = Math.atan2(v.y, Math.hypot(v.x, v.z))
    return this
  }
}
