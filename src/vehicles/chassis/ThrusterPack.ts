/**
 * A cold-gas thruster pack a ray-wheeled truck can carry (issues 451, 778; mounted on Cyber
 * Standard). Pure numbers: it reads the driver's controls and its own tank and says what force
 * and torque the nozzles make, in the body's frame. The vehicle applies them, draws the plumes
 * and plays the hiss; nothing here touches the physics world.
 *
 * Space selects a linear channel on every tick. The driver can go straight from lift
 * to rear boost (W) or airborne braking (S) without releasing Space. Shift remains
 * an independent lift control for pitching while climbing.
 *
 * Linear thrust channels burn 1.0 tank-second per second; attitude RCS
 * channels burn `attitudeCost` (default 0.15) so orienting never starves thrust fuel. An empty
 * tank fires nothing until it refills. The tank recharges only while no channel is firing,
 * after `rechargeDelay` seconds, so the pack is a burst, not a hover.
 *
 * Frame: +X right, +Y up, -Z forward, as every vehicle. Force in force units (mass units times
 * m/s^2), so `mass` sets how hard a full channel pushes; torque as angular acceleration times
 * the inertia the vehicle passes, so a heavier truck turns as briskly as a light one.
 */

export interface ThrusterTune {
  /** Tank capacity, seconds of one full linear thrust channel. */
  capacity: number
  /** Refill rate, tank-seconds per second. */
  recharge: number
  /** Seconds after the last firing before the tank refills. */
  rechargeDelay: number
  /** Accelerations a full channel gives, m/s^2: rear boost, ground pop, air belly lift. */
  boost: number
  pop: number
  lift: number
  /** Angular accelerations a full channel gives, rad/s^2: pitch, yaw, roll. */
  pitch: number
  yaw: number
  roll: number
  /** Share of yaw that is also rolled into the turn (0 = pure orthogonal yaw). */
  yawRoll: number
  /** Tank burn multiplier per attitude RCS axis relative to 1.0 linear thrust. */
  attitudeCost: number
}

export const DEFAULT_THRUSTERS: Readonly<ThrusterTune> = {
  capacity: 6, recharge: 0.6, rechargeDelay: 0.8,
  boost: 14, pop: 22, lift: 12.5,
  pitch: 3.2, yaw: 2.4, roll: 4.5, yawRoll: 0, attitudeCost: 0.15,
}

/** The controls the pack reads, as the shared input has them. */
export interface ThrusterInput {
  /** Throttle / air pitch, W positive, S negative. */
  y: number
  /** Steering / air roll, A negative, D positive. */
  x: number
  /** Air yaw, Q negative, E positive. */
  w: number
  space: boolean
  /** Shift held (air: belly VTOL lift / landing cushion; ignored on the ground). */
  lift?: boolean
  /** Forward speed in the body frame, used to taper retro thrust to zero at rest. */
  forwardSpeed?: number
  /** Fractional extra belly thrust on a descending approach. */
  flare?: number
}

export interface ThrusterOut {
  /** Body-frame force, force units. */
  fx: number; fy: number; fz: number
  /** Body-frame torque about +X (nose up), +Y (yaw left) and +Z (roll left). */
  tx: number; ty: number; tz: number
  /** Signed body-axis commands after fuel limiting, plus actual linear nozzle demand. */
  pitch: number; roll: number; yaw: number; belly: number; boost: number; retro: number
  /** Tank use this step as a share of a full channel, for the plumes and the hiss. */
  firing: number
}

const clamp1 = (v: number): number => Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0))

export class ThrusterPack {
  /** Tank level, tank-seconds (0 empty, `tune.capacity` full). */
  fuel: number
  private idle = Infinity
  readonly out: ThrusterOut = { fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0, firing: 0, pitch: 0, roll: 0, yaw: 0, belly: 0, boost: 0, retro: 0 }

  constructor(readonly tune: ThrusterTune = DEFAULT_THRUSTERS) { this.fuel = tune.capacity }

  /** The tank's level, 0 to 1, for a gauge. */
  get level(): number { return this.tune.capacity > 0 ? this.fuel / this.tune.capacity : 0 }

  refill(): void { this.fuel = this.tune.capacity; this.idle = Infinity }

  /**
   * One step. `grounded` says which set of controls applies; `mass` and `inertia` (about X, Y, Z)
   * turn the accelerations into force and torque. Kinematic replicas only draw thrust and don't spend local fuel.
   */
  step(input: ThrusterInput, grounded: boolean, dt: number, mass: number, inertia: { x: number; y: number; z: number }, replica = false): ThrusterOut {
    const t = this.tune, o = this.out
    o.fx = o.fy = o.fz = o.tx = o.ty = o.tz = o.firing = 0
    o.pitch = o.roll = o.yaw = o.belly = o.boost = o.retro = 0
    if (!(dt > 0 && Number.isFinite(dt)) || !Number.isFinite(mass + inertia.x + inertia.y + inertia.z)) return o
    const y = clamp1(input.y), x = clamp1(input.x), w = clamp1(input.w)
    const boost = input.space && y > 0 ? y : 0
    const braking = input.space && y < 0 && !grounded
    const speed = input.forwardSpeed ?? 0
    // A proportional final approach avoids reversing a slow truck, even on a long step.
    const retro = braking && Number.isFinite(speed) && t.boost > 0
      ? Math.min(-y, Math.max(0, speed) / (t.boost * Math.max(dt, 0.35))) : 0
    const belly = input.space ? y === 0 : input.lift && !grounded
    const pop = belly && grounded ? 1 : 0
    const lift = belly && !grounded ? 1 + Math.max(0, clamp1(input.flare ?? 0)) : 0
    const pitch = !grounded && !input.space ? -y : 0
    const yaw = grounded || boost ? 0 : -w
    const roll = grounded || boost ? 0 : -x
    const linearAsked = boost + retro + pop + lift
    const attitudeAsked = Math.abs(pitch) + Math.abs(yaw) + Math.abs(roll)
    const activeAsked = linearAsked + attitudeAsked
    if (activeAsked <= 0) {
      if (replica) return o
      this.idle += dt
      if (this.idle >= t.rechargeDelay) this.fuel = Math.min(t.capacity, this.fuel + t.recharge * dt)
      return o
    }
    if (!replica) this.idle = 0
    const attCost = Number.isFinite(t.attitudeCost) ? Math.max(0, t.attitudeCost) : 0.15
    const burnRate = linearAsked + attitudeAsked * attCost
    // The tank gives what it has: every channel scaled alike when it runs short.
    const need = burnRate * dt
    const give = replica ? 1 : this.fuel <= 0 ? 0 : need > 0 ? Math.min(1, this.fuel / need) : 1
    if (!replica && need > 0) this.fuel = Math.max(0, this.fuel - need * give)
    if (give <= 0) return o
    o.firing = activeAsked * give
    o.pitch = pitch * give; o.roll = roll * give; o.yaw = yaw * give
    o.belly = (lift + pop) * give; o.boost = boost * give; o.retro = retro * give
    // (+ 0: a product with an idle channel's 0 can be -0.)
    o.fz = (retro - boost) * t.boost * mass * give + 0
    o.fy = (pop * t.pop + lift * t.lift) * mass * give + 0
    o.tx = pitch * t.pitch * inertia.x * give + 0
    o.ty = yaw * t.yaw * inertia.y * give + 0
    o.tz = (roll * t.roll + yaw * t.yaw * t.yawRoll) * inertia.z * give + 0
    return o
  }
}
