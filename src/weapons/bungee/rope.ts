/**
 * Bungee cord physics, free of Three.js and Rapier so it can be tested on its own.
 *
 * The cord is a spring that only pulls. It is never a rigid link and it never collides, so
 * nothing can wedge or jitter against it. Each client applies the force to the vehicles it
 * simulates, measured toward the other end as that client sees it. The other end of a cord
 * between two players is up to a quarter second old, and a stiff spring fed late positions
 * pumps energy in until the pair flings apart. Three choices keep it calm:
 *
 * 1. The spring is soft: its natural period is several seconds, far longer than the lag.
 * 2. It is damped along the cord, at a ratio set by `zeta`.
 * 3. The pull is capped at `maxAccel`.
 * 4. Each client predicts the other end forward by its known lag from its velocity
 *    (`predict`), which cancels the delay's first order effect: the part that pumps.
 *
 * Stiffness is a natural frequency, not a force per metre, and the force uses the reduced
 * mass of the pair. So a tank and a buggy oscillate at the same rate as two buggies, the
 * buggy does most of the moving (each end gets the same force), and both clients compute
 * the same force from their own views. A ground anchor is an end of infinite mass.
 *
 * tests/weapons/rope.test.ts runs two vehicles on a cord with 250 ms of lag and checks the
 * bounce dies away.
 */

export interface CordTuning {
  /** Natural angular frequency of the stretched cord, rad/s. */
  omega: number
  /** Damping ratio along the cord. 1 is critical. */
  zeta: number
  /** Most acceleration the pull may give the reduced mass, m/s^2. */
  maxAccel: number
}

/** Reduced mass of two ends. Pass Infinity for an anchor. */
export function reducedMass(a: number, b: number): number {
  if (Number.isNaN(a) || Number.isNaN(b) || a <= 0 || b <= 0) return 0
  if (!Number.isFinite(b)) return Number.isFinite(a) ? a : 0
  if (!Number.isFinite(a)) return b
  const sum = a + b
  return sum > 0 ? (a * b) / sum : 0
}

/**
 * Pull along the cord, in newtons, toward the other end. Never negative: a slack cord does
 * nothing and a taut one never pushes.
 *
 * @param length current distance between the ends, m
 * @param rest   unstretched length, m: what reeling changes
 * @param rate   rate of change of `length`, m/s, positive when the ends separate
 * @param mass   reduced mass of the pair, kg
 */
export function cordPull(length: number, rest: number, rate: number, mass: number, t: CordTuning): number {
  if (!Number.isFinite(length) || !Number.isFinite(rest) || !Number.isFinite(rate) || !Number.isFinite(mass) || !(mass > 0)) return 0
  if (!Number.isFinite(t.omega) || !Number.isFinite(t.zeta) || !Number.isFinite(t.maxAccel) || !(t.maxAccel > 0)) return 0
  const stretch = length - rest
  if (stretch <= 0) return 0
  // The spring alone is capped; damping keeps half a cap of headroom above it, so a cord
  // pulled to its limit still brakes a separating pair instead of losing all its damping.
  const rawSpring = t.omega * t.omega * stretch
  const spring = rawSpring < t.maxAccel ? rawSpring : t.maxAccel
  const accel = spring + 2 * t.zeta * t.omega * rate
  if (accel <= 0) return 0
  const cap = t.maxAccel * 1.5
  return mass * (accel < cap ? accel : cap)
}

/**
 * How far a cord of `rest` metres sags at its middle when its ends are `span` metres apart:
 * the parabola of the same arc length, close enough to a catenary for drawing.
 */
export function cordSag(span: number, rest: number): number {
  if (!Number.isFinite(span) || !Number.isFinite(rest) || span <= 0 || rest <= span) return 0
  return Math.sqrt(0.375 * span * (rest - span))
}

/** Tension as a 0 to 1 glow: 0 slack, 1 at the cap. */
export function cordGlow(pull: number, mass: number, t: CordTuning): number {
  if (!Number.isFinite(pull) || !(pull > 0) || !Number.isFinite(mass) || !(mass > 0) || !Number.isFinite(t.maxAccel) || !(t.maxAccel > 0)) return 0
  const g = pull / (mass * t.maxAccel)
  return g < 1 ? g : 1
}

/** Where a late-seen end is now, to first order: position plus velocity times its lag. */
export function predict(p: number, v: number, lag: number): number {
  if (!Number.isFinite(p)) return 0
  if (!Number.isFinite(v) || !Number.isFinite(lag)) return p
  const clamped = lag <= 0 ? 0 : lag >= 0.5 ? 0.5 : lag
  return p + v * clamped
}

export interface Vec3Like { x: number; y: number; z: number }
export interface QuatLike { x: number; y: number; z: number; w: number }

/**
 * Outer surface point on a Zorb sphere facing `target` (#515): `center + dir(center -> target) * radius`.
 * Falls back to `center` when the ball has zero radius or the target coincides with the centre.
 */
export function zorbShellPoint<T extends Vec3Like>(center: Vec3Like, target: Vec3Like, radius: number, out: T): T {
  if (!Number.isFinite(radius) || !(radius > 0)) {
    out.x = center.x; out.y = center.y; out.z = center.z
    return out
  }
  const dx = target.x - center.x
  const dy = target.y - center.y
  const dz = target.z - center.z
  const lenSq = dx * dx + dy * dy + dz * dz
  if (!Number.isFinite(lenSq) || lenSq < 1e-8) {
    out.x = center.x; out.y = center.y; out.z = center.z
    return out
  }
  const scale = radius / Math.sqrt(lenSq)
  out.x = center.x + dx * scale
  out.y = center.y + dy * scale
  out.z = center.z + dz * scale
  return out
}

/** Per-tethered-Zorb smoothed horizontal acceleration state for maglev turn banking (#515). */
export interface ZorbMaglevState {
  prevVx: number
  prevVy: number
  prevVz: number
  smoothAx: number
  smoothAz: number
  valid: boolean
}

export function createZorbMaglevState(): ZorbMaglevState {
  return { prevVx: 0, prevVy: 0, prevVz: 0, smoothAx: 0, smoothAz: 0, valid: false }
}

export interface ZorbMaglevTuning {
  /** Leveling spring stiffness (rad/s² per unit sin-tilt). */
  kp: number
  /** Tilt angular damping (1/s), critically damping pitch/roll wobble. */
  kd: number
  /** Share of lateral turn acceleration converted into coordinated banking tilt. */
  bankGain: number
  /** Maximum comfortable bank angle (radians), preventing nauseating roll. */
  maxBankRad: number
  /** Residual leveling share (0..1) while the Zorb skin rolls on a mountainside (contact = 1). */
  groundScale: number
}

const MAGLEV_ACCEL_TAU = 0.28
const MAGLEV_RAW_ACCEL_CAP = 25
const MAGLEV_MAX_ALPHA = 14

/**
 * Smooth maglev-style leveling and centrifugal turn banking for a Zorbed vehicle on a tether (#515).
 * Computes the angular velocity change `out` (rad/s) for one physics step:
 * - Airborne (`contact === 0`): keeps the cabin comfortably level while banking naturally into turns.
 * - On terrain (`contact > 0`): yields most authority to Zorb skin friction so it rolls naturally
 *   up a mountainside, then glides back to level once clear.
 */
export function stepZorbMaglev(
  q: QuatLike,
  v: Vec3Like,
  w: Vec3Like,
  dt: number,
  gravity: number,
  contact: number,
  state: ZorbMaglevState,
  tuning: ZorbMaglevTuning,
  out: Vec3Like,
): boolean {
  out.x = 0; out.y = 0; out.z = 0
  if (!Number.isFinite(dt) || !(dt > 0) || !Number.isFinite(tuning.kp) || !(tuning.kp > 0)) return false
  if (!Number.isFinite(v.x + v.y + v.z + w.x + w.y + w.z + q.x + q.y + q.z + q.w)) return false
  if (!Number.isFinite(gravity) || !Number.isFinite(contact)) return false

  let rawAx = 0
  let rawAz = 0
  if (state.valid) {
    rawAx = (v.x - state.prevVx) / dt
    rawAz = (v.z - state.prevVz) / dt
    const rawMagSq = rawAx * rawAx + rawAz * rawAz
    if (rawMagSq > MAGLEV_RAW_ACCEL_CAP * MAGLEV_RAW_ACCEL_CAP) {
      const s = MAGLEV_RAW_ACCEL_CAP / Math.sqrt(rawMagSq)
      rawAx *= s; rawAz *= s
    }
  }
  state.prevVx = v.x; state.prevVy = v.y; state.prevVz = v.z
  state.valid = true

  const alpha = 1 - Math.exp(-dt / MAGLEV_ACCEL_TAU)
  state.smoothAx += (rawAx - state.smoothAx) * alpha
  state.smoothAz += (rawAz - state.smoothAz) * alpha

  // Separate lateral (centripetal turning) acceleration from longitudinal so forward winch pull
  // never pitches the cabin nose-down while cornering banks smoothly into the turn.
  const hSpeedSq = v.x * v.x + v.z * v.z
  let fwdX: number
  let fwdZ: number
  if (hSpeedSq > 2.25) {
    const invH = 1 / Math.sqrt(hSpeedSq)
    fwdX = v.x * invH
    fwdZ = v.z * invH
  } else {
    const fx = -2 * (q.x * q.z + q.w * q.y)
    const fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
    const fLenSq = fx * fx + fz * fz
    if (fLenSq > 1e-6) {
      const invF = 1 / Math.sqrt(fLenSq)
      fwdX = fx * invF; fwdZ = fz * invF
    } else {
      fwdX = 0; fwdZ = -1
    }
  }
  const lon = state.smoothAx * fwdX + state.smoothAz * fwdZ
  const latX = state.smoothAx - lon * fwdX
  const latZ = state.smoothAz - lon * fwdZ

  const g = Math.max(1, gravity)
  const bankGain = Math.max(0, tuning.bankGain)
  let tiltX = latX * bankGain
  let tiltZ = latZ * bankGain
  const maxHoriz = g * Math.tan(Math.min(Math.PI * 0.35, Math.max(0, tuning.maxBankRad)))
  const tiltSq = tiltX * tiltX + tiltZ * tiltZ
  if (tiltSq > maxHoriz * maxHoriz && tiltSq > 1e-12) {
    const s = maxHoriz / Math.sqrt(tiltSq)
    tiltX *= s; tiltZ *= s
  }
  const invTarget = 1 / Math.sqrt(tiltX * tiltX + g * g + tiltZ * tiltZ)
  const tux = tiltX * invTarget
  const tuy = g * invTarget
  const tuz = tiltZ * invTarget

  // Vehicle local +Y axis in world space.
  const upX = 2 * (q.x * q.y - q.w * q.z)
  const upY = 1 - 2 * (q.x * q.x + q.z * q.z)
  const upZ = 2 * (q.y * q.z + q.w * q.x)

  // Shortest rotation axis from bodyUp toward targetUp.
  let ex = upY * tuz - upZ * tuy
  let ey = upZ * tux - upX * tuz
  let ez = upX * tuy - upY * tux
  const dotUp = upX * tux + upY * tuy + upZ * tuz
  if (dotUp < 0) {
    const eLenSq = ex * ex + ey * ey + ez * ez
    if (eLenSq > 1e-6) {
      const s = 1 / Math.sqrt(eLenSq)
      ex *= s; ey *= s; ez *= s
    } else {
      // Exact 180-degree inversion: roll smoothly about the vehicle's right axis.
      ex = 1 - 2 * (q.y * q.y + q.z * q.z)
      ey = 2 * (q.x * q.y + q.w * q.z)
      ez = 2 * (q.x * q.z - q.w * q.y)
    }
  }

  const c = contact <= 0 ? 0 : contact >= 1 ? 1 : contact
  const authority = 1 - c * (1 - Math.min(1, Math.max(0, tuning.groundScale)))
  const wSpin = w.x * tux + w.y * tuy + w.z * tuz
  const wTiltX = w.x - wSpin * tux
  const wTiltY = w.y - wSpin * tuy
  const wTiltZ = w.z - wSpin * tuz

  const kp = tuning.kp * authority
  const kd = tuning.kd * authority
  let ax = ex * kp - wTiltX * kd
  let ay = ey * kp - wTiltY * kd
  let az = ez * kp - wTiltZ * kd
  const aMagSq = ax * ax + ay * ay + az * az
  if (aMagSq > MAGLEV_MAX_ALPHA * MAGLEV_MAX_ALPHA) {
    const s = MAGLEV_MAX_ALPHA / Math.sqrt(aMagSq)
    ax *= s; ay *= s; az *= s
  }
  out.x = ax * dt
  out.y = ay * dt
  out.z = az * dt
  return Number.isFinite(out.x + out.y + out.z) && (out.x !== 0 || out.y !== 0 || out.z !== 0)
}

/**
 * Below this rest length a cord is short (issue 530): reeled in toward an anchor or another vehicle, the
 * last few metres are where a soft spring would bounce the vehicle against the rock it is hooked to.
 */
export const SHORT_CORD = 4
/** Damping ratio a cord reaches as it reels in to nothing: past critical, so the last metres settle without a bounce. */
export const SHORT_CORD_ZETA = 1.35
/** Share of the pull a cord keeps at its very shortest: it winches the vehicle in gently rather than slamming it home. */
export const SHORT_CORD_PULL = 0.6
/**
 * The deceleration a winched vehicle can be counted on to coast to a stop with by itself (rolling resistance),
 * m/s^2, and the creep the winch keeps up at the last so it still arrives.
 */
export const COAST_STOP = 0.9
export const REEL_CREEP = 0.35

/** 0 for a cord at or past SHORT_CORD, rising smoothly to 1 as it reels in to nothing. */
export function shortness(rest: number): number {
  const u = Math.max(0, Math.min(1, 1 - (Number.isFinite(rest) ? rest : SHORT_CORD) / SHORT_CORD))
  return u * u * (3 - 2 * u)
}

/** The cord's tuning at a rest length: more damping and a gentler pull as it gets short. Writes `out`. */
export function shortCordTuning(rest: number, base: CordTuning, out: CordTuning): CordTuning {
  const s = shortness(rest)
  out.omega = base.omega
  out.zeta = base.zeta + Math.max(0, SHORT_CORD_ZETA - base.zeta) * s
  out.maxAccel = base.maxAccel * (1 - (1 - SHORT_CORD_PULL) * s)
  return out
}

/**
 * How fast the winch reels in at a rest length, m/s (issue 530). A cord only pulls: nothing but the ground
 * stops a vehicle it has set moving toward its anchor. So the winch never reels faster than a vehicle could
 * coast to a stop from in the cord left to reel (sqrt(2 * COAST_STOP * distance)), capped at `speed`, with a
 * creep at the last: it arrives at its anchor at walking pace instead of coasting into the rock.
 */
export function reelSpeedAt(rest: number, speed: number, minLength = 0): number {
  const left = Math.max(0, (Number.isFinite(rest) ? rest : SHORT_CORD) - minLength)
  const s = Number.isFinite(speed) ? Math.max(0, speed) : 0
  return Math.min(s, Math.max(REEL_CREEP, Math.sqrt(2 * COAST_STOP * left)))
}
