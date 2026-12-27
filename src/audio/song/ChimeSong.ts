/**
 * Three voices share one breath and sing from different places in the court. The ash and the singer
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

// The comparison's vowel trim, without the playback boost on the listening card.
const BASE = .1315 * 10 ** (-.712 / 20)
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

// The breath opens into a vowel. Each higher partial enters later and dies
// earlier, leaving the fundamental ringing for the last 40 ms.
const shape = {
  scoop: 34, vibrato: 5.4, depth: 4.7, attack: .21, ring: .04,
  breath: .93, centre: 860, width: 2.35,
}

function envelope(g: AudioParam, at: number, end: number, peak: number, reply: boolean, k: number) {
  const t = at + k * .041
  const finish = end - k * .072 + (k === 0 ? shape.ring : 0)
  const dur = finish - t
  const open = t + shape.attack * dur
  g.setValueAtTime(0, t)
  g.linearRampToValueAtTime(peak * .10, t + shape.attack * dur * .23)
  g.linearRampToValueAtTime(peak * .77, t + shape.attack * dur * .72)
  g.linearRampToValueAtTime(peak, open)
  g.linearRampToValueAtTime(peak * (reply ? .47 : k === 0 ? .94 : .76), t + dur * .43)
  g.linearRampToValueAtTime(peak * (reply ? .96 : k === 0 ? .82 : .94), t + dur * .59)
  g.linearRampToValueAtTime(peak * .46, t + dur * .76)
  g.linearRampToValueAtTime(peak * .052, finish - dur * .08)
  g.linearRampToValueAtTime(0, finish)
}

function hush(gain: AudioParam, now: number) {
  holdGain(gain, now)
  gain.linearRampToValueAtTime(0, now + .022)
}

function throat(ctx: BaseAudioContext, target: AudioNode, vibrato: AudioNode, drift: AudioNode) {
  const out = ctx.createGain(), plug = new TimedPlug(out, target)
  const partials = [1, 2, 3, 5].map((multiple, k) => {
    const osc = ctx.createOscillator(), env = ctx.createGain()
    env.gain.value = 0
    vibrato.connect(osc.detune)
    drift.connect(osc.detune)
    osc.connect(env).connect(out)
    osc.start()
    return { osc, env, k, multiple }
  })
  return {
    plug,
    nodeCount: 1 + 2 * partials.length,
    sing(hz: number, gain: number, at: number, end: number, reply: boolean) {
      plug.wake(end + shape.ring + .06)
      for (const { osc, env, k, multiple } of partials) {
        // Two broad vowel resonances around 700 Hz and 1150 Hz.
        const target = hz * multiple
        const a = (target - 700) / 216, b = (target - 1150) / 193
        const share = (k === 0 ? .78 : .07) + .75 * Math.exp(-a*a) + .47 * Math.exp(-b*b)
        osc.frequency.setValueAtTime(clampAudioHz(ctx, target), at)
        envelope(env.gain, at, end, share * gain, reply, k)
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
  private readonly nodes: AudioNode[]
  private readonly air: BiquadFilterNode
  private readonly mix: GainNode
  private readonly pans: PannerNode[]
  private readonly stone: OscillatorNode
  private readonly resonance: GainNode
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
  get nodeCount(): number {
    if (this.disposed) return 0
    let count = this.nodes.length
    for (const tone of this.tones) count += tone.nodeCount
    return count
  }

  constructor(private readonly ctx: BaseAudioContext, output: AudioNode) {
    this.mix = ctx.createGain()
    this.mix.gain.value = 0
    this.air = ctx.createBiquadFilter()
    this.air.type = 'lowpass'
    this.air.Q.value = -3
    this.pans = [0,1,2].map(() => {
      const pan = ctx.createPanner()
      pan.panningModel = 'equalpower'
      pan.rolloffFactor = 0
      pan.connect(this.mix)
      return pan
    })
    this.mix.connect(this.air)
    this.plug = new TimedPlug(this.air, output)
    this.stone = ctx.createOscillator()
    this.resonance = ctx.createGain()
    this.resonance.gain.value = 0
    this.stone.connect(this.resonance).connect(this.pans[0])
    this.stone.start()

    this.depth = ctx.createGain()
    this.depth.gain.value = 0
    this.vibrato = ctx.createOscillator()
    this.vibrato.frequency.value = 4.17
    this.vibrato.connect(this.depth)
    this.vibrato.start()
    this.drift = ctx.createConstantSource()
    this.drift.offset.value = 0
    this.drift.start()
    this.tones = this.pans.map(pan => throat(ctx, pan, this.depth, this.drift))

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
    this.nodes = [this.noise, this.mouth, this.intake, this.close, this.vibrato,
      this.depth, this.drift, ...this.pans, this.stone, this.resonance, this.mix, this.air]
    kRate(this.mix.gain, this.air.frequency, this.close.gain, this.mouth.frequency)
  }

  private silence(now: number) {
    this.inCircle = false
    if (!this.part) return false
    this.part = undefined
    this.sequence = -1
    this.joined = false
    if (this.plugged) {
      hush(this.resonance.gain, now)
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
        if (part.choir || cue.plate === 0 || cue.visitorId !== undefined) this.joined = true
        due = this.joined
      }
    }
    const choir = part.choir
    if (choir?.pulse) {
      this.fadeUntil = Infinity
      this.plug.wake(now+.35)
    }
    if (!due && !this.plugged) return false
    if (choir) {
      this.stone.frequency.setTargetAtTime(choir.pitches[0], now, .08)
      this.resonance.gain.setTargetAtTime(.18 * choir.pulse, now, .09)
    }
    // A tap on either pedal must not pump the reply. The written word stays level.
    const pedal = Number.isFinite(throttle) ? Math.min(1, Math.abs(throttle)) : 0
    const reduction = cue?.vehicle === 'tank' ? 4.5 : 3
    const motor = cue?.visitorId !== undefined ? 10 ** (-reduction * pedal / 20) : 1
    this.mix.gain.setTargetAtTime(level * motor, now, .064)
    this.air.frequency.setTargetAtTime(clampAudioHz(this.ctx, Math.max(1350, songCutoff(open))), now, .05)
    for (const [i, pan] of this.pans.entries()) {
      const seat = choir?.seats[choir.seatFor(i, cue?.noteAt ?? room)]
      pan.positionX.value = seat ? nearestImage(seat.x, listener.x, choir!.size) : x
      pan.positionY.value = seat ? seat.y + (seat.age === 'child' ? 1.6 : 2.6) : part.y
      pan.positionZ.value = seat ? nearestImage(seat.z, listener.z, choir!.size) : z
    }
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

    const choir = this.part?.choir
    if (choir && !answering) {
      const all = cue.plate === 3
      choir.pitches.forEach((hz, i) => {
        if (all || i === cue.plate) this.tones[i].sing(hz, all ? .54 : .9, at, end, false)
      })
    } else if (answering) {
      const name = vehicleName(cue.vehicle)
      this.tones[0].sing(name, .85, at, end, answering)
      this.tones[1].sing(harmony(cue.vehicle), .58, at + .28, end, answering)
    } else if (cue.plate === 3) {
      for (let i = 0; i < 3; ++i) this.tones[i].sing(word[i], .575, at, end, answering)
    } else {
      this.tones[0].sing(word[cue.plate], 1, at, end, answering)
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
    this.stone.stop()
    this.noise.stop()
    this.vibrato.stop()
    this.drift.stop()
    for (const node of this.nodes) node.disconnect()
  }
}
