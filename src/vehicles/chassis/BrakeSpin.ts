/**
 * Brake and steer spins on slippery ground (#2059): hold the brake, steer, and the vehicle turns
 * flat circles as it slides on.
 *
 * Loosening the rear tyres alone cannot do it. A car with a loose tail and biting front tyres swings
 * round to travel backward and then stays there, like a shuttlecock: past half a turn the same front
 * tyres push it back. So each wheel's brake and motor are worked on their own, as an electric
 * vehicle's are, by one rule: a tyre bites while its push turns the vehicle the way the driver
 * steers, and skates while its push is against that. Going forward that brakes the inside wheels,
 * lets the outside motors pull a little and frees the tail. Going backward, half a turn later, the sides and ends change over by themselves.
 *
 * Every force is a tyre's: along or across the wheel, at its contact, against its slip or from its
 * motor, and never more than the grip there. Nothing here turns or moves the body directly.
 *
 * It fades in with how slippery the ground is, so dry ground keeps its service brake (#550) and its
 * handbrake drift. Straight braking, creeping and bots never use it.
 */
import {
  vehicleSpin, vehicleSpinAssist, vehicleSpinBrakeBias, vehicleSpinDrag, vehicleSpinDriveBias, vehicleSpinDryGrip, vehicleSpinGripFrom, vehicleSpinGripFull,
  vehicleSpinLooseGrip, vehicleSpinMinSpeed, vehicleSpinRate, vehicleSpinSteer,
} from '../../../shared/params'

/** Seconds for the spin to take hold, and to hand the tyres back once the brake or the steering is let go. */
const ENGAGE_S = 0.12
const RELEASE_S = 0.35
/** The spin fades out over this much speed (m/s) above `vehicle.spinMinSpeed`, into the ordinary brake. */
const SPEED_FADE = 1.5
/** The turn rate eases onto `vehicle.spinRate` over this share of it, from either side. */
const RATE_BAND = 0.25
/** Share of a wheel's slip its tyre takes out in one step, as the brush tyres do. */
const TYRE_DAMP = 0.5
const DEG = Math.PI / 180

const clamp01 = (v: number): number => v > 0 ? (v < 1 ? v : 1) : 0
const smooth = (v: number): number => { const u = clamp01(v); return u * u * (3 - 2 * u) }
const mix = (a: number, b: number, t: number): number => a + (b - a) * t

/** How far ground of this grip lets a vehicle spin: 1 on ice and snow, 0 on dry or wet ground. */
export function spinSurface(grip: number): number {
  if (!Number.isFinite(grip)) return 0
  const full = vehicleSpinGripFull.value, from = Math.max(full + 0.01, vehicleSpinGripFrom.value)
  return smooth((from - grip) / (from - full))
}

export interface SpinTyreOut { side: number; along: number; drive: number }

export class BrakeSpinState {
  /** The way it turns: 1 left, -1 right, 0 before the first spin. */
  dir = 0
  /** How much of the tyres' work the spin has, 0 to 1. */
  weight = 0
  /** The driver holds brake and steering, whatever the ground, 0 to 1. */
  turn = 0
  /** Mean grip of the ground under the wheels, from the last step that had any. */
  ground = 1
  private push = 0
  private catch = 0
  private sum = 0
  private count = 0

  get active(): boolean { return this.weight > 0.5 }
  /** Share of the slide catching assists that stay on. */
  get assist(): number { return 1 - this.weight }

  /** Sideways hold left to a craft without tyres of its own in a spin: 1 outside it, `vehicle.spinLooseGrip` in it. */
  get slide(): number { return mix(1, clamp01(vehicleSpinLooseGrip.value), this.weight) }

  /** A grounded wheel's surface grip (surfaceGrip.ts), for the next step's weight. */
  feel(grip: number): void { this.sum += grip; this.count++ }

  /** `asked` is a person holding the brake, not creeping; `steer` right positive; `yawRate` rad/s, left positive. */
  step(asked: boolean, steer: number, speed: number, yawRate: number, dt: number): void {
    if (this.count > 0) this.ground = this.sum / this.count
    const grounded = this.count > 0
    this.sum = this.count = 0
    const held = asked && Math.abs(steer) > vehicleSpinSteer.value && speed > vehicleSpinMinSpeed.value
    const dir = held ? (steer > 0 ? -1 : 1) : this.dir
    // Steering across to the other side starts a new spin.
    if (dir !== this.dir) { this.turn = 0; this.dir = dir }
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0
    this.turn = held ? Math.min(1, this.turn + step / ENGAGE_S) : Math.max(0, this.turn - step / RELEASE_S)
    const fade = clamp01((speed - vehicleSpinMinSpeed.value) / SPEED_FADE)
    this.weight = grounded ? clamp01(vehicleSpin.value) * smooth(this.turn) * fade * spinSurface(this.ground) : 0
    // Let go, the rate asked for is none: the same rule then grips against the turn and catches it.
    const full = vehicleSpinRate.value * DEG, band = full * RATE_BAND
    const most = held ? full * Math.min(1, Math.abs(steer)) : 0
    const rate = (Number.isFinite(yawRate) ? yawRate : 0) * dir
    this.push = clamp01((most - rate) / band)
    this.catch = clamp01((rate - most) / band)
  }

  /** The rear grip of a handbrake turn: the vehicle's own, and no more than `vehicle.spinDryGrip` while steering. */
  rearGrip(stock: number): number { return mix(stock, Math.min(stock, vehicleSpinDryGrip.value), smooth(this.turn)) }

  /**
   * One wheel's forces in the spin, blended over the ordinary ones already in `out`.
   * The wheel sits `right` and `back` of the centre of mass (m), its heading turned left by the angle
   * with this `cos` and `sin`. `vSide` and `vAlong` are its contact's speed across it (right positive)
   * and along it, `mass` its share of the body, `drive` its motor's force at this throttle, `cap` the grip
   * there and `motor` whether the wheel has one.
   */
  tyre(out: SpinTyreOut, right: number, back: number, cos: number, sin: number, vSide: number, vAlong: number, mass: number, dt: number, drive: number, cap: number, motor = true): void {
    const w = this.weight
    if (!(w > 0) || !(cap >= 0) || !(dt > 0)) return
    // How each force turns the body, left positive.
    const armSide = (back * cos + right * sin) * this.dir, armAlong = (right * cos - back * sin) * this.dir
    const stop = -mass * TYRE_DAMP / dt
    const loose = clamp01(vehicleSpinLooseGrip.value)
    let side = stop * vSide
    const sideCap = cap * mix(loose, 1, side * armSide > 0 ? this.push : this.catch)
    side = Math.max(-sideCap, Math.min(sideCap, side))
    // What the sideways push leaves of the grip, and how much of that this wheel's motor or brake may use.
    const room = Math.sqrt(Math.max(0, cap * cap - side * side))
    const driven = drive * armAlong > 0
    const drag = clamp01(vehicleSpinDrag.value)
    let along = driven ? drive : stop * vAlong
    if (driven || along * armAlong > 0) {
      const use = driven ? this.push * clamp01(vehicleSpinDriveBias.value) : mix(drag, 1, this.push * clamp01(vehicleSpinBrakeBias.value))
      along = Math.max(-room * use, Math.min(room * use, along))
    } else {
      // Braking this wheel would hold the spin back. Until it is up to speed the wheel's motor helps, or without
      // one it rolls free; then it brakes again.
      const held = Math.max(-room * drag, Math.min(room * drag, along))
      along = mix(held, motor ? Math.sign(armAlong) * room * clamp01(vehicleSpinAssist.value) : 0, this.push)
    }
    out.side = mix(out.side, side, w)
    out.along = mix(out.along, along, w)
    out.drive = driven ? along * w : 0
  }

  reset(): void { this.dir = this.weight = this.turn = this.push = this.catch = this.sum = this.count = 0; this.ground = 1 }
}
