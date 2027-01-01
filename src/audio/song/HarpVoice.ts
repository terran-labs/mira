/**
 * Blades of lake ice struck with a felt mallet (#1437). Ice rings like glass with a cold: a clear note, a few partials
 * that are not its harmonics and die long before it, and a soft knock of wood and felt.
 *
 * A note lies between about 260 and 780 Hz with its second partial near three times that, so a phone's speaker has all
 * of it. The strokes come from the same list as the hands and the frost, booked half a second ahead on the room's clock.
 */
import { nearestImage } from '../../../shared/wrap'
import { TimedPlug, whiteBuffer } from '../Engine'
import { holdGain } from '../holdGain'
import { kRate } from '../kRate'
import { clampAudioHz } from '../nyquist'
import { BLADE_RINGS, drumStage, harpStage, type HarpPart } from './harpStage'
import { drumImpulse, DRUM_RATE } from './drumVoice'
import { songVolume } from './params'
import { songCutoff, songLevel } from './SongVoice'

/** The level beside the harp: under the camp's songs, which reach about twice this. */
const BASE = .15
/** Metres over which it can be heard. */
const RANGE = 95
const AHEAD = .5
/** A blade that a passing vehicle rings is known only as it happens, and sounds at once if it is no later than this, seconds. */
const LATE = .15
/** A free bar's partials, each with its share and the seconds in which it falls by 60 dB. */
const PARTIALS = [[1, 1, BLADE_RINGS], [2.76, .34, 1.5], [5.4, .11, .6], [8.93, .035, .22]] as const

export class HarpVoice {
  private readonly mix: GainNode
  private readonly air: BiquadFilterNode
  private readonly pan: PannerNode
  private readonly plug: TimedPlug
  private readonly noise: AudioBuffer
  /** Nodes of strokes that still ring, and when they are done. */
  private readonly ringing: { at: number; until: number; nodes: AudioNode[]; sources: AudioScheduledSourceNode[] }[] = []
  private notes?: HarpPart['notes']
  private booked = -Infinity
  private close = false
  private disposed = false

  /** Let the mixer keep its listening level through the piece. */
  get nearby(): boolean { return this.close }
  get nodeCount(): number { return this.disposed ? 0 : 3 + this.ringing.reduce((n, r) => n + r.nodes.length, 0) }

  private drum?: { hz: number; sample: AudioBuffer }
  constructor(private readonly ctx: BaseAudioContext, output: AudioNode, private readonly stage = harpStage) {
    this.mix = ctx.createGain()
    this.mix.gain.value = 0
    this.air = ctx.createBiquadFilter()
    this.air.type = 'lowpass'
    this.pan = ctx.createPanner()
    this.pan.panningModel = 'equalpower'
    this.pan.rolloffFactor = 0
    this.pan.connect(this.air).connect(this.mix)
    this.plug = new TimedPlug(this.mix, output)
    this.noise = whiteBuffer(ctx)
    kRate(this.mix.gain, this.air.frequency)
    if (stage === drumStage) drumStage.cancelPending = this.cancelPending
  }

  // A director can replace the score between mixer frames, inside the lookahead.
  // Cancel at the source immediately, letting previously struck beats ring out.
  private readonly cancelPending = () => {
    const now = this.ctx.currentTime
    for (const one of this.ringing) {
      if (one.at <= now || one.until <= now) continue
      for (const source of one.sources) source.stop(now)
      one.until = now
    }
  }

  private silence(now: number): void {
    this.close = false
    this.notes = undefined
    this.booked = -Infinity
    if (!this.ringing.length) return
    holdGain(this.mix.gain, now)
    this.mix.gain.linearRampToValueAtTime(0, now + .05)
    for (const one of this.ringing) one.until = Math.min(one.until, now + .06)
  }

  private sweep(now: number): void {
    for (let i = this.ringing.length - 1; i >= 0; i--) {
      const { until, nodes, sources } = this.ringing[i]
      if (now <= until) continue
      for (const source of sources) try { source.stop() } catch { /* it has ended by itself */ }
      for (const node of nodes) node.disconnect()
      this.ringing.splice(i, 1)
    }
    this.plug.step(now)
  }

  /** Once per frame. Joining in the middle of a note, wait for the next. */
  update(listener: { x: number; y: number; z: number }, enabled: boolean, now: number, room: number,
    worldLevel = 1, transmission = 1, worldSize = 0): void {
    if (this.disposed || !Number.isFinite(now) || now < 0) return
    this.sweep(now)
    const { part } = this.stage
    const level = worldLevel * transmission * songVolume.value
    if (!enabled || !part?.notes.length || !(level > 0) || !Number.isFinite(level + room + listener.x + listener.y + listener.z)) return this.silence(now)
    const x = worldSize > 0 ? nearestImage(part.x, listener.x, worldSize) : part.x
    const z = worldSize > 0 ? nearestImage(part.z, listener.z, worldSize) : part.z
    const distance = Math.hypot(x - listener.x, part.y - listener.y, z - listener.z), open = songLevel(distance, RANGE)
    if (!(open > 0)) return this.silence(now)
    if (part.notes !== this.notes) { this.notes = part.notes; this.booked = room - LATE }
    this.close = distance < 32 && room > part.notes[0].time - 3 && room < part.notes[part.notes.length - 1].time + 4
    this.pan.positionX.value = x; this.pan.positionY.value = part.y + 1.4; this.pan.positionZ.value = z
    const gain = BASE * Math.min(2, worldLevel) * Math.min(2, transmission) * songVolume.value * open
    this.air.frequency.setTargetAtTime(clampAudioHz(this.ctx, Math.max(1500, songCutoff(open))), now, .05)
    if (this.ringing.length) this.mix.gain.setTargetAtTime(gain, now, .06)
    // Both hands may be due at exactly the same time in this batch.
    const alreadyBooked = this.booked
    for (const note of part.notes) {
      if (note.time <= alreadyBooked || note.time > room + AHEAD) continue
      this.booked = note.time
      const due = now + note.time - room, at = Math.max(now, due)
      if (due < now - LATE) continue
      if (!this.ringing.length) { holdGain(this.mix.gain, now); this.mix.gain.setTargetAtTime(gain, now, .01) }
      this.strike(part.hz[note.blade], note.force, at, note.time)
    }
  }

  private strike(hz: number, force: number, at: number, seed: number): void {
    const { ctx } = this, nodes: AudioNode[] = [], sources: AudioScheduledSourceNode[] = []
    if (this.stage === drumStage) {
      if (this.drum?.hz !== hz) {
        const pcm = drumImpulse(hz), sample = ctx.createBuffer(1, pcm.length, DRUM_RATE)
        sample.getChannelData(0).set(pcm)
        this.drum = { hz, sample }
      }
      const hit = ctx.createBufferSource(), env = ctx.createGain()
      hit.buffer = this.drum.sample
      env.gain.value = force
      hit.connect(env).connect(this.pan)
      hit.start(at)
      const until = at + hit.buffer.duration
      this.ringing.push({ at, until, nodes: [hit, env], sources: [hit] })
      this.plug.wake(until + .1)
      return
    }
    const until = at + PARTIALS[0][2] + .1
    for (const [k, [ratio, share, ring]] of PARTIALS.entries()) {
      const f = hz * ratio
      if (f > ctx.sampleRate * .45) continue
      const osc = ctx.createOscillator(), env = ctx.createGain()
      osc.frequency.value = f
      // Two of each blade's bends lie a hair apart, so the note breathes instead of standing still.
      osc.detune.value = 3 * Math.sin(seed * 7.1 + k * 2.3)
      // A softer stroke leaves the felt on the ice longer and wakes less of the top.
      const peak = share * force ** (1 + .7 * k)
      env.gain.setValueAtTime(0, at)
      env.gain.linearRampToValueAtTime(peak, at + .004 + .003 / force)
      env.gain.exponentialRampToValueAtTime(peak * .001, at + ring)
      osc.connect(env).connect(this.pan)
      osc.start(at); osc.stop(at + ring + .02)
      nodes.push(osc, env); sources.push(osc)
    }
    const felt = ctx.createBufferSource(), body = ctx.createBiquadFilter(), knock = ctx.createGain()
    felt.buffer = this.noise
    body.type = 'bandpass'; body.frequency.value = clampAudioHz(ctx, 620); body.Q.value = 1.1
    knock.gain.setValueAtTime(0, at)
    knock.gain.linearRampToValueAtTime(.3 * force, at + .003)
    knock.gain.exponentialRampToValueAtTime(.0004, at + .06)
    felt.connect(body).connect(knock).connect(this.pan)
    felt.start(at, seed % 1 * .5); felt.stop(at + .08)
    nodes.push(felt, body, knock); sources.push(felt)
    this.ringing.push({ at, until, nodes, sources })
    this.plug.wake(until + .1)
  }

  dispose(): void {
    if (this.disposed) return
    if (drumStage.cancelPending === this.cancelPending) drumStage.cancelPending = undefined
    this.sweep(Infinity)
    this.disposed = true
    this.close = false
    this.pan.disconnect(); this.air.disconnect(); this.mix.disconnect()
  }
}
