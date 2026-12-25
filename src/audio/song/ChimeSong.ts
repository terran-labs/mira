/**
 * One Chime, one throat, up to three simultaneous pitches. The ash and the singer
 * agree on the word. The room decides when the intake begins. Audio time only
 * schedules the sound from that intake to its release.
 */
import type { WireVehicleKind } from '../../../shared/protocol'
import { nearestImage } from '../../../shared/wrap'
import { chimeStage, type ChimePart } from './chimeStage'
import { TimedPlug, voiceProfile, whiteBuffer } from '../Engine'
import { holdGain } from '../holdGain'
import { kRate } from '../kRate'
import { clampAudioHz } from '../nyquist'
import { engineIdle } from '../params'
import { nearTrim, songCutoff, songLevel } from './SongVoice'
import { songCircle, songRange, songVolume } from './params'

const BASE = .1315
const PLAIN_NAME = 330

/** The stock idle, folded by whole octaves into the singer's lower register.
 * Player tuning is local. Rey and the electric truck are silent at rest. */
export function vehicleName(kind: WireVehicleKind | undefined): number {
  if (!kind || kind === 'rey' || kind === 'omega') return PLAIN_NAME
  const idle = kind === 'buggy-classic' ? engineIdle.def.default
    : voiceProfile({ kind, speed: 0, throttle: 0, airborne: false }).pitch
  return idle > 0 && Number.isFinite(idle) ? idle * 2 ** Math.ceil(Math.log2(220 / idle)) : PLAIN_NAME
}

// Names keep the same interval on every row. The voice picks up the
// spacing of the first public word, then tunes it to the motor.
function ratio(kind: WireVehicleKind | undefined) {
  switch (kind) {
    case 'tank': return 5 / 4
    case 'jet': return 6 / 5
    case 'omega': case 'rey': case undefined: return 4 / 3
    default: return 3 / 2
  }
}

export function harmony(kind: WireVehicleKind | undefined): number {
  return vehicleName(kind) * ratio(kind)
}

// One replaceable timbre. The fourth partial beats against the third as the crest opens.
const shape = {
  scoop: 3, vibrato: .44, depth: .7, ring: 0,
  breath: .063, centre: 1300, width: 4.8,
  frequency(hz: number, k: number) { return k === 3 ? hz * 3 + 32.7 : hz * (k+1) },
  share(hz: number, k: number) {
    const low = Math.max(0, Math.min(1, (520 - hz) / 300))
    const body = 1 - .48 * Math.max(0, Math.min(1, (hz - 475) / 265))
    if (k === 0) return body * .86
    if (k === 1) return body * (.74 + .17 * low)
    if (k === 2) return body * (.41 + .17 * low)
    return body * .176
  },
}

// Clear attack, rougher at the top of the swell, then the overtones close first.
function envelope(g: AudioParam, at: number, end: number, peak: number, k: number) {
  const t = at + k * .003, dur = end - t
  const grain = k === 3
  g.setValueAtTime(0, t)
  g.linearRampToValueAtTime(peak * (grain ? .08 : k === 0 ? .83 : 1.24), t + .028)
  g.linearRampToValueAtTime(peak * (grain ? .03 : k === 0 ? .66 : .29), t + .118)
  g.linearRampToValueAtTime(peak * (grain ? .09 : .61), t + dur * .21)
  g.linearRampToValueAtTime(peak * (grain ? .43 : .94), t + dur * .35)
  g.linearRampToValueAtTime(peak * (grain ? 1 : 1.04), t + dur * .49)
  g.linearRampToValueAtTime(peak * (grain ? .58 : .95), t + dur * .57)
  g.linearRampToValueAtTime(peak * (grain ? .05 : k === 0 ? .77 : .46), t + dur * .66)
  g.linearRampToValueAtTime(peak * (k === 0 ? .58 : .09), t + dur * .72)
  g.linearRampToValueAtTime(0, t + dur * (k === 0 ? .83 : .748))
}

function hush(gain: AudioParam, now: number) {
  holdGain(gain, now)
  gain.linearRampToValueAtTime(0, now + .022)
}

function throat(ctx: BaseAudioContext, target: AudioNode, vibrato: AudioNode, drift: AudioNode) {
  const out = ctx.createGain(), plug = new TimedPlug(out, target)
  const partials = [0, 1, 2, 3].map(k => {
    const osc = ctx.createOscillator(), env = ctx.createGain()
    env.gain.value = 0
    vibrato.connect(osc.detune)
    drift.connect(osc.detune)
    osc.connect(env).connect(out)
    osc.start()
    return { osc, env, k }
  })
  return {
    plug,
    sing(hz: number, gain: number, at: number, end: number) {
      plug.wake(end + shape.ring + .06)
      for (const { osc, env, k } of partials) {
        osc.frequency.setValueAtTime(clampAudioHz(ctx, shape.frequency(hz, k)), at)
        envelope(env.gain, at, end, shape.share(hz, k) * gain, k)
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

export class ChimeSong {
  private readonly tones: ReturnType<typeof throat>[]
  private readonly air: BiquadFilterNode
  private readonly mix: GainNode
  private readonly pan: PannerNode
  private readonly vibrato: OscillatorNode
  private readonly depth: GainNode
  private readonly drift: ConstantSourceNode
  private readonly noise: AudioBufferSourceNode
  private readonly mouth: BiquadFilterNode
  private readonly intake: GainNode
  private readonly close: GainNode
  private readonly plug: TimedPlug
  private readonly breathPlug: TimedPlug
  private part?: ChimePart
  private sequence = -1
  private availableFrom = Infinity
  private joined = false
  private fadeUntil = Infinity
  private roomThen = NaN
  private timeThen = NaN
  private disposed = false
  private inCircle = false

  /** Let the mixer keep its listening level through the rests. */
  get nearby(): boolean { return this.inCircle }
  get plugged(): boolean { return this.plug.connected }

  constructor(private readonly ctx: BaseAudioContext, output: AudioNode) {
    this.mix = ctx.createGain()
    this.mix.gain.value = 0
    this.air = ctx.createBiquadFilter()
    this.air.type = 'lowpass'
    this.air.Q.value = -3
    this.pan = ctx.createPanner()
    this.pan.panningModel = 'equalpower'
    this.pan.rolloffFactor = 0
    this.mix.connect(this.air).connect(this.pan)
    this.plug = new TimedPlug(this.pan, output)

    this.depth = ctx.createGain()
    this.depth.gain.value = 0
    this.vibrato = ctx.createOscillator()
    this.vibrato.frequency.value = 4.17
    this.vibrato.connect(this.depth)
    this.vibrato.start()
    this.drift = ctx.createConstantSource()
    this.drift.offset.value = 0
    this.drift.start()
    this.tones = [0, 1, 2].map(() => throat(ctx, this.mix, this.depth, this.drift))

    this.noise = ctx.createBufferSource()
    this.noise.buffer = whiteBuffer(ctx)
    this.noise.loop = true
    this.mouth = ctx.createBiquadFilter()
    this.mouth.type = 'bandpass'
    this.mouth.Q.value = shape.width
    this.intake = ctx.createGain()
    this.intake.gain.value = 0
    this.close = ctx.createGain()
    this.close.gain.value = 0
    this.noise.connect(this.mouth).connect(this.intake).connect(this.close)
    this.noise.start()
    this.breathPlug = new TimedPlug(this.close, this.mix)
    kRate(this.mix.gain, this.air.frequency, this.close.gain, this.mouth.frequency)
  }

  private silence(now: number) {
    this.inCircle = false
    if (!this.part) return false
    this.part = undefined
    this.sequence = -1
    this.joined = false
    if (this.plugged) {
      hush(this.intake.gain, now)
      hush(this.depth.gain, now)
      this.drift.offset.cancelScheduledValues(now)
      for (const tone of this.tones) tone.stop(now)
      this.fadeUntil = now + .023
    }
    return false
  }

  /** Schedule each breath once, on the mixer's clock. After joining or unmuting
   * in the middle of a word, listen until the next intake. */
  update(listener: { x: number; y: number; z: number }, enabled: boolean, now: number,
    room: number, worldLevel = 1, transmission = 1, worldSize = 0, throttle = 0): boolean {
    if (this.disposed || !Number.isFinite(now) || now < 0) return false
    if (this.plugged) {
      const until = now >= this.fadeUntil ? Infinity : now
      this.plug.step(until)
      this.breathPlug.step(until)
      for (const tone of this.tones) tone.plug.step(until)
    }
    const part = chimeStage.part
    if (!enabled || !part || !Number.isFinite(room) || !Number.isFinite(worldSize) ||
        !Number.isFinite(listener.x + listener.y + listener.z) || !Number.isFinite(part.x + part.y + part.z) ||
        !Number.isFinite(worldLevel) || !Number.isFinite(transmission) ||
        !(worldLevel > 0 && transmission > 0 && songVolume.value > 0)) return this.silence(now)
    const x = worldSize > 0 ? nearestImage(part.x, listener.x, worldSize) : part.x
    const z = worldSize > 0 ? nearestImage(part.z, listener.z, worldSize) : part.z
    const distance = Math.hypot(x - listener.x, part.y - listener.y, z - listener.z)
    const range = Math.min(240, songRange.value)
    const open = songLevel(distance, range)
    if (!(open > 0)) return this.silence(now)

    if (part !== this.part || Math.abs((room - this.roomThen) - (now - this.timeThen)) > .35) this.silence(now)
    if (!this.part) this.availableFrom = room
    this.part = part
    this.roomThen = room
    this.timeThen = now
    const level = BASE * Math.min(2, worldLevel) * Math.min(2, transmission) * songVolume.value * open * nearTrim(distance, range)
    this.inCircle = distance < songCircle.value && level > 1e-4
    const cue = part.cue
    let due = false
    if (cue && part.sequence !== this.sequence && room >= cue.breathAt) {
      this.sequence = part.sequence
      if (this.availableFrom <= cue.breathAt && room - cue.breathAt < .35 && Number.isFinite(cue.noteAt) &&
          Number.isFinite(cue.endAt) && cue.noteAt > room && cue.endAt > cue.noteAt &&
          Number.isInteger(cue.plate) && cue.plate >= 0 && cue.plate <= 3) {
        if (cue.plate === 0 || cue.visitorId !== undefined) this.joined = true
        due = this.joined
      }
    }
    if (!due && !this.plugged) return false
    // A tap on either pedal must not pump the reply. The written word stays level.
    const pedal = Number.isFinite(throttle) ? Math.min(1, Math.abs(throttle)) : 0
    const reduction = cue?.vehicle === 'tank' ? 4.5 : 3
    const motor = cue?.visitorId !== undefined ? 10 ** (-reduction * pedal / 20) : 1
    this.mix.gain.setTargetAtTime(level * motor, now, .064)
    this.air.frequency.setTargetAtTime(clampAudioHz(this.ctx, Math.max(1350, songCutoff(open))), now, .05)
    this.pan.positionX.value = x
    this.pan.positionY.value = part.y
    this.pan.positionZ.value = z
    this.close.gain.setTargetAtTime(Math.max(0, Math.min(1, (36 - distance) / 24)), now, .045)
    if (!due || !cue) return false
    this.fadeUntil = Infinity
    this.schedule(cue, part.word, now, room, distance)
    return true
  }

  private schedule(cue: NonNullable<ChimePart['cue']>, word: readonly number[], now: number, room: number, distance: number) {
    const answering = cue.visitorId !== undefined
    const at = now + (cue.noteAt - room), end = now + (cue.endAt - room)
    this.plug.wake(end + shape.ring + .09)
    // One pitch gesture shared by the visitor's name and its delayed reply.
    const drift = this.drift.offset, size = shape.depth
    const turn = cue.noteAt * .741 + cue.plate
    drift.setValueAtTime(-shape.scoop, at)
    drift.linearRampToValueAtTime(-shape.scoop * .12, at + .155)
    drift.linearRampToValueAtTime(size * .85, at + .31)
    drift.linearRampToValueAtTime(-size * .56, at + .56)
    drift.linearRampToValueAtTime(size * Math.sin(turn), at + .92)
    drift.linearRampToValueAtTime(-size * Math.sin(turn + 1), at + 1.25)
    drift.linearRampToValueAtTime(size * .6, at + 1.58)
    drift.linearRampToValueAtTime(-size * 1.4, end)
    if (distance < 36 && (cue.plate === 0 || answering)) this.inhale(now + .01, at, cue.plate)
    this.depth.gain.setValueAtTime(0, at)
    this.depth.gain.linearRampToValueAtTime(shape.vibrato, at + .85)
    this.depth.gain.linearRampToValueAtTime(shape.vibrato * .38, end)

    if (answering) {
      const name = vehicleName(cue.vehicle)
      this.tones[0].sing(name, .85, at, end)
      this.tones[1].sing(harmony(cue.vehicle), .58, at + .28, end)
    } else if (cue.plate === 3) {
      for (let i = 0; i < 3; ++i) this.tones[i].sing(word[i], .575, at, end)
    } else {
      this.tones[0].sing(word[cue.plate], 1, at, end)
    }
  }

  private inhale(start: number, at: number, plate: number) {
    this.breathPlug.wake(at + .27)
    this.mouth.frequency.setValueAtTime(clampAudioHz(this.ctx, shape.centre * 1.57), start)
    this.mouth.frequency.exponentialRampToValueAtTime(clampAudioHz(this.ctx, shape.centre * (.91 + .046 * plate)), at + .085)
    const g = this.intake.gain
    g.setValueAtTime(0, start)
    g.linearRampToValueAtTime(.035, start + .24)
    g.linearRampToValueAtTime(shape.breath, at - .59)
    g.linearRampToValueAtTime(shape.breath * .82, at - .42)
    g.linearRampToValueAtTime(shape.breath * .21, at - .08)
    g.linearRampToValueAtTime(shape.breath * .39, at + .079)
    g.linearRampToValueAtTime(0, at + .214)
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
    this.drift.stop()
    this.drift.disconnect()
    for (const node of [this.noise, this.mouth, this.intake, this.close, this.vibrato, this.depth, this.pan, this.mix, this.air]) node.disconnect()
  }
}
