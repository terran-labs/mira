import { MathUtils } from 'three/webgpu'
import { diveSpeed, REY_REST_HEIGHT, swimSpeed } from './params'

// Depth is measured down from the local wave to the capsule centre.
export const WATERLINE = .26
const FLOAT_DEPTH = REY_REST_HEIGHT + WATERLINE
type Vector = { x: number; y: number; z: number }

export class ReySwim {
  active = false
  diving = false
  private first = true
  readonly force = { x: 0, y: 0, z: 0 }

  reset(): void {
    this.first = true
    this.active = this.diving = false
  }

  sample(depth: number, waterColumn: number, vertical: number): void {
    // Hysteresis keeps a small wave from flipping the thumb controls under a finger.
    this.active = depth > -.5 && waterColumn > FLOAT_DEPTH - (this.active ? .23 : .12)
    // A restored pose at depth is already diving. Momentum on an ordinary
    // water entry alone must never switch the swimmer to neutral buoyancy.
    if (!this.active) this.diving = false
    else if (vertical < -.05) this.diving = true
    else if (depth < WATERLINE + .13) this.diving = false
    else if (this.first && depth > .7) this.diving = true
    this.first = false
  }

  /** Buoyancy balances gravity throughout the solver step. At depth, drag
   * brings the swimmer to rest wherever the last stroke ended. */
  stroke(mass: number, gravity: number, velocity: Vector, depth: number,
    dx: number, dz: number, vertical: number, waveSpeed: number): Vector {
    const scale = 1 / Math.max(1, Math.hypot(dx, dz, vertical))
    const speed = swimSpeed.value * scale
    const f = this.force
    f.x = mass * (dx * speed - velocity.x) * 6
    f.z = mass * (dz * speed - velocity.z) * 6
    const rise = MathUtils.clamp((depth - WATERLINE) * 3.8, -3, diveSpeed.value)
    const follow = MathUtils.clamp(waveSpeed, -1.5, 1.5) * (1 - MathUtils.smoothstep(Math.abs(depth - WATERLINE), .1, .6))
    const target = this.diving ? vertical * diveSpeed.value * scale : rise + follow
    f.y = mass * (gravity + (target - velocity.y) * 8)
    return f
  }
}
