/**
 * Lift me out (#542): the player's own way out of ground that has been shaped shut around them.
 *
 * The owner, 24 December 2026: "Yes, add it." It is offered only while there is no way to drive
 * out (build/wayOut.ts), and only the player's press starts it. The vehicle is flown up, over the
 * bank and down by impulses, never placed: it rises clear of the ground between, crosses, levels
 * itself and is set down gently. Its driving controls rest until it is down; opening the Zorb lets go.
 *
 * If something overhead will not let it pass, it is set down where it was going instead. A way out
 * that can fail is no way out.
 */
import * as THREE from 'three/webgpu'
import { defineParam } from '../../shared/params'
import type { RAPIER } from '../core/physics'

// Read once, at the press.
export const liftClearance = defineParam<number>({
  id: 'lift.clearance', label: 'Lift me out: height over the ground it crosses (m)', group: 'Build', scope: 'client', default: 5, min: 2, max: 20, step: 0.5,
})
export const liftPace = defineParam<number>({
  id: 'lift.pace', label: 'Lift me out: time to rise, and to cross (s)', group: 'Build', scope: 'client', default: 2.2, min: 1, max: 8, step: 0.1,
})
export const liftPush = defineParam<number>({
  id: 'lift.push', label: 'Lift me out: how hard it speeds up and slows down (m/s²)', group: 'Build', scope: 'client', default: 24, min: 8, max: 60, step: 1,
})
/** The speeds that pacing stays between, m/s. */
const SLOWEST = 5
const FASTEST = 45
/** Speed it touches down at, m/s. */
const TOUCH = 1.2
/** Making no headway for this long, s, means something is in the way. */
const STALLED = 1.5

export type LiftStep = 'lifting' | 'down' | 'blocked'

const speedFor = (metres: number, pace: number): number => Math.max(SLOWEST, Math.min(FASTEST, metres / pace))

const impulse = { x: 0, y: 0, z: 0 }
const spin = { x: 0, y: 0, z: 0 }
const up = new THREE.Vector3()
const turn = new THREE.Quaternion()

export class LiftOut {
  /** Height of the vehicle's centre to cross at. */
  private readonly over: number
  private readonly rise: number
  private readonly cross: number
  private readonly clearance = liftClearance.value
  private readonly push = liftPush.value
  private nearest = Infinity
  private stalled = 0

  /**
   * `ground` is what a vehicle rests on at a point, `rest` how high its centre rides above that.
   */
  constructor(
    from: { x: number; y: number; z: number }, readonly to: { x: number; z: number },
    private readonly ground: (x: number, z: number) => number, private readonly rest: number,
  ) {
    const dx = to.x - from.x, dz = to.z - from.z, far = Math.hypot(dx, dz)
    let high = Math.max(from.y - rest, ground(to.x, to.z))
    for (let d = 0; d < far; d += 2) high = Math.max(high, ground(from.x + dx * d / far, from.z + dz * d / far))
    this.over = high + rest + this.clearance
    this.rise = speedFor(this.over - from.y, liftPace.value)
    this.cross = speedFor(far, liftPace.value)
  }

  /** The world's seam was crossed: everything moved by a whole tile. */
  shift(dx: number, dz: number): void { this.to.x += dx; this.to.z += dz }

  /** The speed from which a stop within `metres` is still gentle. */
  private braking(metres: number): number { return Math.sqrt(Math.max(0, metres) * this.push) }

  /** One physics step: push the body the way it should be going. `gravity` is the pull on it, m/s² down. */
  step(body: RAPIER.RigidBody, mass: number, gravity: number, dt: number): LiftStep {
    const p = body.translation(), v = body.linvel()
    const dx = this.to.x - p.x, dz = this.to.z - p.z, far = Math.hypot(dx, dz)
    const floor = this.ground(p.x, p.z) + this.rest
    const landing = far < 2
    if (landing && p.y - floor < 0.25) return 'down'

    // Headway is height still to rise, then ground still to cross, then height still to come down.
    const left = far + (landing ? p.y - floor : 0) + (landing ? 0 : Math.max(0, this.over - p.y))
    if (left < this.nearest - 0.2) { this.nearest = left; this.stalled = 0 }
    else if ((this.stalled += dt) > STALLED) return 'blocked'

    // Across only as fast as the height allows: nothing until it is nearly over the bank.
    const clear = landing ? 1 : Math.max(0, Math.min(1, (p.y - this.over + this.clearance) / (this.clearance * 0.6)))
    const along = Math.min(this.cross * clear, this.braking(far))
    const vx = far > 0.01 ? dx / far * along : 0, vz = far > 0.01 ? dz / far * along : 0
    const climb = this.over - p.y
    const vy = landing ? -Math.min(this.rise, this.braking(p.y - floor - 0.25) * 0.7 + TOUCH) : Math.sign(climb) * Math.min(this.rise, this.braking(Math.abs(climb)))
    const most = this.push * dt
    impulse.x = mass * Math.max(-most, Math.min(most, vx - v.x))
    impulse.y = mass * (Math.max(-most, Math.min(most, vy - v.y)) + gravity * dt)
    impulse.z = mass * Math.max(-most, Math.min(most, vz - v.z))
    body.applyImpulse(impulse, true)

    // Level, with the heading kept: turn about the axis from its own up to the world's.
    const r = body.rotation(), w = body.angvel()
    up.set(0, 1, 0).applyQuaternion(turn.set(r.x, r.y, r.z, r.w))
    const tilt = Math.acos(Math.max(-1, Math.min(1, up.y)))
    let ax = -up.z, az = up.x
    const len = Math.hypot(ax, az)
    if (len > 1e-3) { ax /= len; az /= len } else { ax = tilt > 1 ? 1 : 0; az = 0 }
    const rate = Math.min(3, tilt * 3), ease = Math.min(1, dt * 6)
    spin.x = w.x + (ax * rate - w.x) * ease
    spin.y = w.y * (1 - ease)
    spin.z = w.z + (az * rate - w.z) * ease
    body.setAngvel(spin, true)
    return 'lifting'
  }
}
