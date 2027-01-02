import { depthRamp } from '../world/water/waterEffectsMath'
import { nearestImage } from '../../shared/wrap'
import { whaleSongVolume } from '../../shared/skyFloorParams'
import type { WhaleSong } from '../world/creatures/seaFauna/whaleSong'
import { clampAudioHz } from './nyquist'

/** Move the listener through the surface over the first half metre. */
export const surfTransition = (depth: number) => Number.isFinite(depth) ? depthRamp(depth, 0, .5) : 0

export interface UnderwaterLayerLevels { shrimp: number; whale: number; creak: number }

type Point = { x: number; y: number; z: number }
type Song = Pick<WhaleSong, 'singer' | 'x' | 'y' | 'z' | 'hz' | 'amplitude' | 'duration' | 'seconds' |
  'elapsed' | 'other' | 'throat' | 'night' | 'restingHz'>
type Answer = { source: OscillatorNode; gain: GainNode; pan: PannerNode }

export interface UnderwaterAcousticExtras {
  song?: Song | null
  mouth?: Point
  reply?: Point
  listener?: Point
  size?: number
  /** Proximity [0..1] to the nearest open-ocean hydrothermal vent (#694). */
  ventProximity?: number
  /** Enclosure [0..1] inside an underwater coral/crystal sea cave (#694). */
  seaCaveEnclosure?: number
  /**
   * The water here carries whales (#563 water/waterProperties.ts habitat.whales: the sea, deep enough). Only
   * `true` lets the whale layer sound: a lake, unknown water, or a world whose water index is still pending
   * gets none.
   */
  marine?: boolean
}

const CRYSTAL_FREQS = [528, 594, 660, 792, 880, 1056] as const

function clampUnit(v: number | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) ? (v <= 0 ? 0 : v >= 1 ? 1 : v) : 0
}

export function underwaterLayers(
  depth: number,
  clearance: number,
  descent: number,
  water: boolean,
  out: UnderwaterLayerLevels = { shrimp: 0, whale: 0, creak: 0 },
  /** Whales only in water that carries them (#563); true by default for this pure layer function. */
  marine = true,
): UnderwaterLayerLevels {
  const wet = water ? surfTransition(depth) : 0
  if (wet === 0) { out.shrimp = 0; out.whale = 0; out.creak = 0; return out }
  out.shrimp = wet * (1 - depthRamp(depth, 6, 15)) * (1 - depthRamp(clearance, 3, 14))
  out.whale = marine ? wet * depthRamp(depth, 12, 24) : 0
  out.creak = wet * depthRamp(depth, 7, 26) * (.22 + .78 * depthRamp(descent, 0, 5))
  return out
}

const INV_U32 = 1 / 4294967296

/** Event clocks use context time, so a suspended tab never accumulates a backlog. */
export class UnderwaterAmbience {
  private bus: GainNode
  private voices = new Map<AudioScheduledSourceNode, () => void>()
  private last = -1
  private depth = 0
  private gain = -1
  private shrimpAt = 0
  private whaleAt = Infinity
  private call?: {
    source: OscillatorNode; filter: BiquadFilterNode; envelope: GainNode; trim: GainNode
    panner?: PannerNode; echo?: GainNode; answer?: Answer
  }
  private harmonics?: PeriodicWave
  private creakAt = 0
  private bubbleAt = 0
  private shimmerAt = 0
  private ventSource?: AudioBufferSourceNode
  private ventFilter?: BiquadFilterNode
  private ventGain?: GainNode
  private lastVent = -1
  private ventQuietAt = NaN
  private caveSource?: AudioBufferSourceNode
  private caveFilter?: BiquadFilterNode
  private caveGain?: GainNode
  private lastCave = -1
  private caveQuietAt = NaN
  private disposed = false
  private readonly layerScratch: UnderwaterLayerLevels = { shrimp: 0, whale: 0, creak: 0 }

  constructor(private ctx: BaseAudioContext, private output: AudioNode, private noise: AudioBuffer, private seed: number) {
    this.bus = ctx.createGain()
    this.bus.gain.value = 0
    this.bus.connect(output)
  }

  private random() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0
    return this.seed * INV_U32
  }

  private ensureVentBed(): void {
    if (this.ventSource) return
    const ctx = this.ctx
    const src = ctx.createBufferSource()
    src.buffer = this.noise
    src.loop = true
    const filter = ctx.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.value = 110
    filter.Q.value = 1.6
    const gain = ctx.createGain()
    gain.gain.value = 0
    src.connect(filter).connect(gain).connect(this.bus)
    src.start()
    this.ventSource = src
    this.ventFilter = filter
    this.ventGain = gain
    this.ventQuietAt = NaN
  }

  private teardownVentBed(): void {
    if (this.ventSource) { try { this.ventSource.stop() } catch { /* already stopped */ } this.ventSource.disconnect(); this.ventSource = undefined }
    if (this.ventFilter) { this.ventFilter.disconnect(); this.ventFilter = undefined }
    if (this.ventGain) { this.ventGain.disconnect(); this.ventGain = undefined }
    this.lastVent = -1
    this.ventQuietAt = NaN
  }

  private ensureCaveBed(): void {
    if (this.caveSource) return
    const ctx = this.ctx
    const src = ctx.createBufferSource()
    src.buffer = this.noise
    src.loop = true
    const filter = ctx.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.value = 115
    filter.Q.value = 2.4
    const gain = ctx.createGain()
    gain.gain.value = 0
    src.connect(filter).connect(gain).connect(this.bus)
    src.start()
    this.caveSource = src
    this.caveFilter = filter
    this.caveGain = gain
    this.caveQuietAt = NaN
  }

  private teardownCaveBed(): void {
    if (this.caveSource) { try { this.caveSource.stop() } catch { /* already stopped */ } this.caveSource.disconnect(); this.caveSource = undefined }
    if (this.caveFilter) { this.caveFilter.disconnect(); this.caveFilter = undefined }
    if (this.caveGain) { this.caveGain.disconnect(); this.caveGain = undefined }
    this.lastCave = -1
    this.caveQuietAt = NaN
  }

  update(depth: number, clearance: number, volume: number, extras?: UnderwaterAcousticExtras) {
    if (this.disposed) return
    const safeDepth = Number.isFinite(depth) && depth > 0 ? depth : 0
    const safeClearance = Number.isFinite(clearance) ? clearance : 20
    const safeVolume = Number.isFinite(volume) && volume > 0 ? Math.min(4, volume) : 0
    // The singer can be heard from the deck even when the reef bus sleeps.
    if (extras?.song || this.call?.panner) this.followWhale(safeDepth, safeVolume, extras)
    const target = safeDepth > 0 && safeVolume > 0 ? depthRamp(safeDepth, 0, .5) * safeVolume : 0
    const ventProx = target > 0 ? clampUnit(extras?.ventProximity) : 0
    const seaCave = target > 0 ? clampUnit(extras?.seaCaveEnclosure) : 0
    if (target === 0 && this.gain === 0 && this.lastVent <= 0 && this.lastCave <= 0 && !this.ventSource && !this.caveSource) {
      if (this.last >= 0) { this.last = -1; this.whaleAt = Infinity; this.shrimpAt = 0; this.bubbleAt = 0; this.shimmerAt = 0 }
      return
    }
    const now = this.ctx.currentTime
    if (target !== this.gain) {
      this.gain = target
      this.bus.gain.setTargetAtTime(target, now, .025)
    }
    if (ventProx > 0 || this.ventGain) {
      if (ventProx > 0) {
        this.ensureVentBed()
        this.ventQuietAt = NaN
      }
      const ventTarget = ventProx * 0.18
      if (Math.abs(ventTarget - this.lastVent) > 1e-4) {
        this.lastVent = ventTarget
        this.ventGain!.gain.setTargetAtTime(ventTarget, now, .16)
        this.ventFilter!.frequency.setTargetAtTime(88 + ventProx * 68, now, .22)
      }
      if (ventProx === 0 && this.ventSource) {
        if (Number.isNaN(this.ventQuietAt)) this.ventQuietAt = now
        else if (now - this.ventQuietAt >= 1.0) this.teardownVentBed()
      }
    }
    if (seaCave > 0 || this.caveGain) {
      if (seaCave > 0) {
        this.ensureCaveBed()
        this.caveQuietAt = NaN
      }
      const caveTarget = seaCave * 0.11
      if (Math.abs(caveTarget - this.lastCave) > 1e-4) {
        this.lastCave = caveTarget
        this.caveGain!.gain.setTargetAtTime(caveTarget, now, .22)
        this.caveFilter!.frequency.setTargetAtTime(125 - seaCave * 32, now, .25)
      }
      if (seaCave === 0 && this.caveSource) {
        if (Number.isNaN(this.caveQuietAt)) this.caveQuietAt = now
        else if (now - this.caveQuietAt >= 1.2) this.teardownCaveBed()
      }
    }
    if (!target) { this.last = -1; this.whaleAt = Infinity; this.shrimpAt = 0; this.bubbleAt = 0; this.shimmerAt = 0; return }
    if (this.last >= 0 && now - this.last < .08) return
    const descent = this.last < 0 ? 0 : (safeDepth - this.depth) / (now - this.last)
    const layer = underwaterLayers(safeDepth, safeClearance, descent, true, this.layerScratch, extras?.marine === true)
    this.depth = safeDepth
    this.last = now
    if (layer.shrimp && now >= this.shrimpAt) {
      this.note('shrimp', 1800 + this.random() * 2400, .012, .12 * layer.shrimp, now)
      const rr = this.random()
      this.shrimpAt = now + (.09 + rr * rr * 1.2) / Math.max(.2, layer.shrimp)
    }
    if (!layer.whale || extras?.song) this.whaleAt = Infinity
    else if (!Number.isFinite(this.whaleAt)) this.whaleAt = now + 6 + this.random() * 22
    else if (now >= this.whaleAt) {
      this.note('whale', 82 + this.random() * 66, 2.5 + this.random() * 2, .09 * layer.whale, now)
      this.whaleAt = now + 28 + this.random() * 62
    }
    if (layer.creak && now >= this.creakAt) {
      this.note('creak', 94 + this.random() * 170, .12 + this.random() * .44, .055 * layer.creak, now)
      this.creakAt = now + 1.8 + this.random() * 5
    }
    // Hydrothermal vent rising bubble-pop grain stream (#694), scheduled on context time.
    if (ventProx > 0.04 && now >= this.bubbleAt) {
      const f0 = 165 + this.random() * 320
      const dur = 0.032 + this.random() * 0.045
      this.note('bubble', f0, dur, (0.04 + 0.095 * ventProx) * (0.7 + 0.3 * this.random()), now)
      const rr = this.random()
      this.bubbleAt = now + (0.055 + rr * rr * 0.24) / Math.max(0.22, ventProx)
    }
    // Underwater sea-cave delicate crystal shimmer harmonics (#694).
    if (seaCave > 0.15 && now >= this.shimmerAt) {
      const idx = Math.floor(this.random() * CRYSTAL_FREQS.length)
      const hz = CRYSTAL_FREQS[idx] * (0.992 + this.random() * 0.016)
      this.note('crystal', hz, 1.6 + this.random() * 1.1, 0.03 * seaCave, now)
      this.shimmerAt = now + (2.2 + this.random() * 3.8) / Math.max(0.35, seaCave)
    }
  }

  /** The room clock controls the note, even for a listener arriving halfway
   * through. Audio time only smooths the steps between frames. */
  private followWhale(depth: number, volume: number, extras?: UnderwaterAcousticExtras) {
    const song = extras?.song, listener = extras?.listener, size = extras?.size ?? 0
    const now = this.ctx.currentTime
    let level = 0, x = 0, y = 0, z = 0
    const wet = depthRamp(depth, 0, 2)
    if (song && listener) {
      const at = extras?.mouth ?? song
      x = size > 0 ? nearestImage(at.x, listener.x, size) : at.x
      y = at.y
      z = size > 0 ? nearestImage(at.z, listener.z, size) : at.z
      const d = Math.hypot(x - listener.x, y - listener.y, z - listener.z)
      const range = (1 - depthRamp(d, 200, 340)) / (1 + (d / 75) ** 2)
      // At 40 m the strongest second matches the Chime solo above
      // water. Below, the shorter echo leaves room for the direct call.
      level = volume * whaleSongVolume.value * range * .35 * (1 + wet)
    }
    if (this.call && (!this.call.panner || !(level > 0))) {
      // Retire a distant call, including its echo, before the first attack.
      const { source, trim, answer } = this.call
      this.call = undefined
      trim.gain.setTargetAtTime(0, now, .006)
      answer?.gain.gain.setTargetAtTime(0, now, .006)
      source.stop(now + .045)
    }
    if (!song || !listener || !(level > 0)) return
    if (!this.call) this.note('whale', song.hz, song.duration, 0, now, true)
    const call = this.call!
    const pan = call.panner!
    pan.positionX.setTargetAtTime(x, now, .025)
    pan.positionY.setTargetAtTime(y, now, .025)
    pan.positionZ.setTargetAtTime(z, now, .025)
    // A little flutter as the throat opens, then the resonant band
    // travels up the harmonics. Keep the fundamental at the wave pitch.
    const rasp = (1 - depthRamp(song.seconds, .15, 1.9)) * Math.sin(58 * song.seconds + Math.sin(27 * song.seconds))
    call.source.frequency.setTargetAtTime(song.hz * (1 + .026 * rasp), now, .018)
    const colour = 2.15 + 5.3 * song.throat + .75 * rasp
    call.filter.frequency.setTargetAtTime(clampAudioHz(this.ctx, song.hz * colour, 1), now, .033)
    call.filter.Q.setTargetAtTime(.81 + .5 * song.throat, now, .04)
    call.envelope.gain.setTargetAtTime(level * song.amplitude, now, .025)
    call.echo!.gain.setTargetAtTime(.48 - .33 * wet, now, .08)
    call.trim.gain.setTargetAtTime(1 - depthRamp(song.elapsed, 41, 43.6), now, .025)

    // The other adult answers the first and last calls. The higher
    // whistle comes from her mouth, not from the centre of the figure.
    const reply = call.answer!
    const u = (song.elapsed - (song.elapsed < 20 ? 8.05 : 33.4)) / 2.35
    const strength = depthRamp(u, 0, .31) * (1 - depthRamp(u, .42, 1))
    let gain = 0
    if (strength > 0) {
      const at = extras?.reply ?? song.other
      const rx = size > 0 ? nearestImage(at.x, listener.x, size) : at.x
      const rz = size > 0 ? nearestImage(at.z, listener.z, size) : at.z
      const away = Math.hypot(rx - listener.x, at.y - listener.y, rz - listener.z)
      reply.pan.positionX.setTargetAtTime(rx, now, .025)
      reply.pan.positionY.setTargetAtTime(at.y, now, .025)
      reply.pan.positionZ.setTargetAtTime(rz, now, .025)
      reply.source.frequency.setTargetAtTime(song.restingHz * (6.7 + 1.3*Math.sin(3.8*u) + .045*Math.sin(36*u)), now, .03)
      gain = .052 * level * song.night * strength / (1 + (away / 90) ** 2)
    }
    reply.gain.gain.setTargetAtTime(gain, now, .025)
  }

  private note(kind: 'shrimp' | 'whale' | 'creak' | 'bubble' | 'crystal', hz: number, duration: number, gain: number, t: number, singing = false) {
    const ctx = this.ctx
    const filter = ctx.createBiquadFilter(), envelope = ctx.createGain()
    let source: AudioScheduledSourceNode, panner: PannerNode | undefined, trim: GainNode | undefined
    if (kind === 'shrimp') {
      const click = ctx.createBufferSource()
      click.buffer = this.noise
      source = click
    } else if (kind === 'bubble') {
      const voice = ctx.createOscillator()
      voice.type = 'sine'
      voice.frequency.setValueAtTime(hz, t)
      voice.frequency.exponentialRampToValueAtTime(hz * (1.8 + this.random() * 0.55), t + duration)
      source = voice
    } else if (kind === 'crystal') {
      const voice = ctx.createOscillator()
      voice.type = 'sine'
      voice.frequency.setValueAtTime(hz, t)
      voice.frequency.exponentialRampToValueAtTime(hz * 1.004, t + duration)
      source = voice
    } else {
      const voice = ctx.createOscillator()
      voice.type = kind === 'whale' ? 'triangle' : 'sawtooth'
      voice.frequency.setValueAtTime(hz, t)
      if (singing) {
        // A moving formant needs partials to pass through. The third
        // and higher carry the call on a small speaker.
        this.harmonics ??= ctx.createPeriodicWave(new Float32Array(17),
          Float32Array.of(0, 1, .38, .64, .34, .38, .25, .22, .17, .14, .11, .096, .086, .07, .06, .045, .035))
        voice.setPeriodicWave(this.harmonics)
        panner = ctx.createPanner()
        panner.rolloffFactor = 0 // attenuation above uses the wrapped distance
        panner.connect(this.output)
      } else {
        voice.frequency.exponentialRampToValueAtTime(hz * (kind === 'whale' ? 1.48 : .61), t + duration * .6)
        voice.frequency.exponentialRampToValueAtTime(hz * .88, t + duration)
      }
      if (kind === 'whale') {
        trim = ctx.createGain()
        trim.connect(panner ?? this.bus)
        this.call = { source: voice, filter, envelope, trim, panner }
      }
      source = voice
    }
    source.connect(filter)
    filter.type = 'bandpass'
    if (kind === 'bubble') {
      filter.frequency.setValueAtTime(clampAudioHz(ctx, hz * 1.15, 1), t)
      filter.frequency.exponentialRampToValueAtTime(clampAudioHz(ctx, hz * 2.2, 1), t + duration)
      filter.Q.value = 3.0
    } else if (kind === 'crystal') {
      filter.frequency.setValueAtTime(clampAudioHz(ctx, hz, 1), t)
      filter.Q.value = 4.5
    } else {
      filter.frequency.setValueAtTime(clampAudioHz(ctx, kind === 'shrimp' ? hz : hz * 3, 1), t)
      if (!singing) filter.frequency.exponentialRampToValueAtTime(clampAudioHz(ctx, hz * 1.7, 1), t + duration)
      filter.Q.value = kind === 'creak' ? 4 : .75
    }
    const destination = trim ?? this.bus
    filter.connect(envelope).connect(destination)
    let tail = 0
    let delay: DelayNode | null = null
    let feedback: GainNode | null = null
    let answer: Answer | undefined
    if (kind === 'whale' || kind === 'crystal') {
      delay = ctx.createDelay(); feedback = ctx.createGain()
      delay.delayTime.value = singing ? .76 : kind === 'whale' ? .37 : .29
      feedback.gain.value = kind === 'whale' ? .35 : .42
      envelope.connect(delay).connect(feedback).connect(delay)
      feedback.connect(destination)
      if (singing && this.call) {
        this.call.echo = feedback
        answer = this.call.answer = { source: ctx.createOscillator(), gain: ctx.createGain(), pan: ctx.createPanner() }
        answer.gain.gain.value = 0
        answer.pan.rolloffFactor = 0
        answer.source.connect(answer.gain).connect(answer.pan).connect(this.output)
        answer.source.start(t)
      }
      tail = kind === 'whale' ? 2.6 : 1.4
    }
    envelope.gain.setValueAtTime(0, t)
    if (!singing) {
      const attack = kind === 'crystal' ? duration * .24 : duration * .17
      const peakGain = Math.max(1e-5, Number.isFinite(gain) ? gain : 0)
      envelope.gain.linearRampToValueAtTime(peakGain, t + attack)
      envelope.gain.exponentialRampToValueAtTime(.000001, t + duration)
      envelope.gain.linearRampToValueAtTime(0, t + duration + .002)
    }
    const cleanup = () => {
      source.onended = null
      source.disconnect()
      filter.disconnect()
      envelope.disconnect()
      if (delay) delay.disconnect()
      if (feedback) feedback.disconnect()
      if (answer) {
        answer.source.stop()
        answer.source.disconnect()
        answer.gain.disconnect()
        answer.pan.disconnect()
      }
      if (this.call?.source === source) this.call = undefined
      trim?.disconnect()
      panner?.disconnect()
      this.voices.delete(source)
    }
    this.voices.set(source, cleanup)
    source.onended = cleanup
    source.start(t)
    if (!singing) source.stop(t + duration + tail + .003)
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const [source, cleanup] of this.voices) {
      try { source.stop() } catch { /* already stopped */ }
      cleanup()
    }
    this.teardownVentBed()
    this.teardownCaveBed()
    this.bus.disconnect()
  }
}
