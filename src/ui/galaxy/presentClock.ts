/**
 * The lobby's presentation clock: the time its motion is drawn against. Issue 89 (the owner,
 * 30 November 2026): leaving a world, the planets "skip around in their orbit". Everything in the
 * galaxy moved by the wall clock, so a frame the browser delivered 150 ms late moved every planet,
 * the view's swing home and the name's fade by 150 ms at once: a jump.
 *
 * This clock advances by each frame's real gap, but never by more than a step and a half of the
 * recent typical gap (and not less than a thirtieth of a second, the lobby's own frame budget), so
 * a slow frame moves things by about one ordinary frame. The time a stall held back (up to a
 * quarter of a second, the old per-frame limit) is paid back over the following frames at up to a
 * quarter faster than real time, so the orbits keep their long-run rate and nothing jumps to catch
 * up. Steady frames at any rate, 120 a second or 20, advance it exactly with the wall clock.
 */
const MIN_CAP = 1000 / 30

export class PresentClock {
  /** Milliseconds of presentation time: compare against this, never against performance.now(). */
  now: number
  /** The typical gap between drawn frames (ms), eased, from gaps that were not stalls. */
  private typical = MIN_CAP
  private owed = 0
  private wall: number

  constructor(wall: number) { this.now = wall; this.wall = wall }

  /** Advance to the frame at wall time `wall` (ms); returns the step taken in ms. */
  advance(wall: number): number {
    const delta = wall - this.wall
    const raw = delta > 0 ? delta : 0
    this.wall = wall
    const scaled = this.typical * 1.5
    const cap = scaled <= MIN_CAP ? MIN_CAP : scaled >= PresentClock.MAX_STEP ? PresentClock.MAX_STEP : scaled
    // Learn the frame rate from every frame, a stall counted as at most MAX_STEP: one slow frame
    // widens the cap a little, and a device that is slow throughout is soon followed at its own rate.
    const clampedRaw = raw < PresentClock.MAX_STEP ? raw : PresentClock.MAX_STEP
    this.typical += (clampedRaw - this.typical) * 0.1
    const step = raw < cap ? raw : cap
    // Pay back what earlier stalls held, then hold this one's excess for the frames after it.
    const quarterStep = step * 0.25
    const repay = this.owed < quarterStep ? this.owed : quarterStep
    const nextOwed = this.owed - repay + raw - step
    this.owed = nextOwed < PresentClock.MAX_OWED ? nextOwed : PresentClock.MAX_OWED
    const total = step + repay
    this.now += total
    return total
  }

  /** Start counting from `wall` without carrying the gap since the last frame (the lobby was hidden). */
  resume(wall: number): void { this.wall = wall; this.owed = 0 }

  /** The largest step one frame may take (ms): a device steadily slower than this runs slow. */
  static readonly MAX_STEP = 100
  /** The most a stall is paid back (ms); longer stalls are let go, as the old quarter-second limit did. */
  static readonly MAX_OWED = 250
}
