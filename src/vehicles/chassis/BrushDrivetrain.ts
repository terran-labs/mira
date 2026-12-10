/**
 * The brush tyre and the hub motors behind it (issue 451, extracted from the Omega; the Cyber
 * plugs in next), and what spinning wheels do to a truck in the air (issue 513).
 *
 *   Brush     Slip winds up a stiff spring in the ground plane (`wind`, metres), and the tyre
 *             pushes back with BRUSH_K times the wind plus a damper that cancels BRUSH_DAMP of
 *             the slip each step. So a parked truck holds on a slope and a cornering one does
 *             not creep. `frictionCircle` caps the two directions together at grip times load;
 *             a sliding tyre's wind is cut back with its force, so it never winds up further
 *             than it holds.
 *   Motors    Every driven wheel is a hub motor: up to PULL times its share of the weight in
 *             pull at low speed, power over speed above it, fading over the last TOP_FADE of
 *             the top speed. Throttle against the way the truck is rolling is regenerative
 *             braking, BRAKE times its share of the weight.
 *   Gyro      In the air (no wheel on the ground) the motors still spin the wheels, and the body
 *             turns the other way: throttle pitches the nose up, the brake (or reverse) pitches
 *             it down, and steering spinning front wheels rolls the body a little, so a driver
 *             can square up for a landing (#513). An angular acceleration, rad/s^2, which the
 *             caller turns into torque with its own inertia; nothing on the ground.
 */

export interface BrushTune {
  /** Brush stiffness, 1/s^2: how hard a metre of wind pushes back per unit of mass. */
  k: number
  /** Share of the slip cancelled each step. */
  damp: number
}
export const DEFAULT_BRUSH: Readonly<BrushTune> = { k: 225, damp: 0.5 }

/**
 * Wind `wind[i]` by this step's `slip` (m/s) and return the brush's force on the wheel, in force
 * units, for a wheel carrying `share` of the mass.
 */
export function brushForce(wind: number[], i: number, slip: number, dt: number, share: number, tune: BrushTune = DEFAULT_BRUSH): number {
  wind[i] += slip * dt
  return -(tune.k * wind[i] + tune.damp / dt * slip) * share
}

/**
 * The share of a tyre's asked forces it can give: 1 within the circle of `cap` (grip times
 * load), less beyond it. Multiply both forces and both winds by it.
 */
export function frictionCircle(side: number, along: number, cap: number): number {
  const asked = Math.hypot(side, along)
  if (!(asked > cap)) return 1
  return asked > 0 && cap > 0 ? cap / asked : 0
}

export interface MotorTune {
  /** Most pull one wheel gives, as a multiple of its share of the weight. */
  pull: number
  /** Regenerative braking against the roll, as a multiple of its share of the weight. */
  brake: number
  /** Over this last share of its top speed the drive fades out. */
  topFade: number
  /** Reverse reaches this share of the top speed. */
  reverseShare: number
  /** Rolling resistance with no throttle, 1/s. */
  coast: number
}
export const DEFAULT_MOTOR: Readonly<MotorTune> = { pull: 1.45, brake: 2.4, topFade: 0.12, reverseShare: 0.5, coast: 0.35 }

/**
 * One hub motor's force along its tyre, in force units.
 *   throttle  -1 to 1, already past its dead zone (0 coasts)
 *   vF        the contact's speed along the tyre, m/s (forward positive)
 *   share     the wheel's share of the mass
 *   g         the reference gravity the pull is rated by
 *   top       top speed, m/s
 *   power     this wheel's power, force units times m/s
 */
export function motorForce(throttle: number, vF: number, share: number, g: number, top: number, power: number, tune: MotorTune = DEFAULT_MOTOR): number {
  if (throttle === 0) return -vF * share * tune.coast
  const sign = throttle > 0 ? 1 : -1, speed = vF * sign
  // Rolling the other way: the motor brakes first.
  if (speed < -0.5) return throttle * tune.brake * share * g
  const limit = sign > 0 ? top : top * tune.reverseShare
  const fade = Math.max(0, Math.min(1, (limit - speed) / (tune.topFade * limit)))
  return throttle * Math.min(tune.pull * share * g, power / Math.max(speed, 1)) * fade
}

/**
 * Split a total power across driven wheels by `bias` toward the front (0.5 even). Writes each
 * wheel's power into `out` and returns it. `front[i]` marks a front wheel.
 */
export function torqueSplit(total: number, front: readonly boolean[], bias: number, out: number[]): number[] {
  const nf = front.filter(Boolean).length, nr = front.length - nf
  const b = nf === 0 ? 0 : nr === 0 ? 1 : Math.max(0, Math.min(1, bias))
  for (let i = 0; i < front.length; i++) out[i] = front[i] ? total * b / Math.max(1, nf) : total * (1 - b) / Math.max(1, nr)
  out.length = front.length
  return out
}

export interface AirGyroInput {
  /** Throttle, -1 to 1 (reverse counts as the brake). */
  throttle: number
  /** True while the brake is held. */
  brakes: boolean
  /** How fast the front wheels are being steered, rad/s (positive to the left). */
  steerRate: number
  /** The front wheels' spin rate, rad/s (forward positive). */
  wheelSpin: number
}
export interface AirGyroOut {
  /** Angular accelerations in the body's frame, rad/s^2: about +X (nose up), +Y (left) and +Z (roll left). */
  pitch: number
  yaw: number
  roll: number
}

/**
 * The body's angular acceleration from its wheels while airborne (#513). `strength` is the pitch
 * a full throttle gives, rad/s^2 (0 off). The brake pitches the nose down as hard. Steering
 * spinning wheels precesses the body into a roll, up to half `strength`, in the direction that
 * leans it into the turn being steered. Everything is smooth in its inputs, so a tap is a nudge.
 */
export function airborneGyro(input: AirGyroInput, strength: number, out: AirGyroOut = { pitch: 0, yaw: 0, roll: 0 }): AirGyroOut {
  out.pitch = 0; out.yaw = 0; out.roll = 0
  if (!(strength > 0)) return out
  const t = Math.max(-1, Math.min(1, Number.isFinite(input.throttle) ? input.throttle : 0))
  // Spinning the wheels up turns the body the other way: forward throttle lifts the nose. The
  // brake stops wheels that were spinning forward, which drops the nose; reverse does the same.
  out.pitch = input.brakes ? -strength : t * strength
  // Precession: steering a spinning wheel tips the body. Saturates smoothly with tanh.
  const spin = Number.isFinite(input.wheelSpin) ? input.wheelSpin : 0, rate = Number.isFinite(input.steerRate) ? input.steerRate : 0
  out.roll = 0.5 * strength * Math.tanh(rate * Math.tanh(spin / 20) / 2)
  return out
}

export interface ShoulderTune {
  /** How far a shoulder sinks into the ground to carry its wheel's share of the weight, metres. */
  compression: number
  /** Most a shoulder carries, as a multiple of its wheel's share of the weight. */
  loadMax: number
  /** Damping as a share of critical. */
  damping: number
}
export const DEFAULT_SHOULDER: Readonly<ShoulderTune> = { compression: 0.05, loadMax: 2, damping: 0.6 }

export interface ShoulderContact {
  /** How far the tyre's shoulder has sunk into the ground, metres (0 or less: no contact). */
  depth: number
  /** The contact's speed along the ground's normal, m/s (negative closing). */
  vN: number
  /** Throttle, -1 to 1. */
  throttle: number
  /** The wheel's share of the mass, the reference gravity and the ground's grip there. */
  share: number
  g: number
  grip: number
}
export interface ShoulderOut {
  /** Push along the ground's normal, and drive along the tread's thrust direction, force units. */
  normal: number
  drive: number
}

/**
 * A tyre's shoulder biting the ground when the truck lies on its side (the owner's playtest, 9 December
 * 2026). The rays under a tyre point along the body's down axis, so a truck on its side has no wheel
 * contact at all, and steering into the dirt and giving it throttle did nothing. Here the shoulder is a
 * stiff contact: it pushes back along the ground's normal for as far as it has sunk (damped, capped at
 * `loadMax` times its wheel's share of the weight), and the spinning tread pushes along itself with the
 * motor's pull, never more than grip times that push. The caller finds the contact (the lowest point of
 * the tyre's outer shoulder ring, steered) and the thrust direction (against the tread's motion there,
 * laid on the ground), and applies both at the contact: physics alone then decides whether the truck
 * pivots, shoves along, or levers itself back onto its wheels.
 */
export function shoulderCatch(c: ShoulderContact, tune: ShoulderTune = DEFAULT_SHOULDER, motor: MotorTune = DEFAULT_MOTOR, out: ShoulderOut = { normal: 0, drive: 0 }): ShoulderOut {
  out.normal = 0; out.drive = 0
  if (!(c.depth > 0) || !(c.share > 0)) return out
  const k = c.share * c.g / tune.compression
  const damper = 2 * tune.damping * Math.sqrt(k * c.share)
  const vN = Number.isFinite(c.vN) ? c.vN : 0
  out.normal = Math.max(0, Math.min(k * c.depth - damper * vN, c.share * c.g * tune.loadMax))
  const t = Math.max(-1, Math.min(1, Number.isFinite(c.throttle) ? c.throttle : 0))
  out.drive = Math.min(Math.abs(t) * motor.pull * c.share * c.g, Math.max(0, c.grip) * out.normal)
  return out
}
