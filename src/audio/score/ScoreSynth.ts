/**
 * The instruments of the adaptive score, built once as a fixed Web Audio graph.
 *
 * Every voice is persistent: notes are played by scheduling frequency and gain automation on
 * oscillators that never stop, so a busy passage allocates nothing and cannot click from a
 * voice being cut. Nothing here is a recording; the reverb impulse and the noise are
 * generated from a seed.
 *
 *   pads (12 drifting saws, ensemble chorus) ─┐
 *   drone (two beating subs)                  ├─ pump (ducked by the kick) ─┐
 *   bass (saw, drive)                         ┘                             ├─ output
 *   sequencer, theremin, choir, low drums, wind, telemetry, riser, impact ──┤
 *   plucked strings (physical model), brass, bell (modal) ──────────────────┤
 *   sung choir (voice model), string section, low brass hit, endless rise ──┤
 *   shimmer: an octave-up cascade into the hall ────────────────────────────┤
 *   sends: tempo-synced ping-pong delay, convolution hall ──────────────────┘
 *
 * At a release an additive pipe organ, a high choir and an octave halo join the pads.
 *
 * The sound aimed for is an analogue studio of the 1970s pointed at deep space: thick saws
 * that drift against each other, a theremin, a male choir, tape echo and a very long hall.
 */
import { midiHz, seeded, unit, type Levels, type Note, type Step } from './Composer'
import type { SoundscapeProfile } from './soundscapes'
import { worldThemeFor, type WorldTheme } from './WorldThemes'
import { IdlePlug, TimedPlug } from '../Engine'
import { holdGain } from '../holdGain'
import { kRate } from '../kRate'
import { clampAudioHz } from '../nyquist'
import { AirLevel } from '../airLevel'

/** The weather sidechain already includes listener transmission. A falling wind must never
 * raise the score's environmental hiss on a climb into vacuum. */
export function scoreAirShare(air: number, wind: number): number {
  return Math.max(.2 * air, air - .8 * unit(wind))
}

/** Nominal [minValue, maxValue] ranges declared by the score's AudioWorklet processors. */
export const WORKLET_PARAM_RANGES = {
  choir: { men: [0, 1], women: [0, 1], open: [0, 1] },
  hall: { decay: [0.2, 30], damping: [0, 0.95] },
  shimmer: { feedback: [0, 0.7] },
} as const

function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return value < min ? min : value > max ? max : value
}

const BRAAM_RATIOS = [1, 1.5, 1, 2] as const
const noteTime = (note: Note, time: number, duration: number): number =>
  time + Math.min(0.45, unit(note.offset ?? 0)) * duration
const GLASS_PARTIALS = [[1, 1, 0], [1, 0.55, 6], [2, 0.3, -3], [3, 0.06, 0]] as const
const DEFAULT_ARC: Arc = { tension: 0, release: 0 }
const SUBMERGE_LN = Math.log(320 / 20000)
const LN2 = Math.LN2

/**
 * Small-speaker harmonics (#842): a lopsided soft clip, so a low sine comes out with even and odd
 * overtones. It passes through zero at zero, so silence in is silence out and the nodes can sleep.
 */
const overtoneCurve = (() => {
  const curve = new Float32Array(1025), bias = 0.45, rest = Math.tanh(bias)
  for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh((i / 512 - 1) * 3 + bias) - rest
  return curve
})()
/** The band a phone speaker can move and the ear reads as the pitch of a note below it, Hz. */
export const SMALL_SPEAKER_BAND = [350, 1400] as const
/**
 * Level of each shaped copy at amount 1, beside its instrument. The bass was 0.6 at first; by ear
 * (23 December 2026, through the speaker model) 60% of that let the line be followed on Alpine
 * and the full amount turned it into a buzzing brass part, so full is now where 60% was. The
 * kick's two copies are set apart from it: raising the bass never fixes a missing pulse.
 */
const SMALL_SPEAKER_KICK = 0.5, SMALL_SPEAKER_BASS = 0.36, SMALL_SPEAKER_THUMP = 0.3
/** The bass copy stops lower than the band's top: its upper overtones were the buzz. */
const SMALL_SPEAKER_BASS_TOP = 1000
/** The kick's thump on a small speaker sits in this octave (Hz), on the chord's root. */
const THUMP_OCTAVE = [350, 700] as const
/** The chord root `hz`, moved by octaves into the thump's octave. */
export function thumpHz(hz: number): number {
  if (!(hz > 0) || !Number.isFinite(hz)) return 440
  let f = hz
  while (f < THUMP_OCTAVE[0]) f *= 2
  while (f >= THUMP_OCTAVE[1]) f /= 2
  return f
}

const tanhCurve = (() => {
  const curve = new Float32Array(1025)
  for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh((i / 512 - 1) * 2.5)
  return curve
})()

/** A stereo hall: decaying noise that loses its treble as it dies, like air in a big room. */
export function hallImpulse(context: BaseAudioContext, seconds = 5.5, seed = 3141): AudioBuffer {
  const rate = context.sampleRate, length = Math.floor(rate * seconds), preDelay = Math.floor(rate * 0.018)
  const buffer = context.createBuffer(2, length, rate), random = seeded(seed)
  const span = length - preDelay
  const invSpan = span > 0 ? 1 / span : 0
  const decayStep = span > 0 ? Math.exp(-5.2 * invSpan) : 1
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel)
    let low = 0, env = 1
    for (let i = preDelay; i < length; i++) {
      const t = (i - preDelay) * invSpan
      // The one-pole lowpass closes as the tail decays; geometric recurrence replaces 480k Math.exp() calls.
      const k = 0.55 - 0.47 * t
      low += k * ((random() * 2 - 1) - low)
      data[i] = low * env * (1 - t)
      env *= decayStep
    }
  }
  return buffer
}

export function whiteNoise(context: BaseAudioContext, seed = 2718): AudioBuffer {
  const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate), data = buffer.getChannelData(0), random = seeded(seed)
  for (let i = 0; i < data.length; i++) data[i] = random() * 2 - 1
  return buffer
}

/** Lowpass that turns the whole mix into what a submerged camera hears. */
export function applySubmerge(filter: BiquadFilterNode, depth: number, time: number): void {
  const d = unit(depth)
  filter.frequency.setTargetAtTime(clampAudioHz(filter, 20000 * Math.exp(SUBMERGE_LN * d), 1), time, 0.08)
  filter.Q.setTargetAtTime(0.7 + 3.2 * d, time, 0.08)
}

/** The dive's length is held to this range in seconds, whatever is asked for. */
export const DESCENT_SECONDS = [1.2, 1.8] as const
/** How far the sustained voices fall in pitch over the dive, in cents (half an octave). */
export const DESCENT_CENTS = -600
/** The dive's lowpass: open, closed, and its Q at the start, at DESCENT_Q_PEAK of the way and at the end. */
export const DESCENT_OPEN_HZ = 20000, DESCENT_CLOSED_HZ = 160, DESCENT_Q = [0.7, 4.2, 0.85] as const, DESCENT_Q_PEAK = 0.6
export const LAYERS = ['pad', 'drone', 'choir', 'organ', 'sequencer', 'pluck', 'strings', 'bass', 'drums', 'theremin', 'brass', 'bells', 'shimmer', 'air', 'tags', 'weather'] as const
export type Layer = (typeof LAYERS)[number]
/** Where the composition is in its arc, as the synthesiser needs it. Both 0..1. */
export interface Arc {
  tension: number
  release: number
  /** 0..1, how far forward the theremin may come (arc.ts). Left out, as before. */
  lead?: number
  /** The lobby's mix (Score.ts lobby* parameters); left out in play. */
  lobby?: LobbyMix
  /** Active soundscape profile shaping pads, choir, drone, halo, shimmer, and hall. */
  profile?: SoundscapeProfile | null
  /** Sustained travel (0..1). Absent for the lobby and legacy score. */
  travel?: number
  /** Smoothed travel lead level with the same daylight and user volume as the arc lead. */
  travelLead?: number
  still?: boolean
  /** Optional 0..1 warmth override from the Audio Lab (0.5 = profile default, 1 = warmest). */
  warmth?: number
  /** Optional 0..1 shimmer override from the Audio Lab. */
  shimmer?: number
}
/** The lobby's mix: glass tones, shimmer, hall send and pads, and how much of the old plucked string, bell and beeps. */
export interface LobbyMix { glass: number; shimmer: number; hall: number; pad: number; pluck: number }

export class ScoreSynth {
  /** Per-layer level trims, 0 to mute. The lab uses these to solo and mute layers. */
  readonly trim: Record<Layer, number> = { pad: 1, drone: 1, choir: 1, organ: 1, sequencer: 1, pluck: 1, strings: 1, bass: 1, drums: 1, theremin: 1, brass: 1, bells: 1, shimmer: 1, air: 1, tags: 1, weather: 1 }
  /**
   * Convoy harmony. Null is the ordinary score. Otherwise up to three nearby vehicles each
   * carry part of the arrangement, heard from their side and only as loud as they are near:
   * the first the strings, the second the brass and the women of the choir, the third the
   * organ and the bell. Alone, those parts are silent.
   */
  convoy: readonly { level: number; pan: number }[] | null = null
  /** 0 calm to 1 gale, from the game's weather. The score's own wind layer gives way to the real one, so two winds never blow at once. */
  wind = 0
  /** Transmission for the environmental noise layer. Pitched instruments stay onboard. */
  air = 1
  private readonly airLevel = new AirLevel()
  /** Pitch ratio applied to the telemetry beep: above 1 when something is closing on the listener. */
  doppler = 1
  /** Resolves when the worklets (plucked strings, sung choir, shimmer) have loaded or failed to; the score plays without them meanwhile. */
  readonly ready: Promise<void>
  private readonly nodes: AudioNode[] = []
  private readonly sources: AudioScheduledSourceNode[] = []
  private readonly out: GainNode
  private readonly pump: GainNode
  private readonly swell: GainNode
  private readonly output: AudioNode
  private parked = true
  private parkAt = Infinity
  private readonly dry: GainNode
  /** Audio time at which the breath before a release begins; Infinity when none is pending. */
  private hushAt = Infinity
  private readonly padBus: GainNode
  private readonly padFilter: BiquadFilterNode
  private readonly padOscs: OscillatorNode[][] = []
  private readonly drone: OscillatorNode[] = []
  private readonly droneGain: GainNode
  private readonly droneVoices: readonly [GainNode, GainNode, GainNode]
  private readonly choirOscs: OscillatorNode[] = []
  private readonly choirGain: GainNode
  private readonly highChoirOscs: OscillatorNode[] = []
  private readonly highChoirGain: GainNode
  private readonly organOscs: OscillatorNode[] = []
  private readonly organGain: GainNode
  private readonly haloOscs: OscillatorNode[] = []
  private readonly haloGain: GainNode
  private readonly arpOscs: OscillatorNode[] = []
  private readonly arpFilter: BiquadFilterNode
  private readonly arpVca: GainNode
  private readonly arpBus: GainNode
  private readonly choirPlug: IdlePlug
  private readonly highChoirPlug: IdlePlug
  private readonly organPlug: IdlePlug
  private readonly haloPlug: IdlePlug
  private readonly arpPlug: IdlePlug
  private readonly bassPlug: IdlePlug
  private readonly leadPlug: IdlePlug
  private readonly airPlug: IdlePlug
  private readonly drumPlug: TimedPlug
  private readonly drumVerbPlug: TimedPlug
  private readonly riserPlug: TimedPlug
  private readonly boomPlug: TimedPlug
  private readonly crashPlug: TimedPlug
  private readonly beepPlug: TimedPlug
  private readonly brassPlug: TimedPlug
  private readonly bellPlug: TimedPlug
  private readonly tagPlug: TimedPlug
  private readonly weatherPlug: TimedPlug
  private readonly stringPlug: TimedPlug
  private readonly bassOscs: OscillatorNode[] = []
  private readonly bassFilter: BiquadFilterNode
  private readonly bassDrive: GainNode
  private readonly bassTrim: GainNode
  private readonly bassVca: GainNode
  private readonly bassBus: GainNode
  private readonly drumBus: GainNode
  private readonly kick: OscillatorNode
  /** Small-speaker harmonics: each shaped copy and where it plugs in, connected only while the amount is above zero. */
  private readonly smallTaps: (readonly [GainNode, AudioNode, number])[] = []
  private readonly smallThump: OscillatorNode
  private smallAmount = 0
  private readonly kickVca: GainNode
  private readonly hatVca: GainNode
  private readonly snareVca: GainNode
  private readonly snareBody: OscillatorNode
  private readonly snareBodyVca: GainNode
  private readonly riserFilter: BiquadFilterNode
  private readonly riserVca: GainNode
  private readonly boom: OscillatorNode
  private readonly boomVca: GainNode
  private readonly crashVca: GainNode
  private readonly leadOscs: OscillatorNode[] = []
  private readonly leadVca: GainNode
  private readonly leadBus: GainNode
  private readonly beep: OscillatorNode
  private readonly beepVca: GainNode
  private readonly airBus: GainNode
  private readonly pluckBus: GainNode
  /** The lobby's glass tones (glass): sine partials, mostly in the hall and the shimmer. */
  private readonly glassBus: GainNode
  /** The lobby's mix while in the lobby; undefined in play. */
  private lobby?: LobbyMix
  private pluck?: AudioWorkletNode
  private readonly brassOscs: OscillatorNode[] = []
  private readonly brassFilter: BiquadFilterNode
  private readonly brassVca: GainNode
  private readonly brassWaver: GainNode
  private readonly brassBus: GainNode
  private readonly bellPartials: { osc: OscillatorNode; vca: GainNode; ratio: number; level: number; ring: number }[] = []
  private readonly bellBus: GainNode
  private choir?: AudioWorkletNode
  private readonly organPan: StereoPannerNode
  private readonly brassPan: StereoPannerNode
  private readonly bellPan: StereoPannerNode
  private bowTravel = false
  private readonly stringPan: StereoPannerNode
  private readonly tags: { carrier: OscillatorNode; modulator: OscillatorNode; index: GainNode; vca: GainNode }[] = []
  private readonly tagBus: GainNode
  private nextTag = 0
  private readonly sweep: OscillatorNode
  private readonly sweepVca: GainNode
  private readonly sweepPan: StereoPannerNode
  private readonly weatherBus: GainNode
  private hall?: AudioWorkletNode
  private riseOn = false
  private braamUntil = -1
  private readonly riseOut: AudioNode[]
  private readonly braamOut: AudioNode[]
  private shimmer?: AudioWorkletNode
  private readonly shimmerOut: GainNode
  private readonly stringOscs: OscillatorNode[][] = []
  private readonly stringVca: GainNode
  private readonly stringBus: GainNode
  private readonly braamOscs: OscillatorNode[] = []
  private readonly braamFilter: BiquadFilterNode
  private readonly braamVca: GainNode
  private readonly rise: { osc: OscillatorNode; vca: GainNode }[] = []
  private readonly riseBus: GainNode
  private risePhase = 0
  private riseTime = 0
  private rootHz = 55
  private chordHz = [220, 220, 220, 220]
  private readonly delays: DelayNode[] = []
  private readonly reverbSend: GainNode
  private brightness = 0.4
  private drums = 0
  private worldBass = 0
  private themedWorld = false
  private worldTheme: WorldTheme | null = null
  private disposed = false
  private readonly activeGlass = new Set<() => void>()

  /**
   * `lite` builds a cheaper graph for phones: no sung choir (filtered saws stand in), no shimmer,
   * no halo or endless rise, fewer oscillators in the pads, strings, bell and low brass, and a
   * 1.6 second hall in place of 5.5. The hall is the largest single cost. Same music, less air.
   */
  constructor(private readonly context: BaseAudioContext, output: AudioNode, readonly lite = false, /** Use the algorithmic hall (hall.worklet.js), a quarter of the cost of the convolution. */ readonly network = lite) {
    const c = context
    const own = <T extends AudioNode>(node: T): T => { this.nodes.push(node); return node }
    const gain = (value: number, ...to: (AudioNode | AudioParam)[]) => { const g = own(c.createGain()); g.gain.value = value; for (const node of to) g.connect(node as AudioNode); return g }
    const osc = (type: OscillatorType, hz = 110) => { const o = own(c.createOscillator()); o.type = type; o.frequency.value = hz; this.sources.push(o); return o }
    const filter = (type: BiquadFilterType, hz: number, q = 0.7) => { const f = own(c.createBiquadFilter()); f.type = type; f.frequency.value = clampAudioHz(c, hz, 1); f.Q.value = q; return f }
    const pan = (value: number, to: AudioNode) => { const p = own(c.createStereoPanner()); p.pan.value = value; p.connect(to); return p }
    const loop = (buffer: AudioBuffer) => { const s = own(c.createBufferSource()); s.buffer = buffer; s.loop = true; this.sources.push(s); return s }

    // Not connected yet: the whole graph stays unplugged, and so uncomputed, until the score is
    // asked to sound, and is unplugged again once it has faded out. A player listening to a
    // recording, or with music off, pays nothing for the score.
    this.out = gain(0); this.output = output
    // A gentle bus compressor glues the layers and keeps a full passage from towering over a quiet one.
    const glue = own(c.createDynamicsCompressor()); glue.threshold.value = -20; glue.knee.value = 14; glue.ratio.value = 3; glue.attack.value = 0.02; glue.release.value = 0.25
    // After the compressor, so it cannot be flattened: the release is allowed to be louder than the build.
    this.swell = gain(0.8, this.out); glue.connect(this.swell)
    // `sum` is every instrument heard directly. The hall and the echoes return beside it, so the
    // breath before a release can silence the instruments and leave only their tail hanging.
    const sum = this.dry = gain(0.46, glue), wet = gain(0.46, glue)
    this.pump = gain(1, sum)

    // Hall and ping-pong delay, both fed by sends.
    // The hall is either a convolution with a generated impulse (the original, and the most
    // expensive thing here) or the feedback delay network in hall.worklet.js, which costs a
    // quarter as much and whose tail can grow while it rings. If the network cannot load, the
    // convolution takes its place.
    this.reverbSend = gain(0.9, wet)
    const reverb = gain(1)
    const convolve = () => { const hall = own(c.createConvolver()); hall.buffer = hallImpulse(c, lite ? 1.6 : 5.5); reverb.connect(hall).connect(this.reverbSend) }
    const hallReady = !network || !context.audioWorklet ? (convolve(), Promise.resolve()) : context.audioWorklet.addModule(new URL('./hall.worklet.js', import.meta.url).href).then(() => {
      if (this.disposed) return
      this.hall = own(new AudioWorkletNode(context, 'hall', { numberOfInputs: 1, channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2], processorOptions: lite ? { stages: 2 } : undefined }))
      reverb.connect(this.hall).connect(this.reverbSend)
    }).catch(() => { if (!this.disposed) convolve() })
    const left = own(c.createDelay(1.5)), right = own(c.createDelay(1.5)), damp = filter('lowpass', 3200)
    this.delays.push(left, right)
    const delayIn = gain(1, left)
    left.connect(pan(-0.75, wet)); right.connect(pan(0.75, wet))
    left.connect(gain(0.46, right)); right.connect(damp); damp.connect(gain(0.42, left))

    // Pads: four chord voices, each three saws spread in pitch and across the stereo field.
    // Each voice drifts a few cents on its own slow cycle, the way analogue oscillators do, and
    // the sum runs through an ensemble chorus (two swept delays). That movement is what turns
    // a buzzing sawtooth into a string machine.
    this.padFilter = filter('lowpass', 700, 2.2)
    this.padBus = gain(0, this.pump, gain(0.7, reverb))
    this.padFilter.connect(gain(lite ? 1 : 0.7, this.padBus))
    if (!lite) {
      for (const [time, rate, depth, side] of [[0.013, 0.31, 0.003, -0.85], [0.019, 0.43, 0.004, 0.85]] as const) {
        const delay = own(c.createDelay(0.05)); delay.delayTime.value = time
        osc('sine', rate).connect(gain(depth, delay.delayTime))
        this.padFilter.connect(delay); delay.connect(pan(side, gain(0.55, this.padBus)))
      }
    }
    const spread = [-0.7, 0, 0.7].map(p => pan(p, this.padFilter))
    for (let voice = 0; voice < 4; voice++) {
      const group: OscillatorNode[] = [], drift = gain(6)
      osc('sine', 0.09 + voice * 0.037).connect(drift)
      for (let i = lite ? 2 : 0; i < 3; i++) {
        const o = osc('sawtooth'); o.detune.value = (i - 1) * 16 + (voice - 1.5) * 2; drift.connect(o.detune); kRate(o.detune)
        o.connect(gain(lite ? 0.16 : 0.1, spread[(i + voice) % 3])); group.push(o)
      }
      this.padOscs.push(group)
    }
    // A very slow sweep keeps a held chord from sounding frozen.
    const sweep = osc('sine', 0.05); sweep.connect(gain(260, this.padFilter.frequency)); kRate(this.padFilter.frequency, this.padFilter.Q)

    this.droneGain = gain(0, this.pump)
    // Two subs a few cents apart beat against each other, a slow throb under everything.
    const sub = osc('sine', 55), beat = osc('sine', 55), fifth = osc('triangle', 110)
    beat.detune.value = 9
    kRate(beat.detune)
    this.droneVoices = [gain(0.2, this.droneGain), gain(0.2, this.droneGain), gain(0.1, this.droneGain)]
    sub.connect(this.droneVoices[0]); beat.connect(this.droneVoices[1]); fifth.connect(this.droneVoices[2])
    this.drone.push(sub, beat, fifth)

    // Choir: saws through three formants, with vibrato, in a men's register.
    this.choirGain = gain(0)
    this.choirPlug = new IdlePlug(this.choirGain, gain(1, sum, gain(0.9, reverb)), 6)
    const formants = ([[600, 10, 1], [1000, 10, 0.5], [2500, 9, 0.2]] as const).map(([hz, q, level]) => { const f = filter('bandpass', hz, q); f.connect(gain(level, this.choirGain)); return f })
    const vibrato = osc('sine', 5.1), vibratoDepth = gain(7)
    vibrato.connect(vibratoDepth)
    for (let i = 0; i < 2; i++) {
      const o = osc('sawtooth', 440); o.detune.value = i ? 6 : -6; vibratoDepth.connect(o.detune)
      const level = gain(0.3); o.connect(level); for (const f of formants) level.connect(f)
      this.choirOscs.push(o)
    }

    // High choir: the same idea an octave up with brighter formants. It enters only at a release
    // or high in open air, so its arrival means something.
    this.highChoirGain = gain(0)
    this.highChoirPlug = new IdlePlug(this.highChoirGain, gain(1, gain(0.6, sum), reverb), 4)
    const highFormants = ([[850, 9, 1], [1200, 10, 0.5], [2900, 9, 0.25]] as const).map(([hz, q, level]) => { const f = filter('bandpass', hz, q); f.connect(gain(level, this.highChoirGain)); return f })
    for (let i = 0; i < 2; i++) {
      const o = osc('sawtooth', 660); o.detune.value = i ? 8 : -8
      const waver = gain(9); osc('sine', 4.7 + i * 0.6).connect(waver); waver.connect(o.detune)
      const level = gain(0.3); o.connect(level); for (const f of highFormants) level.connect(f)
      this.highChoirOscs.push(o)
    }

    // Pipe organ: one oscillator per chord voice, its waveform built from drawbar harmonics
    // (8', 4', 2 2/3', 2', 1 1/3', 1'). Sines summed this way are what an organ actually is.
    const drawbars = new Float32Array([0, 1, 0.7, 0.45, 0.35, 0, 0.18, 0, 0.12]), pipes = c.createPeriodicWave(new Float32Array(drawbars.length), drawbars)
    this.organPan = pan(0, gain(0.5, sum))
    this.organGain = gain(0)
    const organOut = gain(1, this.organPan, reverb)
    this.organPlug = new IdlePlug(this.organGain, organOut, 4)
    for (let voice = 0; voice < 4; voice++) { const o = osc('sine', 220); o.setPeriodicWave(pipes); o.connect(pan((voice - 1.5) * 0.4, gain(0.16, this.organGain))); this.organOscs.push(o) }

    // Halo: the chord two octaves up as bare sines, heard only through the hall. It grows with
    // the build, so the air above the music seems to open before the release lands.
    this.haloGain = gain(0)
    this.haloPlug = new IdlePlug(this.haloGain, reverb, 7.5)
    const shiver = gain(0.5, this.haloGain); osc('sine', 0.23).connect(gain(0.35, shiver.gain))
    for (let voice = 0; voice < (lite ? 0 : 4); voice++) { const o = osc('sine', 880); o.detune.value = (voice - 1.5) * 5; o.connect(gain(0.25, shiver)); this.haloOscs.push(o) }

    // Sequencer: two low saws through a resonant filter, each note echoed by the delay.
    this.arpFilter = filter('lowpass', 500, 6)
    this.arpVca = gain(0)
    this.arpBus = gain(0)
    this.arpPlug = new IdlePlug(this.arpBus, gain(1, sum, gain(0.6, delayIn), gain(0.35, reverb)), 2)
    this.arpFilter.connect(this.arpVca).connect(this.arpBus)
    for (const detune of [-7, 7]) { const o = osc('sawtooth'); o.detune.value = detune; o.connect(gain(0.4, this.arpFilter)); this.arpOscs.push(o) }

    // Bass: saw over a sine sub, filter envelope, then a drive stage that only bites in combat.
    this.bassFilter = filter('lowpass', 300, 3.5)
    this.bassDrive = gain(1); this.bassTrim = gain(1); this.bassVca = gain(0)
    this.bassBus = gain(0)
    this.bassPlug = new IdlePlug(this.bassBus, this.pump, 2)
    const shaper = own(c.createWaveShaper()); shaper.curve = tanhCurve; shaper.oversample = '2x'
    this.bassFilter.connect(this.bassDrive).connect(shaper).connect(this.bassTrim).connect(this.bassVca).connect(this.bassBus)
    for (const [type, level] of [['sawtooth', 0.2], ['sine', 0.22]] as const) { const o = osc(type, 55); o.connect(gain(level, this.bassFilter)); this.bassOscs.push(o) }

    // Low drums, all from sines and one noise loop: a heartbeat kick and a taiko-like drum.
    const noise = loop(whiteNoise(c))
    this.drumBus = gain(0)
    this.drumPlug = new TimedPlug(this.drumBus, sum)
    const drumVerb = gain(0.4, reverb)
    const snareWet = gain(1)
    this.drumVerbPlug = new TimedPlug(snareWet, drumVerb)
    this.kick = osc('sine', 50); this.kickVca = gain(0, this.drumBus); this.kick.connect(this.kickVca)
    const hatFilter = filter('highpass', 7500); this.hatVca = gain(0, this.drumBus); noise.connect(hatFilter).connect(this.hatVca)
    const snareFilter = filter('bandpass', 600, 0.8); this.snareVca = gain(0, this.drumBus, snareWet); noise.connect(snareFilter).connect(this.snareVca)
    this.snareBody = osc('sine', 90); this.snareBodyVca = gain(0, this.drumBus, snareWet); this.snareBody.connect(this.snareBodyVca)
    // Small speakers (#842). The kick is one falling sine and the bass rests under 200 Hz, so a
    // phone speaker, which moves almost nothing below about 350 Hz, plays neither. A shaped copy
    // of each, kept to the band such a speaker does play, lets the ear supply the missing pitch.
    // Each copy joins its instrument's own bus, so it sleeps and ducks with it, and is left
    // unplugged at amount 0: the score is then exactly what it was.
    const overtones = (from: AudioNode, to: AudioNode, drive: number, amount: number, top: number = SMALL_SPEAKER_BAND[1]) => {
      const shaper = own(c.createWaveShaper()); shaper.curve = overtoneCurve; shaper.oversample = '2x'
      const low = filter('highpass', SMALL_SPEAKER_BAND[0]), high = filter('lowpass', top), level = gain(0)
      from.connect(gain(drive, shaper)); shaper.connect(low).connect(high).connect(level)
      this.smallTaps.push([level, to, amount])
    }
    overtones(this.kickVca, this.drumBus, 2.2, SMALL_SPEAKER_KICK)
    overtones(this.bassVca, this.bassBus, 3, SMALL_SPEAKER_BASS, SMALL_SPEAKER_BASS_TOP)
    // The kick falls to 38 Hz within a few milliseconds and its overtones fall out of the band
    // with it (measured: still 17 dB under the mix). So it also gets a thump: the kick's own
    // signal multiplied onto a tone on the chord's root, a few octaves up. The product sits at
    // that tone plus and minus the kick's pitch, follows the kick's envelope exactly, and is in key.
    this.smallThump = osc('sine', 440)
    const ring = gain(0), thump = gain(0)
    this.kickVca.connect(ring.gain); this.smallThump.connect(ring).connect(thump)
    this.smallTaps.push([thump, this.drumBus, SMALL_SPEAKER_THUMP])

    // Wind in the void: a band of noise that wanders, almost all of it in the hall.
    this.airBus = gain(0)
    this.airPlug = new IdlePlug(this.airBus, gain(1, gain(0.3, sum), reverb), 10)
    const airFilter = filter('bandpass', 1300, 1.2); osc('sine', 0.045).connect(gain(700, airFilter.frequency)); kRate(airFilter.frequency); noise.connect(airFilter).connect(this.airBus)

    // Riser and impact: the swell into a section and the drop that lands it.
    this.riserFilter = filter('bandpass', 500, 1.6); this.riserVca = gain(0); noise.connect(this.riserFilter).connect(this.riserVca)
    this.riserPlug = new TimedPlug(this.riserVca, gain(1, sum, gain(0.5, reverb)))
    this.boom = osc('sine', 40); this.boomVca = gain(0); this.boom.connect(this.boomVca)
    this.boomPlug = new TimedPlug(this.boomVca, sum)
    const crashFilter = filter('highpass', 3500); this.crashVca = gain(0); noise.connect(crashFilter).connect(this.crashVca)
    this.crashPlug = new TimedPlug(this.crashVca, gain(1, sum, gain(0.8, reverb)))

    // Theremin: one gliding voice with vibrato and a slow attack. It sings; it never plinks.
    // It stands at a distance: less than half its direct sound, more of it in the hall, and a
    // narrower, slower vibrato (8 cents at 4.8 Hz, from 16 at 5.6) so it wails less.
    this.leadBus = gain(0)
    const leadOut = gain(1, gain(0.45, sum), gain(0.4, delayIn), gain(1.3, reverb))
    this.leadPlug = new IdlePlug(this.leadBus, leadOut, 5)
    this.leadVca = gain(0, this.leadBus)
    const waver = gain(8); osc('sine', 4.8).connect(waver)
    for (const [type, level] of [['sine', 0.5], ['triangle', 0.2]] as const) { const o = osc(type, 440); waver.connect(o.detune); kRate(o.detune); o.connect(gain(level, this.leadVca)); this.leadOscs.push(o) }
    // Telemetry beep: a plain sine a long way off.
    this.beep = osc('sine', 1000); this.beepVca = gain(0); this.beep.connect(this.beepVca)
    this.beepPlug = new TimedPlug(this.beepVca, gain(1, gain(0.25, pan(0.4, sum)), gain(0.5, delayIn), reverb))

    // Brass: two saws whose filter opens as the note swells, a pitch that scoops up into the
    // note, and vibrato that only arrives once the note is held. The horn of a 1970s polysynth.
    this.brassPan = pan(0, sum)
    this.brassBus = gain(0)
    this.brassPlug = new TimedPlug(this.brassBus, gain(1, this.brassPan, gain(0.25, delayIn), gain(0.7, reverb)))
    this.brassFilter = filter('lowpass', 300, 1.3); this.brassVca = gain(0, this.brassBus); this.brassFilter.connect(this.brassVca)
    this.brassWaver = gain(0); osc('sine', 5.2).connect(this.brassWaver)
    for (const detune of [-9, 9]) { const o = osc('sawtooth', 220); o.detune.value = detune; this.brassWaver.connect(o.detune); kRate(o.detune); o.connect(gain(0.4, this.brassFilter)); this.brassOscs.push(o) }

    // Bell: modal synthesis. A bell is a handful of pure tones at fixed, inharmonic ratios (hum,
    // prime, the minor-third tierce, quint, nominal and up), each dying at its own rate.
    this.bellPan = pan(0, gain(0.5, sum))
    this.bellBus = gain(0)
    const bellOut = gain(1, this.bellPan, reverb)
    this.bellPlug = new TimedPlug(this.bellBus, bellOut)
    const partials = [[0.5, 0.25, 6], [1, 0.5, 4.5], [1.2, 0.35, 3.2], [1.5, 0.2, 2.4], [2.003, 0.45, 2], [2.5, 0.15, 1.2], [3, 0.2, 1], [4.01, 0.12, 0.6]] as const
    for (const [ratio, level, ring] of lite ? partials.slice(0, 5) : partials) {
      const o = osc('sine', 220 * ratio), vca = gain(0, this.bellBus); o.connect(vca)
      this.bellPartials.push({ osc: o, vca, ratio, level, ring })
    }

    this.pluckBus = gain(0, sum, gain(0.3, delayIn), gain(0.55, reverb))
    this.glassBus = gain(0, gain(0.45, sum), gain(0.2, delayIn), gain(1.1, reverb))

    // Tag notes: a bright two-operator ping, for tag beams that have been turned into music.
    this.tagBus = gain(0)
    this.tagPlug = new TimedPlug(this.tagBus, gain(1, sum, gain(0.35, delayIn), gain(0.5, reverb)))
    for (let i = 0; i < 3; i++) {
      const carrier = osc('sine', 880), modulator = osc('sine', 1760), index = gain(0, carrier.frequency), vca = gain(0, pan((i - 1) * 0.5, this.tagBus))
      modulator.connect(index); carrier.connect(vca)
      this.tags.push({ carrier, modulator, index, vca })
    }

    // Space weather: one sine that sweeps. Falling, it is a whistler, the radio trace of distant
    // lightning; rising in short chirps, it is the dawn chorus of the magnetosphere.
    this.weatherBus = gain(0)
    this.weatherPlug = new TimedPlug(this.weatherBus, gain(1, gain(0.35, sum), reverb))
    this.sweep = osc('sine', 3000); this.sweepVca = gain(0); this.sweepPan = pan(0, this.weatherBus)
    this.sweep.connect(this.sweepVca).connect(this.sweepPan)

    // String section: three notes of the chord, each two saws, through the resonances of a
    // wooden body (the three peaking filters), bowed short. It drives the build and the climb.
    this.stringPan = pan(0, sum)
    this.stringBus = gain(0)
    this.stringPlug = new TimedPlug(this.stringBus, gain(1, this.stringPan, gain(0.5, reverb)))
    this.stringVca = gain(0, this.stringBus)
    const body = [filter('lowpass', 3400, 0.7), filter('peaking', 290, 1.5), filter('peaking', 700, 2), filter('peaking', 2600, 2)]
    body.slice(1).forEach((f, n) => { f.gain.value = [4, 3, 5][n] })
    body.reduce((from, to) => { from.connect(to); return to }).connect(this.stringVca)
    for (let voice = 0; voice < 3; voice++) {
      const pair: OscillatorNode[] = []
      for (const detune of lite ? [0] : [-6, 7]) { const o = osc('sawtooth', 220); o.detune.value = detune; o.connect(gain(0.16, pan((voice - 1) * 0.5, body[0]))); pair.push(o) }
      this.stringOscs.push(pair)
    }

    // Low brass hit: a stack of saws on the bass note, driven hard, the filter thrown open and
    // let fall. It answers a turn to a dark mode and a tag landing on you.
    this.braamFilter = filter('lowpass', 150, 1); this.braamVca = gain(0)
    // Connected only while a hit is sounding: an unconnected voice is not computed at all.
    this.braamOut = [sum, gain(0.6, reverb)]
    const growl = own(c.createWaveShaper()); growl.curve = tanhCurve; growl.oversample = '2x'
    this.braamFilter.connect(growl).connect(this.braamVca)
    const stack = [[1, -8], [1.5, 0], [1, 8], [2, 5]] as const
    for (const [ratio, detune] of lite ? stack.slice(0, 2) : stack) { const o = osc('sawtooth', 55 * ratio); o.detune.value = detune; o.connect(gain(0.3, this.braamFilter)); this.braamOscs.push(o) }

    // Endless rise (Shepard and Risset): eight sines an octave apart glide upward together. Each
    // fades in at the bottom and out at the top, so the ear hears a climb that never arrives.
    // It runs under the climb and is cut at the release.
    this.riseBus = gain(0)
    this.riseOut = [gain(0.5, sum), reverb]
    for (let n = 0; n < (lite ? 0 : 8); n++) { const o = osc('sine', 30), vca = gain(0, this.riseBus); o.connect(vca); this.rise.push({ osc: o, vca }) }

    // Shimmer: an octave-up cascade (shimmer.worklet.js) fed from the pads, choir, strings,
    // bell and theremin, and returned through the hall. Lite mode never loads shimmer.worklet.js.
    const shimmerIn = gain(1)
    this.shimmerOut = gain(0, reverb, gain(0.25, sum))
    if (!lite) {
      for (const [from, amount] of [[this.padBus, 0.5], [this.pluckBus, 0.5], [this.glassBus, 0.8], [bellOut, 0.7], [leadOut, 0.4], [organOut, 0.4]] as const) from.connect(gain(amount, shimmerIn))
    }

    // Plucked strings, a sung choir and the shimmer are audio worklets. Each loads on its own:
    // if one fails, or a browser has no worklets, the score plays on without it.
    const load = (file: string, then: () => void) => context.audioWorklet
      ? context.audioWorklet.addModule(file).then(() => { if (!this.disposed) then() }).catch(() => {})
      : Promise.resolve()
    this.ready = Promise.all([
      load(new URL('./pluck.worklet.js', import.meta.url).href, () => {
        this.pluck = own(new AudioWorkletNode(context, 'pluck', { numberOfInputs: 0, outputChannelCount: [2] }))
        this.pluck.connect(this.pluckBus)
      }),
      lite ? Promise.resolve() : load(new URL('./choir.worklet.js', import.meta.url).href, () => {
        this.choir = own(new AudioWorkletNode(context, 'choir', { numberOfInputs: 0, outputChannelCount: [2] }))
        this.choir.connect(gain(0.7, sum)); this.choir.connect(reverb); this.choir.connect(gain(0.6, shimmerIn))
        // The oscillator choirs were the fallback. Unplugged, they cost nothing.
        this.choirPlug.unplug(); this.highChoirPlug.unplug()
        this.sing(0.01)
      }),
      lite ? Promise.resolve() : load(new URL('./shimmer.worklet.js', import.meta.url).href, () => {
        this.shimmer = own(new AudioWorkletNode(context, 'shimmer', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2] }))
        shimmerIn.connect(this.shimmer); this.shimmer.connect(this.shimmerOut)
      }),
      hallReady,
    ]).then(() => {})
    for (const source of this.sources) source.start()
  }

  get nodeCount(): number { return this.nodes.length }

  /**
   * The dive into a world (issue 453): the sustained voices drop in pitch as if time were
   * slowing, a resonant lowpass closes over the whole score and it fades to exact silence at
   * `now + seconds`. Every ramp is on the audio clock, so a main thread that stalls building
   * the world still ends in silence. The three nodes exist only for the dive: at rest the
   * score's graph and its cost are exactly the shipped ones.
   */
  private descent?: { detune: ConstantSourceNode; filter: BiquadFilterNode; gain: GainNode; end: number }
  /** True from beginDescent until resetDescent. Nothing new is scheduled meanwhile. */
  get descending(): boolean { return !!this.descent }
  /** The audio-clock time the current dive reaches silence, or -Infinity. */
  get descentEnd(): number { return this.descent?.end ?? -Infinity }
  private descentVoices(): OscillatorNode[] {
    return [...this.padOscs.flat(), ...this.drone, ...this.choirOscs, ...this.organOscs, ...this.haloOscs, ...this.leadOscs]
  }
  beginDescent(seconds: number): void {
    if (this.disposed) return
    this.resetDescent()
    const c = this.context, now = c.currentTime
    if (!Number.isFinite(now)) return
    const s = Number.isFinite(seconds) ? Math.max(DESCENT_SECONDS[0], Math.min(DESCENT_SECONDS[1], seconds)) : DESCENT_SECONDS[0]
    const end = now + s
    const detune = c.createConstantSource(); detune.offset.value = 0
    detune.offset.setValueAtTime(0, now); detune.offset.linearRampToValueAtTime(DESCENT_CENTS, end)
    // Added to each voice's own detune, so its tuning and its frequency automation are untouched.
    for (const voice of this.descentVoices()) detune.connect(voice.detune)
    detune.start(now)
    const openHz = clampAudioHz(c, DESCENT_OPEN_HZ, 1), closedHz = clampAudioHz(c, DESCENT_CLOSED_HZ, 1)
    const filter = c.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = openHz; filter.Q.value = DESCENT_Q[0]
    filter.frequency.setValueAtTime(openHz, now); filter.frequency.exponentialRampToValueAtTime(closedHz, end)
    filter.Q.setValueAtTime(DESCENT_Q[0], now); filter.Q.linearRampToValueAtTime(DESCENT_Q[1], now + s * DESCENT_Q_PEAK); filter.Q.linearRampToValueAtTime(DESCENT_Q[2], end)
    const gain = c.createGain(); gain.gain.value = 1
    gain.gain.setValueAtTime(1, now); gain.gain.linearRampToValueAtTime(0, end)
    filter.connect(gain); gain.connect(this.out)
    this.swell.connect(filter); this.swell.disconnect(this.out)
    this.descent = { detune, filter, gain, end }
  }
  /** Back to the plain score at once. Call it while the output is silent (GameAudio's loading hold). */
  resetDescent(): void {
    const d = this.descent
    if (!d) return
    this.descent = undefined
    try { d.detune.stop() } catch { /* Never started in a closed context. */ }
    d.detune.disconnect(); d.filter.disconnect(); d.gain.disconnect()
    if (this.disposed) return
    this.swell.disconnect(); this.swell.connect(this.out)
  }

  /** Overall level of the score, for fading it in and out. */
  setLevel(level: number, seconds = 1.5): void {
    const now = this.context.currentTime
    const safeLevel = Number.isFinite(level) && level > 0 ? level : 0
    const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
    if (safeLevel > 0 && this.parked) { this.out.connect(this.output); this.parked = false }
    this.parkAt = safeLevel > 0 ? Infinity : now + safeSeconds * 2 + 0.5
    this.out.gain.cancelScheduledValues(now)
    if (safeSeconds <= 0) this.out.gain.setValueAtTime(safeLevel, now)
    else this.out.gain.setTargetAtTime(safeLevel, now, Math.max(0.001, safeSeconds / 3))
  }

  private readonly lvlTargets = new Float64Array(42).fill(NaN)
  private riseBusTau = NaN
  private choirMen?: AudioParam
  private choirWomen?: AudioParam
  private choirOpen?: AudioParam
  private hallDecay?: AudioParam
  private hallDamping?: AudioParam
  private activeProfile: SoundscapeProfile | null | undefined

  private glide(slot: number, param: AudioParam, value: number, now: number, tau = 0.5, eps = 1e-4): void {
    let clamped = Number.isFinite(value) ? value : 0
    if (typeof param.minValue === 'number' && Number.isFinite(param.minValue) && clamped < param.minValue) clamped = param.minValue
    if (typeof param.maxValue === 'number' && Number.isFinite(param.maxValue) && clamped > param.maxValue) clamped = param.maxValue
    const prev = this.lvlTargets[slot]
    if (Math.abs(clamped - prev) <= eps) return
    this.lvlTargets[slot] = clamped
    param.setTargetAtTime(clamped, now, tau)
  }

  /** Move every layer toward the levels the mood asks for. Called every frame. */
  setLevels(level: Levels, depth: number, reverb: number, arc: Arc = DEFAULT_ARC, knownNow?: number): void {
    const now = knownNow ?? this.context.currentTime
    if (!Number.isFinite(now)) return
    if (!this.parked && now > this.parkAt) { this.out.disconnect(); this.parked = true }
    // While unplugged nothing reads these parameters, so nothing clears what is scheduled on them.
    // Scheduling every frame regardless would pile up events for as long as the score stayed silent.
    if (this.parked) return
    const trim = this.trim, bright = unit(level.brightness + 0.3 * arc.tension + 0.2 * arc.release)
    const themed = arc.travel !== undefined
    if (themed !== this.themedWorld) {
      holdGain(this.bellPan.pan, now)
      this.lvlTargets[7] = NaN
    }
    this.themedWorld = themed
    const travel = arc.travel ?? 0
    // A legacy breath may be playing or still in the lookahead. The world score has no drop
    // to restore the dry instruments, so cancel that breath and bring them back here.
    if (themed && this.hushAt < Infinity) {
      holdGain(this.dry.gain, now)
      this.dry.gain.setTargetAtTime(0.46, now, 0.06)
      this.hushAt = Infinity
    }
    this.brightness = bright
    const swell = themed ? 0.68 + 0.06 * arc.tension + 0.12 * arc.release : 0.72 + 0.1 * arc.tension + 0.33 * arc.release
    this.glide(0, this.swell.gain, swell, now, 0.3)
    const lobby = this.lobby = arc.lobby
    const p = this.activeProfile = arc.profile
    const world = this.worldTheme = themed ? worldThemeFor(p ?? null) : null
    this.bowTravel = Boolean(world && arc.still && travel > 0.23)
    const road = world?.pulse === 'road'
    const orbit = world?.pulse === 'orbit'
    const trims = p?.layerTrims
    const pTrim = (layer: Layer) => trim[layer] * (trims?.[layer] ?? 1)
    const warmth = arc.warmth !== undefined ? unit(arc.warmth) : 0.5
    const warmthCutoff = 1.4 - warmth * 0.65
    const warmthQ = Math.max(0.55, 1.35 - warmth * 0.7)
    const space = world ? unit(travel * (1 - 0.65 * arc.release)) : 0
    this.glide(1, this.padBus.gain, level.pad * (world ? (road || orbit ? 0.64 : 0.74) - 0.18 * space : 0.9) * pTrim('pad') * (lobby?.pad ?? 1), now)
    this.glide(2, this.padFilter.frequency, clampAudioHz(this.context, 320 + bright * Math.sqrt(bright) * 4200 * (p?.padCutoffScale ?? 1) * warmthCutoff, 1), now, 0.5, 0.5)
    this.glide(33, this.padFilter.Q, Math.max(0.5, (p?.padQ ?? 2.2) * warmthQ), now, 0.5, 0.01)
    this.glide(3, this.droneGain.gain, level.drone * (0.4 - 0.14 * space) * pTrim('drone') * (lobby?.pad ?? 1) * (p?.droneMix ?? 1), now)
    this.glide(34, this.drone[1].detune, p?.droneDetune ?? 9, now, 0.6, 0.05)
    // Favor the centered root over the beating pair and upper fifth, leaving room for the motor under travel.
    const floor = orbit ? 0.55 : (road ? 0.53 : 0.45) - 0.1 * travel
    this.glide(36, this.droneVoices[0].gain, world ? floor : 0.2, now, 0.65)
    this.glide(37, this.droneVoices[1].gain, world ? 0.075 : 0.2, now, 0.65)
    this.glide(38, this.droneVoices[2].gain, world ? 0.055 : 0.1, now, 0.65)
    // The low choir is always near; the release brings it and the high choir fully forward.
    // The men are always near; the women are held back for a release or for high open air, so
    // their entry means something. The mouths open as the music climbs. The oscillator choirs
    // are the fallback and fall silent once the sung choir has loaded.
    // In a convoy the neighbours carry these parts: each is as loud as its vehicle is near, and sits on its side.
    // A part with no neighbour to carry it stays with the player, and a far neighbour only
    // softens its part: driving alone or at a distance never thins the music out.
    const cv = this.convoy
    const c0 = cv?.[0], c1 = cv?.[1], c2 = cv?.[2]
    const carried0 = c0 ? 0.4 + 0.6 * c0.level : 1
    const carried1 = c1 ? 0.4 + 0.6 * c1.level : 1
    const carried2 = c2 ? 0.4 + 0.6 * c2.level : 1
    const side0 = c0?.pan ?? 0, side1 = c1?.pan ?? 0, side2 = c2?.pan ?? 0
    this.glide(4, this.stringPan.pan, side0, now, 0.3)
    this.glide(5, this.brassPan.pan, side1, now, 0.3)
    this.glide(6, this.organPan.pan, side2, now, 0.3)
    this.glide(7, this.bellPan.pan, side2, now, 0.3)
    const choirFloor = p ? p.choirFloor : (lobby ? 0 : 0.2)
    const lobbyChoirCap = lobby && p && p.choirFloor === 0 ? 0 : 1
    const men = unit(Math.max(level.choir * lobbyChoirCap, arc.release * 0.9 * lobbyChoirCap, choirFloor)) * pTrim('choir')
    const women = unit(Math.max(arc.release, (level.choir - 0.5) * 2)) * pTrim('choir') * carried1 * lobbyChoirCap
    const choirTarget = this.choir ? 0 : men * 0.5
    const highChoirTarget = this.choir ? 0 : women * 0.45
    this.choirPlug.step(choirTarget, now)
    this.highChoirPlug.step(highChoirTarget, now)
    this.glide(8, this.choirGain.gain, choirTarget, now, 1.2)
    this.glide(9, this.highChoirGain.gain, highChoirTarget, now, 0.8)
    if (this.choir) {
      const pMen = this.choirMen ??= this.choir.parameters.get('men')
      const pWomen = this.choirWomen ??= this.choir.parameters.get('women')
      const pOpen = this.choirOpen ??= this.choir.parameters.get('open')
      const r = WORKLET_PARAM_RANGES.choir
      if (pMen) this.glide(10, pMen, clampRange(men * 0.9, r.men[0], r.men[1]), now, 1.2)
      if (pWomen) this.glide(11, pWomen, clampRange(women, r.women[0], r.women[1]), now, 0.6)
      if (pOpen) this.glide(12, pOpen, clampRange(0.15 + 0.6 * arc.tension + 0.25 * level.choir, r.open[0], r.open[1]), now, 1)
    }
    const worldShimmer = arc.shimmer !== undefined
      ? unit(arc.shimmer) * (0.45 + 0.35 * arc.tension + 0.35 * level.choir + 0.3 * arc.release)
      : unit(0.15 + 0.5 * arc.tension + 0.35 * level.choir + 0.3 * arc.release) * 0.7 * (p ? p.shimmerGain / 0.35 : 1)
    const shimmerBalance = world && arc.shimmer === undefined ? (orbit ? 0.52 : 0.76) : 1
    this.glide(13, this.shimmerOut.gain, (lobby ? lobby.shimmer : worldShimmer) * shimmerBalance * pTrim('shimmer'), now, 1.5)
    this.glide(14, this.stringBus.gain, (world ? 0.55 + 0.19 * space : 0.55) * pTrim('strings') * carried0, now)
    this.glide(15, this.tagBus.gain, 0.5 * pTrim('tags'), now)
    this.glide(16, this.weatherBus.gain, (themed ? 0.24 : 0.5) * pTrim('weather'), now)
    this.climb(arc, now)
    const organTarget = unit(Math.max(arc.release, level.choir * 0.5)) * 0.5 * pTrim('organ') * carried2
    const haloBase = unit(arc.tension * 0.7 + level.choir * 0.4) * 0.12 * pTrim('pad')
    const haloFloor = p ? p.haloFloor : (lobby ? 0 : 0)
    const haloTarget = lobby ? (haloFloor > 0 ? Math.max(haloBase, haloFloor * lobby.pad * trim.pad) : 0) : haloBase
    // The themed hook and its answers sound in the still section. Travel supplies a separate
    // rhythm floor without opening the late arc or giving the score the motor's low end.
    const arpTarget = (themed ? Math.max(level.arp * 0.43, 0.24) : level.arp * 0.6) * pTrim('sequencer')
    const bassTarget = (themed ? Math.min(road ? 0.39 : 0.34, Math.max(level.bass * 0.38, travel * (road ? 0.46 : 0.4))) : level.bass * 0.5) * pTrim('bass')
    this.worldBass = bassTarget
    this.organPlug.step(organTarget, now)
    this.haloPlug.step(haloTarget, now)
    this.arpPlug.step(arpTarget, now)
    this.bassPlug.step(bassTarget, now)
    this.glide(17, this.organGain.gain, organTarget, now, 0.8)
    this.glide(18, this.haloGain.gain, haloTarget, now, 1.5)
    this.glide(19, this.arpBus.gain, arpTarget, now)
    this.glide(20, this.bassBus.gain, bassTarget, now)
    this.glide(21, this.bassDrive.gain, 0.5 + level.drive * 3.5, now)
    this.glide(22, this.bassTrim.gain, 1.5 - level.drive * 0.75, now)
    // Keep the climb's roll and the release's heartbeat, with room for drums during early travel.
    const arcDrums = Math.max(level.drums, arc.tension > 0.5 ? 0.6 : 0, arc.release * 0.7)
    this.drums = themed ? Math.min(0.66, Math.max(arcDrums * 0.7 * unit(travel * 4), travel * 0.75)) : level.drums
    const drumTarget = (themed ? this.drums : arcDrums) * 0.8 * pTrim('drums')
    this.glide(23, this.drumBus.gain, drumTarget, now)
    // The lead's bus. `arc.lead` (time of day, the lobby) scales it; when it may sing at all it
    // keeps a floor, so a night theme over a moving mix is distant rather than lost.
    const presence = unit(arc.lead ?? 1)
    const legacyLead = Math.max(level.lead * 0.6, arc.lead === undefined ? 0 : 0.6, arc.release) * 0.2
    // In a world the played phrase selects its instruments. Let an early lead
    // carry the tune even in daylight, while the owner's lead controls still scale it.
    const travelPresence = unit(arc.travelLead ?? presence)
    const earlyLead = this.bowTravel ? (road ? 1.25 : orbit ? 1.08 : 1.16) * unit(2 * travel) *
      travelPresence / (1 + travelPresence) : 0
    const leadTarget = Math.max(legacyLead * presence, earlyLead) * pTrim('theremin')
    const airTarget = level.air * 0.1 * pTrim('air') * (p ? p.airGain : 1) * scoreAirShare(this.air, this.wind)
    this.leadPlug.step(leadTarget, now)
    this.airPlug.step(airTarget, now)
    this.glide(24, this.leadBus.gain, leadTarget, now, 1)
    this.airLevel.update(this.airBus.gain, airTarget, now, this.air < 1 ? .15 : 2, this.air === 0)
    this.glide(26, this.pluckBus.gain, (world ? 0.57 : themed ? 0.65 : 0.5) * pTrim('pluck') * (lobby ? lobby.pluck : 1), now)
    this.glide(27, this.glassBus.gain, 0.5 * trim.pluck * (lobby ? lobby.glass : (p ? p.glassGain : 1)), now, 1)
    this.glide(28, this.brassBus.gain, (0.45 + 0.14 * space) * pTrim('brass') * carried1, now)
    this.glide(29, this.bellBus.gain, 0.6 * pTrim('bells') * (p && !lobby ? p.bellGain / 0.5 : 1) * carried2, now)
    // Under water the hall grows, as if the sound had nowhere to go.
    const dUnit = unit(depth)
    const worldHallMul = p && !lobby ? p.hallSend : 1
    this.glide(30, this.reverbSend.gain, reverb * (0.8 + 0.5 * dUnit) * (lobby ? lobby.hall : worldHallMul), now)
    // The algorithmic hall can do what a recorded impulse cannot: its tail lengthens at a release and under water.
    if (this.hall) {
      const pDecay = this.hallDecay ??= this.hall.parameters.get('decay')
      const pDamp = this.hallDamping ??= this.hall.parameters.get('damping')
      const decayScale = p ? p.hallDecayScale : (lobby ? 1.35 : 1)
      const hr = WORKLET_PARAM_RANGES.hall
      if (pDecay) this.glide(31, pDecay, clampRange((this.lite ? 4 : 5.5) * (decayScale + 0.6 * arc.release + 0.5 * dUnit), hr.decay[0], hr.decay[1]), now, 0.5, 1e-3)
      if (pDamp) this.glide(35, pDamp, clampRange(p ? p.hallDamping : 0.45, hr.damping[0], hr.damping[1]), now, 0.5, 1e-3)
    }
    if (this.braamUntil >= 0 && now > this.braamUntil) { this.braamVca.disconnect(); this.braamUntil = -1 }
    this.drumPlug.step(now); this.drumVerbPlug.step(now)
    this.riserPlug.step(now); this.boomPlug.step(now); this.crashPlug.step(now)
    this.beepPlug.step(now); this.brassPlug.step(now); this.bellPlug.step(now)
    this.tagPlug.step(now); this.weatherPlug.step(now); this.stringPlug.step(now)
  }

  /** Schedule one sixteenth of the composition at `time`. `duration` is one sixteenth in seconds. */
  play(step: Step, time: number, duration: number): void {
    if (this.disposed || this.descent || !Number.isFinite(time) || !Number.isFinite(duration) || duration <= 0) return
    const t = time
    if (step.chord) {
      const ch = step.chord
      this.voice(ch.pad, t, 0.18)
      const rootHz = this.rootHz = clampAudioHz(this.context, midiHz(ch.root), 1)
      this.drone[0].frequency.setTargetAtTime(rootHz, t, 0.4)
      if (this.smallAmount > 0) this.smallThump.frequency.setTargetAtTime(thumpHz(rootHz), t, 0.05)
      this.drone[1].frequency.setTargetAtTime(rootHz, t, 0.4)
      this.drone[2].frequency.setTargetAtTime(clampAudioHz(this.context, midiHz(ch.root + 19), 1), t, 0.4)
      this.choirOscs[0].frequency.setTargetAtTime(clampAudioHz(this.context, this.chordHz[2], 1), t, 0.3)
      this.choirOscs[1].frequency.setTargetAtTime(clampAudioHz(this.context, this.chordHz[3], 1), t, 0.3)
      this.highChoirOscs[0].frequency.setTargetAtTime(clampAudioHz(this.context, this.chordHz[0] * 2, 1), t, 0.3)
      this.highChoirOscs[1].frequency.setTargetAtTime(clampAudioHz(this.context, this.chordHz[2] * 2, 1), t, 0.3)
      // A turn to a dark mode lands with low brass as well as the sub drop.
      if (!this.themedWorld && step.impact && (ch.mode === 'phrygian' || ch.mode === 'harmonic')) this.braam(t)
      // Echoes fall on dotted eighths. Retimed only here so a tempo drift never warbles them.
      const delayTarget = Math.max(0.01, Math.min(1.4, Number.isFinite(duration) ? duration * 3 : 0.375))
      for (let i = 0; i < this.delays.length; i++) this.delays[i].delayTime.setTargetAtTime(delayTarget, t, 0.2)
    }
    // If the worklet is still loading, play the hook on the existing sequencer. Both tiers
    // can state it on the first beat, even when the worklet is unavailable.
    const pluckFallback = this.themedWorld && !this.pluck && this.trim.pluck > 0 &&
      (this.activeProfile?.layerTrims.pluck ?? 1) > 0 ? step.pluck : undefined
    const arp = pluckFallback ?? step.arp
    if (arp) {
      const at = noteTime(arp, t, duration), hz = midiHz(arp.midi)
      const gate = pluckFallback ? Math.min(0.2, duration * arp.steps) : duration * arp.steps
      const soft = arp.articulation === 'soft' || arp.articulation === 'echo'
      const cutoff = this.themedWorld ? (soft ? 1150 : 1850) : 2600
      for (let i = 0; i < this.arpOscs.length; i++) this.arpOscs[i].frequency.setValueAtTime(clampAudioHz(this.context, hz, 1), at)
      this.arpFilter.frequency.setValueAtTime(clampAudioHz(this.context, 350 + this.brightness * cutoff * arp.velocity, 1), at)
      this.arpFilter.frequency.setTargetAtTime(clampAudioHz(this.context, 180 + this.brightness * 500, 1), at, 0.12)
      const attack = arp.articulation === 'swell' ? Math.min(0.09, gate * 0.3) : this.themedWorld ? 0.012 : 0.005
      if (this.themedWorld) this.arpVca.gain.cancelScheduledValues(at)
      this.arpVca.gain.setTargetAtTime(0.5 * arp.velocity, at, attack)
      this.arpVca.gain.setTargetAtTime(0, at + gate * 0.85, soft ? 0.105 : 0.06)
    }
    if (step.bass && (!this.themedWorld || this.worldBass > 0)) {
      const note = step.bass, at = noteTime(note, t, duration), hz = clampAudioHz(this.context, midiHz(note.midi), 1), gate = duration * note.steps
      const vel = unit(note.velocity)
      const road = this.worldTheme?.pulse === 'road', orbit = this.worldTheme?.pulse === 'orbit'
      const accent = note.articulation === 'accent'
      for (let i = 0; i < this.bassOscs.length; i++) this.bassOscs[i].frequency.setValueAtTime(hz, at)
      this.bassFilter.frequency.setValueAtTime(clampAudioHz(this.context, 350 + this.brightness * (road ? (accent ? 1800 : 1250) : orbit ? 650 : 1900) * vel, 1), at)
      this.bassFilter.frequency.setTargetAtTime(clampAudioHz(this.context, road ? 195 : 130, 1), at, 0.09)
      if (this.themedWorld) this.bassVca.gain.cancelScheduledValues(at)
      this.bassVca.gain.setTargetAtTime(vel, at, orbit ? Math.max(0.009, Math.min(0.055, gate * 0.25)) : road ? 0.009 : 0.004)
      this.bassVca.gain.setTargetAtTime(0, at + gate * (road ? 0.94 : 0.8), road ? 0.055 : 0.03)
    }
    if (step.lead) {
      const note = step.lead, at = noteTime(note, t, duration), hz = clampAudioHz(this.context, midiHz(note.midi), 1), hold = duration * note.steps
      const vel = unit(note.velocity)
      const attack = this.themedWorld
        ? Math.max(0.008, Math.min(hold * 0.3, note.articulation === 'accent' ? 0.024 : note.articulation === 'swell' ? 0.14 : 0.06))
        : 0.16
      // A short glide (less swoop between notes) and a softer onset.
      for (let i = 0; i < this.leadOscs.length; i++) this.leadOscs[i].frequency.setTargetAtTime(hz, at, this.themedWorld ? 0.024 : 0.035)
      if (this.themedWorld) this.leadVca.gain.cancelScheduledValues(at)
      this.leadVca.gain.setTargetAtTime(vel, at, attack)
      this.leadVca.gain.setTargetAtTime(0, at + hold * 0.9, this.themedWorld ? 0.14 : 0.3)
    }
    // In the lobby the plucked string, the bell and the beeps only sound when lobbyPluck or a harp profile asks.
    const p = this.activeProfile
    const old = this.lobby ? this.lobby.pluck : 1
    if (step.pluck && old > 0 && this.pluck) {
      const { midi, velocity, steps, pan, articulation } = step.pluck
      const at = noteTime(step.pluck, t, duration)
      const sustain = 1.5 + duration * steps
      const tine = this.worldTheme?.tine
      this.pluck.port.postMessage(tine
        ? { t: at, hz: midiHz(midi), velocity, pan, sustain: sustain * tine.ring *
            (articulation === 'echo' ? 1.35 : articulation === 'accent' ? 0.82 : 1), tine, articulation }
        : { t, hz: midiHz(midi), velocity, sustain })
    }
    if (step.glass) this.glass(midiHz(step.glass.midi), t, step.glass.velocity, duration * step.glass.steps)
    if (step.brass) {
      const at = noteTime(step.brass, t, duration), hz = clampAudioHz(this.context, midiHz(step.brass.midi), 1), hold = Math.max(0.02, duration * step.brass.steps), v = unit(step.brass.velocity)
      const open = this.themedWorld ? Math.min(0.20, hold * 0.4) : 0.28
      this.brassPlug.wake(at + hold * 0.92 + 2.2)
      for (let i = 0; i < this.brassOscs.length; i++) {
        const freq = this.brassOscs[i].frequency
        freq.setValueAtTime(clampAudioHz(this.context, hz * (this.themedWorld ? 0.996 : 0.983), 1), at)
        freq.exponentialRampToValueAtTime(hz, at + (this.themedWorld ? 0.035 : 0.12))
      }
      this.brassFilter.frequency.setValueAtTime(clampAudioHz(this.context, 260, 1), at); this.brassFilter.frequency.linearRampToValueAtTime(clampAudioHz(this.context, 700 + (this.themedWorld ? 1000 : 2600) * v, 1), at + open); this.brassFilter.frequency.setTargetAtTime(clampAudioHz(this.context, 900, 1), at + open, hold * 0.7)
      this.brassVca.gain.setTargetAtTime(0.5 * v, at, 0.07); this.brassVca.gain.setTargetAtTime(0, at + hold * 0.92, 0.2)
      this.brassWaver.gain.setValueAtTime(0, at); this.brassWaver.gain.linearRampToValueAtTime(this.themedWorld ? 6 : 13, at + 1)
    }
    const bellAllowed = this.lobby ? (p ? Math.max(old, p.bellGain) : old) : 1
    if (step.bell && bellAllowed > 0) {
      const at = noteTime(step.bell, t, duration), hz = midiHz(step.bell.midi)
      const bellGain = 0.45 * step.bell.velocity * (this.lobby && p ? p.bellGain : 1)
      const side = this.convoy?.[2]?.pan ?? 0
      if (this.themedWorld || step.bell.pan !== undefined) {
        this.bellPan.pan.setTargetAtTime(Math.max(-1, Math.min(1, side + (step.bell.pan ?? 0) * 0.6)), at, 0.04)
      }
      this.bellPlug.wake(at + 28)
      for (let i = 0; i < this.bellPartials.length; i++) {
        const part = this.bellPartials[i]
        const warm = this.themedWorld && part.ratio > 1.5 ? (part.ratio > 2.1 ? 0.12 : 0.34) : 1
        part.osc.frequency.setValueAtTime(clampAudioHz(this.context, hz * part.ratio, 1), at)
        part.vca.gain.setTargetAtTime(part.level * bellGain * warm, at, this.themedWorld ? 0.018 : 0.002)
        part.vca.gain.setTargetAtTime(0, at + (this.themedWorld ? 0.055 : 0.01), part.ring * 0.45)
      }
    }
    if (step.tag) {
      const tag = this.tags[this.nextTag++ % this.tags.length], hz = clampAudioHz(this.context, midiHz(step.tag.midi), 1), v = unit(step.tag.velocity)
      this.tagPlug.wake(t + 1.5)
      tag.carrier.frequency.setValueAtTime(hz, t); tag.modulator.frequency.setValueAtTime(clampAudioHz(this.context, hz * 2, 1), t)
      tag.index.gain.setValueAtTime(hz * 2.2 * v, t); tag.index.gain.setTargetAtTime(hz * 0.1, t, 0.05)
      tag.vca.gain.setTargetAtTime(0.4 * v, t, 0.002); tag.vca.gain.setTargetAtTime(0, t + 0.02, 0.12)
    }
    if (step.beep && old > 0) {
      this.beepPlug.wake(t + duration * 1.2 + 0.2)
      const dop = Number.isFinite(this.doppler) && this.doppler > 0 ? this.doppler : 1
      this.beep.frequency.setValueAtTime(clampAudioHz(this.context, midiHz(step.beep) * dop, 1), t)
      this.beepVca.gain.setTargetAtTime(0.1, t, 0.004); this.beepVca.gain.setTargetAtTime(0, t + duration * 1.2, 0.008)
    }
    const drumsAudible = !this.themedWorld || this.lvlTargets[23] > 0
    if (step.kick && drumsAudible) {
      this.drumPlug.wake(t + 1.3)
      const orbit = this.worldTheme?.pulse === 'orbit'
      this.kick.frequency.setValueAtTime(orbit ? 69 : 120, t)
      this.kick.frequency.exponentialRampToValueAtTime(orbit ? 48 : 38, t + 0.14)
      this.kickVca.gain.setTargetAtTime(0.65 * step.kick, t, orbit ? 0.012 : 0.003)
      this.kickVca.gain.setTargetAtTime(0, t + 0.1, orbit ? 0.16 : 0.11)
      // Sidechain: pads, drone and bass dip under the kick and swell back.
      this.pump.gain.setTargetAtTime(1 - 0.4 * this.drums * step.kick, t, 0.008); this.pump.gain.setTargetAtTime(1, t + 0.08, duration * 1.2)
    }
    if (step.snare && drumsAudible) {
      this.drumPlug.wake(t + 1.4); this.drumVerbPlug.wake(t + 1.4)
      this.snareVca.gain.setTargetAtTime(0.3 * step.snare, t, 0.002); this.snareVca.gain.setTargetAtTime(0, t + 0.015, 0.04)
      this.snareBody.frequency.setValueAtTime(125, t); this.snareBody.frequency.exponentialRampToValueAtTime(62, t + 0.16)
      this.snareBodyVca.gain.setTargetAtTime(0.6 * step.snare, t, 0.003); this.snareBodyVca.gain.setTargetAtTime(0, t + 0.05, 0.12)
    }
    const hat = step.openHat ?? step.hat
    if (hat && drumsAudible && !this.themedWorld) { this.drumPlug.wake(t + (step.openHat ? 1.2 : 0.35)); this.hatVca.gain.setTargetAtTime(0.1 * hat, t, 0.001); this.hatVca.gain.setTargetAtTime(0, t + 0.008, step.openHat ? 0.11 : 0.018) }
    // A suspension resolving: only the one voice moves, and slowly enough to be heard moving.
    if (step.resolve) this.voice(step.resolve, t, 0.35)
    if (step.strings) {
      // The still arrangement places one bowed voicing at a bar entrance.
      // Give it two beats of body; late-arc rhythmic stabs keep their old gate.
      const hold = this.bowTravel ? duration * 8 : this.themedWorld ? duration * 0.85 : 0.06
      const release = this.bowTravel ? 0.21 : this.themedWorld ? 0.12 : 0.075
      this.stringPlug.wake(this.bowTravel ? t + hold + release * 6 : t + 1)
      const midis = step.strings.midi
      for (let voice = 0; voice < midis.length; voice++) {
        const hz = midiHz(midis[voice]), oscs = this.stringOscs[voice]
        for (let oi = 0; oi < oscs.length; oi++) oscs[oi].frequency.setValueAtTime(hz, t)
      }
      if (this.bowTravel) this.stringVca.gain.cancelScheduledValues(t)
      this.stringVca.gain.setTargetAtTime(0.6 * step.strings.velocity, t, this.bowTravel ? 0.11 : this.themedWorld ? 0.033 : 0.012)
      this.stringVca.gain.setTargetAtTime(0, t + hold, release)
    }
    // The breath: pads, drone and bass fall away and leave the hall ringing. The impact restores them.
    if (!this.themedWorld) {
      if (step.breath) { this.dry.gain.setTargetAtTime(0.02, t, 0.07); this.hushAt = t }
      if (step.riser) this.riser(t, duration * step.riser)
      if (step.impact) this.impact(t)
    }
  }

  /** Tune the pads, organ and halo to four chord voices, gliding over `glide` seconds. */
  private voice(pad: number[], time: number, glide: number): void {
    const count = Math.min(pad.length, this.padOscs.length)
    for (let i = 0; i < count; i++) this.chordHz[i] = clampAudioHz(this.context, midiHz(pad[i]), 1)
    this.chordHz.length = count
    this.sing(glide)
    for (let voice = 0; voice < count; voice++) {
      const hz = this.chordHz[voice]
      const oscs = this.padOscs[voice]
      for (let oi = 0; oi < oscs.length; oi++) oscs[oi].frequency.setTargetAtTime(hz, time, glide)
      this.organOscs[voice].frequency.setTargetAtTime(hz, time, glide)
      this.haloOscs[voice]?.frequency.setTargetAtTime(clampAudioHz(this.context, hz * 4, 1), time, glide)
    }
  }

  /** Give the sung choir its four parts: men on the root and fifth, women on the third and colour an octave up. */
  private sing(glide: number): void {
    const [root, third, fifth, colour] = this.chordHz
    this.choir?.port.postMessage({ notes: [root, fifth, third * 2, colour * 2], glide })
  }

  /** The endless rise. Called every frame; it only sounds while the arc is in its climb. */
  private climb(arc: Arc, now: number): void {
    const rising = arc.travel === undefined && arc.tension > 0.5 && arc.release < 0.5 && now < this.hushAt
    if (!rising && !this.riseOn && this.lvlTargets[32] === 0 && this.riseBusTau === 0.05) {
      this.riseTime = now
      return
    }
    const dt = Math.min(0.25, Math.max(0, now - this.riseTime))
    this.riseTime = now
    // Plugged in only while it climbs.
    if (rising && !this.riseOn) { for (const to of this.riseOut) this.riseBus.connect(to); this.riseOn = true }
    else if (!rising && this.riseOn && this.riseBus.gain.value < 0.001) { this.riseBus.disconnect(); this.riseOn = false }
    const riseTarget = rising ? (arc.tension - 0.5) * 0.5 * this.trim.pad : 0
    const riseTau = rising ? 0.8 : 0.05
    if (!(Math.abs(riseTarget - this.lvlTargets[32]) <= 1e-4) || riseTau !== this.riseBusTau) {
      this.lvlTargets[32] = riseTarget; this.riseBusTau = riseTau
      this.riseBus.gain.setTargetAtTime(riseTarget, now, riseTau)
    }
    if (!rising) return
    // One octave every twelve seconds, faster as the climb nears its top.
    this.risePhase = (this.risePhase + dt * (0.06 + 0.08 * arc.tension)) % 1
    const rise = this.rise, len = rise.length
    if (!len) return
    const invLen = 1 / len
    let freq = 27.5 * Math.exp(LN2 * this.risePhase)
    for (let n = 0; n < len; n++, freq *= 2) {
      const entry = rise[n]
      const place = (n + this.risePhase) * invLen
      // A partial that wraps from the top to the bottom is silent at both ends, so it can jump.
      entry.osc.frequency.setTargetAtTime(clampAudioHz(this.context, freq, 1), now, place < 0.02 ? 0.001 : 0.05)
      const s = Math.sin(Math.PI * place)
      entry.vca.gain.setTargetAtTime(0.5 * s * s, now, 0.05)
    }
  }

  /**
   * Space weather. A whistler falls from `from` to `to` Hz over about a second; a chorus is a
   * handful of quick rising chirps. `place` is -1..1 across the stereo field.
   */
  whistler(time: number, from: number, to: number, seconds: number, place: number, level = 1): void {
    const dur = Number.isFinite(seconds) && seconds > 0.05 ? seconds : 0.05
    const pan = Number.isFinite(place) ? Math.max(-1, Math.min(1, place)) : 0
    const lvl = Number.isFinite(level) && level >= 0 ? level : 0
    this.weatherPlug.wake(time + dur * 2.5 + 0.2)
    this.sweepPan.pan.setValueAtTime(pan, time)
    this.sweep.frequency.setValueAtTime(clampAudioHz(this.context, from, 1), time)
    this.sweep.frequency.exponentialRampToValueAtTime(clampAudioHz(this.context, to, 1), time + dur)
    this.sweepVca.gain.setTargetAtTime(0.4 * lvl, time, dur * 0.12); this.sweepVca.gain.setTargetAtTime(0, time + dur * 0.6, dur * 0.15)
  }
  chorus(time: number, chirps: number, place: number): void {
    const count = Number.isFinite(chirps) && chirps > 0 ? Math.min(12, Math.floor(chirps)) : 0
    if (!count) return
    const pan = Number.isFinite(place) ? Math.max(-1, Math.min(1, place)) : 0
    this.weatherPlug.wake(time + count * 0.19 + 0.6)
    for (let n = 0; n < count; n++) {
      const at = time + n * 0.19, from = 1400 + 300 * (n % 3)
      this.sweepPan.pan.setValueAtTime(pan, at)
      this.sweep.frequency.setValueAtTime(clampAudioHz(this.context, from, 1), at)
      this.sweep.frequency.exponentialRampToValueAtTime(clampAudioHz(this.context, from * 2.1, 1), at + 0.14)
      this.sweepVca.gain.setTargetAtTime(0.28, at, 0.015); this.sweepVca.gain.setTargetAtTime(0, at + 0.09, 0.02)
    }
  }

  /** A low brass hit on the current bass note. */
  braam(time: number = this.context.currentTime + 0.02, strength = 1): void {
    if (this.disposed || !Number.isFinite(time)) return
    const safeStrength = Number.isFinite(strength) && strength >= 0 ? strength : 1
    for (let n = 0; n < this.braamOscs.length; n++) this.braamOscs[n].frequency.setValueAtTime(clampAudioHz(this.context, this.rootHz * BRAAM_RATIOS[n], 1), time)
    this.braamFilter.frequency.setValueAtTime(clampAudioHz(this.context, 140, 1), time); this.braamFilter.frequency.linearRampToValueAtTime(clampAudioHz(this.context, 1200, 1), time + 0.22); this.braamFilter.frequency.setTargetAtTime(clampAudioHz(this.context, 220, 1), time + 0.22, 0.5)
    if (this.braamUntil < 0) for (const to of this.braamOut) this.braamVca.connect(to)
    this.braamUntil = time + 5
    this.braamVca.gain.setTargetAtTime(0.4 * safeStrength * this.trim.brass, time, 0.035); this.braamVca.gain.setTargetAtTime(0, time + 0.9, 0.45)
  }

  /** A noise swell that rises for `seconds` and is cut dead where the next section lands. */
  riser(time: number, seconds: number): void {
    if (this.disposed || !Number.isFinite(time)) return
    const dur = Number.isFinite(seconds) && seconds > 0.02 ? seconds : 0.02
    this.riserPlug.wake(time + dur + 0.4)
    this.riserFilter.frequency.setValueAtTime(clampAudioHz(this.context, 350, 1), time); this.riserFilter.frequency.exponentialRampToValueAtTime(clampAudioHz(this.context, 7000, 1), time + dur)
    this.riserVca.gain.setValueAtTime(0.0001, time); this.riserVca.gain.exponentialRampToValueAtTime(0.22, time + dur)
    this.riserVca.gain.setTargetAtTime(0, time + dur, 0.02)
  }

  /** A sub drop and a crash. Also used directly for a capture or a win. */
  impact(time: number = this.context.currentTime + 0.02, strength = 1): void {
    if (this.disposed || !Number.isFinite(time)) return
    const safeStrength = Number.isFinite(strength) && strength >= 0 ? strength : 1
    this.boomPlug.wake(time + 5.5); this.crashPlug.wake(time + 6.5)
    this.boom.frequency.setValueAtTime(95, time); this.boom.frequency.exponentialRampToValueAtTime(33, time + 0.9)
    this.pump.gain.setTargetAtTime(1, time, 0.01); this.dry.gain.setTargetAtTime(0.46, time, 0.004); this.hushAt = Infinity
    this.boomVca.gain.setTargetAtTime(0.5 * safeStrength, time, 0.004); this.boomVca.gain.setTargetAtTime(0, time + 0.15, 0.5)
    this.crashVca.gain.setTargetAtTime(0.2 * safeStrength, time, 0.003); this.crashVca.gain.setTargetAtTime(0, time + 0.03, 0.6)
  }

  /**
   * A glass tone, the lobby's celestial voice: a sine, its octave and a faint twelfth, with a
   * second sine 6 cents sharp so the pair beats slowly. It swells in over 1.2 s and falls over
   * about `seconds`, mostly into the hall and the shimmer: no attack transient, nothing nasal.
   * Built per note and released when it ends; the lobby asks for one every few seconds.
   */
  private glass(hz: number, t: number, velocity: number, seconds: number): void {
    if (this.disposed || !Number.isFinite(hz) || hz <= 0) return
    const dur = Number.isFinite(seconds) && seconds > 0.05 ? seconds : 0.05
    const vel = unit(velocity)
    const c = this.context, vca = c.createGain(), attack = 1.2, end = t + attack + dur * 1.5
    vca.gain.setValueAtTime(0, t); vca.gain.linearRampToValueAtTime(0.32 * vel, t + attack); vca.gain.setTargetAtTime(0, t + attack, dur / 4)
    vca.connect(this.glassBus)
    const partials = GLASS_PARTIALS
    const oscs: OscillatorNode[] = [], gains: GainNode[] = []
    let playing = partials.length
    let cleaned = false
    const stop = () => {
      if (cleaned) return
      cleaned = true
      this.activeGlass.delete(stop)
      for (let i = 0; i < oscs.length; i++) {
        oscs[i].onended = null
        try { oscs[i].stop() } catch { /* already stopped */ }
        oscs[i].disconnect()
        gains[i].disconnect()
      }
      vca.disconnect()
    }
    this.activeGlass.add(stop)
    for (let i = 0; i < partials.length; i++) {
      const [ratio, level, cents] = partials[i]
      const o = c.createOscillator(), g = c.createGain()
      o.frequency.value = clampAudioHz(c, hz * ratio, 1); o.detune.value = cents; g.gain.value = level
      o.connect(g).connect(vca); o.start(t); o.stop(end)
      oscs.push(o); gains.push(g)
      // Released on the audio clock's own schedule, so an offline render is never cut short.
      o.onended = () => {
        if (cleaned) return
        o.disconnect(); g.disconnect()
        if (--playing === 0) { cleaned = true; this.activeGlass.delete(stop); vca.disconnect() }
      }
    }
  }

  /**
   * The score arriving with the lobby's Big Bang, when a tap began it (src/ui/TapToBegin.ts):
   * a swell through the squeeze from `start`, then on the pop a sub drop, a crash and a brass
   * hit, with the pads, drone and bass held back until that moment and blooming with it.
   */
  bang(start: number, pop: number, smooth = false): void {
    if (this.disposed || !Number.isFinite(start) || !Number.isFinite(pop)) return
    if (smooth) {
      // The warm lobby can already be audible. Keep its current gains continuous
      // and reach the same opening levels by the scheduled start of the riser.
      if (this.parked) { this.out.connect(this.output); this.parked = false }
      this.parkAt = Infinity
      const now = this.context.currentTime
      holdGain(this.out.gain, now); holdGain(this.pump.gain, now)
      this.out.gain.linearRampToValueAtTime(1, start)
      this.pump.gain.linearRampToValueAtTime(0, start)
    } else {
      // Full level from the swell's first instant: setLevel's ease would choke its first frame.
      this.setLevel(1, 0.05); this.out.gain.cancelScheduledValues(start); this.out.gain.setValueAtTime(1, start)
      this.pump.gain.cancelScheduledValues(start); this.pump.gain.setValueAtTime(0, start)
    }
    this.riser(start, Math.max(0.05, pop - start))
    // The riser climbs from silence and is not heard for its first 0.1 s. Here its onset is the
    // tap's answer, so it starts soft but audible (about 10 dB under its peak), on the first frame.
    this.riserVca.gain.cancelScheduledValues(start); this.riserVca.gain.setValueAtTime(0.06, start)
    this.riserVca.gain.exponentialRampToValueAtTime(0.22, start + Math.max(0.05, pop - start)); this.riserVca.gain.setTargetAtTime(0, start + Math.max(0.05, pop - start), 0.02)
    this.impact(pop); this.braam(pop, 0.7)
  }

  /**
   * How much of the small-speaker harmonics to mix in, 0 to 1 (#842). 0 unplugs them. The kick's
   * copy is set a little under the bass's: its attack already clicks.
   */
  setSmallSpeaker(amount: number, now: number): void {
    const next = Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 0
    if (next === this.smallAmount || this.disposed) return
    const was = this.smallAmount; this.smallAmount = next
    if (was === 0) this.smallThump.frequency.setTargetAtTime(thumpHz(this.rootHz), now, 0.05)
    for (let i = 0; i < this.smallTaps.length; i++) {
      const [level, to, full] = this.smallTaps[i]
      if (was === 0) level.connect(to)
      level.gain.setTargetAtTime(next * full, now, 0.05)
      if (next === 0) { level.gain.cancelScheduledValues(now); level.gain.value = 0; try { level.disconnect(to) } catch { /* already unplugged */ } }
    }
  }
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.resetDescent()
    for (const stop of [...this.activeGlass]) stop()
    for (let i = 0; i < this.sources.length; i++) { try { this.sources[i].stop() } catch { /* never started in a closed context */ } }
    for (let i = 0; i < this.nodes.length; i++) this.nodes[i].disconnect()
  }
}
