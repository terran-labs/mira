/**
 * The sweep a vehicle drags through the plants of the seabed (#229).
 *
 * Kelp, seaweed, plumes and seagrass used to part straight outward from a vehicle, wherever it
 * was going, and stood up the instant it left. Water does not do that: a hull pushes a bow of
 * water ahead of it and drags a wake behind, so fronds lean the way it travels and take a
 * moment to come back.
 *
 * This holds that as a handful of points the plant shaders read: the vehicle itself (the head),
 * which parts plants outward when it is still and leans them along its travel as it gathers
 * speed, and SWEEP_TRAIL points following its path behind it, each leaning plants the way the
 * vehicle was going when it passed, fainter the older it is. The trail points slide along the
 * recorded path continuously, so a frond's lean rises and falls smoothly: there is no memory
 * per plant, no texture, and nothing to build while playing.
 *
 * All of it is a few dozen float writes a physics step.
 */
import * as THREE from 'three/webgpu'
import { float, floor, max, smoothstep, vec2 } from 'three/tsl'
import { defineParam } from '../../../shared/params'

/** Points behind the vehicle. With the head, SWEEP_TRAIL + 1 points reach a plant's vertex shader. */
export const SWEEP_TRAIL = 3
export const SWEEP_POINTS = SWEEP_TRAIL + 1
/** How strongly each trail point leans plants, as a share of the head, oldest last. */
const TRAIL_SHARE = [0.85, 0.55, 0.25]
/** Metres between trail points at most, so a fast vehicle's sweep has no gap for a frond to stand up in. */
const TRAIL_GAP = 6
/** Path samples kept: at one every 0.25 m or 0.08 s, far more than the longest trail needs. */
const SAMPLES = 96

export const waterFrondBend = defineParam({
  id: 'water.frondBend', label: 'How far a passing vehicle bends sea plants', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05,
})
/** 0 parts plants straight outward at any speed, as before #229; 1 leans them wholly along the travel once moving. */
export const waterFrondAlong = defineParam({
  id: 'water.frondAlong', label: 'Sea plants lean along a vehicle\'s travel', group: 'Water', scope: 'client', default: 0.8, min: 0, max: 1, step: 0.05,
})
export const waterFrondRecover = defineParam({
  id: 'water.frondRecover', label: 'Sea plants stand back up after a vehicle, seconds', group: 'Water', scope: 'client', default: 1.6, min: 0.2, max: 5, step: 0.1,
})

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

interface Sample { x: number; y: number; z: number; t: number; dx: number; dz: number; moving: number }

export class FrondSweep {
  /** (x, y, z, strength) of each point, head first, in the vehicle's own tile coordinates. */
  readonly points = Array.from({ length: SWEEP_POINTS }, () => new THREE.Vector4(1e6, 1e6, 1e6, 0))
  /**
   * How each point moves a plant: (x, y) is the lean along the travel over the bed (world x
   * and z), already scaled by its share of the push; z is the share left for parting plants
   * straight outward.
   */
  readonly leans = Array.from({ length: SWEEP_POINTS }, () => new THREE.Vector3(0, 0, 1))
  /** The way the vehicle is travelling over the bed, a unit vector, or zero before it has moved. */
  readonly dir = new THREE.Vector2()
  private readonly ring: Sample[] = Array.from({ length: SAMPLES }, () => ({ x: 0, y: 0, z: 0, t: -Infinity, dx: 0, dz: 0, moving: 0 }))
  /** Index of the newest sample, and how many are in use. */
  private newest = 0
  private count = 0
  private lastX = NaN
  private lastY = NaN
  private lastZ = NaN

  /**
   * The vehicle is at (x, y, z) in tile coordinates, at `speed` m/s, at time `now` seconds.
   * Its direction is taken from where it was at the last call, so a caller need not know it.
   */
  move(x: number, y: number, z: number, speed: number, worldSize: number, now: number): void {
    if (!Number.isFinite(x + y + z + speed)) return
    const wrap = (d: number): number => d - worldSize * Math.round(d / worldSize)
    const mx = wrap(x - this.lastX), my = y - this.lastY, mz = wrap(z - this.lastZ)
    const flat = Math.hypot(mx, mz), moved = Math.hypot(mx, my, mz)
    // A teleport, a new world or the first call is not a drive: forget the path.
    const jumped = !Number.isFinite(moved) || moved > 6 + speed * 0.25
    if (jumped) { this.count = 0; this.dir.set(0, 0) }
    this.lastX = x; this.lastY = y; this.lastZ = z
    let flatSpeed = 0
    if (!jumped && flat > 1e-3) {
      // Eased toward the step's own direction, so a jolt of the suspension does not twitch a forest.
      const k = this.dir.lengthSq() > 0 ? 0.3 : 1
      this.dir.set(this.dir.x + (mx / flat - this.dir.x) * k, this.dir.y + (mz / flat - this.dir.y) * k)
      const n = this.dir.length()
      if (n > 1e-4) this.dir.divideScalar(n)
      flatSpeed = speed * flat / Math.max(moved, 1e-6)
    }
    const bend = Math.max(0, Math.min(2, waterFrondBend.value))
    const along = Math.max(0, Math.min(1, waterFrondAlong.value))
    // Standing still it only parts the plants; from walking pace up it carries them with it.
    const moving = this.dir.lengthSq() > 0 ? smooth(0.4, 5, flatSpeed) : 0
    const push = (0.85 + Math.min(0.65, speed * 0.03)) * bend
    const share = along * moving
    this.points[0].set(x, y, z, push)
    this.leans[0].set(this.dir.x * share, this.dir.y * share, 1 - share)

    // Record the path.
    const head = this.ring[this.newest]
    if (this.count === 0 || Math.hypot(wrap(x - head.x), wrap(z - head.z), y - head.y) > 0.25 || now - head.t > 0.08) {
      this.newest = (this.newest + 1) % SAMPLES
      this.count = Math.min(SAMPLES, this.count + 1)
      const s = this.ring[this.newest]
      s.x = x; s.y = y; s.z = z; s.t = now; s.dx = this.dir.x; s.dz = this.dir.y; s.moving = moving
    }

    // The trail: where the vehicle was a third, two thirds and the whole of the recovery time
    // ago, but never further apart than TRAIL_GAP, so the sweep stays one piece at speed.
    const recover = Math.max(0.2, waterFrondRecover.value)
    const stride = Math.min(recover / SWEEP_TRAIL, TRAIL_GAP / Math.max(flatSpeed, 0.01))
    for (let i = 0; i < SWEEP_TRAIL; i++) {
      const p = this.points[i + 1], l = this.leans[i + 1]
      const at = this.sampleAt(now - stride * (i + 1), worldSize)
      if (!at || !(along > 0)) { p.w = 0; continue }
      p.set(at.x, at.y, at.z, push * TRAIL_SHARE[i] * at.moving * along)
      l.set(at.dx, at.dz, 0)
    }
  }

  private readonly scratch: Sample = { x: 0, y: 0, z: 0, t: 0, dx: 0, dz: 0, moving: 0 }

  /** Where the vehicle was at time `t`, between the two samples either side of it; null before the path began. */
  private sampleAt(t: number, worldSize: number): Sample | null {
    let later: Sample | null = null
    for (let k = 0; k < this.count; k++) {
      const s = this.ring[(this.newest - k + SAMPLES) % SAMPLES]
      if (s.t <= t) {
        if (!later) return s
        const f = (t - s.t) / Math.max(1e-6, later.t - s.t), o = this.scratch
        const wrap = (d: number): number => d - worldSize * Math.round(d / worldSize)
        o.x = s.x + wrap(later.x - s.x) * f; o.y = s.y + (later.y - s.y) * f; o.z = s.z + wrap(later.z - s.z) * f
        o.dx = s.dx + (later.dx - s.dx) * f; o.dz = s.dz + (later.dz - s.dz) * f
        o.moving = s.moving + (later.moving - s.moving) * f; o.t = t
        return o
      }
      later = s
    }
    return null
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/**
 * The lean of a plant standing at `foot` (world, its root) and `height` metres tall, as a
 * level vector: about 1 beside a slow vehicle, up to about 1.5 beside a fast one. The plant's
 * material scales it by how far up the plant the vertex is.
 *
 * `points` and `leans` are uniforms of FrondSweep's arrays; `worldSize` wraps the world's seam.
 * The points are blended as a weighted mean scaled by the strongest, so two that overlap (the
 * head and the trail behind it) never push a plant further than one would.
 */
export function sweepLean(points: N[], leans: N[], foot: N, height: N, worldSize: N): N {
  let sum: N = vec2(0, 0), total: N = float(0), top: N = float(0)
  const mid = foot.y.add(height.mul(0.5))
  for (let i = 0; i < points.length; i++) {
    const p = points[i], l = leans[i]
    const rx = foot.x.sub(p.x), rz = foot.z.sub(p.z)
    const dx = rx.sub(floor(rx.div(worldSize).add(0.5)).mul(worldSize))
    const dz = rz.sub(floor(rz.div(worldSize).add(0.5)).mul(worldSize))
    const dist = dx.mul(dx).add(dz.mul(dz)).sqrt()
    const dy = p.y.sub(mid).abs()
    const w = smoothstep(float(8.0), float(1.3), dist).mul(smoothstep(height.mul(0.65).add(4.0), height.mul(0.32), dy)).mul(p.w)
    const out = vec2(dx, dz).div(max(dist, 0.25)).mul(l.z)
    sum = sum.add(out.add(vec2(l.x, l.y)).mul(w))
    total = total.add(w)
    top = max(top, w)
  }
  return sum.mul(top.div(max(total, 1e-4)))
}
