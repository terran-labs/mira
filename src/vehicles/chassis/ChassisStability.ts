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
  if (
    !(s.strength > 0 && Number.isFinite(s.strength)) ||
    !(s.speed > 1 && Number.isFinite(s.speed)) ||
    !Number.isFinite(s.sideSpeed + s.yawRate + s.finZ + s.mass + s.yawInertia)
  ) return out
  const tailSide = s.sideSpeed + s.finZ * s.yawRate
  out.side = -s.strength * tune.finCoeff * s.mass * tailSide * Math.min(s.speed, tune.aeroMax)
  const steer = Number.isFinite(s.steer) ? Math.min(1, Math.abs(s.steer)) : 0
  if (s.speed > tune.assistFrom && steer < 1) {
    const span = tune.assistTo - tune.assistFrom
    const u = span > 1e-6 ? Math.max(0, Math.min(1, (s.speed - tune.assistFrom) / span)) : 1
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
  if (!(yawInertia > 0 && Number.isFinite(yawInertia)) || !Number.isFinite(speed + finZ + mass + strength)) return 0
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
  /** Progressive nose-down forward cruise pitch bias at high speed (optional for non-hover callers like Rey). */
  speedPitchBias?: number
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
  throttlePitchBias: 0.34,
  speedPitchBias: 0.16,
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

function smoothstep(lo: number, hi: number, x: number): number {
  if (!Number.isFinite(x)) return 0
  if (lo === hi) return x >= hi ? 1 : 0
  const u = clampVal((x - lo) / (hi - lo), 0, 1)
  return u * u * (3 - 2 * u)
}

/**
 * Progressive nose-down forward cruise pad trim as forward speed builds (#676), keeping high-speed
 * runs (~200 km/h and above) pitched slightly forward instead of leaning backward.
 */
export function maglevSpeedPitchTrim(
  speedShare: number,
  throttle: number,
  speedPitchBias = DEFAULT_MAGLEV_ATTITUDE.speedPitchBias ?? 0.16,
): number {
  const sp = Number.isFinite(speedShare) ? clampVal(speedShare, 0, 1) : 0
  const th = Number.isFinite(throttle) ? clampVal(throttle, 0, 1) : 0
  const bias = Number.isFinite(speedPitchBias) && speedPitchBias > 0 ? speedPitchBias : 0
  if (bias <= 0 || sp <= 0.12) return 0
  return bias * smoothstep(0.12, 0.58, sp) * (0.55 + 0.45 * th)
}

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
  // Brief nose-up squat on low-speed launch, transitioning cleanly to slight nose-down forward cruise pitch (#676).
  const launchSurge = 1 - smoothstep(0.06, 0.24, speedShare)
  const cruiseForward = maglevSpeedPitchTrim(speedShare, throttle, tune.speedPitchBias ?? 0)
  const rawPitch = (throttle * tune.throttlePitchBias * launchSurge - cruiseForward - braking * tune.brakePitchBias + strafeF * tune.strafePadBias * 0.65) * feel
  const rawRoll = (turnRoll * tune.rollPadBias + strafeR * tune.strafePadBias) * feel
  out.pitchBias = clampVal(rawPitch, -0.55, 0.55)
  out.rollBias = clampVal(rawRoll, -0.65, 0.65)
  out.frontGlow = out.pitchBias * 0.75
  out.leftGlow = out.rollBias * 0.85
  return out
}

export interface YawCommandTune {
  /** Plain yaw ramp-up acceleration (rad/s^2). */
  accelRate: number
  /** Plain yaw release deceleration toward zero (rad/s^2). */
  decelRate: number
  /** Plain yaw reversal acceleration when steering opposes current spin (rad/s^2). */
  reverseRate: number
  /** Brake-turn yaw ramp-up acceleration (rad/s^2). */
  brakeAccelRate: number
  /** Brake-turn yaw release deceleration toward zero (rad/s^2). */
  brakeDecelRate: number
  /** Brake-turn yaw reversal acceleration when steering opposes current spin (rad/s^2). */
  brakeReverseRate: number
}

export const DEFAULT_YAW_COMMAND: Readonly<YawCommandTune> = {
  accelRate: 3.4,
  decelRate: 5.5,
  reverseRate: 8.0,
  brakeAccelRate: 13.5,
  brakeDecelRate: 18.0,
  brakeReverseRate: 20.0,
}

/**
 * Pure-math yaw rate command ramp with asymmetric acceleration, release deceleration, and
 * reversal authority so turning winds up and winds down smoothly rather than snapping (#676).
 */
export function stepYawCommand(
  current: number,
  target: number,
  brakes: boolean,
  dt: number,
  tune: YawCommandTune = DEFAULT_YAW_COMMAND,
): number {
  const cur = Number.isFinite(current) ? current : 0
  const tgt = Number.isFinite(target) ? target : 0
  if (!Number.isFinite(dt) || dt <= 0) return cur
  const diff = tgt - cur
  if (Math.abs(diff) < 1e-6) return tgt
  let rate: number
  if (Math.abs(tgt) < 1e-4 || (Math.sign(tgt) === Math.sign(cur) && Math.abs(tgt) < Math.abs(cur))) {
    rate = brakes ? tune.brakeDecelRate : tune.decelRate
  } else if (cur !== 0 && Math.sign(tgt) !== Math.sign(cur)) {
    rate = brakes ? tune.brakeReverseRate : tune.reverseRate
  } else {
    rate = brakes ? tune.brakeAccelRate : tune.accelRate
  }
  const maxStep = Math.max(0, rate) * dt
  if (Math.abs(diff) <= maxStep) return tgt
  return cur + Math.sign(diff) * maxStep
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

/**
 * Tuning for a hovercraft's continuous ground-effect to airborne transition (#664):
 * replaces binary grounded/cliffFlight latches and last-second horizontal snaps with
 * smooth altitude and temporal blending across gyro damping, auto-leveling, and input rotations.
 */
export interface HoverTransitionTune {
  /** Clearance (m) where airborne transition begins (above ~0.87 m hover height) and completes. */
  altAirLo: number
  altAirHi: number
  /** Cushion fraction band over which ground-effect fades smoothly into free-air transition. */
  cushionLo: number
  cushionHi: number
  /** Share of airTarget driven by cushion loss vs altitude clearance (0 to 1). */
  cushionWeight: number
  /** First-order smoothing time constants (s) for airBlend rising (takeoff/cliff) and falling (landing). */
  airBlendTauUp: number
  airBlendTauDown: number
  /** Clearance band (m) before any airborne leveling or air control acts (prevents roof-flipping on ground). */
  roofClearLo: number
  roofClearHi: number
  /** Altitude band (m) over which near-ground proximity leveling bridges out of the cushion. */
  nearGroundLo: number
  nearGroundHi: number
  /** Exponent shaping airborne pitch/roll input authority across airBlend (gentler on low crest hops). */
  airControlPower: number
  /** Minimum share of full air pitch/roll target rate at onset of airControl (smoothly ramps to 1). */
  airRateFloor: number
  /** Angular-rate tracking gain (1/s) for airborne pitch/roll inputs at full airControl. */
  airControlGain: number
  /** Mid-air gyro damper floor when neutral (hands-off) vs actively commanding pitch/roll. */
  neutralAirDamper: number
  activeAirDamper: number
  /** Multiplier on hover.landingLead and ramp span share for gradual descent leveling. */
  leadScale: number
  proxSpanShare: number
  /** Gentle passive leveling vs composed descent leveling stiffness (1/s^2), damping (1/s), and accel cap (rad/s^2). */
  passiveStiffness: number
  passiveDamping: number
  passiveLimit: number
  descentStiffness: number
  descentDamping: number
  descentLimit: number
}

export const DEFAULT_HOVER_TRANSITION: Readonly<HoverTransitionTune> = {
  altAirLo: 1.35,
  altAirHi: 11.0,
  cushionLo: 0.05,
  cushionHi: 0.90,
  cushionWeight: 0.30,
  airBlendTauUp: 0.22,
  airBlendTauDown: 0.22,
  roofClearLo: 1.22,
  roofClearHi: 2.0,
  nearGroundLo: 2.0,
  nearGroundHi: 12.0,
  airControlPower: 1.25,
  airRateFloor: 0.42,
  airControlGain: 7.2,
  neutralAirDamper: 0.55,
  activeAirDamper: 0.28,
  leadScale: 1.25,
  proxSpanShare: 0.80,
  passiveStiffness: 16,
  passiveDamping: 7.5,
  passiveLimit: 14,
  descentStiffness: 58,
  descentDamping: 16,
  descentLimit: 42,
}

/**
 * Pure steady-state airborne blend target (0 in full ground effect, 1 in high free air).
 * Combines pad cushion unloading and vertical clearance continuously so there is no dead zone
 * above pad range and no cliff jump at an arbitrary altitude. Returns 0 while submerged or
 * resting on the hull roof below `tune.roofClearLo`.
 */
export function hoverAirTarget(
  clearance: number,
  cushion: number,
  inLiquid = false,
  tune: HoverTransitionTune = DEFAULT_HOVER_TRANSITION,
): number {
  if (inLiquid) return 0
  const c = Number.isFinite(clearance) ? Math.max(0, clearance) : 0
  const cush = Number.isFinite(cushion) ? clampVal(cushion, 0, 1) : 0
  const roofClear = smoothstep(tune.roofClearLo, tune.roofClearHi, c)
  if (roofClear <= 0) return 0
  const groundFactor = smoothstep(tune.cushionLo, tune.cushionHi, cush)
  const altAir = smoothstep(tune.altAirLo, tune.altAirHi, c)
  const raw = tune.cushionWeight * (1 - groundFactor) + (1 - tune.cushionWeight) * altAir
  return clampVal(raw * roofClear, 0, 1)
}

/**
 * First-order temporal smoothing for `airBlend` so sudden terrain drops (like driving off a sheer
 * cliff edge) blend smoothly over ~0.3 s rather than causing a 1-frame torque cliff.
 */
export function stepHoverAirBlend(
  current: number,
  target: number,
  dt: number,
  tune: HoverTransitionTune = DEFAULT_HOVER_TRANSITION,
): number {
  const cur = Number.isFinite(current) ? clampVal(current, 0, 1) : 0
  const tgt = Number.isFinite(target) ? clampVal(target, 0, 1) : 0
  if (!(dt > 0) || !Number.isFinite(dt)) return cur
  const tau = tgt > cur ? tune.airBlendTauUp : tune.airBlendTauDown
  if (!(tau > 0)) return tgt
  const alpha = 1 - Math.exp(-dt / tau)
  const next = cur + (tgt - cur) * alpha
  return Math.abs(next - tgt) < 1e-4 ? tgt : clampVal(next, 0, 1)
}

export interface HoverTransitionInput {
  /** Vertical clearance above terrain or liquid (m). */
  clearance: number
  /** Normalized pad cushion support, 0 to 1. */
  cushion: number
  /** Temporally smoothed ground-to-air blend factor, 0 (ground effect) to 1 (high air). */
  airBlend: number
  /** Continuous time since cushion thinned (s). */
  airTime: number
  /** Vertical velocity (m/s, negative falling). */
  vy: number
  /** Predicted seconds to impact along ballistic trajectory (Infinity if rising or high). */
  tImpact: number
  /** Effective descent leveling lead time (s), already scaled by gravity rootScale. */
  leadTime: number
  /** World gravity root scale (sqrt(g / 9.81)). */
  rootScale: number
  /** Strength parameter hover.landingAssist (0 off, 1 default, up to 2). */
  landingAssist: number
  /** Whether hover.stunts air attitude control is enabled (0 or 1). */
  stunts: number
  /** Magnitude of player pitch/roll input max(|input.y|, |input.x|), 0 to 1. */
  controlDemand: number
  /** hover.maglevFeel value (0 off, 1 beta default). */
  maglevFeel: number
  /** True when hull is submerged in water or lava (suppresses airborne leveling/stunt control). */
  inLiquid: boolean
}

export interface HoverTransitionOut {
  /** Smooth ground-effect authority multiplier for maglevRollTorque / bank spring (0 to 1). */
  groundAuthority: number
  /** Smooth airborne pitch/roll input authority (0 to 1). */
  airControl: number
  /** Smooth scale on target airborne pitch/roll rate (airRateFloor to 1). */
  airRateScale: number
  /** Smooth angular-rate tracking gain (1/s) for airborne pitch/roll inputs. */
  airControlGain: number
  /** Smooth multiplier on hover.stabiliser gyro damper. */
  damperScale: number
  /** Smooth multiplier on hover.finArm aerodynamic weathervane arm (0 to 1). */
  finArmScale: number
  /** Smooth multiplier on hover.airPitchGuard low-altitude nose-down guard (0 to 1). */
  lowAirGuard: number
  /** Gradual descent landing-leveler engagement (0 to 1, before landingAssist multiplier). */
  descentLevel: number
  /** Gentle near-ground + neutral mid-air passive horizon-leveler engagement (0 to 1). */
  passiveLevel: number
  /** Combined auto-leveler blend strength (0 to 2, scaled by landingAssist). */
  levelStrength: number
  /** Effective auto-leveler spring stiffness (1/s^2), damping (1/s), and accel cap (rad/s^2). */
  levelStiffness: number
  levelDamping: number
  levelLimit: number
}

/**
 * Pure, zero-allocation ground-to-air transition envelope for Hovercraft (#664).
 * Every output is a continuous smoothstep/convex combination with zero binary mode cliffs:
 *  - Auto-leveling eases smoothly out of ground effect, maintains gentle calm horizon stability
 *    when hands-off in mid-air (yielding smoothly to active stunt pitch/roll), and ramps gradually
 *    into descent landing alignment over a wide lead window with bounded angular acceleration.
 *  - Throttle and steering rotation authority hands off smoothly from ground cushion to air
 *    control without a mid-altitude dead zone or single-tick jump.
 */
export function hoverTransitionEnvelope(
  input: HoverTransitionInput,
  tune: HoverTransitionTune = DEFAULT_HOVER_TRANSITION,
  out: HoverTransitionOut = {
    groundAuthority: 1, airControl: 0, airRateScale: tune.airRateFloor, airControlGain: 0,
    damperScale: 1, finArmScale: 1, lowAirGuard: 0,
    descentLevel: 0, passiveLevel: 0, levelStrength: 0,
    levelStiffness: 0, levelDamping: 0, levelLimit: 0,
  },
): HoverTransitionOut {
  const c = Number.isFinite(input.clearance) ? Math.max(0, input.clearance) : 0
  const cush = Number.isFinite(input.cushion) ? clampVal(input.cushion, 0, 1) : 0
  const air = input.inLiquid ? 0 : (Number.isFinite(input.airBlend) ? clampVal(input.airBlend, 0, 1) : 0)
  const airTime = Number.isFinite(input.airTime) ? Math.max(0, input.airTime) : 0
  const vy = Number.isFinite(input.vy) ? input.vy : 0
  const rootScale = Number.isFinite(input.rootScale) && input.rootScale > 0 ? input.rootScale : 1
  const assist = input.inLiquid ? 0 : (Number.isFinite(input.landingAssist) ? clampVal(input.landingAssist, 0, 2) : 0)
  const stuntsOn = !input.inLiquid && Number.isFinite(input.stunts) && input.stunts > 0 ? clampVal(input.stunts, 0, 1) : 0
  const demand = Number.isFinite(input.controlDemand) ? clampVal(input.controlDemand, 0, 1) : 0
  const maglevFeel = Number.isFinite(input.maglevFeel) && input.maglevFeel > 0 ? clampVal(input.maglevFeel, 0, 2) : 0

  const roofClear = input.inLiquid ? 0 : smoothstep(tune.roofClearLo, tune.roofClearHi, c)
  const padFade = (1 - smoothstep(0.05, 0.85, cush)) * roofClear
  const controlYield = stuntsOn * smoothstep(0.15, 0.65, demand)

  let descentLevel = 0
  let descentImminent = 0
  if (assist > 0 && padFade > 0 && vy < -0.4 * rootScale && Number.isFinite(input.tImpact) && input.leadTime > 0) {
    const proxSpan = Math.max(1e-3, input.leadTime * tune.proxSpanShare)
    const timeProx = smoothstep(0, proxSpan, input.leadTime - input.tImpact)
    const downBlend = smoothstep(0.4 * rootScale, 4.5 * rootScale, -vy)
    const airRamp = smoothstep(0.05, 0.35, airTime)
    // Early in descent, yield partly to active pilot crest-hop pitch/roll; near imminent impact,
    // full landing alignment re-engages so cliff flips still catch cleanly upright (#1366).
    descentImminent = smoothstep(0.45, 0.90, timeProx)
    descentLevel = timeProx * downBlend * airRamp * padFade * (1 - 0.55 * controlYield * (1 - descentImminent))
  }

  let passiveLevel = 0
  if (assist > 0 && padFade > 0) {
    const nearGround = (1 - smoothstep(tune.nearGroundLo, tune.nearGroundHi, c)) * (1 - 0.70 * controlYield * air)
    const midAirCalm = air * (1 - controlYield)
    passiveLevel = clampVal(0.55 * nearGround + 0.45 * midAirCalm, 0, 0.65) * padFade * (1 - descentLevel)
  }

  const levelStrength = clampVal(descentLevel + passiveLevel, 0, 1) * assist
  const levelStiffness = (tune.passiveStiffness * passiveLevel + tune.descentStiffness * descentLevel) * assist
  const levelDamping = (tune.passiveDamping * passiveLevel + tune.descentDamping * descentLevel) * assist
  const levelLimit = (tune.passiveLimit * passiveLevel + tune.descentLimit * descentLevel) * assist

  const airControl = stuntsOn * Math.pow(air, tune.airControlPower) * (1 - descentLevel * (0.55 + 0.45 * descentImminent)) * roofClear
  const airRateScale = tune.airRateFloor + (1 - tune.airRateFloor) * airControl
  const airControlGain = tune.airControlGain * airControl
  const groundAuthority = cush * (1 - air) * (1 - descentLevel)

  const cushionRelax = 1 + (0.55 - 1) * clampVal(maglevFeel, 0, 1) * cush
  const airDampFloor = tune.neutralAirDamper + (tune.activeAirDamper - tune.neutralAirDamper) * controlYield
  const airDamper = 1 + (airDampFloor - 1) * air * (1 - descentLevel)
  const levelDampShare = clampVal(descentLevel + 0.45 * passiveLevel, 0, 1)
  const damperScale = cushionRelax * airDamper * (1 - levelDampShare)

  const finArmScale = (1 - 0.72 * air * controlYield) * (1 - 0.65 * descentLevel)
  const lowAirGuard = padFade * (1 - smoothstep(6, 15, c)) * (1 - airControl)

  out.groundAuthority = groundAuthority
  out.airControl = airControl
  out.airRateScale = airRateScale
  out.airControlGain = airControlGain
  out.damperScale = damperScale
  out.finArmScale = finArmScale
  out.lowAirGuard = lowAirGuard
  out.descentLevel = descentLevel
  out.passiveLevel = passiveLevel
  out.levelStrength = levelStrength
  out.levelStiffness = levelStiffness
  out.levelDamping = levelDamping
  out.levelLimit = levelLimit
  return out
}
