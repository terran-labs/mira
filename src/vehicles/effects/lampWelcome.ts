/**
 * The lamp welcome sweep (#923): when a person takes an Omega or a Cyber, the truck's own lamps
 * come on in sequence, front first, then the side markers, then the rear, and settle into the
 * state they would have had anyway.
 *
 * It is light only. Each truck already drives one emissive colour per lamp group (head, amber
 * marker, tail), which every level of detail and every merged draw follows live. The sweep
 * multiplies those colours by a gain per group while it runs, and stops multiplying when it ends:
 * the frame it ends on is written by the ordinary lamp code with no gain at all, so the end state
 * is the normal one exactly (day, night, braking, in a Zorb). No mesh, material, texture, pipeline
 * or draw is added.
 *
 * Timing: `arm` darkens the lamps while the truck is arriving (the arrival cloud, or the concealed
 * hold of a resting switch), so the truck is never seen lit and then dark. `start` runs the sweep
 * a moment after the arrival lets go (lampWelcomeDelay), clear of its last cloud. With prefers-reduced-motion, or a length of 0, neither does
 * anything and the lamps are simply on.
 *
 * Who plays it is decided by the caller (main.ts): the player's own switch and world entry, and a
 * remote person's arrival or switch. Bots, a rebuild of the same world, a resumed pose and a
 * quality change never call it.
 */
import { defineParam } from '../../../shared/params'

export const lampWelcomeSeconds = defineParam<number>({
  id: 'light.lampWelcomeSeconds', label: 'Truck lamp welcome sweep (s, 0 is off)', group: 'Vehicle looks', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})

/**
 * The arrival ends in a burst of cloud round the truck. The sweep waits this long after it, lamps
 * still dark, so it plays on a truck that can be seen and not inside the cloud.
 */
export const lampWelcomeDelay = defineParam<number>({
  id: 'light.lampWelcomeDelay', label: 'Truck lamp welcome waits after arrival (s)', group: 'Vehicle looks', scope: 'client',
  default: 0.6, min: 0, max: 2, step: 0.05,
})

export const lampWelcomeBrightness = defineParam<number>({
  id: 'light.lampWelcomeBrightness', label: 'Truck lamp welcome peak (x normal)', group: 'Vehicle looks', scope: 'client',
  default: 1.5, min: 1, max: 3, step: 0.05,
})

/** Multipliers on a truck's normal lamp colours, by group. All 1 is the normal state. */
export interface LampGains {
  /** Headlamps, lightbar and lit letters. */
  readonly front: number
  /** Amber side and clearance markers. */
  readonly marker: number
  /** Tail lamps and the tail guide. */
  readonly rear: number
}

/** When each group lights, as shares of the sweep: front, then markers, then rear, overlapping a little. */
const WINDOWS = { front: [0, 0.5], marker: [0.3, 0.75], rear: [0.5, 1] } as const
/** Share of a group's window spent rising to the peak; the rest settles to normal. */
const RISE = 0.6
/** An armed sweep whose arrival never reports back gives up, so lamps cannot stay dark. Seconds. */
const ARM_LIMIT = 8

const reducedMotion = (): boolean => {
  try { return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false }
}

const smooth = (t: number): number => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)

/** One group's gain at sweep time `t` (0..1): dark, up to `peak`, down to exactly 1. */
export function lampWelcomeGain(t: number, from: number, to: number, peak: number): number {
  if (!(t > from)) return 0
  if (t >= to) return 1
  const u = (t - from) / (to - from)
  return u < RISE ? peak * smooth(u / RISE) : peak + (1 - peak) * smooth((u - RISE) / (1 - RISE))
}

const IDLE = 0, ARMED = 1, RUNNING = 2

export class LampWelcome implements LampGains {
  front = 1
  marker = 1
  rear = 1
  private state = IDLE
  /** Seconds armed, or the sweep's progress: below 0 waiting, then 0..1. */
  private clock = 0
  private token = 0

  /** True while the lamps are held dark or sweeping: the truck writes its lamps every frame then. */
  get active(): boolean { return this.state !== IDLE }

  /**
   * Hold the lamps dark until `start`. Returns the token `start` must be given, so a report from
   * an earlier arrival cannot start a later one's sweep. Does nothing when the sweep is off.
   */
  arm(): number {
    this.token++
    if (reducedMotion() || !(Number(lampWelcomeSeconds.value) > 0)) { this.settle(); return this.token }
    this.state = ARMED
    this.clock = 0
    this.front = this.marker = this.rear = 0
    return this.token
  }

  /** Run the sweep from dark. With a `token`, only if it is the latest `arm`'s. */
  start(token?: number): void {
    if (token !== undefined && token !== this.token) return
    if (reducedMotion() || !(Number(lampWelcomeSeconds.value) > 0)) { this.settle(); return }
    this.state = RUNNING
    // Below zero is the wait after the arrival: every lamp is dark until the clock reaches its window.
    this.clock = -Math.max(0, Number(lampWelcomeDelay.value) || 0) / Number(lampWelcomeSeconds.value)
    this.front = this.marker = this.rear = 0
  }

  /** Stop now, lamps normal. With a `token`, only if it is the latest `arm`'s. */
  cancel(token?: number): void {
    if (token !== undefined && token !== this.token) return
    this.settle()
  }

  /**
   * Advance by `dt` seconds. Returns true when the truck must write its lamps this frame: every
   * frame while active, and the one frame on which the sweep ended (by then `active` is false,
   * so that write is the normal one).
   */
  step(dt: number): boolean {
    if (this.state === IDLE) {
      const ended = this.ended
      this.ended = false
      return ended
    }
    const safe = Number.isFinite(dt) && dt > 0 ? dt : 0
    if (this.state === ARMED) {
      this.clock += safe
      if (this.clock > ARM_LIMIT) this.settle()
      return true
    }
    const seconds = Number(lampWelcomeSeconds.value)
    if (!(seconds > 0)) { this.settle(); this.ended = false; return true }
    this.clock += safe / seconds
    if (this.clock >= 1) { this.settle(); this.ended = false; return true }
    const peak = Math.max(1, Number(lampWelcomeBrightness.value) || 1)
    this.front = lampWelcomeGain(this.clock, WINDOWS.front[0], WINDOWS.front[1], peak)
    this.marker = lampWelcomeGain(this.clock, WINDOWS.marker[0], WINDOWS.marker[1], peak)
    this.rear = lampWelcomeGain(this.clock, WINDOWS.rear[0], WINDOWS.rear[1], peak)
    return true
  }

  /** Set when the sweep ended outside `step` (cancel, or a setting): the next step asks for one normal write. */
  private ended = false
  private settle(): void {
    if (this.state !== IDLE) this.ended = true
    this.state = IDLE
    this.clock = 0
    this.front = this.marker = this.rear = 1
  }
}

/**
 * Play `vehicle`'s welcome with its arrival: dark from now, the sweep once `arrival` settles.
 * A vehicle with no `lampWelcome` (every kind but the trucks) is left alone. `still` is asked
 * when the arrival settles: false (the player has already switched away) leaves the lamps normal.
 */
export function welcomeLamps(vehicle: object, arrival: Promise<void>, still: () => boolean = () => true): void {
  const welcome = (vehicle as { lampWelcome?: unknown }).lampWelcome
  if (!(welcome instanceof LampWelcome)) return
  const token = welcome.arm()
  const settle = () => { if (still()) welcome.start(token); else welcome.cancel(token) }
  arrival.then(settle, settle)
}
