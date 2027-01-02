/**
 * Ride physics for Rey's hoverboard (#1753): carving that keeps speed, the power slide, the
 * flat-ground push, pumping through dips, the charged ollie and how a landing is judged.
 *
 * Pure numbers, no Three.js or Rapier, so each rule can be tested alone. Every output is a
 * bounded acceleration or a small state machine. Nothing here places or turns the body: the
 * caller applies the results as impulses (root rule 3).
 */

/** Seconds after leaving the ground in which a released jump still pops. */
export const OLLIE_COYOTE = 0.14
/** Seconds before touchdown in which a tapped jump is kept for the landing. */
export const OLLIE_BUFFER = 0.14
/** Seconds between pops. */
export const OLLIE_COOLDOWN = 0.34
/**
 * Pop speed as a share of `rey.hoverOllie`: a tap, and a full charge. At the default 10.8 m/s
 * a tap leaves at 6.5 m/s (about 2.1 m high under Earth gravity) and a full charge at 9.0 m/s
 * (about 4.1 m): a rider's jump, not a moon hop. The rail hop and the tow ollie keep the
 * setting whole.
 */
export const OLLIE_TAP = 0.6
export const OLLIE_FULL = 0.83
/** Push, pump and the landing burst add nothing above this speed (m/s). Slopes still can. */
export const BOARD_FLOW_CAP = 34
/** Board tilt from the surface at touchdown: clean below the first, a slam above the second. */
export const LANDING_CLEAN_RAD = 22 * Math.PI / 180
export const LANDING_SKETCHY_RAD = 55 * Math.PI / 180
/** Levelling help starts this many seconds before touchdown, hands off the spin keys. */
export const LEVEL_ASSIST_WINDOW = 0.45
/**
 * Fastest the levelling turns the deck, rad/s. A rider upside down is given the time this needs
 * on top of the window, so he is level before the ground and not at it.
 */
export const LEVEL_RATE = 7.5
/** Spin rate gain while tucked into a grab. */
export const GRAB_SPIN_BOOST = 1.3
/** How fast the air spin follows the stick, 1/s. */
export const AIR_SPIN_RESPONSE = 9
/** Share of the spin rate a held grab and steer turn into a roll about the board: a corkscrew. */
export const CORKSCREW_SHARE = 0.8
/** Share of each push cycle spent driving. The rest is the recovery. */
const PUSH_DUTY = 0.55

const clamp = (v: number, lo: number, hi: number) => v < lo ? lo : v > hi ? hi : v
const finite = (v: number, fallback = 0) => Number.isFinite(v) ? v : fallback

export interface CarveOut {
  /** Acceleration along the board, m/s^2. */
  forward: number
  /** Acceleration across the board, m/s^2. */
  lateral: number
  /** Sideways share of the speed, 0 to 1, for spray and sound. */
  slip: number
}

/**
 * Edge grip that turns the velocity toward the board instead of destroying the sideways part.
 *
 * The edge removes sideslip at `gripRate`, and `keep` of the energy it takes out goes back
 * along the board, so a clean carve leaves the far side at nearly the speed it entered. The
 * return fades as the slip angle opens (a board thrown sideways scrubs, it does not carve) and
 * with `slide`, which also loosens the edge and adds sliding friction. Speed never rises.
 */
export function carveAccel(
  forwardVel: number, lateralVel: number, edge: number, slide: number,
  gripRate: number, keep: number, gravity: number, dt: number, out: CarveOut,
): CarveOut {
  out.forward = out.lateral = out.slip = 0
  if (!Number.isFinite(forwardVel + lateralVel + edge + slide + gripRate + keep + gravity + dt) || !(dt > 0)) return out
  const s = clamp(slide, 0, 1)
  const speed = Math.hypot(forwardVel, lateralVel)
  const slip = speed > 1e-4 ? Math.abs(lateralVel) / speed : 0
  out.slip = slip
  const rate = Math.max(0, gripRate) * (0.21 + 0.37 * Math.min(1, Math.abs(edge))) * (1 - 0.82 * s)
  let lateral = lateralVel * Math.exp(-rate * dt)
  // Full return below about 20 degrees of slip, none past about 53.
  const clean = clamp(1 - (slip - 0.35) / 0.45, 0, 1)
  const returned = clamp(keep, 0, 1) * clean * (1 - s) * (lateralVel * lateralVel - lateral * lateral)
  const forward = (forwardVel < 0 ? -1 : 1) * Math.sqrt(forwardVel * forwardVel + Math.max(0, returned))
  // Sliding friction acts only in a slide and can stop the sideways motion, never reverse it.
  const scrub = Math.min(Math.abs(lateral), 0.55 * Math.max(0, gravity) * s * dt)
  lateral -= Math.sign(lateral) * scrub
  out.forward = (forward - forwardVel) / dt - forwardVel * 0.35 * s
  out.lateral = (lateral - lateralVel) / dt
  return out
}

export interface PushState {
  /** Position in the push cycle, 0 to 1. */
  phase: number
  /** Stroke strength this step, 0 to 1, for the knees and the glow. */
  pulse: number
}

export const newPushState = (): PushState => ({ phase: 0, pulse: 0 })

/**
 * Rhythmic push on dry ground: surges that average `accel` and fade out over the last 3 m/s
 * below `cruise`, so the board reaches its cruising speed and holds it without ever feeling
 * like a motor. Returns the acceleration along the board, m/s^2.
 */
export function stepPush(state: PushState, throttle: number, forwardVel: number, cruise: number, accel: number, dt: number): number {
  const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
  const t = clamp(finite(throttle), 0, 1)
  if (!(t > 0.1) || !(cruise > 0) || !(accel > 0) || !Number.isFinite(forwardVel) || !step) {
    // Start the next press at the top of a stroke.
    state.phase = 0
    state.pulse *= Math.exp(-10 * step)
    return 0
  }
  const share = clamp((cruise - forwardVel) / 3, 0, 1)
  // Quick short strokes from rest, longer ones near cruise.
  const cadence = 1.35 - 0.35 * clamp(forwardVel / cruise, 0, 1)
  const u = state.phase / PUSH_DUTY
  const shape = u < 1 ? Math.sin(Math.PI * u) ** 2 : 0
  state.phase = (state.phase + step * cadence) % 1
  state.pulse = shape * share
  // The stroke shape averages PUSH_DUTY / 2 over a cycle. Keep a steady third under it.
  return t * accel * share * (0.35 + 0.65 * shape / (PUSH_DUTY * 0.5))
}

export interface PumpState {
  slope: number
  /** Smoothed change of slope along the travel, per second. Positive in a dip. */
  rate: number
  known: boolean
}

export const newPumpState = (): PumpState => ({ slope: 0, rate: 0, known: false })

export function resetPump(state: PumpState): void {
  state.slope = state.rate = 0
  state.known = false
}

/**
 * Pumping: staying crouched while the ground curves up under the board (a dip or the wall of a
 * bowl) adds speed along the travel, in proportion to how fast the slope rises and how fast the
 * board is going. `slopeAlong` is the rise per metre ahead. Returns m/s^2, never negative.
 */
export function stepPump(state: PumpState, slopeAlong: number, speed: number, crouch: number, gain: number, dt: number): number {
  if (!Number.isFinite(slopeAlong + speed + crouch + gain + dt) || !(dt > 0)) { resetPump(state); return 0 }
  const raw = state.known ? clamp((slopeAlong - state.slope) / dt, -4, 4) : 0
  state.slope = slopeAlong
  state.known = true
  state.rate += (raw - state.rate) * (1 - Math.exp(-10 * dt))
  const dip = Math.max(0, state.rate - 0.05)
  const share = clamp((BOARD_FLOW_CAP - speed) / 6, 0, 1)
  return Math.min(6, Math.max(0, gain) * dip * Math.max(0, speed) * 0.22) * clamp(crouch, 0, 1) * share
}

export interface OllieState {
  held: boolean
  /** True while a press that began on the ground is still held. */
  charging: boolean
  /** Charge, 0 to 1. */
  charge: number
  coyote: number
  buffer: number
  cooldown: number
  /** Spin and flip stored during the crouch, -1 to 1. */
  windYaw: number
  windFlip: number
  /** The forward stick as it stood when the crouch began, and whether it has moved since. */
  pitchHeld: number
  flipArmed: boolean
  /** This press was spent on something else (a braking slide). It charges nothing until let go. */
  spent: boolean
}

export const newOllieState = (): OllieState => ({
  held: false, charging: false, charge: 0, coyote: 0, buffer: 0, cooldown: 0, windYaw: 0, windFlip: 0, pitchHeld: 0, flipArmed: false, spent: false,
})

export function resetOllie(state: OllieState): void {
  state.held = state.charging = false
  state.charge = state.coyote = state.buffer = state.cooldown = state.windYaw = state.windFlip = state.pitchHeld = 0
  state.flipArmed = state.spent = false
}

/**
 * Give up the charge and keep this press from starting another. A rider who is braking
 * through a slide holds the crouch for the slide, and letting go must not throw him in the air.
 */
export function spendOllie(state: OllieState): void {
  state.charging = false
  state.charge = state.windYaw = state.windFlip = 0
  state.spent = true
}

export interface OllieOut {
  fire: boolean
  /** Charge released, 0 (a tap) to 1. */
  power: number
  yaw: number
  flip: number
}

const ollieOut: OllieOut = { fire: false, power: 0, yaw: 0, flip: 0 }

/**
 * Hold to crouch and charge, release to pop. A release up to `OLLIE_COYOTE` after the board
 * leaves the ground still pops, and a tap up to `OLLIE_BUFFER` before it lands pops on
 * touchdown. Steering held during the crouch is stored and handed back with the pop, so a spin
 * starts with the jump. The forward stick winds a flip the same way, but only once it has moved
 * during the crouch: forward is also the push, and a rider who is simply riding along when he
 * crouches must get a straight ollie (the rule of #1361). Returns a scratch object.
 */
export function stepOllie(
  state: OllieState, jumpHeld: boolean, grounded: boolean,
  steer: number, pitch: number, chargeTime: number, dt: number,
): OllieOut {
  ollieOut.fire = false
  ollieOut.power = ollieOut.yaw = ollieOut.flip = 0
  if (!Number.isFinite(dt) || !(dt > 0)) return ollieOut
  const time = Math.max(0.02, finite(chargeTime, 0.32))
  state.cooldown = Math.max(0, state.cooldown - dt)
  state.coyote = grounded ? OLLIE_COYOTE : Math.max(0, state.coyote - dt)
  state.buffer = Math.max(0, state.buffer - dt)
  const released = !jumpHeld && state.held
  state.held = jumpHeld
  let fire = false, power = 0
  if (jumpHeld) {
    const p = clamp(finite(pitch), -1, 1)
    if (grounded && !state.charging && !state.spent) {
      state.charging = true
      state.pitchHeld = p
      state.flipArmed = Math.abs(p) < 0.2
    } else if (state.coyote <= 0) {
      // Carried off the lip for too long. The held key now belongs to the air.
      state.charging = false
      state.charge = state.windYaw = state.windFlip = 0
    }
    if (state.charging) {
      const rate = dt / time
      state.charge = Math.min(1, state.charge + rate)
      state.windYaw += clamp(clamp(finite(steer), -1, 1) - state.windYaw, -rate, rate)
      if (!state.flipArmed && (Math.abs(p) < 0.2 || p * state.pitchHeld < 0)) state.flipArmed = true
      state.windFlip += clamp((state.flipArmed ? p : 0) - state.windFlip, -rate, rate)
    }
  } else if (released) {
    if (state.charging && state.coyote > 0 && state.cooldown <= 0) {
      fire = true
      power = state.charge
    } else if (!grounded && !state.spent) state.buffer = OLLIE_BUFFER
    state.spent = false
    state.charging = false
    state.charge = 0
  } else if (grounded && state.buffer > 0 && state.cooldown <= 0) fire = true
  if (!fire) {
    if (!jumpHeld) state.windYaw = state.windFlip = 0
    return ollieOut
  }
  ollieOut.fire = true
  ollieOut.power = power
  ollieOut.yaw = state.windYaw
  ollieOut.flip = state.windFlip
  state.cooldown = OLLIE_COOLDOWN
  state.coyote = state.buffer = state.windYaw = state.windFlip = 0
  return ollieOut
}

/** Pop speed for a charge of 0 to 1, from the `rey.hoverOllie` setting. */
export function olliePop(base: number, power: number): number {
  return Math.max(0, finite(base)) * (OLLIE_TAP + (OLLIE_FULL - OLLIE_TAP) * clamp(finite(power), 0, 1))
}

/**
 * Extra pop from the shape of the ground: the climb rate already carried up a ramp, plus a
 * little for a crest dropping away. `slopeAlong` is the rise per metre ahead and `slopeRate`
 * its change per second (negative over a crest). Bounded, m/s.
 */
export function lipBoost(slopeAlong: number, slopeRate: number, speed: number): number {
  if (!Number.isFinite(slopeAlong + slopeRate + speed)) return 0
  const s = Math.max(0, speed)
  return Math.min(4.5, Math.max(0, slopeAlong) * s * 0.35 + Math.max(0, -slopeRate) * s * 0.08)
}

/** Seconds until a body `clearance` above the surface, moving at `vy`, reaches it. */
export function timeToImpact(clearance: number, vy: number, gravity: number): number {
  if (!Number.isFinite(clearance + vy + gravity) || !(gravity > 0)) return Infinity
  const c = Math.max(0, clearance)
  return (vy + Math.sqrt(vy * vy + 2 * gravity * c)) / gravity
}

/** Seconds before touchdown at which the levelling starts for a deck tilted by `tiltRad`. */
export function levelLead(tiltRad: number): number {
  return LEVEL_ASSIST_WINDOW + clamp(finite(tiltRad), 0, Math.PI) / LEVEL_RATE
}

/**
 * How strongly to square the board to the surface before touchdown, 0 to 1. Hands off the spin
 * keys it builds over `LEVEL_ASSIST_WINDOW`, and it starts earlier the further the deck is from
 * level (`tiltRad`, the angle between the deck and the surface), so that it is at full strength
 * while there is still time to turn that far at `LEVEL_RATE`: out of a flip he comes down on the
 * board and not on his head (the owner, 31 December 2026). A rider still holding a spin gets
 * only a weak pull in the last moment, so a held spin lands crooked and is judged as such.
 */
export function levelAssist(secondsToImpact: number, spinInput: number, tiltRad = 0): number {
  const turning = clamp(finite(tiltRad), 0, Math.PI) / LEVEL_RATE
  if (!Number.isFinite(secondsToImpact) || secondsToImpact >= LEVEL_ASSIST_WINDOW + turning) return 0
  const t = Math.max(0, secondsToImpact)
  if (Math.abs(finite(spinInput)) > 0.15) return 0.3 * Math.max(0, 1 - t / 0.18)
  return clamp(1 - (t - turning) / LEVEL_ASSIST_WINDOW, 0, 1)
}

/**
 * How tightly he tucks in the air, 0 to 1: knees to the chest while the board is turning fast or
 * a grab is held, open again as the spin dies and for the landing. `spinRate` is the turning
 * speed in rad/s and `fullRate` the rate the stick asks for at full deflection.
 */
export function airTuck(spinRate: number, fullRate: number, grab: number, secondsToImpact: number): number {
  if (!Number.isFinite(spinRate + fullRate + grab) || !(fullRate > 0)) return 0
  const turning = clamp((Math.abs(spinRate) / fullRate - 0.25) / 0.45, 0, 1)
  // Legs come down to meet the ground over the last moments.
  const open = Number.isFinite(secondsToImpact) ? clamp(secondsToImpact / 0.22, 0, 1) : 1
  return Math.max(turning, clamp(grab, 0, 1) * 0.6) * open
}

export type LandingGrade = 'clean' | 'sketchy' | 'slam'

/**
 * Angle between how the board came down and how the ground wanted it, radians: the tilt of the
 * deck from the surface, or three quarters of the angle between the board and its travel,
 * whichever is worse. Riding switch (tail first) is aligned.
 */
export function landingError(
  upX: number, upY: number, upZ: number, nx: number, ny: number, nz: number,
  fx: number, fz: number, vx: number, vz: number,
): number {
  const dot = upX * nx + upY * ny + upZ * nz
  if (!Number.isFinite(dot + fx + fz + vx + vz)) return Math.PI
  const tilt = Math.acos(clamp(dot, -1, 1))
  const speed = Math.hypot(vx, vz)
  if (speed < 3) return tilt
  const along = Math.abs(fx * vx + fz * vz), across = Math.abs(fx * vz - fz * vx)
  return Math.max(tilt, 0.75 * Math.atan2(across, along))
}

export function gradeLanding(errorRad: number): LandingGrade {
  return errorRad < LANDING_CLEAN_RAD ? 'clean' : errorRad < LANDING_SKETCHY_RAD ? 'sketchy' : 'slam'
}

/**
 * Change of horizontal speed a landing earns, as a share of the speed: a burst for a clean one
 * that grows with the time spent in the air (so hopping on the spot earns nothing), a scrub for
 * a crooked one and a heavier scrub for a slam.
 */
export function landingSpeedChange(grade: LandingGrade, airTime: number, burst: number, scrub: number): number {
  const b = clamp(finite(burst), 0, 0.5), s = clamp(finite(scrub), 0, 0.8)
  if (grade === 'clean') return b * clamp(finite(airTime) / 0.6, 0, 1)
  return grade === 'sketchy' ? -s : -Math.min(0.8, s * 1.8)
}

/** Eased 0 to 1 weight for a held air grab, with the side it was asked on. */
export class TrickGrab {
  private reach = 0
  weight = 0
  side: -1 | 1 = -1

  reset(): void { this.reach = this.weight = 0 }

  step(dt: number, want: boolean, side: number): void {
    if (!Number.isFinite(dt) || !(dt > 0)) return
    if (want && this.reach === 0) this.side = side < 0 ? -1 : 1
    this.reach = clamp(this.reach + Math.min(dt, 0.1) * (want ? 5.5 : -6.5), 0, 1)
    this.weight = this.reach * this.reach * (3 - 2 * this.reach)
  }
}
