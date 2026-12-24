/**
 * The composer of the adaptive score: pure, seeded music theory with no Web Audio in it, so
 * it runs in unit tests and gives every client with the same seed the same themes.
 *
 * Time is a grid of sixteenth notes. A chord lasts two bars and a section is four chords.
 * Each call to `step` returns what every instrument plays on the next sixteenth, given the
 * current mood. The mood decides three things:
 *  - which layers play (intensity brings in arpeggio, then bass and kick, then hats and snare)
 *  - which mode the harmony is in (darkness walks dorian, aeolian, harmonic minor, phrygian)
 *  - how the melody and choir sit on top (lift and triumph)
 *
 * The palette is deep space, not arcade: slow tempos, low sequencer lines, long melody
 * notes and half-time drums. Nothing here should bounce.
 *
 * A mode change is taken at the next chord boundary, not the next section, so the harmony
 * turns within two bars of a fight starting.
 */

import type { SoundscapeProfile } from './soundscapes'
import { worldThemeFor, type WorldTheme } from './WorldThemes'
import type { TravelBar, TravelVoice } from './WorldArrangements'

export interface Mood {
  /** 0 is ambient drift, 1 is full drive. Fed by speed and combat. */
  intensity: number
  /** 0 on the ground, 1 high in open air. Brings choir and brightness. */
  lift: number
  /** 0 bright, 1 dark. Fed by combat and nearby lava. Picks the mode. */
  darkness: number
  /** 0..1, winning or holding the hill. Brings the lead and choir forward. */
  triumph: number
  /** 0..1, sustained travel. World scores use it to bring in their rhythm. */
  travel?: number
}

export const MODE_NAMES = ['dorian', 'aeolian', 'harmonic', 'phrygian'] as const
/** `major` is never chosen by darkness. It is where a release arrives; `lydian` and `mixolydian` serve bright worlds and warm lobby variations. */
export type ModeName = (typeof MODE_NAMES)[number] | 'major' | 'lydian' | 'mixolydian'
export const MODES: Record<ModeName, readonly number[]> = {
  dorian: [0, 2, 3, 5, 7, 9, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
  /** Harmonic minor: the raised seventh gives the major V chord of Russian romantic harmony. */
  harmonic: [0, 2, 3, 5, 7, 8, 11],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
}
/** Chord roots as scale degrees. Each mode has a few progressions that show off its colour. */
const PROGRESSIONS: Record<ModeName, readonly (readonly number[])[]> = {
  dorian: [[0, 3, 0, 6], [0, 6, 3, 0], [0, 2, 3, 6]],
  aeolian: [[0, 5, 2, 6], [5, 6, 0, 0], [0, 5, 3, 6]],
  // Only i, iv and V: the other chords of harmonic minor are augmented or diminished.
  harmonic: [[0, 3, 4, 0], [0, 3, 0, 4], [0, 4, 0, 4]],
  phrygian: [[0, 1, 0, 6], [0, 1, 5, 0], [0, 6, 1, 0]],
  // I V vi IV and its rotations: the progression a thousand anthems are built on.
  major: [[0, 4, 5, 3], [3, 0, 4, 5], [0, 5, 3, 4]],
  lydian: [[0, 1, 0, 4], [0, 4, 5, 1], [0, 1, 5, 4]],
  mixolydian: [[0, 6, 3, 0], [0, 3, 6, 4], [0, 6, 0, 3]],
}
const ARPS: readonly (readonly number[])[] = [
  [0, 2, 1, 2, 3, 2, 1, 2, 0, 2, 1, 2, 4, 2, 3, 2],
  [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 5, 3, 2, 1],
  [0, 2, 3, 0, 2, 3, 0, 2, 1, 2, 4, 1, 2, 4, 1, 2],
]
const BASS_ACCENTS: readonly (readonly number[])[] = [
  [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1],
  [0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 1, 0],
]
/** Stacked chord tones the arpeggio walks, as scale-degree offsets from the chord root. */
const ARP_TONES = [0, 2, 4, 7, 9, 11, 14]
const CHORD_TONES = [0, 2, 4, 7]

export const STEPS_PER_BAR = 16
export const STEPS_PER_CHORD = 32
export const STEPS_PER_SECTION = 128
const INV_STEPS_PER_SECTION = 1 / STEPS_PER_SECTION
const WALK_STEPS = [-2, -1, 1, 1, 2] as const
const TRAVEL_VOICES = ['pluck', 'arp', 'lead', 'brass', 'bell', 'bass'] as const satisfies readonly TravelVoice[]

export interface Note {
  midi: number
  velocity: number
  /** Gate length in sixteenths. */
  steps: number
  articulation?: 'soft' | 'accent' | 'swell' | 'echo'
  /** Stereo placement from -1 to 1. */
  pan?: number
  /** Delay as a fraction of a sixteenth. */
  offset?: number
}
/** `pad` is root, third (or a suspended fourth), fifth and a colour tone, in that order. `root` is the bass and drone note. */
export interface Chord { mode: ModeName; degree: number; pad: number[]; root: number; /** Pitch class of the key at this chord. */ tonic: number }
/**
 * Sections follow an arc, because a steady texture never raises a hair:
 *   theme      the world's theme is stated
 *   still      the melody rests; pads, drone and pulse only
 *   build      the bass holds the dominant under moving chords; strings enter on the beat
 *   climb      the strings double their pace, the theme's rising phrase repeats, a swell
 *              and a drum roll grow, then half a bar of near silence
 *   release    the harmony turns to the relative major, the full theme returns an octave
 *              up on brass and theremin, with organ, bell and the high choir
 *   afterglow  the major lingers; only the theme's closing phrase is heard
 * `cue('surge')` jumps to the last two bars of a climb, for a release a few seconds away.
 */
export const ROLES = ['theme', 'still', 'build', 'climb', 'release', 'afterglow'] as const
export type Role = (typeof ROLES)[number]
export interface WorldPhrase {
  readonly title: string
  readonly form: 'opening' | 'travel' | 'still' | 'arc'
  /** One-based bar and form length where the score is playing a written form. */
  readonly bar: number | null
  readonly length: number | null
  readonly pass: 1 | 2 | null
  /** The written travel bar leaves out bass and percussion. */
  readonly break: boolean
  readonly role: Role
}
export interface Step {
  index: number
  /** Present on the step where the harmony changes. */
  chord?: Chord
  bass?: Note
  arp?: Note
  lead?: Note
  kick?: number
  snare?: number
  hat?: number
  openHat?: number
  /** A plucked string (koto, harp): doubles the sequencer an octave up, or picks out the chord alone when calm. */
  pluck?: Note
  /** A glass tone (the lobby's celestial voice): a slow swell and a long fall, mostly in the hall. */
  glass?: Note
  /** A struck bell on the home note: full at a release, soft at the start of a still section. */
  bell?: Note
  /** A short bowed chord from the string section: three notes, played together. */
  strings?: { midi: number[]; velocity: number }
  /** Brass phrases and release accents. */
  brass?: Note
  /** A tag beam turned into a note. Added by the conductor, not written by the composer. */
  tag?: Note
  /** A distant telemetry beep at this MIDI pitch. Only in quiet passages. */
  beep?: number
  /** A noise swell lasting this many sixteenths, leading into the release. */
  riser?: number
  /** The suspended fourth of this chord resolving to its third: new pad voices. */
  resolve?: number[]
  /** Everything but the hall falls away for the half bar before the release. */
  breath?: boolean
  /** A sub drop and crash on a section start or a turn to a darker mode. */
  impact?: boolean
}

export const unit = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0))
export const smooth = (a: number, b: number, v: number) => { const t = unit((v - a) / (b - a)); return t * t * (3 - 2 * t) }
const MIDI_HZ = Float64Array.from({ length: 128 }, (_, i) => 440 * 2 ** ((i - 69) / 12))
export const midiHz = (midi: number) => (midi >= 0 && midi <= 127 && (midi | 0) === midi ? MIDI_HZ[midi] : 440 * 2 ** ((midi - 69) / 12))

/** Small seeded generator (mulberry32). The score must never use Math.random. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface Levels {
  bpm: number
  pad: number
  drone: number
  arp: number
  bass: number
  drums: number
  /** Wind in the void and the telemetry beeps: strongest when little else is playing. */
  air: number
  lead: number
  choir: number
  /** Filter openness of the pads and arpeggio. */
  brightness: number
  /** Bass distortion: only a dark, intense mood growls. */
  drive: number
}

/** Continuous layer levels for a mood. The synthesiser smooths toward these every frame. */
export function levels(mood: Mood, out?: Levels, tempoRange: readonly [number, number] = [60, 100]): Levels {
  const i = unit(mood.intensity), lift = unit(mood.lift), dark = unit(mood.darkness), triumph = unit(mood.triumph)
  const target: Levels = out ?? {
    bpm: 0, pad: 0, drone: 0, arp: 0, bass: 0, drums: 0, air: 0, lead: 0, choir: 0, brightness: 0, drive: 0,
  }
  target.bpm = tempoRange[0] + (tempoRange[1] - tempoRange[0]) * i
  target.pad = 0.95 - 0.3 * i
  target.drone = 0.9 - 0.35 * smooth(0.4, 1, i)
  target.arp = smooth(0.1, 0.3, i)
  target.bass = smooth(0.3, 0.45, i)
  target.drums = smooth(0.28, 0.45, i)
  target.air = 1 - 0.7 * i
  target.lead = unit(Math.max(1 - smooth(0.15, 0.45, i), lift * 0.9, triumph))
  target.choir = unit(Math.max(lift, triumph * 0.8))
  target.brightness = unit(0.25 + 0.4 * i + 0.25 * lift + 0.1 * triumph - 0.1 * dark)
  target.drive = unit(dark * i * 1.5)
  return target
}

const MODE_EDGES = [0.22, 0.5, 0.75]
/** The mode for a darkness, with a margin so a mood hovering on an edge does not flap. */
export function modeFor(darkness: number, current: number): number {
  const d = unit(darkness)
  let index = current
  while (index < 3 && d > MODE_EDGES[index] + 0.04) index++
  while (index > 0 && d < MODE_EDGES[index - 1] - 0.04) index--
  return index
}

/** Move a pitch by octaves into [low, low + 12). */
const fold = (midi: number, low: number) => {
  const r = (midi - low) % 12
  return (r < 0 ? r + 12 : r) + low
}

interface ThemeNote { at: number; offset: number; steps: number }

export class Composer {
  private readonly random: () => number
  /**
   * The theme of this seed: four two-bar phrases, one per chord, written as scale degrees
   * above each chord's root. It never changes, so a listener comes to know it, and its
   * return at a release is a recognition, not just a loud passage.
   */
  readonly theme: readonly (readonly ThemeNote[])[]
  private key: number
  private readonly baseKey: number
  private profile: SoundscapeProfile | null = null
  private worldTheme: WorldTheme | null = null
  private worldSection = 0
  private travelBar = -1
  private phrase: WorldPhrase | null = null
  private activeMode: ModeName | null = null
  private profileDirty = false
  private index = 0
  private position = STEPS_PER_SECTION
  private modeIndex = -1
  private bright = false
  private cycle = -1
  private jump: { role: Role; at: number } | null = null
  private progression: readonly number[] = PROGRESSIONS.dorian[0]
  private arp: readonly number[] = ARPS[0]
  private contour: readonly number[] | null = null
  private degree = 0
  private accents: readonly number[] = BASS_ACCENTS[0]
  private risen = false
  private readonly stepLevels: Levels = { bpm: 0, pad: 0, drone: 0, arp: 0, bass: 0, drums: 0, air: 0, lead: 0, choir: 0, brightness: 0, drive: 0 }
  private readonly contourBuf: number[] = new Array(16).fill(0)
  /**
   * Which sections may begin when the arc moves on. The conductor narrows this while the piece
   * builds (arc.ts): early on only `still` is open, so the music stays bare. A cue still jumps.
   */
  allow: (role: Role) => boolean = () => true

  constructor(seed: number, private readonly audition = false) {
    this.random = seeded(seed)
    this.key = this.baseKey = Math.floor(this.random() * 12)
    this.theme = this.writeTheme()
  }
  /** Bind a soundscape variation (or null for default engine behavior). Updates cleanly on the next step. */
  setProfile(profile: SoundscapeProfile | null): void {
    if ((profile?.id ?? null) === (this.profile?.id ?? null)) return
    this.profile = profile
    this.worldTheme = worldThemeFor(profile)
    this.worldSection = 0
    this.travelBar = -1
    this.phrase = null
    this.profileDirty = true
    if (!profile) {
      this.activeMode = null
      this.key = this.baseKey
    } else {
      this.key = this.profileKey(profile)
    }
  }
  private profileKey(profile: SoundscapeProfile): number {
    return (this.baseKey + ((profile.seedSalt % 12) + 12) % 12) % 12
  }
  /** Last composed phrase. Score schedules its display against the audio clock. */
  get worldPhrase(): WorldPhrase | null { return this.phrase }

  private describeWorldPhrase(title: string, role: Role, form: WorldPhrase['form'],
    bar: number | null = null, length: number | null = null, pass: WorldPhrase['pass'] = null, pulseBreak = false): void {
    const prev = this.phrase
    if (prev?.title === title && prev.role === role && prev.form === form &&
      prev.bar === bar && prev.length === length && prev.pass === pass && prev.break === pulseBreak) return
    this.phrase = Object.freeze({ title, role, form, bar, length, pass, break: pulseBreak })
  }
  /** Pitch class of the home note. It lifts a minor third at every release. */
  get tonic(): number { return this.key }
  get mode(): ModeName { return this.activeMode ?? (this.bright ? 'major' : MODE_NAMES[Math.max(0, this.modeIndex)]) }
  get role(): Role { return ROLES[Math.max(0, this.cycle) % ROLES.length] }
  /** 0..1: rises through the build and the climb, then falls away after the release. Drives filters, halo and shimmer. */
  get tension(): number {
    const t = Math.min(1, this.position * INV_STEPS_PER_SECTION)
    switch (this.role) {
      case 'build': return 0.5 * t
      case 'climb': return 0.5 + 0.5 * t
      case 'release': return 1 - 0.4 * t
      case 'afterglow': return 0.4 * (1 - t)
      case 'theme': return 0.15
      default: return 0
    }
  }
  /**
   * Jump the arc. A role starts that section on the next sixteenth; `surge` starts the last
   * two bars of a climb, so a release lands a few seconds later. For big moments in play.
   */
  cue(role: Role | 'surge'): void { this.jump = role === 'surge' ? { role: 'climb', at: 6 * STEPS_PER_BAR } : { role, at: 0 } }

  /**
   * Terrain as melody. Give sixteen ground heights along the way ahead and the sequencer and
   * the plucked strings trace that skyline: low ground plays the bottom of the chord, a peak
   * the top. Flat ground, or null, gives the line back to the composer.
   */
  setContour(heights: readonly number[] | null): void {
    if (!heights || heights.length < 16) { this.contour = null; return }
    let low = heights[0], high = heights[0]
    if (!Number.isFinite(low)) { this.contour = null; return }
    for (let i = 1; i < 16; i++) {
      const h = heights[i]
      if (!Number.isFinite(h)) { this.contour = null; return }
      if (h < low) low = h
      if (h > high) high = h
    }
    const range = high - low
    if (!(range >= 1.5)) { this.contour = null; return }
    const scale = 5 / range
    const buf = this.contourBuf
    for (let i = 0; i < 16; i++) buf[i] = Math.min(5, Math.max(0, Math.round((heights[i] - low) * scale)))
    this.contour = buf
  }
  /** The nth tone of the chord now sounding, counted upward from `low`. For notes play adds on top, such as tag beams. */
  tone(n: number, low: number): number {
    const degPitch = this.pitch(this.degree)
    const base = fold(degPitch, low) - degPitch
    const rem = n % ARP_TONES.length
    return this.pitch(this.degree + ARP_TONES[rem < 0 ? rem + ARP_TONES.length : rem]) + base
  }

  /** Where the sixteenth just composed falls in its bar, 0 to 15. */
  get stepInBar(): number { return (this.position + 15) & 15 }
  /** A scale degree in the key and mode now sounding, as MIDI, with the tonic in the octave from middle C (issue 1023). */
  degree60(degree: number): number { return this.pitch(degree) - this.key + 60 + ((this.key % 12) + 12) % 12 }

  private pick<T>(list: readonly T[]): T { return list[Math.floor(this.random() * list.length)] }
  /** MIDI pitch of a scale degree in the current mode, counted up from the tonic at octave 0. */
  private pitch(degree: number): number {
    const scale = MODES[this.mode]
    if (degree >= 0) return this.key + scale[degree % 7] + 12 * ((degree / 7) | 0)
    return this.key + scale[((degree % 7) + 7) % 7] + 12 * Math.floor(degree / 7)
  }

  /**
   * Phrase one: a pickup, a leap up to a long held chord tone, a stepwise fall.
   * Phrase two: the same, ending a step lower. Phrase three: the same shape a third higher,
   * the top of the theme. Phrase four: a slow descent to the root, held.
   */
  private writeTheme(): ThemeNote[][] {
    const start = this.pick([0, 2, 4]), low = this.pick([0, 2]), peak = this.pick(low === 0 ? [4, 7] : [7, 9])
    const peakAt = start + this.pick([2, 4]), fallAt = peakAt + this.pick([8, 10, 12])
    const shape = [{ at: start, offset: low }, { at: peakAt, offset: peak }, { at: fallAt, offset: peak - 1 }]
    if (fallAt + 6 < STEPS_PER_CHORD && this.random() < 0.6) shape.push({ at: fallAt + this.pick([4, 6]), offset: peak - 2 })
    const timed = (notes: { at: number; offset: number }[]) => notes.map((note, i) => ({ ...note, steps: Math.min(16, (notes[i + 1]?.at ?? STEPS_PER_CHORD) - note.at) }))
    const last = shape.length - 1
    return [
      timed(shape),
      timed(shape.map((note, i) => i === last ? { ...note, offset: note.offset - 1 } : note)),
      timed(shape.map(note => ({ ...note, offset: note.offset + 2 }))),
      timed([{ at: 0, offset: 4 }, { at: 8, offset: 2 }, { at: 16, offset: 0 }]),
    ]
  }

  private profileModeFor(mood: Mood, role: Role, current: ModeName | null): ModeName {
    const p = this.profile!
    const dark = unit(mood.darkness), lift = unit(mood.lift)
    if ((role === 'release' || role === 'afterglow') && dark < 0.65) {
      return p.altitudeMode === 'lydian' ? 'lydian' : 'major'
    }
    if (dark >= 0.68 || (current === p.combatMode && dark > 0.58)) return p.combatMode
    if (lift >= 0.55 || (current === p.altitudeMode && lift > 0.45 && dark < 0.52)) return p.altitudeMode
    return p.calmMode
  }

  private chooseProgression(): readonly number[] {
    if (!this.worldTheme) return this.pick(PROGRESSIONS[this.mode])
    const variation = this.profile?.index ?? 0
    return this.worldTheme.harmony[(this.worldSection + variation) & 1]
  }

  private newSection(modeIndex: number, role?: Role, arriving = true, mood?: Mood): void {
    this.modeIndex = modeIndex
    this.position = 0
    this.cycle = role === undefined ? this.cycle + 1 : this.cycle + 1 + ((ROLES.indexOf(role) - this.cycle - 1) % ROLES.length + ROLES.length) % ROLES.length
    if (this.worldTheme) this.worldSection++
    // The lift: a release arrives a minor third above the build, and in the major when the mood
    // is not dark. From a natural minor key that is its relative major: the same notes, lit
    // from the other side. The next theme falls back into the minor of that new home.
    if (this.role === 'release' && arriving) this.key = (this.key + 3) % 12
    this.bright = (this.role === 'release' || this.role === 'afterglow') && modeIndex <= 1
    if (this.profile && mood) {
      this.activeMode = this.profileModeFor(mood, this.role, this.activeMode)
    } else {
      this.activeMode = null
    }
    this.progression = this.chooseProgression()
    // One arpeggio in four is a fresh random walk; the rest are shapes that are known to work.
    if (this.random() < 0.25) {
      const walk = [0]
      for (let i = 1; i < 16; i++) walk.push(Math.min(5, Math.max(0, walk[i - 1] + this.pick(WALK_STEPS))))
      this.arp = walk
    } else this.arp = this.pick(ARPS)
    this.accents = this.pick(BASS_ACCENTS)
  }

  /** The next section in the arc that is open; `still` if none is. */
  private nextOpen(): Role {
    for (let k = 1; k <= ROLES.length; k++) { const role = ROLES[(((this.cycle + k) % ROLES.length) + ROLES.length) % ROLES.length]; if (this.allow(role)) return role }
    return 'still'
  }

  private playWorldBar(out: Step, theme: WorldTheme, bar: TravelBar, s: number, degree: number, travel?: number): void {
    const pitch = this.pitch(degree)
    const moving = travel !== undefined
    const level = moving ? smooth(.23, .8, travel) : .79
    for (const voice of TRAVEL_VOICES) {
      const hit = bar[voice]?.find(([at]) => at === s)
      if (!hit) continue
      const [, interval, steps, pan, offset] = hit
      const register = voice === 'bass' ? 31 : voice === 'brass' ? 43 :
        voice === 'arp' ? theme.register - 12 : voice === 'bell' ? 60 : theme.register
      const midi = fold(pitch, register) + this.pitch(degree + interval) - pitch
      const velocity = voice === 'bass' ? (.46 + .26 * theme.weight) * level :
        (voice === 'arp' ? .34 : voice === 'bell' ? .53 : voice === 'pluck' ? .55 : .7) * (.48 + .52 * level)
      const articulation = voice === 'lead' ? 'swell' : moving && (voice === 'brass' || voice === 'bass') ? 'accent' :
        pan !== undefined && voice === 'pluck' ? 'echo' : 'soft'
      const note: Note = { midi, steps, velocity, articulation }
      if (pan !== undefined) note.pan = pan
      if (offset !== undefined) note.offset = offset
      else if (pan !== undefined && voice === 'pluck') note.offset = .18
      out[voice] = note
    }
    if (s === 0 && bar.strings) {
      const base = fold(pitch, 53) - pitch
      out.strings = { midi: bar.strings.map(interval => this.pitch(degree + interval) + base),
        velocity: .46 + .17 * level }
    }
    if (s === 0 && bar.pad) {
      const base = fold(pitch, 55) - pitch
      const voicing = bar.pad.map(interval => this.pitch(degree + interval) + base)
      if (out.chord) out.chord.pad = voicing
      else out.resolve = voicing
    }
    if (bar.kick?.includes(s)) out.kick = (.2 + .48 * theme.weight) * level * (s === 0 ? 1 : .82)
    if (bar.snare?.includes(s)) out.snare = .33 * theme.weight * level
  }

  private arrangeWorld(out: Step, theme: WorldTheme, mood: Mood, pos: number, role: Role, degree: number): void {
    const bar = pos >> 4, s = pos & 15, inChord = pos & 31, chord = pos >> 5
    const travel = unit(mood.travel ?? 0)
    const variation = this.profile?.index ?? 0
    const section = this.worldSection
    const rising = role === 'build' || role === 'climb'
    const afterglow = role === 'afterglow'
    const release = role === 'release'
    const road = theme.pulse === 'road'
    const orbit = theme.pulse === 'orbit'
    // The performed form starts on a bar line after travel is earned. A brief coast can
    // soften the same bar; a real stop or a new long-arc role releases the form.
    if (role !== 'still' || travel < .23) this.travelBar = -1
    if (role === 'still' && s === 0 && (this.travelBar >= 0 || travel >= .43)) this.travelBar++
    if (this.travelBar >= 0) {
      const index = this.travelBar % theme.arrangement.length
      const secondPass = Math.floor(this.travelBar / theme.arrangement.length) % 2 === 1
      const bar = (secondPass ? theme.reprise[index] : undefined) ?? theme.arrangement[index]
      if (this.audition) this.describeWorldPhrase(theme.title, role, 'travel', index + 1, theme.arrangement.length,
        secondPass ? 2 : 1, !bar.bass?.length && !bar.kick?.length && !bar.snare?.length)
      this.playWorldBar(out, theme, bar, s, degree, travel)
      return
    }
    if (role === 'still' && (bar === 0 || bar === 1) && travel < .23) {
      if (this.audition) this.describeWorldPhrase(theme.title, role, 'opening', bar + 1, theme.opening.length)
      this.playWorldBar(out, theme, theme.opening[bar], s, degree)
      return
    }
    if (this.audition) this.describeWorldPhrase(theme.title, role, role === 'still' ? 'still' : 'arc')
    // One unadorned call opens each section, then an answer and a cadence. The third
    // chord can leave the melody out entirely so a long, still session can breathe.
    const repeat = (section + variation) % 3
    const phrase = chord === 0 ? theme.phrases[0]
      : chord === 3 || afterglow ? theme.phrases[2]
      : chord === 1 ? theme.phrases[1]
      : release || repeat === 1 ? theme.phrases[0]
      : repeat === 2 ? theme.phrases[1] : null
    const hook = phrase?.find(([at]) => at === inChord)
    if (hook) {
      const [, offset, gate] = hook
      const base = fold(this.key, theme.register) - this.key
      // The tonic and grid stay fixed for recognition. Answers and repeats trade registers
      // as the arc progresses; the profile's mood continues to supply the mode.
      const octave = chord === 2 && release ? 12 : 0
      const midi = this.pitch(offset) + base + octave
      const velocity = (inChord === 0 ? .73 : .56) * (afterglow ? .72 : 1)
      out.pluck = { midi, velocity, steps: gate }
      if (release || (role === 'theme' && this.allow('theme') && (chord & 1) === 0) || (role === 'climb' && chord === 2)) {
        out.lead = { midi: midi + (release && octave === 0 ? 12 : 0), velocity: release ? .78 : .52, steps: gate }
        if (release && inChord < 16) out.brass = { midi: out.lead.midi - 12, velocity: .66, steps: gate }
      }
    } else {
      // Terrain steers the answering line, never the signature. A measured echo late in a
      // bar can emerge even at rest on the more spacious arrangements.
      const answer = !orbit && travel >= .42 && s === ((bar & 1) === 0 ? 7 : 13)
      const echo = travel < .42 && chord === 1 && s === 14 && (bar & 1) === 1 && (variation === 1 || theme.weight < .6)
      if (answer || echo) {
        const line = this.contour ?? this.arp
        const base = fold(this.pitch(degree), theme.register - 7) - this.pitch(degree)
        const midi = this.pitch(degree + ARP_TONES[line[s]]) + base
        out.arp = { midi, velocity: answer ? .35 : .2, steps: 3 }
        if (echo) out.pluck = { midi, velocity: .25, steps: 4 }
      }
    }
    if ((rising || release) && (s === 0 || (role === 'climb' && s === 8))) {
      out.strings = {
        midi: [fold(this.pitch(degree), 55), fold(this.pitch(degree + 2), 55), fold(this.pitch(degree + 4), 55)],
        velocity: release ? .66 : .32 + .33 * this.tension,
      }
    }

    // Shape entrances with sustained travel, independently of the score's long growth arc.
    // The first pulse is sparse; the full syncopation arrives only after travel holds.
    const pulse = smooth(.17, .65, travel)
    const moving = pulse > 0
    const weight = theme.weight * (afterglow ? .7 : 1)
    const sparse = travel < .43
    const offBar = (bar & 1) === 1
    const fourOnFloor = road && (release || travel >= .74) && !sparse
    // A spare fourth bar exposes the held harmony. The variant picks which bar breathes.
    const rest = (bar & 3) === ((section + variation + 3) & 3) && !rising && !release
    if (moving && (!rest || s === 0)) {
      const bass = theme.bass.find(([at]) => at === s)
      if (bass && (s === 0 || !sparse) && (!orbit || !offBar)) {
        const [, offset, gate] = bass
        const bassDegree = rising ? 4 : degree
        const base = fold(this.pitch(bassDegree), 31) - this.pitch(bassDegree)
        const accent = road ? (offset === 0 ? 1.15 : .76) : (s === 0 ? 1 : .77)
        out.bass = { midi: this.pitch(bassDegree + offset) + base, velocity: weight * (.28 + .46 * pulse) * accent, steps: gate }
      }
      const kick = orbit ? !offBar && theme.kick.includes(s)
        : fourOnFloor ? (s & 3) === 0
        : (s === 0 && (!sparse || !offBar)) || (!sparse && theme.kick.includes(s))
      if (kick) {
        // The first travel pulse swells in on every world. High Pass leans into the quarter notes.
        const accent = road ? (s === 0 ? 1.16 : 1) : orbit ? .68 : (s === 0 ? 1 : .72)
        out.kick = weight * (.25 + .46 * pulse) * accent
      }
      if (travel >= .46 && theme.snare.includes(s)) out.snare = weight * (.24 + .35 * pulse)
    }
    if (moving && !orbit && role === 'climb' && bar === 7 && (s & 1) === 0) {
      out.snare = Math.max(out.snare ?? 0, weight * pulse * (.16 + .033 * s))
    }
  }

  /** What plays on the next sixteenth. */
  step(mood: Mood): Step {
    const p = this.profile
    const i = unit(mood.intensity), level = levels(mood, this.stepLevels, p?.tempoRange)
    const out: Step = { index: this.index++ }
    let turnedDarker = false
    const modeStep = MODE_NAMES.indexOf((p ? p.combatMode : 'phrygian') as (typeof MODE_NAMES)[number])
    const fallbackIdx = modeStep >= 0 ? modeStep : 0
    if (this.jump) {
      this.travelBar = -1
      // Forge's Parked and Underway cues replay the selected seed and harmonic route.
      // In play, a cue keeps the tonal history of the session.
      if (this.audition && this.worldTheme && p && this.jump.role === 'still') {
        this.key = this.profileKey(p)
        this.worldSection = 0
        this.activeMode = null
        this.risen = false
      }
      this.newSection(modeFor(mood.darkness, Math.max(0, this.modeIndex)), this.jump.role, true, mood)
      // A release that is called for directly still lands with its drop.
      if (this.jump.role === 'release') this.risen = true
      this.position = this.jump.at; this.jump = null
      this.profileDirty = false
    } else if (this.profileDirty) {
      this.profileDirty = false
      if (p) {
        const targetMode = this.profileModeFor(mood, this.role, this.activeMode)
        this.activeMode = targetMode
        this.progression = this.chooseProgression()
      } else {
        this.activeMode = null
        this.progression = this.pick(PROGRESSIONS[this.mode])
      }
      this.position = 0
    } else if ((this.position & 31) === 0) {
      if (p) {
        const prev = this.activeMode ?? p.calmMode
        const targetMode = this.profileModeFor(mood, this.role, prev)
        if (this.position >= STEPS_PER_SECTION) {
          this.newSection(Math.max(0, fallbackIdx), this.nextOpen(), true, mood)
        } else if (targetMode !== prev) {
          turnedDarker = targetMode === 'phrygian' || (targetMode === 'harmonic' && prev !== 'phrygian')
          this.activeMode = targetMode
          this.progression = this.chooseProgression()
        }
      } else {
        const target = modeFor(mood.darkness, Math.max(0, this.modeIndex))
        if (this.position >= STEPS_PER_SECTION) this.newSection(target, this.nextOpen())
        else if (target !== this.modeIndex) {
          // The mood changed mid-section: turn the harmony now, but stay where we are in the arc.
          turnedDarker = this.modeIndex >= 0 && target > this.modeIndex
          const at = this.position
          this.cycle--; this.newSection(target, undefined, false); this.position = at
        }
      }
    }
    const pos = this.position++, role = this.role
    const bar = pos >> 4, s = pos & 15
    const chordIndex = pos >> 5, inChord = pos & 31
    const degree = this.degree = this.progression[chordIndex], line = this.contour ?? this.arp
    const rising = role === 'build' || role === 'climb'
    // While the music rises the bass refuses to move: it holds the dominant as the chords change above it.
    const root = fold(this.pitch(rising ? 4 : degree), 31)
    // The half bar of near silence before the release.
    const breath = role === 'climb' && bar === 7 && s >= 8
    // A seventh, or a ninth in open air. Harmonic minor doubles the root instead: its sevenths grate.
    const mode = this.mode
    const brightColor = mode === 'lydian' || mode === 'major' || mode === 'mixolydian'
    const colour = mode === 'harmonic' ? 7 : mood.lift > 0.5 || this.bright || (p && brightColor) ? 8 : 6
    const degPitch = this.pitch(degree)
    // Every second chord arrives with its third suspended a step high and resolves a bar later, unless open harmony is requested.
    const suspended = (!p || p.useSuspensions) && (chordIndex & 1) === 1

    if (inChord === 0 || (p && pos === 0)) {
      out.chord = {
        mode, degree, root, tonic: this.key,
        pad: [fold(degPitch, 50), fold(this.pitch(degree + (suspended ? 3 : 2)), 50), fold(this.pitch(degree + 4), 50), fold(this.pitch(degree + colour), 50)],
      }
      if (pos === 0 && (this.risen || (turnedDarker && i >= 0.3))) out.impact = true
      if (pos === 0) this.risen = false
    }
    if (turnedDarker && i >= 0.3) out.impact = true
    if (suspended && inChord === STEPS_PER_BAR) {
      out.resolve = [fold(degPitch, 50), fold(this.pitch(degree + 2), 50), fold(this.pitch(degree + 4), 50), fold(this.pitch(degree + colour), 50)]
    }
    if (breath && s === 8) out.breath = true

    if (this.worldTheme) {
      // World builds replace the generic repeated swell with an instrumental climb and rest.
      if (role === 'climb' && bar === 6 && s === 0) this.risen = true
      if (!breath) this.arrangeWorld(out, this.worldTheme, mood, pos, role, degree)
      return out
    }

    // The sequencer line: quarter notes when calm, eighths at a cruise, sixteenths only in a chase.
    const every = i < 0.3 ? 4 : i < 0.6 ? 2 : 1
    if (level.arp > 0 && (s & (every - 1)) === 0 && !breath) {
      const base = fold(degPitch, 36) - degPitch
      const midi = this.pitch(degree + ARP_TONES[line[s]]) + base + (mood.lift > 0.6 || role === 'release' ? 12 : 0)
      out.arp = { midi, velocity: (s & 3) === 0 ? 1 : 0.7, steps: every }
      if ((s & 1) === 0) out.pluck = { midi: midi + 12, velocity: out.arp.velocity * 0.8, steps: 8 }
    } else if (level.arp === 0 && !breath) {
      // Too calm for the sequencer (in practice, the lobby or slow wandering).
      // A string picks out the chord on beats, or sparse delicate tones when lobbyPulse is enabled.
      const pluckHit = p && p.lobbyPulse
        ? (s === 0 || s === 8 || (p.voicing === 'crystalline' && (s === 6 || s === 12) && (bar & 1) === 0))
        : ((s & 3) === 0)
      if (pluckHit) {
        const lowBase = p?.lobbyPulse ? 54 : 48
        const base = fold(degPitch, lowBase) - degPitch
        out.pluck = { midi: this.pitch(degree + ARP_TONES[line[s]]) + base, velocity: s === 0 ? 0.58 : 0.38, steps: p?.lobbyPulse ? 24 : 16 }
      }
      // Glass tones: warm-open / analogue-pulse voicings sit in a warmer middle-upper register so they chime smoothly.
      const warmReg = p && (p.voicing === 'warm-open' || p.voicing === 'analogue-pulse' || p.voicing === 'sparse-horizon')
      const g0 = warmReg ? 66 : 74
      const g1 = warmReg ? 69 : 79
      const g2 = warmReg ? 64 : 76
      if (inChord === 0) out.glass = { midi: fold(this.pitch(degree + 4), g0), velocity: warmReg ? 0.44 : 0.55, steps: STEPS_PER_CHORD }
      else if (inChord === 20 && suspended) out.glass = { midi: fold(this.pitch(degree + 2), g1), velocity: warmReg ? 0.34 : 0.4, steps: STEPS_PER_CHORD }
      else if (inChord === 16 && !suspended) out.glass = { midi: fold(this.pitch(degree + (warmReg ? 4 : 0)), g2), velocity: warmReg ? 0.32 : 0.34, steps: STEPS_PER_CHORD }
    }
    if (pos === 0 && (role === 'release' || role === 'still')) out.bell = { midi: fold(this.pitch(0), 48), velocity: role === 'release' ? 1 : 0.45, steps: 32 }

    // The string section: on the beat through the build, twice as fast in the climb, faster
    // again in its last two bars, driving eighths in the release. Also in any hard chase.
    const pace = role === 'build' ? 4 : role === 'climb' ? (bar >= 6 ? 1 : 2) : role === 'release' || i >= 0.7 ? 2 : 0
    if (pace && (s & (pace - 1)) === 0 && !breath) {
      const swell = role === 'build' ? 0.35 + 0.25 * (pos * INV_STEPS_PER_SECTION) : role === 'climb' ? 0.55 + 0.45 * (pos * INV_STEPS_PER_SECTION) : role === 'release' ? 0.8 : 0.6
      out.strings = {
        midi: [fold(degPitch, 55), fold(this.pitch(degree + 2), 55), fold(this.pitch(degree + 4), 55)],
        velocity: swell * ((s & 3) === 0 ? 1 : 0.75),
      }
    }

    if (level.bass > 0 && !breath) {
      if (i < 0.6) {
        if ((s & 3) === 0) out.bass = { midi: root + (s === 12 && (bar & 1) === 1 ? 12 : 0), velocity: 0.85, steps: 3 }
      } else {
        const span = i < 0.85 ? 2 : 1
        if ((s & (span - 1)) === 0) {
          const walking = i >= 0.8 && (bar & 1) === 1 && s >= 13 && !rising
          const midi = walking ? fold(this.pitch(degree + (s === 14 ? 6 : 4)), 43) : root + (this.accents[s] ? 12 : 0)
          out.bass = { midi, velocity: (s & 3) === 0 ? 1 : 0.72, steps: span }
        }
      }
    }

    // Who sings the theme, and how much of it. The lead leaves long rests: a phrase, then two
    // bars of nothing, so it is heard as a voice in the distance rather than a constant wail.
    //   theme: phrases one and three.   climb: the rising third phrase over every other chord.
    //   release: all four, an octave up, with brass.   afterglow: only the closing phrase.
    const phrase = role === 'release' || (role === 'theme' && !suspended) ? this.theme[chordIndex]
      : role === 'climb' ? (!suspended ? this.theme[2] : null)
      : role === 'afterglow' && suspended ? this.theme[3]
      : null
    if (phrase && !breath) {
      const sings = role === 'release' ? 1 : role === 'climb' ? 0.6 : role === 'afterglow' ? 0.5 : Math.max(0.5, level.lead)
      for (let p = 0; p < phrase.length; p++) {
        const note = phrase[p]
        if (note.at !== inChord) continue
        const base = fold(degPitch, 65) - degPitch + (role === 'release' ? 12 : 0)
        out.lead = { midi: this.pitch(degree + note.offset) + base, velocity: sings, steps: note.steps }
        if (role === 'release') out.brass = { midi: out.lead.midi - 12, velocity: 1, steps: note.steps }
      }
    }

    if (!breath) {
      const drums = level.drums > 0
      const oddBar = (bar & 1) === 1
      // A heartbeat once a bar, then twice, and four on the floor only in a full chase.
      // A release always has its heartbeat, however calm the play.
      if (drums && (s & (i < 0.5 ? 15 : i < 0.75 ? 7 : 3)) === 0) out.kick = 0.7 + 0.3 * i
      else if (drums && ((i >= 0.75 && oddBar && s === 14) || (i >= 0.9 && (bar & 3) === 3 && s === 10))) out.kick = 0.6
      else if (role === 'release' && s === 0) out.kick = 0.8
      // `snare` is a low drum, a taiko more than a snare. Half time: one hit on beat three.
      // The climb ends in a roll that grows into the breath, at any intensity.
      if (role === 'climb' && bar === 7) out.snare = 0.3 + 0.07 * s
      else if (drums && !rising && bar === 7 && i >= 0.5 && s >= 12) out.snare = 0.4 + 0.15 * (s - 12)
      else if ((drums && i >= 0.55 || role === 'release') && s === 8) out.snare = 0.85
      else if (drums && i >= 0.8 && oddBar && (s === 11 || s === 14)) out.snare = 0.55
      if (drums && i >= 0.8 && (s & 3) === 2) out.hat = 0.5
      if (drums && i >= 0.8 && oddBar && s === 14) out.openHat = 0.6
    }
    // Telemetry: four even beeps on the fifth of the key, far away, once per section.
    // Warm lobby tracks omit beeps so resting in the galaxy stays calm and musical.
    const allowBeep = !p || p.ambienceGain > 0 || p.voicing === 'classic-beta'
    if (allowBeep && i < 0.35 && chordIndex === 2 && inChord < 16 && (inChord & 3) === 0 && !rising) out.beep = fold(this.pitch(4), 79)
    // The swell into the release. It plays at any intensity: a quiet climb still needs to arrive somewhere.
    if (role === 'climb' && bar === 6 && s === 0) { out.riser = 24; this.risen = true }
    return out
  }
}
