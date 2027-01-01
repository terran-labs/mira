/**
 * The landmark sings: a quiet sustained chord at the world's great landmark
 * (src/world/terrain/MonumentSystem.ts), entirely synthesised. First heard faintly a few hundred
 * metres out, it opens up, louder and brighter, as you come in, and it answers a player moving
 * near or through it with a swell and a fluttering overtone shimmer, while its inlay light
 * brightens with the same swell (src/world/terrain/landmarkResonance.ts).
 *
 * The chord: four tones in a biome's own interval set (LANDMARK_MODES), rooted a few semitones
 * either side of the biome's own pitch and voiced by the landmark's seed, so each world's
 * landmark has its own chord. Each tone is two sines a fraction of a hertz apart, so it beats
 * slowly and never sits still, and the whole chord breathes in step with the inlay's existing
 * slow breath (BREATH_RATE). No recordings, no audio files.
 *
 * Graph, built once when the audio context is unlocked by a gesture, driven only by AudioParam
 * targets afterwards (nothing is rebuilt per frame; a new world retunes the oscillators):
 *
 *   4 tones x 2 sines -> tone weights -> lowpass -> body ---------------+- stereo pan -> output
 *   3 overtone sines  -> weights ----------------------> shimmer -------+
 *   flutter sine (4.3 Hz) -> depth -> shimmer.gain
 *   struck notes, a short buffer each -> force -> lowpass -> tune ------+   (#939, none when alone)
 *
 * The chorus (`world.landmarkChorus`): each extra person gathered at the landmark adds struck
 * notes of one shared tune (src/world/terrain/landmarkTune.ts) on the chord's own pitches, high
 * enough for a phone speaker. A note is a knock on stone that opens into a ring and dies away. It
 * starts only in a frame where the landmark's light has started it too. The tune sits beside the
 * chord's gain and not under it, so the sanctuary's pillar does not multiply it, and it is silent
 * in a vacuum.
 *
 * The chord and thunder follow World volume, master volume, mute and the underwater lowpass.
 * Silent when `world.monumentEffect` is 0, outside the game (the
 * lobby), and when the landmark is out of range.
 */
import { nearestImage } from '../../shared/wrap'
import { BREATH_RATE, type LandmarkResonance } from '../world/terrain/landmarkResonance'
import { landmarkTune, TUNE_TOP } from '../world/terrain/landmarkTune'
import { monumentPhenomena } from '../../shared/previewParams'
import { sanctuaryVisit } from '../world/terrain/sanctuaryVisit'
import { IdlePlug, unit } from './Engine'
import { clampAudioHz } from './nyquist'
import { landmarkAnswer, landmarkRange, landmarkVolume } from './params'

/**
 * Each biome's chord, as ratios to its root, low to high (indices are `terrain.look`):
 * 0 Volcanic dark minor tenth, 1 Desert open fourths, 2 Alpine add-nine, 3 Archipelago lydian,
 * 4 Ice stacked fifths, 5 Obsidian minor seventh, 6 Badlands harmonic seventh, 7 Moon bare
 * fifths and octaves, 8 Mire dorian sixth, 9 Ares IV a hollow fifth under a major ninth and a flat seventh.
 */
export const LANDMARK_MODES: readonly (readonly [number, number, number, number])[] = [
  [1, 3 / 2, 2, 12 / 5],
  [1, 4 / 3, 2, 8 / 3],
  [1, 3 / 2, 9 / 4, 3],
  [1, 3 / 2, 15 / 8, 45 / 16],
  [1, 3 / 2, 9 / 4, 27 / 8],
  [1, 3 / 2, 12 / 5, 18 / 5],
  [1, 2, 3, 7 / 2],
  [1, 3 / 2, 2, 3],
  [1, 3 / 2, 12 / 5, 10 / 3],
  [1, 3 / 2, 9 / 4, 7 / 2],
]
/** Each biome's own root (Hz): F2, A2, C3, D3, E3, F#2, G2, Bb2, E2, D2. */
const ROOTS = [87.31, 110, 130.81, 146.83, 164.81, 92.5, 98, 116.54, 82.41, 73.42]
/** Tone weights, low to high, and the shimmer's weights. */
const WEIGHTS = [1, 0.7, 0.5, 0.38]
const SHIMMER_WEIGHTS = [0.6, 0.45, 0.35]
/** Peak of the summed tones is 1 with these per-sine gains. */
const TONE_NORM = 1 / (2 * WEIGHTS.reduce((a, b) => a + b, 0))
/** Level of the chord on the World ambience bus at the core, at rest, at volume 1. */
const BASE = 0.15
/** dB the chord is down at the edge of its range before the last fade. */
const EDGE_DB = 22
const EDGE_DECAY = (-EDGE_DB / 20) * Math.LN10
/** The octave the tune is folded into, and the pitch none of its notes passes: higher ones sound like a telephone. */
const TUNE_LOW = 261
const TUNE_HIGH = 1050
/** Seconds between a note's place in the room's time and its sound: a slow frame is made up within it, so the rhythm stays even. */
const TUNE_LEAD = 0.035
/** Samples a second in a note's buffer. */
const NOTE_RATE = 24000
const INV_FADE_BAND = 1 / 0.3
const INV_PAN_SPAN = 1 / 26

function hash(n: number): number {
  let h = Math.imul((n | 0) + 0x9e3779b9, 0x45d9f3b)
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

export interface LandmarkChord {
  /** The four tones (Hz), low to high as voiced. */
  tones: number[]
  /** Hz between each tone's two sines: the slow beat that keeps it alive. */
  beats: number[]
  /** The overtone shimmer (Hz). */
  shimmer: number[]
  /** The tune's pitches (Hz), by degree from 0 to TUNE_TOP. */
  tune: number[]
}

/** The chord's own notes laid out upwards from TUNE_LOW: any two of them belong together. */
function tunePitches(tones: readonly number[]): number[] {
  const scale: number[] = []
  for (const tone of tones) {
    let hz = tone
    while (hz >= TUNE_LOW * 2) hz /= 2
    while (hz < TUNE_LOW) hz *= 2
    if (!scale.some(known => Math.abs(known / hz - 1) < 0.01)) scale.push(hz)
  }
  scale.sort((a, b) => a - b)
  return Array.from({ length: TUNE_TOP + 1 }, (_, degree) => {
    let hz = scale[degree % scale.length] * 2 ** Math.floor(degree / scale.length)
    while (hz > TUNE_HIGH) hz /= 2
    return hz
  })
}

/**
 * One struck note: a soft knock of stone first, then the ring opening out of it over some 20 ms and
 * dying completely. Each partial is turned and shrunk a little per sample, which costs no sine per
 * sample, so a phone makes one between two frames.
 */
export function stoneImpulse(hz: number): Float32Array<ArrayBuffer> {
  const pcm = new Float32Array(Math.round(NOTE_RATE * 1.7))
  // High notes ring shorter and softer, as on a real stone.
  const high = Math.min(1, Math.sqrt(420 / hz))
  const partial = (ratio: number, level: number, tail: number, rise: number) => {
    const turn = 2 * Math.PI * hz * ratio / NOTE_RATE, fade = Math.exp(-1 / (NOTE_RATE * tail)), open = Math.exp(-1 / (NOTE_RATE * rise))
    const c = Math.cos(turn) * fade, s = Math.sin(turn) * fade
    let x = level, y = 0, shut = 1
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] += y * (1 - shut)
      const next = x * c - y * s
      y = x * s + y * c; x = next; shut *= open
    }
  }
  // They open more slowly too: a high note that starts at once sounds like a message arriving.
  const ease = 1 / (high * high)
  partial(1, 0.8 * high, 0.45 * high, 0.014 * ease)
  partial(2, 0.2 * high, 0.2 * high, 0.01 * ease)
  partial(3.93, 0.05 * high, 0.05, 0.004)
  // The knock: two tones of the block itself and a puff of grit, gone in a few hundredths of a second.
  partial(Math.max(1, 540 / hz) * 1.37, 0.17, 0.014, 0.0012)
  let seed = Math.round(hz * 97) | 0, grit = 0, loud = 0.5
  const gone = Math.exp(-1 / (NOTE_RATE * 0.009))
  for (let i = 0; i < NOTE_RATE * 0.07; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) | 0
    grit += 0.3 * (seed / 2147483648 - grit)
    pcm[i] += grit * loud * Math.min(1, i / 24)
    loud *= gone
  }
  for (let i = 0; i < 480; i++) pcm[pcm.length - 1 - i] *= i / 480
  return pcm
}

/** The chord of a landmark of biome `kind` with seed `seed`. Always finite and audible. */
export function landmarkChord(kind: number, seed: number): LandmarkChord {
  const k = Number.isFinite(kind) ? Math.min(LANDMARK_MODES.length - 1, Math.max(0, Math.round(kind))) : 0
  const s = Number.isFinite(seed) ? seed : 0
  const shift = Math.floor(hash(s) * 5) - 2
  const root = ROOTS[k] * 2 ** (shift / 12)
  const mode = LANDMARK_MODES[k]
  // Half the landmarks lift their second tone an octave: the same chord, voiced wider.
  const t1 = root * mode[1] * (hash(s + 1) < 0.5 ? 2 : 1)
  const t2 = root * mode[2]
  const t3 = root * mode[3]
  const tones = [root * mode[0], t1, t2, t3]
  const beats = [
    0.12 + 0.3 * hash(s + 2),
    0.12 + 0.3 * hash(s + 3),
    0.12 + 0.3 * hash(s + 4),
    0.12 + 0.3 * hash(s + 5),
  ]
  const shimmer = [t1 * 4, t2 * 4, t3 * 3]
  return { tones, beats, shimmer, tune: tunePitches(tones) }
}

/**
 * Loudness 0..1 at `distance` metres for a chord heard from `range` metres: falling a steady
 * EDGE_DB across the range (so it opens up evenly as you come in), with a last soft fade to
 * silence over its outer third.
 */
export function landmarkLevel(distance: number, range: number): number {
  const r = Math.max(1, Number.isFinite(range) ? range : 360)
  const t = (Number.isFinite(distance) ? Math.max(0, distance) : Infinity) / r
  if (!(t < 1)) return 0
  const fade = Math.min(1, (1 - t) * INV_FADE_BAND)
  return Math.exp(EDGE_DECAY * t) * fade * fade * (3 - 2 * fade)
}

export interface LandmarkMix {
  /** The chord's gain. */
  gain: number
  /** Its lowpass cutoff, Hz: dull far away, open close in and when it answers. */
  cutoff: number
  /** The overtone shimmer's gain. */
  shimmer: number
  /** Stereo pan, -0.6..0.6, centred as you reach the core. */
  pan: number
}

/**
 * What the chord should do for the shared state, the listener at (lx, ly, lz) with right
 * vector `right`, and the settings. Pure and always finite.
 */
export function landmarkMix(
  s: LandmarkResonance,
  lx: number, ly: number, lz: number,
  right: { x: number; y: number; z: number },
  enabled: boolean,
  volume: number = landmarkVolume.value, range: number = landmarkRange.value, answer: number = landmarkAnswer.value,
  out: LandmarkMix = { gain: 0, cutoff: 420, shimmer: 0, pan: 0 },
  worldSize = 0,
): LandmarkMix {
  const effect = Number.isFinite(s.effect) ? Math.max(0, Math.min(2, s.effect)) : 0
  if (!enabled || !s.active || !(effect > 0) || !Number.isFinite(lx) || !Number.isFinite(ly) || !Number.isFinite(lz)) { out.gain = 0; out.cutoff = 420; out.shimmer = 0; out.pan = 0; return out }
  const sx = worldSize > 0 && Number.isFinite(s.x) ? nearestImage(s.x, lx, worldSize) : s.x
  const sz = worldSize > 0 && Number.isFinite(s.z) ? nearestImage(s.z, lz, worldSize) : s.z
  const dx = sx - lx, dy = s.y - ly, dz = sz - lz
  const dSq = dx * dx + dy * dy + dz * dz
  const r = Math.max(1, Number.isFinite(range) ? range : 360)
  const sw = Math.min(1.5, unit(s.swell) * Math.max(0, Math.min(2, Number.isFinite(answer) ? answer : 0)) * effect)
  if (!(dSq < r * r)) {
    const distance = Math.sqrt(dSq)
    const side = distance > 1e-3 ? (dx * right.x + dy * right.y + dz * right.z) / distance : 0
    out.gain = 0
    out.cutoff = 420 + 1600 * sw
    out.shimmer = 0
    out.pan = Math.max(-0.6, Math.min(0.6, 0.6 * (Number.isFinite(side) ? side : 0) * unit((distance - 4) * INV_PAN_SPAN)))
    return out
  }
  const distance = Math.sqrt(dSq)
  const open = landmarkLevel(distance, r)
  const level = Math.max(0, Math.min(2, Number.isFinite(volume) ? volume : 0)) * Math.min(1, effect)
  const side = distance > 1e-3 ? (dx * right.x + dy * right.y + dz * right.z) / distance : 0
  const pan = Math.max(-0.6, Math.min(0.6, 0.6 * (Number.isFinite(side) ? side : 0) * unit((distance - 4) * INV_PAN_SPAN)))
  if (open === 0) {
    out.gain = 0
    out.cutoff = 420 + 1600 * sw
    out.shimmer = 0
    out.pan = pan
    return out
  }
  const breath = 0.86 + 0.14 * Math.sin((Number.isFinite(s.clock) ? s.clock : 0) * BREATH_RATE)
  out.gain = BASE * level * open * breath * (1 + 0.9 * sw)
  out.cutoff = 420 + 1400 * open * Math.sqrt(open) + 1600 * sw
  out.shimmer = sw > 0 ? BASE * 0.5 * level * open * sw * Math.sqrt(sw) : 0
  out.pan = pan
  return out
}

/**
 * How loud the tune is. `baseGain` is the chord's own gain from `landmarkMix`, before the sanctuary;
 * `finalGain` is the chord's gain after the pillar has multiplied it, and the tune makes room for
 * that. `transmission` is the air's (0 in a vacuum, where the chorus is light only). Pure and finite.
 */
export function landmarkTuneGain(baseGain: number, finalGain: number, transmission: number): number {
  const base = Number.isFinite(baseGain) && baseGain > 0 ? baseGain : 0
  const air = Number.isFinite(transmission) ? Math.max(0, Math.min(1, transmission)) : 0
  return base * air * (Number.isFinite(finalGain) && finalGain > base ? base / finalGain : 1)
}

/** The sharp attack dies away before the lower, slower second peak. */
export function scheduleSanctuaryThunder(gain: AudioParam, now: number) {
  gain.cancelScheduledValues(now)
  gain.setValueAtTime(0.001, now)
  gain.exponentialRampToValueAtTime(0.14, now + 0.008)
  gain.exponentialRampToValueAtTime(0.012, now + 0.09)
  gain.exponentialRampToValueAtTime(0.072, now + 0.26)
  gain.exponentialRampToValueAtTime(0.0001, now + 2.4)
  gain.linearRampToValueAtTime(0, now + 2.45)
}

export class LandmarkVoice {
  private readonly nodes: AudioNode[] = []
  private readonly sources: OscillatorNode[] = []
  private readonly tones: OscillatorNode[] = []
  private readonly sparkles: OscillatorNode[] = []
  /** The tune (#939): its level, its lowpass, a buffer for each pitch and the notes still ringing. */
  private readonly tuneGain: GainNode
  private readonly tuneFilter: BiquadFilterNode
  private readonly stones = new Map<number, AudioBuffer>()
  private readonly ringing = new Set<AudioBufferSourceNode>()
  private pitches: readonly number[] = []
  private lastTune = 0
  private readonly filter: BiquadFilterNode
  private readonly body: GainNode
  private readonly shimmer: GainNode
  private readonly flutter: GainNode
  private readonly pan: StereoPannerNode
  private readonly outputPlug: IdlePlug
  private thunder: GainNode | null = null
  private thunderLevel?: GainNode
  private thunderUntil = 0
  private lastThunderLevel = NaN
  private striking = false
  private readonly right = { x: 1, y: 0, z: 0 }
  private chordKind = NaN
  private chordSeed = NaN
  private chordInit = false
  private lastGain = NaN
  private lastCutoff = NaN
  private lastShimmer = NaN
  private lastPan = NaN
  private disposed = false
  /** The last mix, for diagnostics and the offline render. */
  last: LandmarkMix = { gain: 0, cutoff: 420, shimmer: 0, pan: 0 }

  constructor(private readonly context: BaseAudioContext, output: AudioNode) {
    const own = <T extends AudioNode>(node: T): T => { this.nodes.push(node); return node }
    const osc = (hz: number): OscillatorNode => {
      const o = own(context.createOscillator()); o.type = 'sine'; o.frequency.value = hz
      this.sources.push(o); return o
    }
    this.filter = own(context.createBiquadFilter()); this.filter.type = 'lowpass'; this.filter.Q.value = 0.5; this.filter.frequency.value = 420
    this.body = own(context.createGain()); this.body.gain.value = 0
    this.shimmer = own(context.createGain()); this.shimmer.gain.value = 0
    this.flutter = own(context.createGain()); this.flutter.gain.value = 0
    this.pan = own(context.createStereoPanner())
    if (monumentPhenomena.value) {
      this.thunder = own(context.createGain())
      this.thunder.gain.value = 0
      for (const hz of [37, 43, 59, 83, 139]) {
        const rumble = osc(hz)
        rumble.type = hz > 100 ? 'sawtooth' : 'triangle'
        rumble.connect(this.thunder)
      }
    }
    const chord = landmarkChord(0, 0)
    for (let i = 0; i < 4; i++) {
      const weight = own(context.createGain()); weight.gain.value = WEIGHTS[i] * TONE_NORM
      for (let j = 0; j < 2; j++) { const o = osc(chord.tones[i]); o.connect(weight); this.tones.push(o) }
      weight.connect(this.filter)
    }
    for (let i = 0; i < 3; i++) {
      const weight = own(context.createGain()); weight.gain.value = SHIMMER_WEIGHTS[i] / 1.4
      const o = osc(chord.shimmer[i]); o.connect(weight).connect(this.shimmer); this.sparkles.push(o)
    }
    const wobble = osc(4.3)
    wobble.connect(this.flutter).connect(this.shimmer.gain)
    this.filter.connect(this.body).connect(this.pan)
    this.shimmer.connect(this.pan)
    // The tune (#939): its notes are made when somebody gathers.
    this.tuneFilter = own(context.createBiquadFilter()); this.tuneFilter.type = 'lowpass'; this.tuneFilter.Q.value = 0.5; this.tuneFilter.frequency.value = 420
    this.tuneGain = own(context.createGain()); this.tuneGain.gain.value = 0
    this.tuneFilter.connect(this.tuneGain).connect(this.pan)
    this.outputPlug = new IdlePlug(this.pan, output, 2.6)
    this.tune(chord, true)
    for (const o of this.sources) o.start()
  }

  get nodeCount(): number { return this.disposed ? 0 : this.nodes.length + 2 * this.ringing.size }

  /** Retune to a chord: on a new world, never per frame. */
  private tune(chord: LandmarkChord, now: boolean): void {
    const t = this.context.currentTime
    const set = (p: AudioParam, hz: number) => { if (now) p.value = hz; else p.setTargetAtTime(hz, t, 0.08) }
    for (let i = 0; i < 4; i++) {
      set(this.tones[i * 2].frequency, chord.tones[i] + chord.beats[i] / 2)
      set(this.tones[i * 2 + 1].frequency, chord.tones[i] - chord.beats[i] / 2)
    }
    for (let i = 0; i < 3; i++) set(this.sparkles[i].frequency, chord.shimmer[i] * (1 + (i - 1) * 0.0015))
    this.pitches = chord.tune
    this.stones.clear()
  }

  /**
   * Once per rendered frame with the shared landmark state, the listener's world position and
   * its rotation, and whether the game is in play (false in the lobby).
   */
  update(s: LandmarkResonance, position: { x: number; y: number; z: number }, rotation: { x: number; y: number; z: number; w: number }, enabled: boolean, knownNow?: number, worldLevel = 1, transmission = 1, worldSize = 0): LandmarkMix {
    if (this.disposed) return this.last
    const now = knownNow ?? this.context.currentTime
    if (!Number.isFinite(now)) return this.last
    const safeWorldLevel = Number.isFinite(worldLevel) ? Math.max(0, Math.min(4, worldLevel)) : 0
    const safeTransmission = Number.isFinite(transmission) ? Math.max(0, Math.min(2, transmission)) : 1
    if (this.thunderLevel && now >= this.thunderUntil) this.disconnectThunder()
    const visit = sanctuaryVisit
    const phenomena = monumentPhenomena.value
    if ((!s.active || !enabled) && this.lastGain === 0 && this.lastShimmer === 0 && !this.thunderLevel && !this.striking && !(phenomena && (visit.effect === 3 || visit.effect === 5 || visit.charge > 0))) {
      this.last.gain = 0; this.last.cutoff = 420; this.last.shimmer = 0; this.last.pan = 0
      if (this.outputPlug.connected) this.outputPlug.step(0, knownNow ?? this.context.currentTime)
      return this.last
    }
    if (s.active && (!this.chordInit || s.kind !== this.chordKind || s.seed !== this.chordSeed)) {
      // A first chord is set while silent; a later one glides, under a gain that is falling anyway.
      this.tune(landmarkChord(s.kind, s.seed), !this.chordInit)
      this.chordKind = s.kind; this.chordSeed = s.seed; this.chordInit = true
    }
    const q = rotation
    this.right.x = 1 - 2 * (q.y * q.y + q.z * q.z)
    this.right.y = 2 * (q.x * q.y + q.w * q.z)
    this.right.z = 2 * (q.x * q.z - q.w * q.y)
    const mix = landmarkMix(s, position.x, position.y, position.z, this.right, enabled, undefined, undefined, undefined, this.last, worldSize)
    const soloGain = mix.gain
    const strike = Boolean(enabled && phenomena && visit.effect === 3 && visit.elapsed < 0.5)
    if (strike && !this.striking && this.thunder) {
      if (!this.thunderLevel) {
        this.thunderLevel = this.context.createGain()
        this.thunder.connect(this.thunderLevel).connect(this.pan)
      }
      this.thunderLevel.gain.value = this.lastThunderLevel = safeWorldLevel * safeTransmission
      this.thunderUntil = now + 2.45
      scheduleSanctuaryThunder(this.thunder.gain, now)
    }
    const thunderLevel = enabled ? safeWorldLevel * safeTransmission : 0
    if (this.thunderLevel && this.lastThunderLevel !== thunderLevel) {
      this.lastThunderLevel = thunderLevel
      this.thunderLevel.gain.setTargetAtTime(thunderLevel, now, .03)
    }
    this.striking = strike
    const charge = phenomena && Number.isFinite(visit.charge) && visit.charge > 0 ? visit.charge : 0
    if (charge > 0) {
      mix.cutoff *= 1 + charge
      mix.shimmer *= 1 + charge
    }
    if (phenomena && visit.effect === 5) {
      const strength = Number.isFinite(visit.strength) && visit.strength > 0 ? visit.strength : 0
      mix.gain *= 1 + strength
      mix.shimmer *= 1 + 3 * strength
    }
    // The tune makes room for the sanctuary's pillar, and is silent in a vacuum.
    const tuneLevel = s.chorus > 1 || this.ringing.size ? landmarkTuneGain(soloGain, mix.gain, safeTransmission) * safeWorldLevel : 0
    mix.gain *= safeWorldLevel
    mix.shimmer *= safeWorldLevel
    const cutoffHz = clampAudioHz(this.context, mix.cutoff, 1)
    mix.cutoff = cutoffHz
    const audible = mix.gain > 1e-4 || this.lastGain > 1e-4 || mix.shimmer > 1e-4 || this.lastShimmer > 1e-4 || this.striking
    this.outputPlug.step(mix.gain + mix.shimmer + tuneLevel + (this.striking ? 1 : 0), now)
    this.play(s, tuneLevel, now)
    if (!(Math.abs(mix.gain - this.lastGain) <= 1e-4)) { this.lastGain = mix.gain; this.body.gain.setTargetAtTime(mix.gain, now, 0.25) }
    if (!(Math.abs(mix.shimmer - this.lastShimmer) <= 1e-4)) {
      this.lastShimmer = mix.shimmer
      this.shimmer.gain.setTargetAtTime(mix.shimmer, now, 0.2)
      this.flutter.gain.setTargetAtTime(mix.shimmer * 0.35, now, 0.2)
    }
    if (audible) {
      if (!(Math.abs(cutoffHz - this.lastCutoff) <= 0.5)) {
        this.lastCutoff = cutoffHz
        this.filter.frequency.setTargetAtTime(cutoffHz, now, 0.3)
        this.tuneFilter.frequency.setTargetAtTime(cutoffHz, now, 0.3)
      }
      if (!(Math.abs(mix.pan - this.lastPan) <= 1e-3)) { this.lastPan = mix.pan; this.pan.pan.setTargetAtTime(mix.pan, now, 0.3) }
    }
    return mix
  }

  /** Follow the tune's level and strike what the landmark's light has struck in this frame (landmarkTune.ts). */
  private play(s: LandmarkResonance, level: number, now: number): void {
    if (Math.abs(level - this.lastTune) > 1e-4 || (level === 0 && this.lastTune !== 0)) {
      this.lastTune = level
      this.tuneGain.gain.setTargetAtTime(level, now, 0.12)
    }
    if (!(level > 0) || !(s.chorus > 1)) return
    // One pitch a frame is made ahead of its note, from the moment somebody has company.
    for (let i = 0; i < this.pitches.length; i++) {
      const hz = this.pitches[i]
      if (this.stones.has(hz)) continue
      const pcm = stoneImpulse(hz), stone = this.context.createBuffer(1, pcm.length, NOTE_RATE)
      stone.getChannelData(0).set(pcm)
      this.stones.set(hz, stone)
      break
    }
    const tune = landmarkTune
    for (let i = 0; i < tune.struck; i++) {
      const { degree, force } = tune.notes[i], buffer = this.stones.get(this.pitches[degree])
      if (!buffer || !(force > 0)) continue
      const note = this.context.createBufferSource(), strength = this.context.createGain()
      note.buffer = buffer; strength.gain.value = force
      note.connect(strength).connect(this.tuneFilter)
      note.onended = () => { this.ringing.delete(note); note.disconnect(); strength.disconnect() }
      this.ringing.add(note)
      note.start(now + Math.max(0, TUNE_LEAD - tune.late))
    }
  }

  private disconnectThunder(): void {
    this.thunder?.disconnect()
    this.thunderLevel?.disconnect()
    this.thunderLevel = undefined
  }

  /** Stop and release every node. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.disconnectThunder()
    for (let i = 0; i < this.sources.length; i++) { try { this.sources[i].stop() } catch { /* never started */ } }
    for (const stone of this.ringing) stone.stop()
    this.ringing.clear()
    for (let i = 0; i < this.nodes.length; i++) this.nodes[i].disconnect()
    this.nodes.length = 0
  }
}
