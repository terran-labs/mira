import { MathUtils, type BufferAttribute } from 'three/webgpu'
import type { ReyPoseInput } from './ReyRig'
import { REY_REST_HEIGHT } from './params'

const { clamp, lerp, smoothstep } = MathUtils

// The stitched edge sits just inside the rolled lower lip of the ceramic collar.
export const COLLAR = { y: .456, z: .005, radiusX: .118, radiusZ: .111, halfArc: 2.13 }

/** One spool for all three detail levels. A shore wave can reverse a partial
 * wind without restarting it. Hold the binding until the boots clear the water. */
export class CapeReel {
  private travel = 0
  private wet = false
  get retraction(): number { return smoothstep(this.travel, 0, 1) }

  update(p: ReyPoseInput): void {
    const dt = Number.isFinite(p.dt) ? clamp(p.dt, 0, .1) : 0
    const depth = p.waterDepth ?? -Infinity
    // A shelving beach can leave him wading for several strides before
    // buoyancy takes over. Start at knee depth so the hem cannot drag.
    const wading = !p.boardActive && Number.isFinite(depth) && depth > .38 - REY_REST_HEIGHT
    if (p.swimming || wading) this.wet = true
    else if (p.reset || !(depth > -REY_REST_HEIGHT) || p.boardActive) this.wet = false
    const pre = p.capeRetract ?? 0
    const target = this.wet ? 1 : Number.isFinite(pre) ? clamp(pre, 0, 1) : 0
    const rate = target > this.travel ? .36 : .72
    this.travel = p.reset ? target : this.travel + clamp(target - this.travel, -dt / rate, dt / rate)
  }
}

/** Feed the binding along the solved folds, from the hem up and over the
 * shoulder. Read backwards so the next source row is still untouched.
 * The first fifth of the fabric follows the finer rows around the neck. */
export function reelCloth(position: BufferAttribute, width: number, shoulder: number, drop: number, wound: number): void {
  const stride = width + 1
  for (let row = shoulder + drop; row > 0; row--) {
    const distance = row <= shoulder ? .2 * row / shoulder : .2 + .8 * (row - shoulder) / drop
    const remaining = distance * (1 - wound)
    const sample = remaining < .2 ? remaining * 5 * shoulder : shoulder + (remaining - .2) * 1.25 * drop
    const lower = Math.min(row - 1, Math.floor(sample))
    const t = sample - lower
    for (let col = 0; col <= width; col++) {
      const a = lower * stride + col, b = a + stride
      position.setXYZ(row * stride + col,
        lerp(position.getX(a), position.getX(b), t),
        lerp(position.getY(a), position.getY(b), t),
        lerp(position.getZ(a), position.getZ(b), t))
    }
  }
}
