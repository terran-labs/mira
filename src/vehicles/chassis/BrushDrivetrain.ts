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
 *   Arming    The traction computer never spins the motors up for attitude unless the driver
 *             asks in the air (#712). Throttle, reverse or brake held unchanged since takeoff
 *             gives no pitch; the first step the wheels are off the ground with the input changed
 *             (pressed, released, reversed, or moved at least `vehicle.airArmChange` on an
 *             analog control) arms it, and the gyro acts on that same step. Landing disarms them
 *             all (`stepAirArming`).
 */
import { vehicleAirArmChange, vehicleAirArmLanding } from '../../../shared/params'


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
  if (!(dt > 0 && Number.isFinite(dt)) || !Number.isFinite(slip + share)) return 0
  const prev = Number.isFinite(wind[i]) ? wind[i] : 0
  wind[i] = prev + slip * dt
  return -(tune.k * wind[i] + tune.damp / dt * slip) * share
}

/**
 * The share of a tyre's asked forces it can give: 1 within the circle of `cap` (grip times
 * load), less beyond it. Multiply both forces and both winds by it.
 */
export function frictionCircle(side: number, along: number, cap: number): number {
  if (!Number.isFinite(side + along + cap)) return 0
  const asked = Math.hypot(side, along)
  if (!(asked > cap)) return 1
  return asked > 0 && cap > 0 ? cap / asked : 0
}

export interface BrakeSteerOut {
  /** Allowed lateral (steering) tyre force, force units. */
  side: number
  /** Allowed longitudinal (braking) tyre force, force units. */
  along: number
  /** Scale factor applied to lateral brush wind (0..1). */
  sideKeep: number
  /** Scale factor applied to longitudinal brush wind (0..1). */
  alongKeep: number
}

/**
 * ABS-bounded tyre friction circle with lateral priority (#550).
 *
 * Under locked four-wheel braking, longitudinal slip swamps lateral cornering slip so an isotropic
 * `frictionCircle` devotes nearly 100% of grip to braking: locked fronts plow straight ahead, while
 * locked rears with zero lateral reserve can snap into a spin.
 *
 * Here lateral force claims up to `maxSideShare * cap` first, and longitudinal braking uses at
 * most `brakeShare` of the remaining friction circle (`sqrt(cap^2 - side^2)`). Pairing a higher
 * `brakeShare` (1.0) on the rear axle with a lower `brakeShare` and higher `maxSideShare` on the
 * front axle produces rear-first brake bias with preserved front steering control and calm
 * anti-spin rear stability.
 */
export function lateralPriorityBrake(
  side: number,
  along: number,
  cap: number,
  brakeShare: number,
  maxSideShare = 1,
  out: BrakeSteerOut = { side: 0, along: 0, sideKeep: 1, alongKeep: 1 },
): BrakeSteerOut {
  if (!(cap > 0)) {
    out.side = 0; out.along = 0; out.sideKeep = 0; out.alongKeep = 0
    return out
  }
  side = Number.isFinite(side) ? side : 0
  along = Number.isFinite(along) ? along : 0
  const sideLim = cap * Math.max(0, Math.min(1, Number.isFinite(maxSideShare) ? maxSideShare : 1))
  const absSide = Math.abs(side)
  let sideKeep = 1
  if (absSide > sideLim) {
    sideKeep = absSide > 0 ? sideLim / absSide : 0
    side *= sideKeep
  }
  const share = Math.max(0, Math.min(1, Number.isFinite(brakeShare) ? brakeShare : 0))
  const alongCap = Math.sqrt(Math.max(0, cap * cap - side * side)) * share
  const absAlong = Math.abs(along)
  let alongKeep = 1
  if (absAlong > alongCap) {
    alongKeep = absAlong > 0 ? alongCap / absAlong : 0
    along *= alongKeep
  }
  out.side = side
  out.along = along
  out.sideKeep = sideKeep
  out.alongKeep = alongKeep
  return out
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
  if (!Number.isFinite(throttle + vF + share + g + top + power)) return 0
  if (throttle === 0) return -vF * share * tune.coast
  const sign = throttle > 0 ? 1 : -1, speed = vF * sign
  // Rolling the other way: the motor brakes first.
  if (speed < -0.5) return throttle * tune.brake * share * g
  const limit = sign > 0 ? top : top * tune.reverseShare
  if (!(limit > 0)) return 0
  const fadeDenom = tune.topFade * limit
  const fade = fadeDenom > 0 ? Math.max(0, Math.min(1, (limit - speed) / fadeDenom)) : (speed < limit ? 1 : 0)
  return throttle * Math.min(tune.pull * share * g, power / Math.max(speed, 1)) * fade
}

/**
 * Split a total power across driven wheels by `bias` toward the front (0.5 even). Writes each
 * wheel's power into `out` and returns it. `front[i]` marks a front wheel.
 */
export function torqueSplit(total: number, front: readonly boolean[], bias: number, out: number[]): number[] {
  const safeTotal = Number.isFinite(total) ? total : 0
  const safeBias = Number.isFinite(bias) ? bias : 0.5
  const nf = front.filter(Boolean).length, nr = front.length - nf
  const b = nf === 0 ? 0 : nr === 0 ? 1 : Math.max(0, Math.min(1, safeBias))
  for (let i = 0; i < front.length; i++) out[i] = front[i] ? safeTotal * b / Math.max(1, nf) : safeTotal * (1 - b) / Math.max(1, nr)
  out.length = front.length
  return out
}

/** Continuous seconds with zero wheels grounded (ECU contact confirmation) before airborne gyro spools (#570). */
export const AIR_GYRO_GRACE = 0.18
/** Seconds over which the unloaded drivetrain spools from 0 to full gyro torque after grace (#570). */
export const AIR_GYRO_SPOOL = 0.3
/** Seconds over which the unloaded drivetrain spool decays when throttle/brake are released in midair (#570). */
export const AIR_GYRO_DECAY = 0.25
/** Alias retained for callers referencing the spin-up ramp duration (#570). */
export const AIR_GYRO_RAMP = AIR_GYRO_SPOOL

export interface AirGyroState {
  /** Continuous seconds with zero wheels grounded (resets immediately on any wheel contact). */
  airTime: number
  /** Normalized unloaded drivetrain spin-up state, 0 to 1 (resets immediately on any wheel contact). */
  spool: number
  /** Arming (#712): seconds of the current flight, held through wheel scrapes shorter than the landing hold. */
  flightTime: number
  /** Arming (#712): continuous seconds with a wheel down since the last flight. */
  groundTime: number
  /** Arming (#712): the throttle changed from its takeoff value in this flight, so forward acts. */
  forwardArmed: boolean
  /** Arming (#712): the throttle changed from its takeoff value in this flight, so reverse acts. */
  reverseArmed: boolean
  /** Arming (#712): the brake changed from its takeoff state in this flight. */
  brakeArmed: boolean
  /** Arming (#712): the throttle the wheels took off with (followed while on the ground). */
  heldThrottle: number
  /** Arming (#712): the brake state the wheels took off with (followed while on the ground). */
  heldBrakes: boolean
  /** Arming (#712): false until the first step seen, so a vehicle placed in the air takes its input then as held. */
  heldKnown: boolean
  /** The gyro's pitch output this step, rad/s^2 (0 when it did not act), for tests and the lab. */
  pitch: number
}

export function createAirGyroState(): AirGyroState {
  return {
    airTime: 0, spool: 0, flightTime: 0, groundTime: 0, forwardArmed: false, reverseArmed: false, brakeArmed: false,
    heldThrottle: 0, heldBrakes: false, heldKnown: false, pitch: 0,
  }
}

export function resetAirGyroState(state: AirGyroState): void {
  state.airTime = 0
  state.spool = 0
  state.flightTime = 0
  state.groundTime = 0
  state.forwardArmed = state.reverseArmed = state.brakeArmed = false
  state.heldThrottle = 0
  state.heldBrakes = false
  state.heldKnown = false
  state.pitch = 0
}

/** What the driver is holding this step, as the arming latch reads it (#712). */
export interface AirArmInput {
  /** Throttle, -1 to 1, past the caller's deadzone (0 inside it). */
  throttle: number
  /** True while the brake (or handbrake) is held. */
  brakes: boolean
}

/**
 * Advance the air attitude arming latch one step (#712). `airborne` is the caller's own gyro
 * gate (no wheel down, not in liquid, not on the roof). On the ground the latch follows what the
 * driver holds, so it knows what the wheels took off with. In the air, the first step an input
 * differs from that (the throttle by at least `vehicle.airArmChange`, which covers press,
 * release, reversal and a deliberate analog move but not a thumb's drift; the brake by being
 * pressed or released) arms it for the rest of the flight, with no waiting: the caller's gyro
 * acts on that same step. A wheel down for `vehicle.airArmLanding` ends the flight and disarms
 * everything. Input held unchanged from takeoff therefore never arms, over a bump or a ramp.
 */
export function stepAirArming(state: AirGyroState, airborne: boolean, dt: number, input: AirArmInput,
  change = vehicleAirArmChange.value, landingHold = vehicleAirArmLanding.value): void {
  state.pitch = 0
  if (!(dt > 0) || !Number.isFinite(dt)) return
  const t = Number.isFinite(input.throttle) ? input.throttle : 0
  const brakes = input.brakes === true
  if (!state.heldKnown) {
    state.heldThrottle = t
    state.heldBrakes = brakes
    state.heldKnown = true
  }
  if (!airborne) {
    state.groundTime += dt
    if (state.groundTime >= landingHold) {
      state.flightTime = 0
      state.forwardArmed = state.reverseArmed = state.brakeArmed = false
    }
    // Between flights the held input is whatever is held now. A scrape inside a flight keeps
    // the takeoff value, so the flight's arming carries through it.
    if (state.flightTime === 0) {
      state.heldThrottle = t
      state.heldBrakes = brakes
    } else {
      // Remember a release during a brief scrape. Otherwise a re-press on the
      // first free step looks identical to holding the pedal through takeoff.
      // The contact gate still suppresses both torque and spool on this step.
      if (t === 0 && Math.abs(state.heldThrottle) >= change) state.forwardArmed = state.reverseArmed = true
      if (!brakes && state.heldBrakes) state.brakeArmed = true
    }
    return
  }
  state.groundTime = 0
  state.flightTime += dt
  // At least the threshold, so even at its largest (1) a press from neutral to full still counts.
  if (Math.abs(t - state.heldThrottle) >= change) state.forwardArmed = state.reverseArmed = true
  if (brakes !== state.heldBrakes) state.brakeArmed = true
}

/**
 * The part of the driver's input the gyro may act on (#712): an input not yet armed this flight
 * reads as released, so the drivetrain coasts as if the driver had let go. Writes into `out`.
 */
export function armedAirInput(state: AirGyroState, input: AirArmInput, out: AirArmInput): AirArmInput {
  const t = Number.isFinite(input.throttle) ? input.throttle : 0
  out.throttle = (t > 0 && state.forwardArmed) || (t < 0 && state.reverseArmed) ? t : 0
  out.brakes = input.brakes && state.brakeArmed
  return out
}

/** True when pressing throttle in direction `throttle` (sign) would act on the gyro now (#712). */
export function airThrottleArmed(state: AirGyroState, throttle: number): boolean {
  return throttle > 0 ? state.forwardArmed : throttle < 0 ? state.reverseArmed : true
}

/**
 * Smooth 0..1 engagement envelope for airborne wheel gyro from continuous `airTime` (seconds with
 * zero wheels grounded). Stays strictly 0 across transient bump and crest unloading so full-throttle
 * bumps never pop nose-up wheelies, then ramps smoothly over `AIR_GYRO_SPOOL` on real jumps (#570).
 */
export function airGyroWeight(airTime: number, grace = AIR_GYRO_GRACE, ramp = AIR_GYRO_SPOOL): number {
  if (!Number.isFinite(airTime) || airTime <= grace) return 0
  if (!(ramp > 0)) return 1
  const t = Math.min(1, (airTime - grace) / ramp)
  return t * t * (3 - 2 * t)
}

/**
 * Advance the shared traction-control ECU and unloaded drivetrain spin-up envelope for one step (#570).
 * Strict `grounded === 0` contract: if `airborne` is false (even one wheel touching ground), both
 * `airTime` and `spool` reset to 0 immediately. A deliberate pedal change already confirms intent,
 * so the unloaded drivetrain starts its smooth ramp on that same step (#1312) and coasts
 * down over `AIR_GYRO_DECAY` when released. Returns the smooth 0..1 drivetrain spool weight.
 */
export function stepAirGyroState(
  state: AirGyroState,
  airborne: boolean,
  dt: number,
  commanding: boolean,
  grace = AIR_GYRO_GRACE,
  spoolTime = AIR_GYRO_SPOOL,
  decayTime = AIR_GYRO_DECAY,
): number {
  if (!airborne || !(dt > 0) || !Number.isFinite(dt)) {
    state.airTime = 0
    state.spool = 0
    return 0
  }
  state.airTime += dt
  if (state.airTime <= grace && !state.forwardArmed && !state.reverseArmed) {
    state.spool = 0
    return 0
  }
  if (commanding) {
    state.spool = spoolTime > 0 ? Math.min(1, state.spool + dt / spoolTime) : 1
  } else {
    state.spool = decayTime > 0 ? Math.max(0, state.spool - dt / decayTime) : 0
  }
  const s = state.spool
  return s * s * (3 - 2 * s)
}

/** Default asymmetric recovery leverage multiplier when actively steering back toward horizon-up (#555). */
export const AIR_ROLL_RECOVERY_BOOST = 1.65
/** Default cooperative roll-rate damping (1/s) applied ONLY while actively steering toward horizon-up (#555). */
export const AIR_ROLL_RECOVERY_DAMP = 1.6
/** Vertical clearance above rest ride height (m) where continuous held airRoll starts ramping in (#4, #555). */
export const AIR_ROLL_CLEARANCE_LO = 0.85
/** Vertical clearance above rest ride height (m) where continuous held airRoll reaches full authority (#4, #555). */
export const AIR_ROLL_CLEARANCE_HI = 1.55

export interface AirGyroInput {
  /** Throttle, -1 to 1 (reverse counts as the brake). */
  throttle: number
  /** True while the brake is held. */
  brakes: boolean
  /** How fast the front wheels are being steered, rad/s (positive to the left). */
  steerRate: number
  /** The front wheels' spin rate, rad/s (forward positive). */
  wheelSpin: number
  /** Optional wheel angular acceleration this step, rad/s^2 (forward positive), for physical reaction torque (#692). */
  wheelAccel?: number
  /** Optional front steer angle, rad (positive left), for sustained mid-air 4WS roll control. */
  steerAngle?: number
  /** Optional continuous airborne time, seconds (0 on ground). Gates output via airGyroWeight. */
  airTime?: number
  /**
   * Optional (#712): the throttle or brake in this input was armed by a deliberate change in this
   * flight (`stepAirArming`). Its pitch then acts at full weight from the first airborne step: the
   * airtime grace and spin-up ramp exist to keep unchanged input quiet over bumps, and arming
   * already does that. Roll and coasting effects keep their grace.
   */
  armed?: boolean
  /** Optional drivetrain spin-up charge, 0 to 1, from stepAirGyroState (progressive torque envelope). */
  spool?: number
  /** Optional current body pitch and roll angular rates (rad/s) for soft rate ceiling (`maxRate`). */
  pitchRate?: number
  rollRate?: number
  /** Optional held steering input (-1 left to +1 right) for cooperative held midair air-roll (#555). */
  steer?: number
  /** Optional body right-axis world Y (`r10`: >0 rolled left, <0 rolled right) for horizon-recovery leverage (#555). */
  rightY?: number
  /** Optional body up-axis world Y (`r11`: >0 upright, <0 inverted) for horizon-recovery leverage (#555). */
  upY?: number
  /** Optional cooperative held midair air-roll strength (rad/s^2; 0 off preserves legacy behavior; #555). */
  airRollStrength?: number
  /** Optional asymmetric recovery leverage multiplier when steering toward horizon-up (default 1.65; #555). */
  recoveryBoost?: number
  /** Optional cooperative roll-rate damping when steering toward horizon-up (1/s, default 1.6; #555). */
  recoveryDamping?: number
  /**
   * Optional vertical clearance above ground/deck minus rest ride height (m; #4, #555).
   * When provided, low bump hops at or below AIR_ROLL_CLEARANCE_LO suppress continuous held
   * airRoll so rough-ground cornering never tips the vehicle onto its side, ramping smoothly
   * to 100% authority by AIR_ROLL_CLEARANCE_HI on real jumps. Undefined preserves 100% weight.
   */
  groundClearance?: number
}
export interface AirGyroOut {
  /** Angular accelerations in the body's frame, rad/s^2: about +X (nose up), +Y (left) and +Z (roll left). */
  pitch: number
  yaw: number
  roll: number
}

/**
 * The body's angular acceleration from its wheels while airborne (#513, #570, #555). `strength` is
 * the pitch a full throttle gives, rad/s^2 (0 off). The brake pitches the nose down as hard.
 *
 * When `airRollStrength > 0`, holding steer + throttle (or reverse) produces continuous cooperative
 * air-roll scaled by the drivetrain spin-up spool, with asymmetric recovery leverage and subtle
 * roll-rate damping ONLY while actively steering back toward horizon-up (strictly zero hands-off
 * auto-leveling, and 1.0x uninhibited leverage when holding steer past upright for barrel rolls).
 */
export function airborneGyro(
  input: AirGyroInput,
  strength: number,
  out: AirGyroOut = { pitch: 0, yaw: 0, roll: 0 },
  rollStrength?: number,
  maxRate?: number,
): AirGyroOut {
  out.pitch = 0; out.yaw = 0; out.roll = 0
  const airWeight = input.airTime !== undefined ? airGyroWeight(input.airTime) : 1
  const pitchGain = Number.isFinite(strength) && strength > 0 ? strength : 0
  const rollGain = rollStrength !== undefined ? (Number.isFinite(rollStrength) && rollStrength > 0 ? rollStrength : 0) : 0
  const coopRoll = input.airRollStrength !== undefined && Number.isFinite(input.airRollStrength) && input.airRollStrength > 0 ? input.airRollStrength : 0
  const t = Math.max(-1, Math.min(1, Number.isFinite(input.throttle) ? input.throttle : 0))
  const armedPitch = input.armed === true && (input.brakes || Math.abs(t) > 1e-3)
  if ((airWeight <= 0 && !armedPitch) || (pitchGain <= 0 && rollGain <= 0 && coopRoll <= 0)) return out
  const hasSpool = input.spool !== undefined
  const spoolRaw = hasSpool && Number.isFinite(input.spool) ? Math.max(0, Math.min(1, input.spool!)) : 0
  const spoolSmooth = spoolRaw * spoolRaw * (3 - 2 * spoolRaw)
  // Once ECU confirms genuine airtime (airWeight > 0), electric hub motors deliver pitch reaction
  // torque without forcing a fresh 300 ms spool-from-zero delay after coasting or reversing (#692).
  // An armed change acts at full weight at once (#712).
  const pitchWeight = armedPitch ? 1 : hasSpool ? Math.max(spoolSmooth, airWeight) : airWeight
  const cap = maxRate !== undefined && Number.isFinite(maxRate) && maxRate > 0 ? maxRate : Infinity
  const spin = Number.isFinite(input.wheelSpin) ? input.wheelSpin : 0
  // Spinning the wheels up turns the body the other way: forward throttle lifts the nose. The
  // brake stops wheels that were spinning forward, which drops the nose; reverse does the same.
  if (pitchGain > 0 && pitchWeight > 0) {
    const activePitch = input.brakes || Math.abs(t) > 1e-3
    const baseCmd = input.brakes ? -pitchGain : t * pitchGain
    // Wheel angular acceleration reaction impulse (I_wheel * dOmega/dt), strictly gated on active
    // pitch demand: full bite when braking/reversing spinning wheels or accelerating from low spin,
    // tapering cleanly to zero once forward free-spin exceeds driving speed (so steady full-throttle
    // crests do not get an artificial perpetual boost; #692).
    let spinKick = 0
    if (activePitch && input.wheelAccel !== undefined && Number.isFinite(input.wheelAccel)) {
      const kickLim = pitchGain * 0.65
      const opposingSpin = input.wheelAccel * spin < 0
      const spinHeadroom = opposingSpin ? 1 : Math.max(0, 1 - Math.abs(spin) / 55)
      const rawKick = input.wheelAccel * 0.015 * (pitchGain / 4.8) * spinHeadroom
      if (rawKick * baseCmd > 0) {
        spinKick = Math.max(-kickLim, Math.min(kickLim, rawKick))
      }
    }
    const rawPitch = (baseCmd + spinKick) * pitchWeight
    if (Math.abs(rawPitch) > 1e-6) {
      const pr = Number.isFinite(input.pitchRate) ? input.pitchRate! : 0
      const taper = Number.isFinite(cap) && pr * rawPitch > 0 ? Math.max(0, 1 - Math.abs(pr) / cap) : 1
      out.pitch = rawPitch * taper
    }
  }
  // Early throttle can drive pitch and the motor, but roll keeps its crest protection.
  if (airWeight <= 0) return out
  if (coopRoll > 0) {
    // Cooperative held midair air-roll (#555): strictly zero when hands-off (|steer| <= 0.02),
    // requires active unloaded drivetrain spin-up (not braked), adds asymmetric recovery leverage
    // and gentle damping ONLY when steering back toward horizon-up.
    const steer = input.steer !== undefined && Number.isFinite(input.steer) ? Math.max(-1, Math.min(1, input.steer)) : 0
    const absSteer = Math.abs(steer)
    let clearanceWeight = 1
    if (input.groundClearance !== undefined) {
      const gc = Number.isFinite(input.groundClearance) ? input.groundClearance : 0
      if (gc <= AIR_ROLL_CLEARANCE_LO) clearanceWeight = 0
      else if (gc < AIR_ROLL_CLEARANCE_HI) {
        const u = (gc - AIR_ROLL_CLEARANCE_LO) / (AIR_ROLL_CLEARANCE_HI - AIR_ROLL_CLEARANCE_LO)
        clearanceWeight = u * u * (3 - 2 * u)
      }
    }
    // Under throttle, drive follows the ECU drivetrain spool ramp; while coasting off-throttle with
    // wheels already spinning from a jump, angular momentum still couples smoothly after AIR_GYRO_GRACE.
    const coastSpinDrive = !input.brakes && Math.abs(t) <= 0.05 && Math.abs(spin) > 4
      ? airWeight * Math.min(1, Math.abs(spin) / 35)
      : 0
    const driveEnvelope = (hasSpool ? Math.max(Math.min(spoolSmooth, airWeight), coastSpinDrive) : airWeight) * clearanceWeight
    const wheelsDriven = !input.brakes && (Math.abs(t) > 0.05 || Math.abs(spin) > 4)
    if (absSteer > 0.02 && driveEnvelope > 1e-4 && wheelsDriven) {
      const rollCmd = -steer // +steer (right) -> -Z roll right; -steer (left) -> +Z roll left.
      const rightY = input.rightY !== undefined && Number.isFinite(input.rightY) ? Math.max(-1, Math.min(1, input.rightY)) : 0
      const upY = input.upY !== undefined && Number.isFinite(input.upY) ? Math.max(-1, Math.min(1, input.upY)) : 1
      const steerSign = Math.sign(steer)
      // steer * rightY > 0 means steering back toward horizon-up (e.g. rolled left rightY>0 & steering right>0).
      const bankAlign = Math.max(0, steerSign * rightY)
      const invertedHelp = upY < 0 ? Math.max(0, -upY) * 0.55 : 0
      const recoveryShare = Math.min(1, bankAlign + invertedHelp)
      const boost = input.recoveryBoost !== undefined && Number.isFinite(input.recoveryBoost) ? Math.max(1, input.recoveryBoost) : AIR_ROLL_RECOVERY_BOOST
      const leverage = 1 + (boost - 1) * recoveryShare
      let rawRoll = rollCmd * coopRoll * leverage * driveEnvelope
      const rr = input.rollRate !== undefined && Number.isFinite(input.rollRate) ? input.rollRate : 0
      if (Number.isFinite(cap) && rr * rawRoll > 0) {
        rawRoll *= Math.max(0, 1 - Math.abs(rr) / cap)
      }
      if (recoveryShare > 0.05 && rr !== 0) {
        const dampGain = input.recoveryDamping !== undefined && Number.isFinite(input.recoveryDamping) ? Math.max(0, input.recoveryDamping) : AIR_ROLL_RECOVERY_DAMP
        const opposingTumble = rr * rollCmd < 0
        const nearHorizon = upY > 0.45 && Math.abs(rightY) < 0.55
        if (opposingTumble || nearHorizon) {
          rawRoll -= rr * dampGain * recoveryShare * driveEnvelope * absSteer
        }
      }
      out.roll = rawRoll
    }
  } else if (input.steerAngle !== undefined && rollGain > 0) {
    const angle = Number.isFinite(input.steerAngle) ? input.steerAngle : 0
    // Roll precession couples smoothly to wheel spin and drivetrain spool across the airborne ramp.
    const spinLevel = Math.min(1.5, Math.abs(spin) / 35 + 0.5 * spoolSmooth)
    if (Math.abs(angle) > 1e-4 && spinLevel > 1e-4) {
      const spinFactor = Math.min(1.25, 0.35 + 0.65 * spinLevel)
      const rawRoll = Math.sin(angle) * Math.SQRT2 * rollGain * spinFactor * airWeight
      const rr = Number.isFinite(input.rollRate) ? input.rollRate! : 0
      const taper = Number.isFinite(cap) && rr * rawRoll > 0 ? Math.max(0, 1 - Math.abs(rr) / cap) : 1
      out.roll = rawRoll * taper
    }
  } else if (pitchGain > 0) {
    // Precession: steering a spinning wheel tips the body, coupled smoothly to wheel spin and spool.
    const rate = Number.isFinite(input.steerRate) ? input.steerRate : 0
    const spinSign = spin !== 0 ? Math.sign(spin) : (t !== 0 ? Math.sign(t) : 1)
    const effectiveSpin = spin + spinSign * spoolSmooth * 15
    out.roll = 0.5 * pitchGain * Math.tanh(rate * Math.tanh(effectiveSpin / 20) / 2) * airWeight
  }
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
  if (
    !(c.depth > 0 && Number.isFinite(c.depth)) ||
    !(c.share > 0 && Number.isFinite(c.share)) ||
    !(c.g > 0 && Number.isFinite(c.g)) ||
    !(tune.compression > 0 && Number.isFinite(tune.compression))
  ) return out
  const k = c.share * c.g / tune.compression
  const damper = 2 * tune.damping * Math.sqrt(k * c.share)
  const vN = Number.isFinite(c.vN) ? c.vN : 0
  const grip = Number.isFinite(c.grip) ? Math.max(0, c.grip) : 0
  out.normal = Math.max(0, Math.min(k * c.depth - damper * vN, c.share * c.g * tune.loadMax))
  const t = Math.max(-1, Math.min(1, Number.isFinite(c.throttle) ? c.throttle : 0))
  out.drive = Math.min(Math.abs(t) * motor.pull * c.share * c.g, grip * out.normal)
  return out
}

export interface RollAssistTune {
  /** Angular acceleration toward upright at full charge, rad/s^2 (0 off). */
  strength: number
  /** Seconds of revving and digging in to reach full charge. */
  chargeTime: number
  /** Seconds a charge takes to drain once the driver lets go. */
  drainTime: number
  /** The rocking: how many pushes a second, and how deep each dips (0 steady, 1 to nothing between pushes). */
  pulseHz: number
  pulseDepth: number
  /** The assist fades out as the body's up axis rises from `fadeFrom` to `fadeTo`, leaving gravity and the wheels to finish. */
  fadeFrom: number
  fadeTo: number
  /** The roll speed toward upright past which it stops pushing, rad/s: it climbs, it does not throw the truck over. */
  maxRate: number
}
export const DEFAULT_ROLL_ASSIST: Readonly<RollAssistTune> = {
  strength: 0, chargeTime: 1.2, drainTime: 0.5, pulseHz: 1.6, pulseDepth: 0.45, fadeFrom: 0.55, fadeTo: 0.85, maxRate: 1.5,
}

export interface RollAssistState {
  /** 0 to 1: how far the driver has revved and dug in. */
  charge: number
  /** Seconds since the charge started building, for the rocking. */
  t: number
}

export interface RollAssistInput {
  /** True while a tyre's shoulder is biting the ground this step (shoulderCatch). */
  biting: boolean
  /** True while the body is still well off its wheels and on dry ground (the caller's gates). */
  engaged: boolean
  /** How hard the driver steers into the side the truck lies on (0 to 1) and how hard they rev (0 to 1). */
  into: number
  throttle: number
  /** The body's up axis's world height: 1 upright, 0 on its side. */
  upY: number
  /** How fast the body is already rolling toward upright, rad/s. */
  rate: number
}

/**
 * The roll assist the owner chose (9 December 2026) to lay over the shoulder catch: tyres alone cannot roll
 * a truck lying on flat ground back onto its wheels (every contact is on the floor side of the edge it must
 * tip over), so steering into the ground and revving while a shoulder bites builds a charge over
 * `chargeTime`, and the charge turns the body toward upright in pulses, a rocking that grows until the truck
 * goes over its wheels. Off the moment the driver lets go (the charge drains), and fading out as it comes up.
 * Returns the angular acceleration toward upright, rad/s^2, never negative. Updates `state`.
 */
export function rollAssist(state: RollAssistState, input: RollAssistInput, dt: number, tune: RollAssistTune = DEFAULT_ROLL_ASSIST): number {
  if (!(dt > 0 && Number.isFinite(dt))) return 0
  const into = Math.max(0, Math.min(1, Number.isFinite(input.into) ? input.into : 0))
  const rev = Math.max(0, Math.min(1, Math.abs(Number.isFinite(input.throttle) ? input.throttle : 0)))
  const upY = Number.isFinite(input.upY) ? input.upY : 1
  const asking = input.engaged && into > 0 && rev > 0
  if (asking && (input.biting || state.charge > 0)) {
    // Digging in charges it; once it is rocking, the push carries on while the driver keeps asking.
    if (input.biting) state.charge = Math.min(1, state.charge + dt / Math.max(1e-3, tune.chargeTime) * into * rev)
    state.t += dt
  } else {
    state.charge = Math.max(0, state.charge - dt / Math.max(1e-3, tune.drainTime))
    if (state.charge === 0) state.t = 0
  }
  if (!(tune.strength > 0) || state.charge <= 0 || !asking) return 0
  const c = state.charge * state.charge * (3 - 2 * state.charge)
  const pulse = 1 - tune.pulseDepth * (0.5 - 0.5 * Math.cos(2 * Math.PI * tune.pulseHz * state.t))
  const u = Math.max(0, Math.min(1, (upY - tune.fadeFrom) / Math.max(1e-3, tune.fadeTo - tune.fadeFrom)))
  const fade = 1 - u * u * (3 - 2 * u)
  const rate = Number.isFinite(input.rate) ? input.rate : 0
  const room = Math.max(0, 1 - rate / Math.max(1e-3, tune.maxRate))
  return tune.strength * c * pulse * fade * into * rev * room
}

export interface PitchRockTune {
  /** Angular acceleration toward level at full charge, rad/s^2 (0 off). */
  strength: number
  /** Seconds of revving while steeply propped before reaching full charge. */
  chargeTime: number
  /** Seconds a charge takes to drain once the driver lets go or clears the prop. */
  drainTime: number
  /** Rocking pulse frequency (Hz) and modulation depth (0 steady, 1 to nothing between pushes). */
  pulseHz: number
  pulseDepth: number
  /** Magnitude of sin(pitch) above which full assist acts (`fadeFrom`) down to `fadeTo` where it fades out. */
  fadeFrom: number
  fadeTo: number
  /** Pitch rate toward level past which the assist stops pushing, rad/s. */
  maxRate: number
}
export const DEFAULT_PITCH_ROCK: Readonly<PitchRockTune> = {
  strength: 0,
  chargeTime: 0.75,
  drainTime: 0.4,
  pulseHz: 1.8,
  pulseDepth: 0.35,
  fadeFrom: 0.50,
  fadeTo: 0.25,
  maxRate: 1.6,
}

export interface PitchRockInput {
  /** True while propped steeply on tail/nose on dry ground with that end's axle off the ground. */
  engaged: boolean
  /** Driver throttle, -1 to 1. */
  throttle: number
  /** Magnitude of body nose world-Y (|sin(pitch)|, 0 level to 1 vertical). */
  pitchSin: number
  /** Angular velocity already pitching toward level, rad/s (positive toward level). */
  rate: number
}

/**
 * Pitch rock-back counterpart to `rollAssist` (#642): when a truck sits propped steeply on its rear
 * tail or front nose past its departure angle with that axle hanging in the air, revving throttle
 * builds a pulsing rock-back charge that pitches the chassis back onto all wheels. Strictly driven
 * by player throttle (drains immediately on release), never active in liquids or midair, and fades
 * out past the departure angle so gravity and tyres finish the recovery naturally.
 * Returns the angular acceleration toward level, rad/s^2, never negative. Updates `state`.
 */
export function pitchRockAssist(state: RollAssistState, input: PitchRockInput, dt: number, tune: PitchRockTune = DEFAULT_PITCH_ROCK): number {
  if (!(dt > 0 && Number.isFinite(dt))) return 0
  const rev = Math.max(0, Math.min(1, Math.abs(Number.isFinite(input.throttle) ? input.throttle : 0)))
  const pitchSin = Number.isFinite(input.pitchSin) ? Math.max(0, Math.min(1, input.pitchSin)) : 0
  const asking = input.engaged && rev > 0 && pitchSin > tune.fadeTo
  if (asking) {
    state.charge = Math.min(1, state.charge + dt / Math.max(1e-3, tune.chargeTime) * rev)
    state.t += dt
  } else {
    state.charge = Math.max(0, state.charge - dt / Math.max(1e-3, tune.drainTime))
    if (state.charge === 0) state.t = 0
  }
  if (!(tune.strength > 0) || state.charge <= 0 || !asking) return 0
  const c = state.charge * state.charge * (3 - 2 * state.charge)
  const pulse = 1 - tune.pulseDepth * (0.5 - 0.5 * Math.cos(2 * Math.PI * tune.pulseHz * state.t))
  const u = Math.max(0, Math.min(1, (pitchSin - tune.fadeTo) / Math.max(1e-3, tune.fadeFrom - tune.fadeTo)))
  const fade = u * u * (3 - 2 * u)
  const rate = Number.isFinite(input.rate) ? input.rate : 0
  const room = Math.max(0, 1 - rate / Math.max(1e-3, tune.maxRate))
  return tune.strength * c * pulse * fade * rev * room
}
