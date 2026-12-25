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
 *   chorus voices two and three, 2 sines each -> gains -> lowpass ------+   (#939, silent at
 *   chorus overtone sine -> gain <- depth <- flutter sine (5.1 Hz) -----+    zero gain when alone)
 *
 * The chorus (`world.landmarkChorus`): each extra person gathered at the landmark fades in one
 * more voice, every one an octave doubling of a tone the chord already sings, at or above the
 * chord so a phone speaker can play it. Its voices sit beside the chord's gain and not under it,
 * so the sanctuary's pillar does not multiply them, and they are silent in a vacuum.
 *
 * The chord and thunder follow World volume, master volume, mute and the underwater lowpass.
 * Silent when `world.monumentEffect` is 0, outside the game (the
 * lobby), and when the landmark is out of range.
 */
import { nearestImage } from '../../shared/wrap'
import { BREATH_RATE, chorusVoice, type LandmarkResonance } from '../world/terrain/landmarkResonance'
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
/**
 * The chorus voices' levels as shares of the chord's own gain: voice two, voice three, overtone.
 * They sum to what CHORUS_CAP leaves above the solo chord, so four people reach the cap exactly.
 */
const CHORUS_WEIGHTS = [0.16, 0.14, 0.11]
/** Chord plus chorus never exceeds the solo chord times this (about 3 dB), whoever gathers. */
const CHORUS_CAP = 1.41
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
  /** The chorus (Hz): voice two, voice three and the overtone, each an octave doubling of a tone. */
  chorus: number[]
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
  // An octave above the second and third tones as voiced, and two above the top tone.
  const chorus = [t1 * 2, t2 * 2, t3 * 4]
  return { tones, beats, shimmer, chorus }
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

export interface LandmarkChorusMix {
  /** Gains of voice two, voice three and the overtone. */
  two: number
  three: number
  overtone: number
}

/**
 * What the chorus voices should do. `baseGain` is the chord's own gain from `landmarkMix`, before
 * the sanctuary; `finalGain` is the chord's gain after the pillar has multiplied it. The cap is
 * applied after the sanctuary: chord plus chorus stays within the larger of what sounds without
 * the chorus and the solo chord times CHORUS_CAP, so a pillar and a crowd do not stack.
 * `transmission` is the air's (0 in a vacuum, where the chorus is light only). Pure and finite.
 */
export function landmarkChorusMix(
  s: LandmarkResonance,
  baseGain: number, finalGain: number, transmission: number,
  out: LandmarkChorusMix = { two: 0, three: 0, overtone: 0 },
): LandmarkChorusMix {
  const base = Number.isFinite(baseGain) && baseGain > 0 ? baseGain : 0
  const air = Number.isFinite(transmission) ? Math.max(0, Math.min(1, transmission)) : 0
  const two = chorusVoice(s.chorus, 2) * CHORUS_WEIGHTS[0]
  const three = chorusVoice(s.chorus, 3) * CHORUS_WEIGHTS[1]
  const overtone = chorusVoice(s.chorus, 4) * CHORUS_WEIGHTS[2]
  const want = base * (two + three + overtone)
  if (!(want > 0) || !(air > 0)) { out.two = 0; out.three = 0; out.overtone = 0; return out }
  const sounding = Number.isFinite(finalGain) && finalGain > base ? finalGain : base
  const room = Math.max(0, CHORUS_CAP * base - sounding)
  const k = base * air * (want > room ? room / want : 1)
  out.two = two * k; out.three = three * k; out.overtone = overtone * k
  return out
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
  /** The chorus: two sines each for voices two and three, then the overtone's one. */
  private readonly choir: OscillatorNode[] = []
  private readonly choirGains: GainNode[] = []
  private readonly choirFilter: BiquadFilterNode
  private readonly choirFlutter: GainNode
  private readonly lastChoir = [0, 0, 0]
  private readonly choirMix: LandmarkChorusMix = { two: 0, three: 0, overtone: 0 }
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
    // The chorus (#939), built here with the rest and held at zero gain until people gather.
    this.choirFilter = own(context.createBiquadFilter()); this.choirFilter.type = 'lowpass'; this.choirFilter.Q.value = 0.5; this.choirFilter.frequency.value = 420
    this.choirFlutter = own(context.createGain()); this.choirFlutter.gain.value = 0
    for (let i = 0; i < 3; i++) {
      const gain = own(context.createGain()); gain.gain.value = 0
      // Half each for a pair, so a voice's two sines peak at its gain.
      const sines = i < 2 ? 2 : 1
      for (let j = 0; j < sines; j++) {
        const o = osc(chord.chorus[i])
        if (sines === 2) { const half = own(context.createGain()); half.gain.value = 0.5; o.connect(half).connect(gain) } else o.connect(gain)
        this.choir.push(o)
      }
      gain.connect(i < 2 ? this.choirFilter : this.pan)
      this.choirGains.push(gain)
    }
    this.choirFilter.connect(this.pan)
    osc(5.1).connect(this.choirFlutter).connect(this.choirGains[2].gain)
    this.outputPlug = new IdlePlug(this.pan, output, 2.6)
    this.tune(chord, true)
    for (const o of this.sources) o.start()
  }

  get nodeCount(): number { return this.disposed ? 0 : this.nodes.length }

  /** Retune to a chord: on a new world, never per frame. */
  private tune(chord: LandmarkChord, now: boolean): void {
    const t = this.context.currentTime
    const set = (p: AudioParam, hz: number) => { if (now) p.value = hz; else p.setTargetAtTime(hz, t, 0.08) }
    for (let i = 0; i < 4; i++) {
      set(this.tones[i * 2].frequency, chord.tones[i] + chord.beats[i] / 2)
      set(this.tones[i * 2 + 1].frequency, chord.tones[i] - chord.beats[i] / 2)
    }
    for (let i = 0; i < 3; i++) set(this.sparkles[i].frequency, chord.shimmer[i] * (1 + (i - 1) * 0.0015))
    // The chorus pairs beat as slowly as the tones they double.
    for (let i = 0; i < 2; i++) {
      set(this.choir[i * 2].frequency, chord.chorus[i] + chord.beats[i + 1] / 2)
      set(this.choir[i * 2 + 1].frequency, chord.chorus[i] - chord.beats[i + 1] / 2)
    }
    set(this.choir[4].frequency, chord.chorus[2])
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
    // The chorus is capped after the sanctuary has had its say, and is silent in a vacuum.
    const choir = landmarkChorusMix(s, soloGain, mix.gain, Math.min(1, safeTransmission), this.choirMix)
    choir.two *= safeWorldLevel; choir.three *= safeWorldLevel; choir.overtone *= safeWorldLevel
    const choirLevel = choir.two + choir.three + choir.overtone
    mix.gain *= safeWorldLevel
    mix.shimmer *= safeWorldLevel
    const cutoffHz = clampAudioHz(this.context, mix.cutoff, 1)
    mix.cutoff = cutoffHz
    const audible = mix.gain > 1e-4 || this.lastGain > 1e-4 || mix.shimmer > 1e-4 || this.lastShimmer > 1e-4 || this.striking
    this.outputPlug.step(mix.gain + mix.shimmer + choirLevel + (this.striking ? 1 : 0), now)
    this.setChoir(0, choir.two, now); this.setChoir(1, choir.three, now); this.setChoir(2, choir.overtone, now)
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
        this.choirFilter.frequency.setTargetAtTime(cutoffHz, now, 0.3)
      }
      if (!(Math.abs(mix.pan - this.lastPan) <= 1e-3)) { this.lastPan = mix.pan; this.pan.pan.setTargetAtTime(mix.pan, now, 0.3) }
    }
    return mix
  }

  /** Move one chorus voice towards its gain; never a step, and exactly zero when it should rest. */
  private setChoir(i: number, gain: number, now: number): void {
    const last = this.lastChoir[i]
    // A finer step than the chord's: a chorus voice is a small share of it, smaller still far off.
    if (Math.abs(gain - last) <= 1e-5 && !(gain === 0 && last !== 0)) return
    this.lastChoir[i] = gain
    // The two voices follow closely, so an arrival is heard as one (`stepChorus` eases it already).
    this.choirGains[i].gain.setTargetAtTime(gain, now, i < 2 ? 0.12 : 0.25)
    if (i === 2) this.choirFlutter.gain.setTargetAtTime(gain * 0.35, now, 0.25)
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
    for (let i = 0; i < this.nodes.length; i++) this.nodes[i].disconnect()
    this.nodes.length = 0
  }
}
