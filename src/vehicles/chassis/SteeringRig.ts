/**
 * All-wheel steering for ray-wheeled trucks (issue 451, extracted from the Omega; the Cyber
 * plugs in next), with the airborne reach of issue 513.
 *
 *   Fronts    turn as far as `steerAngle` at walking pace, and less with speed, by the
 *             authority curve (`SteerAuthority`).
 *   Rears     turn against the fronts at low speed for a tight circle, by up to `rearSteer`,
 *             fading out over `rearFade` m/s. A tandem axle takes its `steerShare` of that.
 *   Crab      Q and E turn every wheel the same way. The angle eases to the truck's
 *             retained share over CRAB_FADE so it moves diagonally without turning.
 *   Air       with no wheel on the ground nothing grips, so the speed limits mean nothing: the
 *             fronts and the rears reach their slow-speed angles (`airReach` blends to that),
 *             which spins the wheels' gyroscopes over for a landing (BrushDrivetrain airborneGyro).
 *
 * The authority curve. The Omega's first one asked a steady turn for TURN_SHARE of the grip,
 * `atan(L * grip * g * share / v^2)`: at 30 m/s that was 3.44 degrees and at 40 m/s 1.94, a
 * choke the owner felt as a truck that would not turn at speed. `gripAuthority` keeps that
 * shape and adds `floorDeg`, the least the fronts may turn at any speed: the extra is what the
 * tyres saturate on, so it is felt as the truck pulling harder into the turn, not as a spin.
 */

const RAD = Math.PI / 180
const smooth = (x: number, a: number, b: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

/** The most the fronts may turn at speed `v` (m/s), radians, on a truck of `wheelbase` metres. */
export type SteerAuthority = (v: number, wheelbase: number, grip: number, gravity: number) => number

export interface GripAuthorityTune {
  /** Share of the tyres' grip a full steering input may ask for in a steady turn. */
  turnShare: number
  /** The least the fronts turn at any speed, degrees. */
  floorDeg: number
}

/** The grip-limited curve with a floor (see the module's note). */
export function gripAuthority(tune: GripAuthorityTune): SteerAuthority {
  return (v, wheelbase, grip, gravity) => gripAuthorityAt(v, wheelbase, grip, gravity, tune.turnShare, tune.floorDeg)
}
/** As `gripAuthority`, without making a closure: for the per-step call. */
export function gripAuthorityAt(v: number, wheelbase: number, grip: number, gravity: number, turnShare: number, floorDeg: number): number {
  const s = Math.abs(v)
  const hold = s > 1 ? Math.atan(wheelbase * grip * gravity * turnShare / (s * s)) : Math.PI / 2
  return Math.max(hold, Math.max(0, floorDeg) * RAD)
}

/** The Omega's original curve, kept for reference and for the tests that compare against it. */
export const LEGACY_TURN_SHARE = 1.15

export interface SteerLimits {
  /** Furthest the fronts turn at walking pace, degrees. */
  steerAngle: number
  /** Furthest the rears turn against them at walking pace, degrees. */
  rearSteer: number
  /** Crab steer angle, degrees. */
  crabAngle: number
  /** Fraction of crab lock retained at speed. Trucks without a setting keep CRAB_FAST. */
  crabFast?: number
  /** The tyres' grip, as a multiple of load. */
  grip: number
  /** Share of the grip a full input asks for at speed (see `gripAuthority`). */
  turnShare: number
  /** The least the fronts turn at any speed, degrees. */
  floorDeg: number
  /** Speeds (m/s) over which the rears stop steering against the fronts. */
  rearFadeFrom: number
  rearFadeTo: number
  /** 0 on the ground, 1 fully airborne: blends every limit to its slow-speed reach (#513). */
  airReach: number
}

/** `front` and `rear` are each end's steering; `same` is crab steer, added to every wheel whole. */
export interface SteerOut { front: number; rear: number; same: number }

/** Speed range (m/s) for the transition to high-speed crab lock and its default share. */
export const CRAB_FADE = [12, 30] as const
export const CRAB_FAST = 0.3

/**
 * The steering angle of each end, radians about +Y (positive turns the wheel to the left).
 *   steer  -1 left to 1 right
 *   crab   -1 left to 1 right: every wheel turns the same way
 *   speed  m/s over the ground
 * With no steering and crab steer alone, all wheels are exactly in phase.
 */
export function steerRig(steer: number, crab: number, speed: number, wheelbase: number, gravity: number, limits: SteerLimits, out: SteerOut): SteerOut {
  const v = Number.isFinite(speed) ? Math.abs(speed) : 0
  const air = Math.max(0, Math.min(1, Number.isFinite(limits.airReach) ? limits.airReach : 0))
  const hold = gripAuthorityAt(v, wheelbase, limits.grip, gravity, limits.turnShare, limits.floorDeg)
  const full = limits.steerAngle * RAD
  const groundFront = Math.min(full, hold)
  const front = groundFront + (full - groundFront) * air
  const rearFull = Math.min(limits.rearSteer * RAD, front)
  const rearGround = Math.min(limits.rearSteer * RAD, groundFront) * (1 - smooth(v, limits.rearFadeFrom, Math.max(limits.rearFadeFrom + 1e-3, limits.rearFadeTo)))
  const rear = rearGround + (rearFull - rearGround) * air
  const crabEase = 1 - (1 - (limits.crabFast ?? CRAB_FAST)) * smooth(v, CRAB_FADE[0], CRAB_FADE[1])
  const same = -crab * limits.crabAngle * RAD * (crabEase + (1 - crabEase) * air)
  // (+ 0: a product with an input's 0 can be -0.)
  out.front = -steer * front + 0
  out.rear = steer * rear + 0
  out.same = same + 0
  return out
}

/**
 * The yaw of one wheel from the rig: `front` wheels take the front angle, the rest the rear
 * angle times their tandem `steerShare`, and every wheel adds crab steer whole.
 */
export function wheelYaw(isFront: boolean, steerShare: number, rig: SteerOut): number {
  return (isFront ? rig.front : rig.rear * steerShare) + rig.same
}

/**
 * Physical steering-rack actuator smoothing (#674): every wheel's steering yaw eases smoothly
 * toward its target angle with an exponential response bounded by a physical slew-rate ceiling,
 * keeping active steering rapid and crisp while preventing single-frame snaps on mode changes
 * (brake tight-lock toggle, airborne 4WS transition, speed thresholds, or crab-walk toggle).
 */
export interface WheelSteerSmoothTune {
  /** Exponential response time constant (s). */
  tau: number
  /** Maximum steering rack angular slew rate (rad/s). */
  maxRateRad: number
}

export const DEFAULT_WHEEL_STEER_SMOOTH: Readonly<WheelSteerSmoothTune> = {
  tau: 0.055,
  maxRateRad: 4.2,
}

/**
 * Advance a wheel or axle steering yaw (rad) smoothly toward `target` over `dt` seconds.
 * Guaranteed monotonic (zero overshoot) and bounded to `<= tune.maxRateRad * dt` per step.
 */
export function smoothWheelSteer(
  current: number,
  target: number,
  dt: number,
  tune: WheelSteerSmoothTune = DEFAULT_WHEEL_STEER_SMOOTH,
): number {
  const cur = Number.isFinite(current) ? current : 0
  const tgt = Number.isFinite(target) ? target : 0
  if (!(dt > 0) || !Number.isFinite(dt)) return cur
  const delta = tgt - cur
  if (Math.abs(delta) < 1e-6) return tgt + 0
  const alpha = tune.tau > 0 ? 1 - Math.exp(-dt / tune.tau) : 1
  let step = delta * alpha
  if (tune.maxRateRad > 0 && Number.isFinite(tune.maxRateRad)) {
    const maxStep = tune.maxRateRad * dt
    if (step > maxStep) step = maxStep
    else if (step < -maxStep) step = -maxStep
  }
  const next = cur + step
  return Math.abs(tgt - next) < 1e-6 ? tgt + 0 : next + 0
}
