/**
 * Which way a driver is looking (issue #1094), so the Murmur can draw where they will see it.
 *
 * The chase camera (src/core/ChaseCamera.ts) swings after a vehicle's travel most of a second
 * late. A drawing hung off the vehicle's nose leaves an upright phone's narrow picture in every
 * turn. This follows each person's motion with the same lags, on every client alike: it reads the
 * vehicle, never this client's camera, so a player who looks about does not move the drawing.
 *
 * It is the one part of the flock with a memory, about two seconds of it. `score.ts` stays a pure
 * function of what comes out of here, and a player who joins late agrees with the room once those
 * seconds have passed.
 */
import { EYE_BACK, EYE_UP, FULL, LOWEST, type MurmurView } from './score'

/** The camera's own smoothing: velocity (per second), the turn's spring (s), and the last ease (per second). */
const STEADY = 5, SPRING = 0.45, LAST = 8.5
/** The camera pitches with this share of the ground's slope. */
const SLOPE = 0.45
/** How fast the drawing comes nearer, and goes out again, per second. */
const NEARER = 2.5, FURTHER = 0.7
/** The nearest a drawing comes, as a share of its full distance. */
const NEAREST = 0.4
/** Half a drawing's depth, as a share of its distance: it stops this much short of the rock. */
const DEPTH = 0.17
/** Metres between samples of the ground ahead, and how far they go: just past a drawing at full distance. */
const STEP = 4, LOOK = FULL * (1 + DEPTH) + STEP

export interface Moving {
  x: number; y: number; z: number
  vx: number; vy: number; vz: number
  qx: number; qy: number; qz: number; qw: number
}

const ease = (dt: number, rate: number): number => 1 - Math.exp(-dt * rate)
const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v))
/** The short way round from `b` to `a`. */
const between = (a: number, b: number): number => Math.atan2(Math.sin(a - b), Math.cos(a - b))

export class ViewFollower implements MurmurView {
  yaw = 0
  pitch = 0
  scale = 1
  private started = false
  private vx = 0; private vy = 0; private vz = 0
  private x = 0; private z = 0
  private spring = 0; private rate = 0
  private aloft = 0
  private backing = 0

  step(p: Moving, dt: number, ground: (x: number, z: number) => number): this {
    // A person who has just arrived, or was set down somewhere else, is looked at afresh.
    const fresh = !this.started || !(dt < 0.5) || Math.hypot(p.x - this.x, p.z - this.z) > 40 + 2 * dt * Math.hypot(p.vx, p.vz)
    this.started = true
    this.x = p.x; this.z = p.z
    const k = fresh ? 1 : ease(dt, STEADY)
    this.vx += (p.vx - this.vx) * k; this.vy += (p.vy - this.vy) * k; this.vz += (p.vz - this.vz) * k

    // The way the vehicle faces (its nose is toward -Z), and the way it goes.
    const nx = -2 * (p.qx * p.qz + p.qw * p.qy), nz = 2 * (p.qx * p.qx + p.qy * p.qy) - 1
    const pace = Math.hypot(this.vx, this.vz)
    let dx = nx, dz = nz
    if (pace > 1e-3) {
      dx = this.vx / pace; dz = this.vz / pace
      // Slow, it looks past the nose. Backing up it does too, until the reversing has gone on a while.
      const against = clamp(-(dx * nx + dz * nz) * 2, 0, 1)
      this.backing = against > 0.5 && pace < 12 ? this.backing + dt : Math.max(0, this.backing - dt * 2)
      const hold = against * clamp(3.5 - this.backing, 0, 1) * clamp((12 - pace) * 0.25, 0, 1)
      const nose = Math.max(hold, clamp(1 - (pace - 1) * 0.25, 0, 1) * 0.6)
      dx += (nx - dx) * nose; dz += (nz - dz) * nose
    }
    // Standing still, the view stays where it was.
    const wanted = (pace > 1 || fresh) && Math.hypot(dx, dz) > 1e-3 ? Math.atan2(-dx, -dz) : this.spring
    if (fresh) { this.spring = this.yaw = wanted; this.rate = 0 } else {
      const change = -between(wanted, this.spring), omega = 2 / SPRING, x = omega * dt
      const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x), temp = (this.rate + omega * change) * dt
      this.rate = (this.rate - omega * temp) * decay
      this.spring += (change + temp) * decay - change
      this.yaw += between(this.spring, this.yaw) * ease(dt, LAST)
    }

    // Up and down: with the hill on the ground, with the flight path once properly in the air.
    const hx = -Math.sin(this.yaw), hz = -Math.cos(this.yaw)
    const up = clamp((p.y - ground(p.x, p.z) - 2) * 0.25, 0, 1)
    this.aloft += (up - this.aloft) * (fresh ? 1 : ease(dt, 1))
    const hill = Math.atan2(ground(p.x + hx * 7, p.z + hz * 7) - ground(p.x - hx * 4, p.z - hz * 4), 11) * SLOPE
    const path = pace > 1 ? Math.atan2(this.vy, pace) : 0
    this.pitch += (hill + (path - hill) * this.aloft - this.pitch) * (fresh ? 1 : ease(dt, 2.5))

    // How far the driver can see past the ground ahead, along the underside of a drawing.
    const slope = Math.tan(clamp(this.pitch + LOWEST, -1.2, 1.2))
    let clear = LOOK
    for (let d = STEP; d <= LOOK; d += STEP) {
      if (ground(p.x + hx * d, p.z + hz * d) > p.y + EYE_UP + (d + EYE_BACK) * slope) { clear = d - STEP; break }
    }
    const room = clamp((clear / (1 + DEPTH) + EYE_BACK) / (FULL + EYE_BACK), NEAREST, 1)
    this.scale += (room - this.scale) * (fresh ? 1 : ease(dt, room < this.scale ? NEARER : FURTHER))
    return this
  }
}
