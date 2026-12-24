/**
 * Buggy counter-steer lead/unwind shaping (#4).
 *
 * The counter-steer assist (`MiraBuggy`, `buggy.steerFollow`) swings the front wheels toward the
 * front axle's travel past `FOLLOW_DEAD`, smoothed over `buggy.followSmoothing` (`0.18 s`).
 *
 * Without unwind shaping, that symmetric lag leaves `14..18 deg` of steering locked in right as
 * the body returns through straight (`0 deg` slip), whipping the tail the other way:
 * - on icy lakes (`surface.grip.ice = 0.35`), it drives a multi-swing limit cycle;
 * - on dry rough terrain, the opposite snap can fling the tail past `40 deg` into a spin.
 *
 * `unwindFollow` changes only how the assist lets go:
 * - While a slide grows or holds (or under the Shift handbrake), target and smoothing are stock.
 * - While a slide closes toward straight, the closing rate is smoothed over `RATE_TAU` (0.05 s)
 *   so single-tick rough-ground bump noise is not amplified, and the target leads the travel angle
 *   by one smoothing time (`abs + rate * tau`, never past straight).
 * - When genuinely letting go (closing slide, inside deadband, or crossed zero opposite to held),
 *   smoothing unwinds `UNWIND_SPEEDUP` times faster without dumping held steer mid-bump while a
 *   slide is still growing.
 *
 * Allocation-free: callers pass reusable scratch objects.
 */
export interface FollowUnwindInput {
  /** Stock counter-steer target for this step, signed degrees. */
  target: number
  /** Front-axle travel angle for this step, signed degrees. */
  travel: number
  /** Previous step's front-axle travel angle, signed degrees. */
  lastTravel: number
  /** Previous step's smoothed |travel| rate (deg/s). */
  prevRate: number
  /** Physics step duration, seconds. */
  dt: number
  /** Stock counter-steer smoothing time constant, seconds (`buggy.followSmoothing`). */
  tau: number
  /** Currently held smoothed counter-steer angle (`followPast`), signed degrees. */
  held: number
  /** Effective follow gain (`baseFollow * (1 - override)`). */
  follow: number
  /** Deadband and maximum counter-steer swing, degrees. */
  dead: number
  max: number
  /** Powered handbrake held: keep stock drift feel untouched. */
  handbrake: boolean
}

export interface FollowUnwindOut {
  target: number
  tau: number
  rate: number
}

const UNWIND_SPEEDUP = 3
const RATE_TAU = 0.05

/**
 * Compute lead-and-unwind counter-steer target, smoothing time constant, and smoothed rate.
 * Always writes finite numbers into `out`.
 */
export function unwindFollow(
  i: FollowUnwindInput,
  out: FollowUnwindOut = { target: 0, tau: 0, rate: 0 },
): FollowUnwindOut {
  let target = Number.isFinite(i.target) ? i.target : 0
  const tau = Number.isFinite(i.tau) && i.tau > 0 ? i.tau : 0
  const held = Number.isFinite(i.held) ? i.held : 0
  const travel = Number.isFinite(i.travel) ? i.travel : 0
  const lastTravel = Number.isFinite(i.lastTravel) ? i.lastTravel : 0
  const prevRate = Number.isFinite(i.prevRate) ? i.prevRate : 0
  const dt = Number.isFinite(i.dt) && i.dt > 0 ? i.dt : 0
  const dead = Number.isFinite(i.dead) ? i.dead : 0
  const sameSide = travel * lastTravel > 0

  let rate = 0
  if (dt > 0 && sameSide) {
    const rawRate = (Math.abs(travel) - Math.abs(lastTravel)) / dt
    const alpha = 1 - Math.exp(-dt / RATE_TAU)
    rate = prevRate + (rawRate - prevRate) * alpha
  }
  out.target = target
  out.tau = tau
  out.rate = rate
  if (i.handbrake) return out

  let closing = false
  // Closing slide on the same side of straight: aim one smoothing time ahead (`tau`), never past
  // zero, so the front wheels return toward straight before the body crosses 0 deg slip (#4).
  if (
    Number.isFinite(i.follow) && i.follow > 0 &&
    dt > 0 && sameSide &&
    Number.isFinite(i.max) &&
    rate < 0
  ) {
    closing = true
    const ahead = Math.max(0, Math.abs(travel) + rate * tau)
    target = i.follow * Math.min(i.max, Math.max(0, ahead - dead)) * Math.sign(travel)
    out.target = target
  }

  // Unwind faster ONLY when genuinely letting go: slide is closing, inside the straight deadband,
  // or already crossed zero opposite to stale held steer. Never dump held steer mid-bump while a
  // rough-ground slide is still growing and wheel groundShare briefly dips.
  const shouldRelease = closing || Math.abs(travel) <= dead || travel * held < 0
  if (tau > 0 && shouldRelease && (Math.abs(target) < Math.abs(held) || target * held < 0)) {
    out.tau = tau / UNWIND_SPEEDUP
  }
  return out
}
