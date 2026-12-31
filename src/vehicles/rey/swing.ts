import { MathUtils, Vector3 } from 'three/webgpu'
import type { RAPIER } from '../../core/physics'

const { clamp } = MathUtils

// Fristrom's GDC postmortem describes swinging from actual scenery. Insomniac's
// traversal talk links arcs, zips and timed exits. The constraint and assists
// below are Mira's, including the release window and the skim height.
export class Swing {
  readonly anchor = new Vector3()
  readonly radial = new Vector3()
  private readonly tangent = new Vector3()
  private readonly predicted = new Vector3()
  length = 0
  taut = false
  zip = false
  arrival = 0
  tension = 0

  attach(p: RAPIER.Vector, anchor: Vector3) {
    this.anchor.copy(anchor)
    this.length = this.radial.subVectors(p, anchor).length()
    this.taut = this.zip = false
    this.tension = this.arrival = 0
  }

  // Return the change of velocity before Rapier applies this tick's gravity.
  step(p: RAPIER.Vector, v: RAPIER.Vector, dt: number, g: number, forward: Vector3,
    steer: number, pump: number, reel: number, clearance: number, min: number, max: number, out: Vector3) {
    const n = this.radial.subVectors(p, this.anchor)
    const d = n.length()
    out.set(0, 0, 0)
    if (!(dt > 0 && d > .001 && Number.isFinite(d + v.x + v.y + v.z + dt + g + reel))) return
    n.divideScalar(d)
    const next = out.copy(v)
    next.y -= g * dt
    this.arrival = Math.max(0, this.arrival - dt)
    if (reel > 0 && d < 3.4 && this.zip) this.arrival = .19
    if (reel > 0 && d > min && this.anchor.y > p.y - .5) {
      this.zip = true
      // Brake in the last few metres. Shorten only by what the motor can
      // take up so a blocked zip can't store a huge impulse.
      const speed = Math.min(reel, Math.sqrt(125 * (d - min)))
      next.lerp(this.tangent.copy(n).multiplyScalar(-speed), Math.min(1, dt * 12))
      this.length = clamp(d + next.dot(n) * dt, min, max)
    } else {
      if (this.zip) this.length = d
      this.zip = false
      this.length = clamp(this.length - dt * (reel < 0 ? reel : pump * 3.2), min, max)
      const horizontal = Math.hypot(v.x, v.z)
      const dir = this.tangent.copy(forward)
      if (horizontal > 2) dir.set(v.x / horizontal, 0, v.z / horizontal)
      const x = dir.x, z = dir.z
      dir.set(x * pump * 6 - z * steer * 16, 0, z * pump * 6 + x * steer * 16)
      next.addScaledVector(dir.projectOnPlane(n), dt * clamp(2 - horizontal / 24, 0, 1))
    }
    // A low arc borrows a little lift from the winch. Shortening follows
    // the new trajectory so the rider doesn't free fall through slack.
    if (n.y < -.35 && clearance < 2.5 && Math.hypot(next.x, next.z) > 2) {
      const floor = clamp((.38 - clearance) * 6, -12, 3)
      if (next.y < floor) next.y = floor
    }
    // A rope resists outward travel only. Redirect part of the
    // lost dive energy along the tangent, then project the *end* of the
    // timestep onto the sphere. This includes the centripetal correction.
    const predicted = this.predicted.copy(n).multiplyScalar(d).addScaledVector(next, dt)
    // Small differences between the predicted and substepped endpoint
    // should not flicker the line or eat the player's release input.
    const excess = predicted.length() - this.length
    this.taut = excess >= -.01 && reel >= 0
    this.tension = 0
    if (excess >= 0) {
      const outward = Math.max(0, next.dot(n))
      const tangent = this.tangent.copy(next).addScaledVector(n, -outward)
      const speed = tangent.length()
      if (outward > 0 && speed > .1 && !this.zip) {
        const dive = Math.min(outward, Math.max(0, -v.y))
        const gain = Math.min(1.35, Math.hypot(speed, dive * .86) / speed)
        const pumpGain = 1 + dt * .045 * clamp(1 - speed / 32, 0, 1)
        predicted.addScaledVector(tangent, dt * (gain * pumpGain - 1))
      }
      this.tension = Math.max(0, predicted.length() - this.length) / (dt * dt)
      next.copy(predicted).setLength(this.length).addScaledVector(n, -d).divideScalar(dt)
    }
    next.y += g * dt
    next.sub(v)
  }

  release(v: RAPIER.Vector, out: Vector3) {
    out.set(0, 0, 0)
    const horizontal = Math.hypot(v.x, v.z)
    const climb = Math.atan2(v.y, horizontal) * 180 / Math.PI
    if (!this.taut || this.zip || horizontal < 2 || climb < 20 || climb > 55) return out
    const boost = Math.min(8, .32 * Math.hypot(horizontal, v.y))
    return out.set(v.x / horizontal, .78, v.z / horizontal).multiplyScalar(boost)
  }
}
