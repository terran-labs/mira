/**
 * Caves that sound like their shape (#870, an experiment behind `audio.caveShape`, off by default).
 *
 * The standing cave reverb (CavernAcoustics.ts) has two fixed characters, a tight bore and a
 * cathedral, crossfaded by one size figure. This adds what the shape itself does to sound: a
 * sound bounces between the walls, between floor and roof, and down the length and back, and
 * each of those round trips takes a time set by that dimension alone. A narrow tunnel flutters
 * fast from side to side and sends a late echo back down the bore; a low wide chamber slaps
 * close overhead; a tall hall answers slowly from above.
 *
 * Synthesised only, no impulse recordings: three feedback delays whose times are the round
 * trips across the measured width, height and length. Changing a running delay's time bends
 * the pitch of what is in it, so there are two banks: the idle one is retimed in silence and
 * the two are crossfaded when the shape has changed enough to hear.
 *
 *   input -+-> width delay  (left, right alternating) -> damp -> feedback -+
 *          +-> height delay (centre)                  -> damp -> feedback -+-> bank gain -> output
 *          +-> length delay (centre, darker)          -> damp -> feedback -+
 */
import { clampAudioHz } from './nyquist'

/** The cave's section at the listener, in metres. */
export interface CaveShape {
  wide: number
  high: number
  long: number
}

/** Speed of sound in the cave's air, m/s. */
const SOUND_SPEED = 343
/** The shortest and longest round trips the delays take, s: below, a comb's pitch; above, a separate echo too late to read as the cave. */
export const SHAPE_DELAY_MIN = 0.006, SHAPE_DELAY_MAX = 0.6
/** A change of dimension smaller than this share is not worth a crossfade. */
const SHAPE_STEP = 0.18

export interface CaveShapeTaps {
  /** Round trip times across the width, the height and the length, s. */
  wide: number
  high: number
  long: number
  /** Feedback of each: near surfaces bounce many times, far ones return once or twice. */
  wideFb: number
  highFb: number
  longFb: number
  /** Lowpass of each return, Hz: rock and distance take the top off. */
  wideHz: number
  highHz: number
  longHz: number
}

const roundTrip = (metres: number): number => {
  const m = Number.isFinite(metres) ? Math.max(0, metres) : 0
  return Math.min(SHAPE_DELAY_MAX, Math.max(SHAPE_DELAY_MIN, (2 * m) / SOUND_SPEED))
}
/** More bounces survive across a short gap than a long one: 0.62 at 2 m falling to 0.25 by 60 m. */
const bounce = (metres: number): number => {
  const m = Number.isFinite(metres) ? Math.max(0, metres) : 0
  return 0.25 + 0.37 / (1 + m / 9)
}
/** Air and rough rock dull a return more the farther it travelled: 4200 Hz near, 1100 Hz far. */
const dull = (metres: number): number => {
  const m = Number.isFinite(metres) ? Math.max(0, metres) : 0
  return 1100 + 3100 / (1 + m / 14)
}

/** The delay settings for a shape. Pure and always finite. */
export function caveShapeTaps(shape: CaveShape, out: CaveShapeTaps = { wide: 0, high: 0, long: 0, wideFb: 0, highFb: 0, longFb: 0, wideHz: 0, highHz: 0, longHz: 0 }): CaveShapeTaps {
  out.wide = roundTrip(shape.wide); out.high = roundTrip(shape.high); out.long = roundTrip(shape.long)
  out.wideFb = bounce(shape.wide); out.highFb = bounce(shape.high); out.longFb = bounce(shape.long) * 0.8
  out.wideHz = dull(shape.wide); out.highHz = dull(shape.high); out.longHz = dull(shape.long) * 0.8
  return out
}

/** Whether `next` differs from `from` enough to hear. */
export function caveShapeMoved(from: CaveShape, next: CaveShape): boolean {
  const far = (a: number, b: number) => Math.abs(a - b) > SHAPE_STEP * Math.max(1, Math.min(a, b))
  return far(from.wide, next.wide) || far(from.high, next.high) || far(from.long, next.long)
}

interface Bank {
  readonly level: GainNode
  readonly delays: readonly [DelayNode, DelayNode, DelayNode]
  readonly damps: readonly [BiquadFilterNode, BiquadFilterNode, BiquadFilterNode]
  readonly feedback: readonly [GainNode, GainNode, GainNode]
  readonly shape: CaveShape
}

export class CaveShapeEcho {
  private readonly nodes: AudioNode[] = []
  private readonly banks: [Bank, Bank]
  private readonly taps = caveShapeTaps({ wide: 8, high: 5, long: 40 })
  private active = 0
  private fadingUntil = -Infinity
  private lastLevel = 0
  private disposed = false

  /** `input` is the cave reverb's filtered send; `left` and `right` are its wet stereo pair. */
  constructor(private readonly context: BaseAudioContext, input: AudioNode, left: AudioNode, right: AudioNode) {
    const own = <T extends AudioNode>(node: T): T => { this.nodes.push(node); return node }
    const bank = (): Bank => {
      const level = own(context.createGain()); level.gain.value = 0
      input.connect(level)
      const delays = [0, 1, 2].map(() => own(context.createDelay(SHAPE_DELAY_MAX + 0.05))) as [DelayNode, DelayNode, DelayNode]
      const damps = [0, 1, 2].map(() => { const f = own(context.createBiquadFilter()); f.type = 'lowpass'; f.Q.value = 0.5; return f }) as [BiquadFilterNode, BiquadFilterNode, BiquadFilterNode]
      const feedback = [0, 1, 2].map(() => { const g = own(context.createGain()); g.gain.value = 0.3; return g }) as [GainNode, GainNode, GainNode]
      for (let i = 0; i < 3; i++) {
        level.connect(delays[i]).connect(damps[i])
        damps[i].connect(feedback[i]).connect(delays[i])
      }
      // The walls are to either side. Both banks lead on the same side, so coming back into the
      // same tunnel sounds the same whichever bank is live (by ear, 23 December 2026: with the
      // banks mirrored, the first and last tunnel of one drive leaned left by 1.6 and 3.7 dB).
      const side = own(context.createGain()); side.gain.value = 0.8
      const centre = own(context.createGain()); centre.gain.value = 0.55
      damps[0].connect(side).connect(left)
      damps[1].connect(centre); damps[2].connect(centre)
      centre.connect(left); centre.connect(right)
      // A quieter copy of the same return on the other side keeps the flutter from sitting in one ear.
      const across = own(context.createGain()); across.gain.value = 0.35
      damps[0].connect(across).connect(right)
      return { level, delays, damps, feedback, shape: { wide: 0, high: 0, long: 0 } }
    }
    this.banks = [bank(), bank()]
  }

  get nodeCount(): number { return this.disposed ? 0 : this.nodes.length }

  private retime(bank: Bank, shape: CaveShape, now: number): void {
    const t = caveShapeTaps(shape, this.taps)
    const times = [t.wide, t.high, t.long], fb = [t.wideFb, t.highFb, t.longFb], hz = [t.wideHz, t.highHz, t.longHz]
    for (let i = 0; i < 3; i++) {
      bank.delays[i].delayTime.setValueAtTime(times[i], now)
      bank.feedback[i].gain.setValueAtTime(fb[i], now)
      bank.damps[i].frequency.setValueAtTime(clampAudioHz(this.context, hz[i], 120), now)
    }
    bank.shape.wide = shape.wide; bank.shape.high = shape.high; bank.shape.long = shape.long
  }

  /**
   * Each frame inside or outside a cave: `level` is the share of the cave's wet send this layer
   * takes (0 outdoors), `shape` the section at the listener.
   */
  update(level: number, shape: CaveShape, now: number): void {
    if (this.disposed || !Number.isFinite(now)) return
    const target = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0
    const live = this.banks[this.active]
    if (target > 0 && now >= this.fadingUntil && Number.isFinite(shape.wide + shape.high + shape.long)) {
      if (this.lastLevel === 0) this.retime(live, shape, now)
      else if (caveShapeMoved(live.shape, shape)) {
        // Retime the silent bank, then swap: nothing sounding is bent.
        const idle = this.banks[1 - this.active]
        this.retime(idle, shape, now)
        live.level.gain.setTargetAtTime(0, now, 0.09)
        idle.level.gain.setTargetAtTime(target, now, 0.09)
        this.active = 1 - this.active
        // Long enough for the bank just left to ring out before it can be retimed in turn.
        this.fadingUntil = now + 1.2
        this.lastLevel = target
        return
      }
    }
    if (target !== this.lastLevel) {
      this.banks[this.active].level.gain.setTargetAtTime(target, now, 0.14)
      if (target === 0) this.banks[1 - this.active].level.gain.setTargetAtTime(0, now, 0.14)
      this.lastLevel = target
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const node of this.nodes) node.disconnect()
  }
}
