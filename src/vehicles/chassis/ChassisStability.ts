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
