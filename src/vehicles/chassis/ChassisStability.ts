/**
 * What keeps a tall ray-wheeled truck on its wheels and straight at speed (issue 451, extracted
 * from the Omega; the Cyber plugs in next).
 *
 *   Roll relief  A tyre's force acts `relief` of the way up from its contact to the centre of
 *                mass, so cornering leans a tall truck instead of rolling it. `reliefArm` moves a
 *                contact's lever arm up the body's up axis.
 *   Fin          A tail fin's restoring force against the tail's sideways speed, proportional to
 *                speed (capped at `aeroMax`), and a yaw-rate damper that fades out as the driver
 *                steers. Both are tunable per vehicle: the Omega's first fin (coefficient 0.04,
 *                eight times the buggy's) damped high-speed turns so hard the truck felt
 *                unwilling; its coefficient is on the registry now.
 *
 * All vectors are plain numbers: the callers keep their own scratch.
 */

/**
 * Lift a contact's lever arm `(rx, ry, rz)` (contact minus centre of mass) toward the centre of
 * mass along the body's up `(ux, uy, uz)` by `relief` of its depth below it. Written into `out`.
 */
export function reliefArm(rx: number, ry: number, rz: number, ux: number, uy: number, uz: number, relief: number, out: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  const lift = relief * Math.max(0, -(rx * ux + ry * uy + rz * uz))
  out.x = rx + ux * lift; out.y = ry + uy * lift; out.z = rz + uz * lift
  return out
}

export interface FinTune {
  /** Tail-fin lateral coefficient, 1/m: force per unit mass per (m/s of tail slip times m/s of speed). */
  finCoeff: number
  /** Yaw-rate damper gain, 1/s. */
  yawStability: number
  /** The speed the fin's force stops growing at, m/s. */
  aeroMax: number
  /** Speeds over which the yaw damper ramps in, m/s. */
  assistFrom: number
  assistTo: number
}

export interface FinState {
  /** The body's sideways speed (+X), its yaw rate (about +Y), and its speed over the ground. */
  sideSpeed: number
  yawRate: number
  speed: number
  /** How far the fin stands behind the centre of mass, metres. */
  finZ: number
  /** Driver's steering magnitude, 0 to 1: the yaw damper fades out under it. */
  steer: number
  /** The overall strength (the drift stability setting, eased by a held handbrake). */
  strength: number
  mass: number
  /** Yaw inertia, mass units times m^2. */
  yawInertia: number
}

export interface FinOut {
  /** Sideways force along the body's +X, force units, acting at the fin. */
  side: number
  /** Extra yaw torque about the body's +Y from the damper. */
  yawTorque: number
}

/** The fin's force and the yaw damper's torque. Zero below 1 m/s or with no strength. */
export function finStability(s: FinState, tune: FinTune, out: FinOut = { side: 0, yawTorque: 0 }): FinOut {
  out.side = 0; out.yawTorque = 0
  if (!(s.strength > 0) || !(s.speed > 1)) return out
  const tailSide = s.sideSpeed + s.finZ * s.yawRate
  out.side = -s.strength * tune.finCoeff * s.mass * tailSide * Math.min(s.speed, tune.aeroMax)
  const steer = Math.min(1, Math.abs(s.steer))
  if (s.speed > tune.assistFrom && steer < 1) {
    const u = Math.max(0, Math.min(1, (s.speed - tune.assistFrom) / (tune.assistTo - tune.assistFrom)))
    const ramp = u * u * (3 - 2 * u)
    out.yawTorque = -s.strength * tune.yawStability * ramp * (1 - steer) * s.yawRate * s.yawInertia
  }
  return out
}

/**
 * The yaw rate the fin alone lets decay per second in a steady turn with no sideways slip,
 * 1/s: what the owner feels as how much the truck resists turning at speed. For the tests and
 * the handling report.
 */
export function finYawDecay(tune: FinTune, speed: number, finZ: number, mass: number, yawInertia: number, strength = 1): number {
  return strength * tune.finCoeff * mass * finZ * finZ * Math.min(speed, tune.aeroMax) / yawInertia
}

/**
 * Tuning for a maglev cushion craft's physical attitude response (#570 Stage 3): differential
 * repulsor-pad force bias, off-CoM lateral carving/strafe moment arm, thruster vectoring roll
 * acceleration, and a progressive bank soft-stop so the craft leans expressively into throttle,
 * braking, steering and Q/E strafe without snapping to a scripted angle rail or flipping flat.
 */
export interface MaglevAttitudeTune {
  /** Fore/aft pad force bias at full launch throttle (lifts nose / squats stern). */
  throttlePitchBias: number
  /** Fore/aft pad force bias under active forward braking (dips nose / loads stern pads). */
  brakePitchBias: number
  /** Left/right pad force bias per unit turn-roll authority (boosts outer pads into a turn). */
  rollPadBias: number
  /** Left/right pad force bias at full Q/E side strafe (boosts trailing pads into the pull). */
  strafePadBias: number
  /** Effective vertical lever arm (m) converting lateral carving grip and side thrust into roll torque. */
  lateralArm: number
  /** Coupled roll acceleration (rad/s^2) per unit turn-roll authority from duct rudder vectoring. */
  turnRollAccel: number
  /** Coupled roll acceleration (rad/s^2) at full Q/E strafe from side thruster vectoring. */
  strafeRollAccel: number
  /** Progressive bank soft-stop onset (rad) and upper bank bound (rad). */
  softStopRad: number
  maxBankRad: number
  /** Restoring stiffness (1/s^2) and damping (1/s) past softStopRad, plus roll acceleration cap (rad/s^2). */
  stopStiffness: number
  stopDamping: number
  maxRollAccel: number
}

export const DEFAULT_MAGLEV_ATTITUDE: Readonly<MaglevAttitudeTune> = {
  throttlePitchBias: 0.42,
  brakePitchBias: 0.48,
  rollPadBias: 0.36,
  strafePadBias: 0.36,
  lateralArm: 0.14,
  turnRollAccel: 4.5,
  strafeRollAccel: 2.6,
  softStopRad: 24 * (Math.PI / 180),
  maxBankRad: 32 * (Math.PI / 180),
  stopStiffness: 65,
  stopDamping: 14,
  maxRollAccel: 48,
}

export interface MaglevPadBiasInput {
  /** Forward throttle demand, 0 to 1. */
  throttle: number
  /** Active braking engagement while moving forward, 0 to 1. */
  braking: number
  /** Speed as a share of top speed, 0 to 1 (launch squats hardest; top-speed cruise stays planted). */
  speedShare: number
  /** Signed turn-roll authority (right positive; ~1 in plain full turn, ~2.1 in brake turn). */
  turnRoll: number
  /** Signed side-strafe thrust along body +X (right positive, -1 to 1). */
  strafeRight: number
  /** Signed side-strafe thrust along body forward (-Z, forward positive, -1 to 1, from angled mouse look). */
  strafeFwd: number
  /** Overall maglev feel multiplier (0 off, 1 default, up to 2). */
  feel: number
}

export interface MaglevPadBiasOut {
  /** Fore/aft pad force bias: positive boosts front pads (+nose up / rear squat), negative boosts rear pads. */
  pitchBias: number
  /** Left/right pad force bias: positive boosts left pads / eases right pads (+bank right side down). */
  rollBias: number
  /** Extra visual pad-glow bias for front (+)/rear (-) and left (+)/right (-) pads. */
  frontGlow: number
  leftGlow: number
}

const clampVal = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)

/**
 * Pure-math differential repulsor-pad bias for one physics step (zero allocations).
 * Preserves net vertical cushion lift across symmetric pads while tilting the hull physically
 * under throttle, braking, steering and Q/E strafe, and driving working-side pad glow feedback.
 */
export function maglevPadBias(
  input: MaglevPadBiasInput,
  tune: MaglevAttitudeTune = DEFAULT_MAGLEV_ATTITUDE,
  out: MaglevPadBiasOut = { pitchBias: 0, rollBias: 0, frontGlow: 0, leftGlow: 0 },
): MaglevPadBiasOut {
  const feel = Number.isFinite(input.feel) && input.feel > 0 ? input.feel : 0
  if (feel <= 0) {
    out.pitchBias = 0; out.rollBias = 0; out.frontGlow = 0; out.leftGlow = 0
    return out
  }
  const throttle = Number.isFinite(input.throttle) ? clampVal(input.throttle, 0, 1) : 0
  const braking = Number.isFinite(input.braking) ? clampVal(input.braking, 0, 1) : 0
  const speedShare = Number.isFinite(input.speedShare) ? clampVal(input.speedShare, 0, 1) : 0
  const turnRoll = Number.isFinite(input.turnRoll) ? clampVal(input.turnRoll, -3, 3) : 0
  const strafeR = Number.isFinite(input.strafeRight) ? clampVal(input.strafeRight, -1, 1) : 0
  const strafeF = Number.isFinite(input.strafeFwd) ? clampVal(input.strafeFwd, -1, 1) : 0
  // Surge hardest on launch/acceleration and settle smoothly as drag balances thrust near top speed.
  const launchSurge = 1 - 0.55 * speedShare
  const rawPitch = (throttle * tune.throttlePitchBias * launchSurge - braking * tune.brakePitchBias + strafeF * tune.strafePadBias * 0.65) * feel
  const rawRoll = (turnRoll * tune.rollPadBias + strafeR * tune.strafePadBias) * feel
  out.pitchBias = clampVal(rawPitch, -0.55, 0.55)
  out.rollBias = clampVal(rawRoll, -0.65, 0.65)
  out.frontGlow = out.pitchBias * 0.75
  out.leftGlow = out.rollBias * 0.85
  return out
}

export interface MaglevRollTorqueInput {
  /** Signed turn-roll authority (right positive; 0 when turn bank settings are 0). */
  turnRoll: number
  /** Whether turn bank is enabled (0 when hover.turnBank and hover.brakeTurnBank are both 0). */
  turnEnabled: number
  /** Signed side-strafe input along body +X (right positive, -1 to 1). */
  strafeRight: number
  /** Lateral carving grip force along body +X (N, right positive). */
  lateralGripForce: number
  /** Active Q/E strafe force along body +X (N, right positive). */
  strafeForce: number
  /** Current hull bank relative to supporting surface normal (rad, right side down positive). */
  bankRad: number
  /** Current hull roll rate about forward axis (rad/s, right side down positive). */
  rollRate: number
  /** Hull roll inertia I.z (kg*m^2). */
  rollInertia: number
  /** Cushion + upright authority (0 to 1). */
  authority: number
  /** World gravity scale (g / 9.81) and drive scale so Earth and Moon feel matched without flipping. */
  gravityScale: number
  driveScale: number
  /** Overall maglev feel multiplier (0 off, 1 default, up to 2). */
  feel: number
}

/**
 * Pure-math body roll torque about the hull's forward axis (N*m, right side down positive) from
 * off-CoM lateral carving grip, side strafe thrust, duct vectoring, and a progressive bank
 * soft-stop past `tune.softStopRad`. Scales with gravity against cushion stiffness so low-gravity
 * worlds keep the same bounded lean as Earth.
 */
export function maglevRollTorque(
  input: MaglevRollTorqueInput,
  tune: MaglevAttitudeTune = DEFAULT_MAGLEV_ATTITUDE,
): number {
  const feel = Number.isFinite(input.feel) && input.feel > 0 ? input.feel : 0
  const auth = Number.isFinite(input.authority) ? clampVal(input.authority, 0, 1) : 0
  const I = Number.isFinite(input.rollInertia) && input.rollInertia > 0 ? input.rollInertia : 0
  if (feel <= 0 || auth <= 0 || I <= 0) return 0
  const gScale = Number.isFinite(input.gravityScale) && input.gravityScale > 0 ? input.gravityScale : 1
  const dScale = Number.isFinite(input.driveScale) && input.driveScale > 0 ? input.driveScale : gScale
  // Keep lateral torque in proportion to cushion restoring stiffness (which scales with gravityScale).
  const forceScale = gScale / Math.max(gScale, dScale)
  const turnRoll = Number.isFinite(input.turnRoll) ? clampVal(input.turnRoll, -3, 3) : 0
  const turnOn = Number.isFinite(input.turnEnabled) ? clampVal(input.turnEnabled, 0, 1) : 0
  const strafeR = Number.isFinite(input.strafeRight) ? clampVal(input.strafeRight, -1, 1) : 0
  const gripF = Number.isFinite(input.lateralGripForce) ? input.lateralGripForce : 0
  const strafeF = Number.isFinite(input.strafeForce) ? input.strafeForce : 0
  const bank = Number.isFinite(input.bankRad) ? input.bankRad : 0
  const rate = Number.isFinite(input.rollRate) ? input.rollRate : 0

  let driveAccel = (turnRoll * tune.turnRollAccel + strafeR * tune.strafeRollAccel) * feel * gScale
  const offComTorque = (gripF * turnOn + strafeF) * tune.lateralArm * feel * forceScale
  driveAccel += offComTorque / I

  // Progressive soft-stop: allow lively lean inside softStopRad, then taper drive and push back smoothly.
  const absBank = Math.abs(bank)
  const stopSpan = Math.max(1e-3, tune.maxBankRad - tune.softStopRad)
  if (absBank > tune.softStopRad && driveAccel * bank > 0) {
    const t = clampVal((absBank - tune.softStopRad) / stopSpan, 0, 1)
    driveAccel *= 1 - t
  }
  let stopAccel = 0
  if (absBank > tune.softStopRad) {
    const over = absBank - tune.softStopRad
    stopAccel = -Math.sign(bank) * tune.stopStiffness * over - (rate * bank > 0 ? tune.stopDamping * rate : 0)
  }
  const totalAccel = clampVal(driveAccel + stopAccel, -tune.maxRollAccel, tune.maxRollAccel)
  return totalAccel * I * auth
}
