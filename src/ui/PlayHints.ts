import type { VehicleKind } from '../vehicles'

/** What the hints need to know about the player's vehicle this frame. */
export interface HintState {
  kind: VehicleKind
  /** Touch controls are in use, so name the on-screen button, not a key. */
  touch: boolean
  /** Metres above the ground. */
  altitude: number
  /** Metres a second. */
  speed: number
  /** Stick or keys, each -1 to 1: steer, pitch or drive, throttle. */
  steer: number
  pitch: number
  throttle: number
  /** The jet's hover mode (its starting mode), as opposed to forward flight. */
  hoverMode: boolean
  /**
   * `Vehicle.canLiftOut`: a buggy sunk in lava or water, wings closed and not in the Zorb. Only
   * the buggy sinks (the others float or fly), so only the buggy is ever told how to get out.
   */
  canLiftOut: boolean
  /** Lift me out is offered: there is no way to drive out (Vehicle.canLift). */
  canLift?: boolean
  /** The Zorb ball is out. */
  zorbed: boolean
  /** This world allows the Zorb (`zorb.speed` above 0). */
  zorbAvailable: boolean
  /** Where it is (m). */
  x: number
  z: number
  /** The drive keys alone should be moving it: no brakes, no cord on it, nobody else at the wheel. */
  drives: boolean
}
/**
 * A hint. `cue: 'zorb'` means the Zorb control says it better than words: the shell pulses the
 * Zorb button where one is on screen and shows the text only where none is.
 */
export interface Hint { id: 'liftoff' | 'zorb' | 'wings'; text: string; touchAction?: 'throttleUp' | 'special'; cue?: 'zorb' }

const LIFTOFF_TOUCH: Hint = { id: 'liftoff', text: 'Hold THR + to lift off', touchAction: 'throttleUp' }
const LIFTOFF_KEY: Hint = { id: 'liftoff', text: 'Hold E to lift off' }
const ZORB_TOUCH: Hint = { id: 'zorb', text: 'The Zorb floats you out', cue: 'zorb' }
const ZORB_KEY: Hint = { id: 'zorb', text: 'Z: the Zorb floats you out', cue: 'zorb' }
const WINGS_TOUCH: Hint = { id: 'wings', text: 'WINGS: lift out', touchAction: 'special' }
const WINGS_KEY: Hint = { id: 'wings', text: 'Space: wings to lift out' }

/** The jet's lift-off control, by input method. Throttle is R and F (src/core/Input.ts). */
export const liftOffHint = (touch: boolean): Hint => (touch ? LIFTOFF_TOUCH : LIFTOFF_KEY)

/**
 * The Zorb floats any vehicle out of lava or water (the owner, 19 November 2026: "Enabling Zorb
 * is a much better way to go"). The text is the fallback for when no Zorb control is on screen.
 */
export const zorbHint = (touch: boolean): Hint => (touch ? ZORB_TOUCH : ZORB_KEY)
/** Where a world turns the Zorb off, open wings still float a buggy out. */
export const wingsHint = (touch: boolean): Hint => (touch ? WINGS_TOUCH : WINGS_KEY)

/** A throttle past this was pressed by the player; it eases, so is rarely exactly 0 otherwise. */
const THROTTLE_USED = 0.5
/** How long the Zorb control pulses for one sinking, seconds. */
export const ZORB_CUE_SECONDS = 10
/** Seconds clear of the liquid before a new sinking may be cued again. */
const DRY_TO_REARM = 3
/** Driven for this long (s) without getting this far (m), a vehicle is wedged. */
const WEDGED_SECONDS = 4, WEDGED_REACH = 1.5
/** Off the drive keys this long (s), the count starts again. Rocking to and fro does not reset it. */
const WEDGED_PAUSE = 3

/**
 * Hints that appear in play only when the player seems stuck.
 *
 * The jet: W is nose-down pitch and does nothing on the ground; lift comes from the
 * throttle. Someone who picks the jet presses W first. After two seconds of pushing the
 * stick on a parked jet with no throttle, say how to lift off. It can repeat after a pause,
 * a few times at most, and never once the player has found the throttle.
 *
 * A buggy sunk in lava or water: once per sinking, after most of a second in it, point at the
 * Zorb, which floats it out (`zorbCue` while the Zorb control should pulse). The cue ends when
 * the Zorb is on, the buggy is out, or after ZORB_CUE_SECONDS. A new sinking counts only after
 * a few seconds clear, so bobbing at the surface does not restart it. Where the world has the
 * Zorb off, name the wings instead, once per sinking too.
 *
 * Any vehicle on wheels, treads or a cushion that is driven and goes nowhere: a truck on its nose in a
 * corner, or across a lane as wide as it is long. The Zorb rolls clear of all of them (#1115), and
 * until now a player had to know that.
 */
export class PlayHints {
  private pushing = 0
  private rest = 0
  private shown = 0
  private stuck = 0
  private dry = DRY_TO_REARM
  private cued = false
  private cueLeft = 0
  /** True while the Zorb control should pulse. Read after `update`. */
  zorbCue = false
  /**
   * While sunk (most of a second in, and still in): what floats the vehicle out, for the
   * contextual help's prompt (ContextHelp.ts). Unlike the pulse it lasts the whole sinking.
   */
  sunk: 'zorb' | 'wings' | null = null
  /** Driven for a while and still in the same place, where the Zorb would roll it clear. */
  wedged = false
  private pushed = 0
  private idle = 0
  private atX = 0
  private atZ = 0
  private watchWedge(dt: number, s: HintState): void {
    const walksOrFlies = s.kind === 'jet' || s.kind === 'rey'
    const moved = !(Math.hypot(s.x - this.atX, s.z - this.atZ) < WEDGED_REACH)
    if (moved || walksOrFlies || !s.drives || s.zorbed || !s.zorbAvailable || s.canLiftOut) {
      this.pushed = 0; this.atX = s.x; this.atZ = s.z
    } else if (s.pitch > THROTTLE_USED || s.pitch < -THROTTLE_USED) {
      this.pushed += dt; this.idle = 0
    } else {
      this.idle += dt
      if (this.idle > WEDGED_PAUSE) this.pushed = 0
    }
    this.wedged = this.pushed >= WEDGED_SECONDS
  }
  update(dt: number, s: HintState): Hint | null {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    if (this.rest > 0) { const r = this.rest - safeDt; this.rest = r > 0 ? r : 0 }
    if (this.cueLeft > 0) { const c = this.cueLeft - safeDt; this.cueLeft = c > 0 ? c : 0 }
    this.watchWedge(safeDt, s)
    let sunk: Hint | null = null
    if (s.canLiftOut) {
      this.stuck += safeDt; this.dry = 0
      // Most of a second in the liquid, so a splash through a puddle says nothing.
      if (this.stuck >= 0.8 && !this.cued) {
        this.cued = true
        if (s.zorbAvailable) { this.cueLeft = ZORB_CUE_SECONDS; sunk = s.touch ? ZORB_TOUCH : ZORB_KEY }
        else sunk = s.touch ? WINGS_TOUCH : WINGS_KEY
      }
    } else {
      this.stuck = 0
      if (this.cued) {
        this.dry += safeDt
        if (this.dry >= DRY_TO_REARM) this.cued = false
      }
    }
    this.sunk = s.canLiftOut && !s.zorbed && this.stuck >= 0.8 ? (s.zorbAvailable ? 'zorb' : 'wings') : null
    this.zorbCue = this.cueLeft > 0 && s.canLiftOut && !s.zorbed
    if (!this.zorbCue) this.cueLeft = 0
    // Shut in, only the lift gets them out, and the prompt says so: nothing points at the Zorb (#542).
    if (this.wedged && !s.canLift && this.pushed < WEDGED_SECONDS + ZORB_CUE_SECONDS) this.zorbCue = true
    if (sunk) return sunk
    if (s.kind !== 'jet') { this.pushing = 0; return null }
    // The jet's throttle is eased: it lingers a hair above zero long after a press, and the
    // arrival leaves a little behind (0.26 measured on landing). Only a real press counts.
    if (s.throttle > THROTTLE_USED || s.throttle < -THROTTLE_USED) { this.shown = 0; this.pushing = 0; return null }
    const parked = s.hoverMode && s.altitude < 2.5 && s.speed < 3
    const trying = s.pitch > 0.3 || s.pitch < -0.3 || s.steer > 0.3 || s.steer < -0.3
    if (!parked || !trying) { this.shown = 0; this.pushing = 0; return null }
    this.pushing += safeDt
    if (this.pushing < 2 || this.rest > 0 || this.shown >= 3) return null
    this.pushing = 0; this.rest = 12; this.shown++
    return s.touch ? LIFTOFF_TOUCH : LIFTOFF_KEY
  }
  /** A new vehicle starts fresh. */
  reset(): void { this.pushing = 0; this.rest = 0; this.shown = 0; this.stuck = 0; this.dry = DRY_TO_REARM; this.cued = false; this.cueLeft = 0; this.zorbCue = false; this.sunk = null; this.pushed = 0; this.idle = 0; this.wedged = false }
}
