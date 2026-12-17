/**
 * Counter-steer follow comparison trial (#4, owner-approved comparison only; not a setting).
 *
 * The Buggy's counter-steer assist (MiraBuggy, buggy.steerFollow) swings the front wheels toward
 * the front axle's travel once the slide passes FOLLOW_DEAD, smoothed over buggy.followSmoothing.
 * The owner (17 December 2026) found it over-counter-steers, worst on icy lakes. Measured: after a
 * landing the body came back into line while the smoothed steer still held its angle, so the tail
 * swung the other way.
 *
 * Three responses, selectable only from code (tests and comparison probes): `stock` is exactly
 * the shipped behaviour; `mild` asks 10% less; `release` keeps the same catch while the slide grows
 * and lets go earlier as it shrinks, and asks less where the wheels grip less.
 *
 * - `stock`: target unchanged, smoothing unchanged.
 * - `mild`: the target times 0.9.
 * - `release`:
 *   - Growing slide (|travel| rising): the stock target, so the initial catch is untouched.
 *   - Converging slide (|travel| falling): the target uses the travel predicted one smoothing
 *     time ahead (travel + rate * tau, never past zero), so the wheels unwind as the body closes
 *     on its travel instead of after.
 *   - Unwinding (the goal is smaller than the angle held, or opposite): smoothed three times
 *     faster than winding on.
 *   - Grip-aware: the target scales with the mean grip of the grounded wheels' surfaces
 *     (surfaceGrip.ts), between 0.6 and 1. On ice (0.35) it is 0.6 of stock; mixed contact is
 *     between.
 * - `unwind`: timing only, no gain change. Stock target and smoothing while the slide grows or
 *   holds, at full grip on every surface. Only while it closes does the target lead the travel by
 *   one smoothing time (never past straight), and only then may it unwind three times faster.
 *   Stock whenever the powered handbrake is held.
 * Driver authority (buggy.steerOverride), reverse, the powered handbrake and the air controls are
 * outside this and unchanged.
 */
export type BuggySteerTrialMode = 'stock' | 'mild' | 'release' | 'unwind'

/** The trial's mode. `stock` unless a test or comparison probe sets it. Not on the registry. */
export const buggySteerTrial: { mode: BuggySteerTrialMode } = { mode: 'stock' }

export interface FollowTrialInput {
  /** The stock target this step, degrees (signed), and the travel angle it came from, degrees. */
  target: number
  travel: number
  /** The travel angle last step, degrees, and the step, seconds. */
  lastTravel: number
  dt: number
  /** The stock smoothing time constant, seconds (buggy.followSmoothing). */
  tau: number
  /** The angle held now (followPast), degrees. */
  held: number
  /** Mean grip multiplier of the grounded wheels' surfaces (1 dry, 0.35 ice), or 1 if none. */
  grip: number
  /** The stock target before the dead band: follow strength times the clamped angle, as a ratio of target to (|travel| - dead). */
  follow: number
  /** The dead band and the most the assist may swing, degrees. */
  dead: number
  max: number
  /** The powered handbrake is held: `unwind` leaves the stock response alone. */
  handbrake?: boolean
}

export interface FollowTrialOut { target: number; tau: number }

const UNWIND_SPEEDUP = 3
const GRIP_FLOOR = 0.6

/** The trial's target and smoothing for this step. `stock` returns the inputs unchanged. */
export function followTrial(mode: BuggySteerTrialMode, i: FollowTrialInput, out: FollowTrialOut = { target: 0, tau: 0 }): FollowTrialOut {
  out.target = i.target; out.tau = i.tau
  if (mode === 'stock') return out
  if (mode === 'mild') { out.target = i.target * 0.9; return out }
  if (mode === 'unwind') {
    if (i.handbrake || !(i.follow > 0) || !(i.dt > 0) || !Number.isFinite(i.lastTravel)) return out
    const abs = Math.abs(i.travel), rate = (abs - Math.abs(i.lastTravel)) / i.dt
    if (!(rate < 0)) return out
    const ahead = Math.max(0, abs + rate * i.tau)
    out.target = i.follow * Math.min(i.max, Math.max(0, ahead - i.dead)) * Math.sign(i.travel)
    if (i.tau > 0 && (Math.abs(out.target) < Math.abs(i.held) || out.target * i.held < 0)) out.tau = i.tau / UNWIND_SPEEDUP
    return out
  }
  // release
  const abs = Math.abs(i.travel), rate = i.dt > 0 && Number.isFinite(i.lastTravel) ? (abs - Math.abs(i.lastTravel)) / i.dt : 0
  let target = i.target
  if (rate < 0 && i.follow > 0) {
    // Converging: aim at the travel one smoothing time ahead, never past straight.
    const ahead = Math.max(0, abs + rate * i.tau)
    target = i.follow * Math.min(i.max, Math.max(0, ahead - i.dead)) * Math.sign(i.travel)
  }
  const grip = Number.isFinite(i.grip) ? Math.min(1, Math.max(GRIP_FLOOR, i.grip)) : 1
  target *= grip
  out.target = target
  // Unwinding (smaller than held, or the other way): let go faster than winding on.
  const unwinding = Math.abs(target) < Math.abs(i.held) || target * i.held < 0
  if (unwinding && i.tau > 0) out.tau = i.tau / UNWIND_SPEEDUP
  return out
}
