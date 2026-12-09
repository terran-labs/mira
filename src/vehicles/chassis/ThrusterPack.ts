/**
 * A cold-gas thruster pack a ray-wheeled truck can carry (issue 451; for the Cyber to plug in,
 * Wave 3B). Pure numbers: it reads the driver's controls and its own tank and says what force
 * and torque the nozzles make, in the body's frame. The vehicle applies them, draws the plumes
 * and plays the hiss; nothing here touches the physics world.
 *
 * The controls, as the owner set them out:
 *
 *   On the ground  W + Space   a boost out of the rear nozzles, along the body's forward axis
 *                  Space       a pop off the lower nozzles, along the body's up axis
 *   In the air     Space       lift along the body's up axis
 *                  W / S       pitch, nose down / nose up
 *                  A / D       yaw, with a share of roll into the turn
 *                  Q / E       barrel roll
 *
 * That is nine channels (forward boost, ground pop, air lift, and pitch, yaw and roll each way)
 * from one tank. Every channel draws on the tank in proportion to how hard it fires; an empty
 * tank fires nothing until it refills. The tank recharges only while no channel is firing,
 * after `rechargeDelay` seconds, so the pack is a burst, not a hover.
 *
 * Frame: +X right, +Y up, -Z forward, as every vehicle. Force in force units (mass units times
 * m/s^2), so `mass` sets how hard a full channel pushes; torque as angular acceleration times
 * the inertia the vehicle passes, so a heavier truck turns as briskly as a light one.
 */

export interface ThrusterTune {
  /** Tank capacity, seconds of one full channel. */
  capacity: number
  /** Refill rate, tank-seconds per second. */
  recharge: number
  /** Seconds after the last firing before the tank refills. */
  rechargeDelay: number
  /** Accelerations a full channel gives, m/s^2: rear boost, ground pop, air lift. */
  boost: number
  pop: number
  lift: number
  /** Angular accelerations a full channel gives, rad/s^2: pitch, yaw, roll. */
  pitch: number
  yaw: number
  roll: number
  /** Share of yaw that is also rolled into the turn. */
  yawRoll: number
}

export const DEFAULT_THRUSTERS: Readonly<ThrusterTune> = {
  capacity: 3, recharge: 0.6, rechargeDelay: 0.8,
  boost: 14, pop: 22, lift: 12.5,
  pitch: 3.2, yaw: 2.4, roll: 4.5, yawRoll: 0.35,
}

/** The controls the pack reads, as the shared input has them. */
export interface ThrusterInput {
  /** Throttle, W positive, S negative. */
  y: number
  /** Steering, A negative, D positive. */
  x: number
  /** Q negative, E positive. */
  w: number
  /** Space held. */
  space: boolean
}

export interface ThrusterOut {
  /** Body-frame force, force units. */
  fx: number; fy: number; fz: number
  /** Body-frame torque about +X (nose up), +Y (yaw left) and +Z (roll left). */
  tx: number; ty: number; tz: number
  /** Tank use this step as a share of a full channel, for the plumes and the hiss. */
  firing: number
}

const clamp1 = (v: number): number => Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0))

export class ThrusterPack {
  /** Tank level, tank-seconds (0 empty, `tune.capacity` full). */
  fuel: number
  private idle = Infinity
  readonly out: ThrusterOut = { fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0, firing: 0 }

  constructor(readonly tune: ThrusterTune = DEFAULT_THRUSTERS) { this.fuel = tune.capacity }

  /** The tank's level, 0 to 1, for a gauge. */
  get level(): number { return this.tune.capacity > 0 ? this.fuel / this.tune.capacity : 0 }

  /** Fill the tank (a respawn, a new vehicle). */
  refill(): void { this.fuel = this.tune.capacity; this.idle = Infinity }

  /**
   * One step. `grounded` says which set of controls applies; `mass` and `inertia` (about X, Y, Z)
   * turn the accelerations into force and torque. Returns `this.out`, reused.
   */
  step(input: ThrusterInput, grounded: boolean, dt: number, mass: number, inertia: { x: number; y: number; z: number }): ThrusterOut {
    const t = this.tune, o = this.out
    o.fx = o.fy = o.fz = o.tx = o.ty = o.tz = o.firing = 0
    if (!(dt > 0)) return o
    const y = clamp1(input.y), x = clamp1(input.x), w = clamp1(input.w)
    // What each channel asks, 0 to 1, before the tank has its say.
    let boost = 0, pop = 0, lift = 0, pitch = 0, yaw = 0, roll = 0
    if (grounded) {
      if (input.space && y > 0) boost = y
      else if (input.space) pop = 1
    } else {
      if (input.space) lift = 1
      pitch = -y            // W pitches the nose down, S up.
      yaw = -x              // D yaws right.
      roll = -w             // E rolls right.
    }
    const asked = boost + pop + lift + Math.abs(pitch) + Math.abs(yaw) + Math.abs(roll)
    if (asked <= 0) {
      this.idle += dt
      if (this.idle >= t.rechargeDelay) this.fuel = Math.min(t.capacity, this.fuel + t.recharge * dt)
      return o
    }
    this.idle = 0
    // The tank gives what it has: every channel scaled alike when it runs short.
    const need = asked * dt
    const give = this.fuel <= 0 ? 0 : Math.min(1, this.fuel / need)
    this.fuel = Math.max(0, this.fuel - need * give)
    if (give <= 0) return o
    o.firing = asked * give
    // (+ 0: a product with an idle channel's 0 can be -0.)
    o.fz = -boost * t.boost * mass * give + 0
    o.fy = (pop * t.pop + lift * t.lift) * mass * give + 0
    o.tx = pitch * t.pitch * inertia.x * give + 0
    o.ty = yaw * t.yaw * inertia.y * give + 0
    o.tz = (roll * t.roll + yaw * t.yaw * t.yawRoll) * inertia.z * give + 0
    return o
  }
}
