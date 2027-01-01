/**
 * The tune a landmark plays for company (#939, `world.landmarkChorus`): each person who gathers
 * beside the first adds struck notes of one shared melody. Nothing is held, so nothing hums.
 *
 * Time is the room's clock and the melody is a pure function of it, so everybody in a room hears
 * the same note at the same moment with no message. MonumentSystem steps it once a frame and lights
 * each note; the voice (src/audio/landmarkVoice.ts) plays what it finds struck. The light therefore
 * works muted, and no note sounds without it.
 *
 * Pure: no Three.js, no DOM, nothing allocated per step.
 */
import { chorusVoice, type LandmarkResonance } from './landmarkResonance'
import { hash2 } from './noise'

/** Seconds a step lasts, steps in a verse, and verses before the melody comes round again. */
export const TUNE_STEP = 0.25
export const TUNE_VERSE = 32
const TUNE_VERSES = 4

/** A struck note: who brought it (the 2nd, 3rd or 4th person), its degree on the chord, its force 0..1. */
export interface TuneNote { person: number; degree: number; force: number }

/** [step, degree, force]: the second person brings the melody, the third answers it, the fourth decorates it. */
const PARTS: readonly (readonly (readonly [number, number, number])[])[] = [
  [[0, 2, 1], [3, 3, 0.7], [6, 4, 0.9], [10, 3, 0.7], [16, 2, 1], [19, 3, 0.7], [22, 1, 0.8], [26, 0, 0.9]],
  [[8, 5, 0.8], [12, 4, 0.6], [13, 5, 0.7], [24, 4, 0.8], [28, 2, 0.6], [29, 3, 0.6]],
  [[4, 6, 0.5], [5, 7, 0.55], [20, 6, 0.5], [21, 7, 0.55], [30, 8, 0.5]],
]
/** The highest degree any verse can reach, for whoever prepares the notes ahead. */
export const TUNE_TOP = 9

const chance = (step: number, salt: number) => hash2(step, salt, 939) / 4294967296

/**
 * What part `person` strikes on the room's step `step`, or null. Four verses, so it does not wear
 * out: the melody, the melody with some light notes left out, the same a degree higher, and its
 * opening alone with a rest after it.
 */
export function tuneNote(step: number, person: number, out: TuneNote): TuneNote | null {
  const part = PARTS[person - 2]
  if (!part || !Number.isFinite(step)) return null
  const at = ((step % TUNE_VERSE) + TUNE_VERSE) % TUNE_VERSE
  const turn = Math.floor(step / TUNE_VERSE), verse = ((turn % TUNE_VERSES) + TUNE_VERSES) % TUNE_VERSES
  if (verse === 3 && at > 12) return null
  for (let i = 0; i < part.length; i++) {
    const note = part[i]
    if (note[0] !== at) continue
    // Numbers that fit the hash: a room's clock counts from 1970.
    const salt = turn % 65536 * TUNE_VERSE + at
    if (verse !== 0 && note[2] < 0.75 && chance(salt, person) < 0.35) return null
    out.person = person
    out.degree = note[1] + (verse === 2 ? 1 : 0)
    out.force = note[2] * (0.85 + 0.15 * chance(salt, person + 8))
    return out
  }
  return null
}

export interface LandmarkTune {
  /** The room's step last passed; NaN while nobody has company here. */
  step: number
  /** Notes struck in this frame, in `notes`, and how many seconds ago. */
  struck: number
  late: number
  readonly notes: readonly TuneNote[]
  /** 0..1, the light of the last notes: up within a frame or two, away in about a second. */
  glow: number
  /** Where `glow` is heading. */
  flare: number
}

export const newTune = (): LandmarkTune => ({
  step: NaN, struck: 0, late: 0, glow: 0, flare: 0,
  notes: [0, 1, 2].map(() => ({ person: 0, degree: 0, force: 0 })),
})

/** The one tune of the world being played, beside `landmarkResonance`. */
export const landmarkTune = newTune()

/** Seconds the light takes to come up to a note and to leave it. Slow enough to be a pulse and never a strobe. */
const GLOW_RISE = 0.06
const GLOW_FALL = 0.38

/** Advance the tune to the room's time `room`, `dt` seconds after the last frame. */
export function stepTune(t: LandmarkTune, s: LandmarkResonance, dt: number, room: number): void {
  const step = dt > 0 ? Math.min(dt, 0.25) : 0
  t.struck = 0
  if (s.active && s.chorus > 1 && Number.isFinite(room)) {
    const at = Math.floor(room / TUNE_STEP)
    // On the first frame, after a pause and when the clock is corrected, take the tune up where it is and strike nothing late.
    const next = at === t.step + 1 || at === t.step + 2
    if (next) {
      for (let person = 2; person <= 4; person++) {
        const there = chorusVoice(s.chorus, person)
        if (!(there > 0.05)) continue
        const note = tuneNote(at, person, t.notes[t.struck])
        if (!note) continue
        note.force *= there
        t.flare = Math.max(t.flare, note.force)
        t.struck++
      }
      t.late = room - at * TUNE_STEP
    }
    t.step = at
  } else t.step = NaN
  t.glow += (t.flare - t.glow) * (1 - Math.exp(-step / GLOW_RISE))
  t.flare *= Math.exp(-step / GLOW_FALL)
  if (!(t.flare > 1e-3)) { t.flare = 0; if (!(t.glow > 1e-3)) t.glow = 0 }
}

/** Forget everything: another world, or none. */
export function clearTune(t: LandmarkTune): void {
  t.step = NaN; t.struck = 0; t.late = 0; t.glow = 0; t.flare = 0
}
