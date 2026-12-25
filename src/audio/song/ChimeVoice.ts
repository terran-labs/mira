/**
 * One Chime, one throat, up to three simultaneous pitches. The ash and the singer
 * agree on the word. The room decides when the intake begins. Audio time only
 * schedules the sound from that intake to its release.
 */
import type { WireVehicleKind } from '../../../shared/protocol'
import { pitchOf, wordFor } from '../../world/chime/figure'
import type { ChimeCue } from '../../world/creatures/obsidianFauna/chimeEncounter'
import { TimedPlug, voiceProfile, whiteBuffer } from '../Engine'
import { holdGain } from '../holdGain'
import { kRate } from '../kRate'
import { clampAudioHz } from '../nyquist'
import { engineIdle } from '../params'
import { nearTrim, songCutoff, songLevel } from './SongVoice'
import { songCircle, songRange, songVolume } from './params'

const BASE = .1
const PLAIN_NAME = 330

/** The stock idle, folded by whole octaves into the singer's lower register.
 * Player tuning is local. Rey and the electric truck are silent at rest. */
export function vehicleName(kind: WireVehicleKind | undefined): number {
  if (!kind || kind === 'rey' || kind === 'omega') return PLAIN_NAME
  const idle = kind === 'buggy-classic' ? engineIdle.def.default
    : voiceProfile({ kind, speed: 0, throttle: 0, airborne: false }).pitch
  return idle > 0 && Number.isFinite(idle) ? idle * 2 ** Math.ceil(Math.log2(220 / idle)) : PLAIN_NAME
}

// Match the interval above the name modulo an octave to the nearest semitone.
// A fifth before a fourth, either third before either sixth. Keep the actual
// plate frequency, even if no plate is within half a semitone of a match.
const intervals = [7, 5, 4, 3, 9, 8]
export function harmony(name: number, word: readonly number[]): number {
  let pick = word[0], best = Infinity
  for (const hz of word) {
    const semitones = 12 * Math.log2(hz / name)
    for (let i = 0; i < intervals.length; ++i) {
      const d = semitones - intervals[i]
      const error = Math.abs(d - Math.round(d / 12) * 12)
      const rank = i < 2 ? i : i < 4 ? 2 : 3
      const score = error <= .5 ? rank + error : 4 + error
      if (score < best) { best = score; pick = hz }
    }
  }
  return pick
}

function envelope(gain: AudioParam, at: number, end: number, peak: number, reply: boolean, offset = 0) {
  const dur = end - at, t = at + offset
  gain.setValueAtTime(0, at)
  gain.linearRampToValueAtTime(peak * .1, t + dur * .055)
  gain.linearRampToValueAtTime(peak * .78, t + dur * .18)
  gain.linearRampToValueAtTime(peak, t + dur * .26)
  gain.linearRampToValueAtTime(peak * (reply ? .46 : .95), t + dur * .43)
  gain.linearRampToValueAtTime(peak * (reply ? .96 : .87), t + dur * .6)
  gain.linearRampToValueAtTime(peak * .5, at + dur * .76)
  gain.linearRampToValueAtTime(peak * .07, end - dur * .075)
  gain.linearRampToValueAtTime(0, end)
}

function hush(gain: AudioParam, now: number) {
  holdGain(gain, now)
  gain.linearRampToValueAtTime(0, now + .022)
}

function throat(ctx: BaseAudioContext, target: AudioNode, vibrato: AudioNode) {
  const out = ctx.createGain(), plug = new TimedPlug(out, target)
  const partials = [1, 2, 3].map(k => {
    const osc = ctx.createOscillator(), env = ctx.createGain()
    env.gain.value = 0
    vibrato.connect(osc.detune)
    osc.connect(env).connect(out)
    osc.start()
    return { osc, env, k }
  })
  return {
    plug,
    sing(hz: number, gain: number, at: number, end: number, reply: boolean) {
      plug.wake(end + .06)
      // The 440 and 660 Hz pair carries a low A even on small speakers.
      const low = Math.max(0, Math.min(1, (520 - hz) / 300))
      for (const { osc, env, k } of partials) {
        const f = osc.frequency, target = hz * k
        const share = k === 1 ? 1 - .14 * low : k === 2 ? .24 + .34 * low : .16 + .22 * low
        f.cancelScheduledValues(at)
        f.setValueAtTime(target * .984, at)
        f.exponentialRampToValueAtTime(target * 1.0015, at + .29)
        f.exponentialRampToValueAtTime(target, at + .5)
        f.setValueAtTime(target, end - .47)
        f.exponentialRampToValueAtTime(target * .992, end)
        envelope(env.gain, at, end, share * gain, reply, (k - 1) * .036)
      }
    },
    stop(now: number) { for (const { env } of partials) hush(env.gain, now) },
    dispose() {
      plug.step(Infinity)
      out.disconnect()
      for (const { osc, env } of partials) { osc.stop(); osc.disconnect(); env.disconnect() }
    },
  }
}

export class ChimeVoice {
  readonly word: readonly number[]
  private readonly tones: ReturnType<typeof throat>[]
  private readonly air: BiquadFilterNode
  private readonly mix: GainNode
  private readonly pan: StereoPannerNode
  private readonly vibrato: OscillatorNode
  private readonly depth: GainNode
  private readonly noise: AudioBufferSourceNode
  private readonly mouth: BiquadFilterNode
  private readonly intake: GainNode
  private readonly close: GainNode
  private readonly plug: TimedPlug
  private readonly breathPlug: TimedPlug
  private last = -Infinity
  private roomThen = NaN
  private timeThen = NaN
  private present = false
  private disposed = false
  private inCircle = false

  /** Let the mixer keep its listening level through the rests. */
  get nearby(): boolean { return this.inCircle }
  get plugged(): boolean { return this.plug.connected }

  constructor(private readonly ctx: BaseAudioContext, output: AudioNode, seed: number, site: number) {
    this.word = wordFor(seed, site).map(pitchOf)
    this.mix = ctx.createGain()
    this.mix.gain.value = 0
    this.air = ctx.createBiquadFilter()
    this.air.type = 'lowpass'
    this.air.Q.value = -3
    this.pan = ctx.createStereoPanner()
    this.mix.connect(this.air).connect(this.pan)
    this.plug = new TimedPlug(this.pan, output)

    this.depth = ctx.createGain()
    this.depth.gain.value = 0
    this.vibrato = ctx.createOscillator()
    this.vibrato.frequency.value = 4.17
    this.vibrato.connect(this.depth)
    this.vibrato.start()
    this.tones = [0, 1, 2].map(() => throat(ctx, this.mix, this.depth))

    this.noise = ctx.createBufferSource()
    this.noise.buffer = whiteBuffer(ctx)
    this.noise.loop = true
    this.mouth = ctx.createBiquadFilter()
    this.mouth.type = 'bandpass'
    this.mouth.Q.value = 3.4
    this.intake = ctx.createGain()
    this.intake.gain.value = 0
    this.close = ctx.createGain()
    this.close.gain.value = 0
    this.noise.connect(this.mouth).connect(this.intake).connect(this.close)
    this.noise.start()
    this.breathPlug = new TimedPlug(this.close, this.mix)
    kRate(this.mix.gain, this.air.frequency, this.close.gain, this.mouth.frequency)
  }

  /** Call even during rests. Entry, unmute and large clock corrections all
   * wait for a complete breath. A normal frame may arrive just after its cue. */
  update(room: number, cue: ChimeCue | undefined, kind: WireVehicleKind | undefined,
    distance: number, pan: number, enabled: boolean, world: number): boolean {
    if (this.disposed) return false
    const now = this.ctx.currentTime
    const range = Math.min(240, songRange.value), open = songLevel(distance, range)
    const hear = enabled && open > 0 && Number.isFinite(world) && world > 0 && songVolume.value > 0 && Number.isFinite(room)
    const reset = !hear || Math.abs((room - this.roomThen) - (now - this.timeThen)) > .35
    this.inCircle = hear && distance < songCircle.value
    this.plug.step(now)
    this.breathPlug.step(now)
    for (const tone of this.tones) tone.plug.step(now)
    if (reset && this.present) {
      hush(this.intake.gain, now)
      hush(this.depth.gain, now)
      for (const tone of this.tones) tone.stop(now)
      this.last = -Infinity
    }
    const beginning = !this.present || reset
    this.present = hear
    this.roomThen = room
    this.timeThen = now
    if (!hear) return false

    let due = false
    if (cue && cue.breathAt > this.last && room >= cue.breathAt) {
      this.last = cue.breathAt
      due = room - cue.breathAt <= (beginning ? 0 : .09)
    }
    if (!due && !this.plugged) return false
    const level = BASE * world * songVolume.value * open * nearTrim(distance, range)
    this.mix.gain.setTargetAtTime(level, now, .04)
    this.air.frequency.setTargetAtTime(clampAudioHz(this.ctx, Math.max(1350, songCutoff(open))), now, .05)
    this.pan.pan.setTargetAtTime(Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0, now, .035)
    this.close.gain.setTargetAtTime(Math.max(0, Math.min(1, (36 - distance) / 24)), now, .045)
    if (!due || !cue) return false
    const at = now + (cue.noteAt - room), end = now + (cue.endAt - room)
    this.plug.wake(end + .09)
    if (distance < 36) this.inhale(now + .01, at, cue.plate)
    this.depth.gain.setValueAtTime(0, at)
    this.depth.gain.linearRampToValueAtTime(6, at + .85)
    this.depth.gain.linearRampToValueAtTime(3, end)

    // A visit on a written beat changes the emphasis alone. Only the
    // unwritten part of the cycle is free for the vehicle's own name.
    const visitor = cue.visitorId !== undefined
    const phase = (cue.noteAt % 30 + 30) % 30
    if (visitor && phase > 12.001 && phase < 29.999) {
      const name = vehicleName(kind)
      this.tones[0].sing(name, .85, at, end, true)
      this.tones[1].sing(harmony(name, this.word), .58, at + .28, end, true)
    } else if (cue.plate === 3) {
      for (let i = 0; i < 3; ++i) this.tones[i].sing(this.word[i], .575, at, end, visitor)
    } else {
      this.tones[0].sing(this.word[cue.plate], 1, at, end, visitor)
    }
    return true
  }

  private inhale(start: number, at: number, plate: number) {
    this.breathPlug.wake(at + .04)
    this.mouth.frequency.setValueAtTime(1460, start)
    this.mouth.frequency.exponentialRampToValueAtTime(820 + plate * 57, at - .25)
    const g = this.intake.gain
    g.setValueAtTime(0, start)
    g.linearRampToValueAtTime(.035, start + .24)
    g.linearRampToValueAtTime(.46, at - .59)
    g.linearRampToValueAtTime(.35, at - .42)
    g.linearRampToValueAtTime(.025, at - .13)
    g.linearRampToValueAtTime(0, at)
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.inCircle = false
    this.plug.step(Infinity)
    this.breathPlug.step(Infinity)
    for (const tone of this.tones) tone.dispose()
    this.noise.stop()
    this.vibrato.stop()
    for (const node of [this.noise, this.mouth, this.intake, this.close, this.vibrato, this.depth, this.pan, this.mix, this.air]) node.disconnect()
  }
}
