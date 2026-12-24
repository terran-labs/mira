/**
 * UFO voices, synthesised with Web Audio in the manner of src/audio/ (the landmark chord, the
 * engine voices): oscillators and filtered noise built once, then driven only by AudioParam
 * targets. No recordings, no audio files.
 *
 * The public record says almost nothing about sound (issue #630's research taxonomy, section 6):
 * the only reports are "almost silently" (Hudson Valley) and a brief high squeal (Rendlesham).
 * Every hum, drone and chord here is a design choice, not something reported. Silence is
 * treated as a voice of its own: the strongest real cue is the world going quiet.
 *
 * Families, by how big and how solid a craft is:
 *  - hull: the enormous ones (monoliths, cloud ships, coronas, anything hundreds of metres).
 *    A deep hum felt more than heard: partials at 30 to 60 Hz with slow beating, plus their
 *    second and third harmonics so a phone speaker still carries the shape of it.
 *  - craft: solid mid-size craft (saucers, capsules, triangles, cigars, pyramids). The
 *    conventional low hum, quieter: two or three detuned sines between 55 and 110 Hz.
 *  - orb: lights, orbs, lenses, the cube in a sphere. A glassy shimmer of inharmonic partials
 *    high up, each drifting on its own.
 *  - silent: lights in formation. Nothing of their own; only the world going quiet.
 *
 * Every voice takes a seed (its own chord) and follows distance (level, air absorption) and
 * motion (Doppler from the speed towards or away from the listener).
 */
import { noiseBuffer, whiteBuffer } from '../Engine'
import { clampAudioHz } from '../nyquist'
import { hash3, unitHash } from '../../world/ufo/motion/rng'
import type { CraftClassId } from '../../world/ufo/motion/contract'
import type { MaterialiseLook } from '../../world/ufo/motion/trajectories'

const brownCache = new WeakMap<BaseAudioContext, AudioBuffer>()
const whiteCache = new WeakMap<BaseAudioContext, AudioBuffer>()
/** One noise buffer per context, built on first use: brown for air and rumble, white for hiss. */
function noiseOf(ctx: BaseAudioContext, white = false): AudioBuffer {
  const cache = white ? whiteCache : brownCache
  let b = cache.get(ctx)
  if (!b) { b = white ? whiteBuffer(ctx) : noiseBuffer(ctx); cache.set(ctx, b) }
  return b
}

export type VoiceFamily = 'hull' | 'craft' | 'orb' | 'silent'
export const VOICE_FAMILIES: readonly VoiceFamily[] = ['hull', 'craft', 'orb', 'silent']
export const FAMILY_LABELS: Record<VoiceFamily, string> = {
  hull: 'Enormous hull: felt more than heard', craft: 'Solid craft: low hum', orb: 'Orbs and lights: glassy shimmer', silent: 'Formation: silence',
}

/** Which family a craft of this class and greatest extent sings with. */
export function familyFor(classId: CraftClassId, scale: number, form?: string): VoiceFamily {
  if (classId === 'orb' && form === 'formation') return 'silent'
  if (classId === 'monolith' || classId === 'cloudship' || classId === 'corona' || scale >= 150) return 'hull'
  if (classId === 'orb' || classId === 'lens' || classId === 'jellyfish') return 'orb'
  return 'craft'
}

export interface Voicing {
  /** Partial frequencies, Hz, and each one's partner a few tenths of a hertz away (the beat). */
  tones: number[]
  beats: number[]
  weights: number[]
  /** Noise layer: centre frequency (Hz), Q and level. */
  noiseHz: number
  noiseQ: number
  noiseLevel: number
  /** Slow amplitude swell rate (Hz) and depth (0..1). */
  swellHz: number
  swellDepth: number
  /** Level of the whole voice at its reference distance, before the volume knob. */
  level: number
}

const GLASS = [1, 2.32, 4.25, 6.63, 9.38]

/** The voicing of a family for a seed. Pure; always finite and audible (except 'silent'). */
export function voicing(family: VoiceFamily, seed: number): Voicing {
  const u = (k: number) => unitHash(seed, 1300, k)
  switch (family) {
    case 'hull': {
      const f0 = 31 + u(1) * 22
      const ratios = [1, 1.5, 2, 3, 4]
      return {
        tones: ratios.map(r => f0 * r), beats: ratios.map((_, i) => 0.12 + u(10 + i) * 0.45),
        weights: [1, 0.55, 0.5, 0.32, 0.18], noiseHz: 140 + u(2) * 80, noiseQ: 0.7, noiseLevel: 0.22,
        swellHz: 0.04 + u(3) * 0.05, swellDepth: 0.35, level: 0.42,
      }
    }
    case 'craft': {
      const f0 = 55 + u(1) * 50
      const ratios = [1, 1.004 + u(4) * 0.01, 2, 3.01]
      return {
        tones: ratios.map(r => f0 * r), beats: ratios.map((_, i) => 0.2 + u(10 + i) * 1.6),
        weights: [1, 0.8, 0.35, 0.14], noiseHz: 320 + u(2) * 300, noiseQ: 1.4, noiseLevel: 0.08,
        swellHz: 0.11 + u(3) * 0.12, swellDepth: 0.2, level: 0.26,
      }
    }
    case 'orb': {
      const f0 = 520 + u(1) * 520
      return {
        tones: GLASS.map((r, i) => f0 * r * (1 + (u(20 + i) - 0.5) * 0.02)), beats: GLASS.map((_, i) => 0.3 + u(10 + i) * 2.2),
        weights: [1, 0.5, 0.32, 0.2, 0.12], noiseHz: 5200 + u(2) * 3000, noiseQ: 3, noiseLevel: 0.05,
        swellHz: 0.18 + u(3) * 0.3, swellDepth: 0.55, level: 0.06,
      }
    }
    case 'silent':
      return { tones: [], beats: [], weights: [], noiseHz: 1000, noiseQ: 1, noiseLevel: 0, swellHz: 0.1, swellDepth: 0, level: 0 }
  }
}

export interface SpatialOut { gain: number; cutoff: number; doppler: number }

/**
 * Level, air absorption and Doppler for a source `distance` metres away, `size` metres across,
 * moving away at `radialSpeed` m/s (negative when approaching). Pure.
 */
export function spatial(distance: number, radialSpeed: number, size: number, dopplerScale = 1, out: SpatialOut = { gain: 0, cutoff: 0, doppler: 1 }): SpatialOut {
  const d = Number.isFinite(distance) ? Math.max(0, distance) : 1e6
  const s = Number.isFinite(size) ? Math.max(0.5, size) : 1
  const ref = Math.max(6, s * 1.2)
  out.gain = ref / Math.max(ref, d)
  out.cutoff = Math.min(18000, 180 + 17800 * Math.exp(-d / (500 + s * 5)))
  const vr = Number.isFinite(radialSpeed) ? radialSpeed * (Number.isFinite(dopplerScale) ? dopplerScale : 1) : 0
  out.doppler = Math.min(2, Math.max(0.5, 343 / Math.max(1, 343 + vr)))
  return out
}

/** A sustained voice for one craft. Build once, call `update` every frame, `dispose` at the end. */
export class CraftVoice {
  private readonly oscs: OscillatorNode[] = []
  private readonly base: number[] = []
  private readonly noise: AudioBufferSourceNode
  private readonly lowpass: BiquadFilterNode
  private readonly amp: GainNode
  private readonly swell: OscillatorNode
  private readonly pan: StereoPannerNode
  private readonly sp: SpatialOut = { gain: 0, cutoff: 0, doppler: 1 }
  private disposed = false
  readonly voicing: Voicing

  constructor(private readonly ctx: BaseAudioContext, out: AudioNode, readonly family: VoiceFamily, seed: number, private size: number) {
    const v = this.voicing = voicing(family, seed)
    this.pan = new StereoPannerNode(ctx)
    this.amp = new GainNode(ctx, { gain: 0 })
    this.lowpass = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: clampAudioHz(ctx, 2000, 1), Q: 0.3 })
    const body = new GainNode(ctx, { gain: 1 - v.swellDepth / 2 })
    this.swell = new OscillatorNode(ctx, { frequency: v.swellHz })
    const swellDepth = new GainNode(ctx, { gain: v.swellDepth / 2 })
    this.swell.connect(swellDepth).connect(body.gain)
    const norm = 1 / Math.max(1, 2 * v.weights.reduce((a, b) => a + b, 0))
    for (let i = 0; i < v.tones.length; i++) {
      for (const f of [v.tones[i], v.tones[i] + v.beats[i]]) {
        const o = new OscillatorNode(ctx, { frequency: clampAudioHz(ctx, f, 1) })
        o.connect(new GainNode(ctx, { gain: v.weights[i] * norm })).connect(body)
        this.oscs.push(o); this.base.push(f)
      }
    }
    this.noise = new AudioBufferSourceNode(ctx, { buffer: noiseOf(ctx, v.noiseHz > 2000), loop: true })
    const band = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: clampAudioHz(ctx, v.noiseHz, 1), Q: v.noiseQ })
    this.noise.connect(band).connect(new GainNode(ctx, { gain: v.noiseLevel })).connect(body)
    body.connect(this.lowpass).connect(this.amp).connect(this.pan).connect(out)
    const t = ctx.currentTime
    for (const o of this.oscs) o.start(t)
    this.noise.start(t); this.swell.start(t)
  }

  /** A new size only changes how level and air follow distance: nothing is rebuilt. */
  setSize(size: number): void { if (Number.isFinite(size) && size > 0) this.size = size }

  /**
   * `presence` 0..1 (a materialising craft fades its voice in with it), `pan` -1..1,
   * `lights` 0..1 (the hum follows the light pattern a little), `level` the volume knob.
   */
  update(distance: number, radialSpeed: number, presence: number, pan: number, lights: number, level: number, dopplerScale = 1): void {
    if (this.disposed) return
    const v = this.voicing
    spatial(distance, radialSpeed, this.size, dopplerScale, this.sp)
    const t = this.ctx.currentTime
    if (!Number.isFinite(t)) return
    const pulse = 0.85 + 0.3 * (Number.isFinite(lights) ? lights : 0.5)
    const safePresence = Number.isFinite(presence) ? Math.max(0, Math.min(1, presence)) : 0
    const safeLevel = Number.isFinite(level) && level > 0 ? level : 0
    const g = v.level * this.sp.gain * safePresence * pulse * safeLevel
    this.amp.gain.setTargetAtTime(Number.isFinite(g) ? g : 0, t, 0.08)
    this.lowpass.frequency.setTargetAtTime(clampAudioHz(this.ctx, this.sp.cutoff, 1), t, 0.1)
    this.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, Number.isFinite(pan) ? pan : 0)), t, 0.1)
    for (let i = 0; i < this.oscs.length; i++) this.oscs[i].frequency.setTargetAtTime(clampAudioHz(this.ctx, this.base[i] * this.sp.doppler, 1), t, 0.05)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const t = this.ctx.currentTime
    this.amp.gain.setTargetAtTime(0, t, 0.05)
    const stopAt = t + 0.3
    for (const o of this.oscs) { try { o.stop(stopAt) } catch { /* already stopped */ } }
    try { this.noise.stop(stopAt) } catch { /* already stopped */ }
    try { this.swell.stop(stopAt) } catch { /* already stopped */ }
    setTimeout(() => this.pan.disconnect(), 400)
  }
}

/**
 * The world bed the lab plays so silence has something to take away: wind, generated from
 * noise. (No birds or animal sounds: Mira's worlds have no land animals.)
 */
export class WorldBed {
  private readonly src: AudioBufferSourceNode
  private readonly lfo: OscillatorNode
  readonly duck: GainNode
  private readonly gain: GainNode
  private disposed = false
  constructor(private readonly ctx: BaseAudioContext, out: AudioNode, seed: number) {
    this.gain = new GainNode(ctx, { gain: 0 })
    this.duck = new GainNode(ctx, { gain: 1 })
    this.src = new AudioBufferSourceNode(ctx, { buffer: noiseOf(ctx), loop: true, playbackRate: 0.9 + unitHash(seed, 1400) * 0.2 })
    const lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 520, Q: 0.4 })
    const bp = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 900, Q: 0.9 })
    this.lfo = new OscillatorNode(ctx, { frequency: 0.07 + unitHash(seed, 1401) * 0.05 })
    this.lfo.connect(new GainNode(ctx, { gain: 260 })).connect(bp.frequency)
    const gust = new GainNode(ctx, { gain: 0.25 })
    this.src.connect(lp).connect(this.duck)
    this.src.connect(bp).connect(gust).connect(this.duck)
    this.duck.connect(this.gain).connect(out)
    this.src.start(); this.lfo.start()
  }
  setLevel(level: number): void {
    if (this.disposed) return
    const safe = Number.isFinite(level) && level > 0 ? level : 0
    this.gain.gain.setTargetAtTime(safe * 0.35, this.ctx.currentTime, 0.3)
  }
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const t = this.ctx.currentTime
    this.gain.gain.setTargetAtTime(0, t, 0.05)
    try { this.src.stop(t + 0.3) } catch { /* already stopped */ }
    try { this.lfo.stop(t + 0.3) } catch { /* already stopped */ }
    setTimeout(() => this.gain.disconnect(), 400)
  }
}

/**
 * Silence as a voice: the world bed sinks by `depthDb` over a few slow seconds as a craft comes,
 * holds there while it stays, and comes back. An instant departure brings it back in one step,
 * which is heard as much as any sound.
 */
export class Silence {
  constructor(private readonly ctx: BaseAudioContext, private readonly bed: WorldBed) {}
  /** 0 the world as it was, 1 fully hushed. `attack` seconds to get there. */
  hush(amount: number, depthDb: number, attack = 3): void {
    const safeAmt = Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 0
    const safeDb = Number.isFinite(depthDb) && depthDb > 0 ? depthDb : 0
    const safeAttack = Number.isFinite(attack) && attack > 0 ? attack : 3
    const g = Math.pow(10, (-safeDb * safeAmt) / 20)
    this.bed.duck.gain.setTargetAtTime(g, this.ctx.currentTime, Math.max(0.01, safeAttack / 3))
  }
  /** The world back at once. */
  release(): void {
    const p = this.bed.duck.gain
    p.cancelScheduledValues(this.ctx.currentTime)
    p.setValueAtTime(1, this.ctx.currentTime + 0.01)
  }
}

export type UfoEvent = 'materialise' | 'depart' | 'squeal'

export interface EventOptions {
  seed: number
  family: VoiceFamily
  look?: MaterialiseLook
  /** Distance and size, for level and air. */
  distance: number
  size: number
  level: number
}

/** Play a one-shot event. Returns its length in seconds. Every node stops itself. */
export function playEvent(ctx: BaseAudioContext, out: AudioNode, kind: UfoEvent, o: EventOptions): number {
  // A formation of lights is silent on purpose: no event builds a single node for it.
  if (o.family === 'silent') return 0
  const sp = spatial(o.distance, 0, o.size)
  const t0 = ctx.currentTime + 0.01
  const safeLevel = Number.isFinite(o.level) && o.level > 0 ? o.level : 0
  const amp = new GainNode(ctx, { gain: safeLevel * sp.gain })
  const air = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: clampAudioHz(ctx, sp.cutoff, 1), Q: 0.3 })
  amp.connect(air).connect(out)
  const v = voicing(o.family, o.seed)
  const u = (k: number) => unitHash(o.seed, 1500, k)
  const stops: AudioScheduledSourceNode[] = []
  const tone = (f0: number, f1: number, start: number, len: number, peak: number, type: OscillatorType = 'sine', attack = 0.02) => {
    const startHz = clampAudioHz(ctx, f0, 1)
    const endHz = clampAudioHz(ctx, Math.max(1, f1), 1)
    const osc = new OscillatorNode(ctx, { type, frequency: startHz })
    const g = new GainNode(ctx, { gain: 0 })
    osc.frequency.setValueAtTime(startHz, t0 + start)
    osc.frequency.exponentialRampToValueAtTime(endHz, t0 + start + len)
    g.gain.setValueAtTime(0, t0 + start)
    g.gain.linearRampToValueAtTime(peak, t0 + start + Math.min(attack, len * 0.5))
    g.gain.exponentialRampToValueAtTime(1e-4, t0 + start + len)
    osc.connect(g).connect(amp)
    osc.start(t0 + start); osc.stop(t0 + start + len + 0.05)
    stops.push(osc)
  }
  const noise = (start: number, len: number, peak: number, f0: number, f1: number, q: number, attack = 0.01, shape: 'decay' | 'swell' = 'decay') => {
    const src = new AudioBufferSourceNode(ctx, { buffer: noiseOf(ctx, f0 > 1500 || f1 > 1500), loop: true })
    const f0Clamped = clampAudioHz(ctx, f0, 1), f1Clamped = clampAudioHz(ctx, Math.max(20, f1), 1)
    const bp = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: f0Clamped, Q: q })
    bp.frequency.setValueAtTime(f0Clamped, t0 + start)
    bp.frequency.exponentialRampToValueAtTime(f1Clamped, t0 + start + len)
    const g = new GainNode(ctx, { gain: 0 })
    g.gain.setValueAtTime(1e-4, t0 + start)
    if (shape === 'decay') {
      g.gain.linearRampToValueAtTime(peak, t0 + start + attack)
      g.gain.exponentialRampToValueAtTime(1e-4, t0 + start + len)
    } else {
      g.gain.exponentialRampToValueAtTime(peak, t0 + start + len * 0.92)
      g.gain.linearRampToValueAtTime(0, t0 + start + len)
    }
    src.connect(bp).connect(g).connect(amp)
    src.start(t0 + start, u(9) * 1.5); src.stop(t0 + start + len + 0.05)
    stops.push(src)
  }
  let length = 1
  if (kind === 'materialise') {
    const root = o.family === 'orb' ? v.tones[0] : (v.tones[2] ?? 220) * 2
    switch (o.look ?? 'fold') {
      case 'fold': {
        // A reversed swell of air that closes on a soft chord, as if the room were folded shut.
        length = 3.2
        noise(0, 2.2, 0.5, 300, 2600, 1.2, 0, 'swell')
        tone(root * 0.94, root, 1.9, 2.2, 0.16, 'sine', 0.3)
        tone(root * 1.5 * 1.06, root * 1.5, 1.9, 2.0, 0.1, 'sine', 0.3)
        tone(root * 0.5, root * 0.5, 2.15, 1.2, 0.12, 'triangle', 0.005)
        break
      }
      case 'shimmer': {
        // Glass grains, sparse then dense, settling onto the craft's own partials.
        length = 4.2
        const grains = 46
        for (let i = 0; i < grains; i++) {
          const s = Math.pow(i / grains, 0.65) * 3.4
          const target = v.tones[i % Math.max(1, v.tones.length)] ?? root
          const f = target * (o.family === 'orb' ? 1 : 4) * (1 + (unitHash(o.seed, 1600, i) - 0.5) * (1 - i / grains) * 0.6)
          tone(f, f * 1.001, s, 0.12 + 0.3 * (i / grains), 0.05 + 0.04 * (i / grains), 'sine', 0.004)
        }
        break
      }
      case 'condense': {
        // Scattered pitches glide together into one chord as the light gathers.
        length = 5
        for (let i = 0; i < 6; i++) {
          const target = clampAudioHz(ctx, root * [1, 1.5, 2, 2.5, 3, 4][i], 1)
          const from = clampAudioHz(ctx, target * (0.5 + unitHash(o.seed, 1700, i) * 1.5), 1)
          const osc = new OscillatorNode(ctx, { frequency: from })
          const g = new GainNode(ctx, { gain: 0 })
          osc.frequency.setValueAtTime(from, t0)
          osc.frequency.exponentialRampToValueAtTime(target, t0 + 3.8)
          g.gain.setValueAtTime(0, t0)
          g.gain.linearRampToValueAtTime(0.05, t0 + 3.6)
          g.gain.exponentialRampToValueAtTime(1e-4, t0 + 4.9)
          osc.connect(g).connect(amp); osc.start(t0); osc.stop(t0 + 5)
          stops.push(osc)
        }
        noise(0, 4.2, 0.12, 6000, 2000, 4, 0, 'swell')
        break
      }
      case 'pop': {
        // Mostly felt: a sub thump of displaced air and a soft rush of mist. No bang.
        length = 1.8
        tone(64, 33, 0, 0.6, 0.8, 'sine', 0.004)
        noise(0.01, 1.6, 0.35, 900, 220, 0.6, 0.02)
        break
      }
    }
  } else if (kind === 'depart') {
    // Up and gone: a fast glide with the tail cut, not faded.
    length = 0.7
    const f = 180 + u(1) * 120
    tone(f, f * 14, 0, 0.42, 0.22, 'sine', 0.01)
    tone(f * 1.5, f * 21, 0.02, 0.38, 0.08, 'triangle', 0.01)
    noise(0, 0.45, 0.3, 400, 7000, 0.9, 0.02)
    amp.gain.setValueAtTime(amp.gain.value, t0 + 0.42)
    amp.gain.linearRampToValueAtTime(0, t0 + 0.44)
  } else {
    // The one sound in the record: a brief high squeal (Rendlesham, a witness report).
    length = 1.6
    const f = clampAudioHz(ctx, 2400 + u(2) * 3000, 1)
    const osc = new OscillatorNode(ctx, { frequency: f })
    const vib = new OscillatorNode(ctx, { frequency: 5 + u(3) * 3 })
    vib.connect(new GainNode(ctx, { gain: f * 0.012 })).connect(osc.frequency)
    const g = new GainNode(ctx, { gain: 0 })
    g.gain.setValueAtTime(0, t0)
    g.gain.linearRampToValueAtTime(0.06, t0 + 0.25)
    g.gain.setValueAtTime(0.06, t0 + 1.2)
    g.gain.linearRampToValueAtTime(0, t0 + 1.55)
    osc.connect(g).connect(amp)
    osc.start(t0); vib.start(t0); osc.stop(t0 + 1.6); vib.stop(t0 + 1.6)
    stops.push(osc, vib)
  }
  const last = stops[stops.length - 1]
  if (last) last.onended = () => { setTimeout(() => air.disconnect(), 200) }
  return length
}

/**
 * The tractor beam's voice: a low pull, a resonant column of air swept slowly upward, and a
 * hollow rising interval while it lifts. `set(level, lift)` from 0 (off) to 1 (full).
 */
export class BeamVoice {
  private readonly src: AudioBufferSourceNode
  private readonly band: BiquadFilterNode
  private readonly oscs: OscillatorNode[] = []
  private readonly gain: GainNode
  private readonly base: number[]
  private disposed = false
  constructor(private readonly ctx: BaseAudioContext, out: AudioNode, seed: number) {
    const f0 = 70 + unitHash(seed, 1800) * 30
    this.base = [f0, f0 * 1.5, f0 * 2.01, f0 * 3]
    this.gain = new GainNode(ctx, { gain: 0 })
    this.src = new AudioBufferSourceNode(ctx, { buffer: noiseOf(ctx), loop: true })
    this.band = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 300, Q: 6 })
    this.src.connect(this.band).connect(new GainNode(ctx, { gain: 0.5 })).connect(this.gain)
    const w = [0.35, 0.22, 0.14, 0.08]
    for (let i = 0; i < this.base.length; i++) {
      const o = new OscillatorNode(ctx, { frequency: this.base[i] })
      o.connect(new GainNode(ctx, { gain: w[i] })).connect(this.gain)
      this.oscs.push(o)
    }
    this.gain.connect(out)
    this.src.start(); for (const o of this.oscs) o.start()
  }
  set(level: number, lift: number, volume: number): void {
    if (this.disposed) return
    const t = this.ctx.currentTime
    if (!Number.isFinite(t)) return
    const l = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0))
    const k = Math.max(0, Math.min(1, Number.isFinite(lift) ? lift : 0))
    const v = Number.isFinite(volume) && volume > 0 ? volume : 0
    this.gain.gain.setTargetAtTime(0.18 * l * v, t, 0.15)
    this.band.frequency.setTargetAtTime(clampAudioHz(this.ctx, 260 + 900 * k, 1), t, 0.4)
    for (let i = 0; i < this.oscs.length; i++) this.oscs[i].frequency.setTargetAtTime(clampAudioHz(this.ctx, this.base[i] * (1 + 0.12 * k), 1), t, 0.5)
  }
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const t = this.ctx.currentTime
    this.gain.gain.setTargetAtTime(0, t, 0.05)
    try { this.src.stop(t + 0.3) } catch { /* already stopped */ }
    for (const o of this.oscs) { try { o.stop(t + 0.3) } catch { /* already stopped */ } }
    setTimeout(() => this.gain.disconnect(), 400)
  }
}

/** The bus every UFO voice goes through: volume, then a gentle limiter. */
export class UfoBus {
  readonly input: GainNode
  private readonly limiter: DynamicsCompressorNode
  constructor(private readonly ctx: BaseAudioContext, out: AudioNode) {
    this.input = new GainNode(ctx, { gain: 0.8 })
    this.limiter = new DynamicsCompressorNode(ctx, { threshold: -10, knee: 6, ratio: 8, attack: 0.005, release: 0.25 })
    this.input.connect(this.limiter).connect(out)
  }
  setVolume(v: number): void {
    const safe = Number.isFinite(v) && v > 0 ? v : 0
    this.input.gain.setTargetAtTime(safe, this.ctx.currentTime, 0.05)
  }
  dispose(): void { this.limiter.disconnect(); this.input.disconnect() }
}

/** A stable seed for a voice from a craft seed and family, so two craft of one seed differ by family. */
export function voiceSeed(seed: number, family: VoiceFamily): number {
  return hash3(seed, VOICE_FAMILIES.indexOf(family)) | 0
}
