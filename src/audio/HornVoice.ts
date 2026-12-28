import { HORN_HZ, HORN_MAJOR } from './Cues'
import { clampAudioHz } from './nyquist'

/** The earliest a horn may start to let go, seconds from its start: a tap still gives the whole toot. */
export const HORN_LEAST_HOLD = .115
/** Seconds from letting go to silence. A tap lasts HORN_LEAST_HOLD plus this, about a quarter of a second. */
export const HORN_LETTING_GO = .127
/** A long hold eases off by 2 dB: from here, over this long, seconds. A tap and the first half second keep their whole level. */
const EASE_FROM = .5, EASE_OVER = .25, EASED = .794
/** The longest your own horn sounds in one press, seconds: longer than anyone holds one, so a key whose release never arrives still ends. */
export const HORN_LONGEST = 30

export interface HornNote {
  /** The lower note, Hz. */
  hz?: number
  /** The upper note over the lower. */
  ratio?: number
  /** Loudness, 1 as shipped. */
  level?: number
}

/**
 * The horn held for as long as its key is down (#1039). The same two saws and envelope as the one
 * shot horn in Cues.ts, which the tunes play: tapped, the two sound alike. In between, the
 * oscillators simply run on, so there is no loop and no seam to hear.
 *
 * It cannot stick. The end after `longest` seconds is on the audio clock from the first moment,
 * and letting go only brings it forward: if every later message, key up and frame were lost, it
 * would still stop.
 */
export class HornVoice {
  readonly startedAt: number
  private readonly nodes: AudioNode[] = []
  private readonly notes: OscillatorNode[] = []
  private readonly gain: GainNode
  private readonly tone: BiquadFilterNode
  private readonly level: number
  private releaseAt = Infinity
  private ended = false

  constructor(private readonly context: BaseAudioContext, output: AudioNode, note: HornNote, longest: number, private readonly onEnd: () => void) {
    const now = this.startedAt = context.currentTime
    const level = this.level = Number.isFinite(note.level) ? Math.max(0, Math.min(2, note.level!)) : 1
    const gain = this.gain = context.createGain(), tone = this.tone = context.createBiquadFilter(), body = context.createBiquadFilter()
    body.type = 'highpass'; body.frequency.value = 210; body.Q.value = 0
    tone.type = 'lowpass'; tone.Q.value = -1
    tone.frequency.setValueAtTime(820, now); tone.frequency.exponentialRampToValueAtTime(1480, now + .025); tone.frequency.exponentialRampToValueAtTime(1190, now + .115)
    gain.gain.setValueAtTime(0, now); gain.gain.linearRampToValueAtTime(.091 * level + 1e-4, now + .012); gain.gain.linearRampToValueAtTime(.078 * level + 1e-4, now + .04)
    gain.gain.linearRampToValueAtTime(.071 * level + 1e-4, now + .148)
    // On a gain of its own, so letting go halfway through it has nothing to undo.
    const ease = context.createGain()
    ease.gain.setValueAtTime(1, now + EASE_FROM); ease.gain.linearRampToValueAtTime(EASED, now + EASE_FROM + EASE_OVER)
    tone.connect(body).connect(gain).connect(ease).connect(output); this.nodes.push(tone, body, gain, ease)
    for (const weight of [1, .69]) {
      const o = context.createOscillator(), g = context.createGain()
      o.type = 'sawtooth'; g.gain.value = weight
      // The pitch sags a little as it starts. In cents, so that `retune` has the frequency to itself.
      o.detune.setValueAtTime(-44, now); o.detune.linearRampToValueAtTime(0, now + .018); o.detune.linearRampToValueAtTime(-3.5, now + .142)
      o.connect(g).connect(tone); this.nodes.push(o, g); this.notes.push(o)
    }
    const [low, high] = this.pitches(note)
    this.notes[0].frequency.setValueAtTime(low, now); this.notes[1].frequency.setValueAtTime(high, now)
    for (const o of this.notes) o.start(now)
    this.notes[1].onended = () => this.clean()
    this.letGo(now + Math.max(HORN_LEAST_HOLD, longest))
  }

  /** Let go at `at` on the audio clock, or now: never sooner than a whole toot, never later than already set. */
  release(at = this.context.currentTime): void {
    const from = Math.max(at, this.context.currentTime + .005, this.startedAt + HORN_LEAST_HOLD)
    if (!this.ended && from < this.releaseAt) this.letGo(from)
  }

  /** Follow the music to its next chord while held: a quick slide, not a new note. */
  retune(note: HornNote): void {
    if (this.ended) return
    const now = this.context.currentTime, [low, high] = this.pitches(note)
    this.notes[0].frequency.setTargetAtTime(low, now, .012); this.notes[1].frequency.setTargetAtTime(high, now, .012)
  }

  /** Silence at once. */
  stop(): void {
    for (const o of this.notes) try { o.stop() } catch { /* Already over. */ }
    this.clean()
  }

  private pitches({ hz, ratio }: HornNote): [number, number] {
    const low = Number.isFinite(hz) && hz! > 0 ? hz! : HORN_HZ, over = Number.isFinite(ratio) && ratio! > 1 && ratio! < 2 ? ratio! : HORN_MAJOR
    return [clampAudioHz(this.context, low, 1), clampAudioHz(this.context, low * over, 1)]
  }

  private letGo(at: number): void {
    this.releaseAt = at
    const tone = this.tone.frequency, gain = this.gain.gain, level = this.level
    // Just after `at`: what is already set for that very moment is the end of the attack.
    tone.cancelScheduledValues(at + 1e-4); tone.setValueAtTime(1190, at); tone.exponentialRampToValueAtTime(680, at + .11)
    gain.cancelScheduledValues(at + 1e-4); gain.linearRampToValueAtTime(.071 * level + 1e-4, at + .033)
    gain.linearRampToValueAtTime(.048 * level + 1e-4, at + .057); gain.exponentialRampToValueAtTime(.0001, at + HORN_LETTING_GO)
    for (const { detune } of this.notes) { detune.cancelScheduledValues(at + 1e-4); detune.linearRampToValueAtTime(-3.5, at + .027); detune.linearRampToValueAtTime(-33, at + .095) }
    for (const o of this.notes) o.stop(at + HORN_LETTING_GO + .028)
  }

  private clean(): void {
    if (this.ended) return
    this.ended = true
    for (const node of this.nodes) node.disconnect()
    this.onEnd()
  }
}
