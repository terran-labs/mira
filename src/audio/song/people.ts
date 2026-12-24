/**
 * A people's music as data (#1087, #1088). The song engine (compose.ts, SongVoice.ts) holds no
 * rule about any one people: everything that makes Yeti song Yeti is in the object below, and
 * the next people is another object, not new code.
 *
 * Nothing here is a recording or a transcription of any real people's music. Every rule is a
 * design choice, and the numbers a tribe gets come from its seed.
 */

/** A vowel as three formant centres (Hz, for an adult human-sized tract) and how open the mouth is. */
export interface SongVowel {
  name: string
  f: readonly [number, number, number]
  /** Relative level of the second and third formants against the first. */
  tilt: readonly [number, number]
  /** 0 closed (a hum) to 1 wide open. Feeds the mouth pose. */
  open: number
}

/** How a syllable begins. Shapes the attack and the formant glide into the vowel; no noise source. */
export type SongOnsetKind = 'none' | 'nasal' | 'glide-low' | 'glide-high' | 'breath'
export interface SongOnset { name: string; kind: SongOnsetKind }

/**
 * The part of a people's language a song needs. The Yetis' sound system is being designed
 * elsewhere; STAND_IN_TONGUE below holds its place behind this interface until it is published
 * as data, and is then replaced without touching the engine.
 */
export interface SongTongue {
  vowels: readonly SongVowel[]
  /** Index into `vowels` of the closed-mouth hum a lone singer uses. */
  hum: number
  onsets: readonly SongOnset[]
  /**
   * Words that recur, as [onset, vowel] pairs per syllable. The refrain is built from these in
   * order, repeated to its length; calls and answers draw syllables freely.
   */
  refrainWords: readonly (readonly (readonly [number, number])[])[]
}

/** A struck instrument: partial ratios over a low and a high stroke pitch. */
export interface SongPulseInstrument {
  /** Hz of the low and the high stroke's lowest partial. */
  hz: readonly [number, number]
  /** Partial ratios and their levels. Inharmonic for ice and metal, near-harmonic for skin. */
  ratios: readonly number[]
  weights: readonly number[]
  /** Seconds for a stroke to ring down by about 60 dB. */
  ring: number
  /** Level against the voices (1 is the designed balance). */
  level: number
}

export type SongSection = 'call' | 'answer' | 'refrain' | 'rest'

export interface SongPeople {
  id: string
  /** Scale rule: how many pitches, how far the "octave" is stretched, and the step limits (cents). */
  scale: { degrees: readonly [number, number]; octave: readonly [number, number]; step: readonly [number, number] }
  /** Hz range of the tribe's root. */
  root: readonly [number, number]
  /** Seconds per step of the bar, and steps per bar. */
  step: readonly [number, number]
  bar: readonly [number, number]
  /** One verse, a bar per entry. */
  form: readonly SongSection[]
  /** How many call and answer motifs a tribe keeps. */
  pool: { calls: number; answers: number }
  /** Longest single note in steps. Whales: very long. */
  longest: number
  /**
   * Seconds a voice takes to move between pitches. Small is a stepped, sung line; large is a
   * glide between pitches (whale song, #1089).
   */
  glide: number
  /** Strokes per bar; null for a people with no struck instrument. */
  pulse: { strokes: readonly [number, number]; instrument: SongPulseInstrument } | null
  /** Drone level against the voices; 0 for none. */
  drone: number
  /** Formant scale for the smallest and the largest singer (a longer tract lowers every formant). */
  tract: readonly [number, number]
  /** Singers below this size sing one of the tribe's octaves up. */
  childBelow: number
  /** Share of the answering group that sings two scale degrees above the line. */
  parallel: number
  /** Vibrato depth in cents and how loosely the group lands together, in seconds. */
  vibrato: number
  loose: number
  /**
   * Where the song travels. Air: heard from `reach` metres at range 1, dulled by distance.
   * Water: for a people heard under water and through a hull; the engine reads it so a later
   * propagation model can differ. Only 'air' is built.
   */
  medium: 'air' | 'water'
  tongue: SongTongue
}

/**
 * Stand-in for the Yetis' sound system: five vowels and a hum, soft onsets, open syllables.
 * Formants are the textbook neighbourhoods for those vowel qualities.
 */
export const STAND_IN_TONGUE: SongTongue = {
  vowels: [
    { name: 'a', f: [730, 1090, 2440], tilt: [0.5, 0.2], open: 1 },
    { name: 'o', f: [520, 880, 2400], tilt: [0.45, 0.14], open: 0.7 },
    { name: 'u', f: [330, 800, 2250], tilt: [0.3, 0.08], open: 0.4 },
    { name: 'e', f: [480, 1750, 2500], tilt: [0.4, 0.2], open: 0.6 },
    { name: 'ə', f: [560, 1350, 2450], tilt: [0.4, 0.16], open: 0.5 },
    { name: 'm', f: [260, 1050, 2200], tilt: [0.08, 0.03], open: 0 },
  ],
  hum: 5,
  onsets: [
    { name: '', kind: 'none' },
    { name: 'h', kind: 'breath' },
    { name: 'm', kind: 'nasal' },
    { name: 'n', kind: 'nasal' },
    { name: 'w', kind: 'glide-low' },
    { name: 'y', kind: 'glide-high' },
  ],
  refrainWords: [
    [[1, 0], [3, 2]],
    [[4, 1], [2, 4], [5, 0]],
    [[3, 0], [0, 2]],
  ],
}

/** Glacial's keystone people. Low, slow, on struck ice, with a drone the group hums. */
export const YETI: SongPeople = {
  id: 'yeti',
  scale: { degrees: [5, 6], octave: [1170, 1230], step: [90, 400] },
  root: [65, 98],
  step: [0.52, 0.72],
  bar: [7, 13],
  form: ['call', 'answer', 'call', 'answer', 'refrain', 'rest'],
  pool: { calls: 3, answers: 2 },
  longest: 4,
  glide: 0.035,
  pulse: {
    strokes: [3, 5],
    instrument: { hz: [410, 615], ratios: [1, 2.76, 5.4, 8.93], weights: [1, 0.5, 0.22, 0.1], ring: 0.9, level: 1 },
  },
  drone: 1,
  tract: [1.12, 0.74],
  childBelow: 0.45,
  parallel: 0.3,
  vibrato: 14,
  loose: 0.05,
  medium: 'air',
  tongue: STAND_IN_TONGUE,
}
