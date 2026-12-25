import { hash2 } from '../../terrain/noise'
import { VISITOR_SIGN } from '../../visitorSign'

export const YETI_MEANINGS = ['welcome', 'child', 'fire', 'sky', 'visitor'] as const
export type YetiMeaning = typeof YETI_MEANINGS[number]
export type Glyph = readonly (readonly (readonly [number, number])[])[]

// The first syllable and the outline travel together. The last vowel and the
// slant of the weft below it tell you which gathering made the sign.
const roots = {
  welcome: { stem: 'mal', lines: [
    [[.1,.78],[.25,.47],[.5,.26],[.75,.47],[.9,.78]], [[.5,.26],[.5,.83]],
  ] },
  child: { stem: 'nim', lines: [
    [[.17,.62],[.29,.37],[.5,.26],[.71,.37],[.83,.62]],
    [[.37,.75],[.5,.90],[.63,.75],[.5,.60],[.37,.75]],
  ] },
  fire: { stem: 'kah', lines: [
    [[.17,.27],[.36,.7],[.51,.43],[.65,.92],[.83,.27]], [[.32,.27],[.68,.27]],
  ] },
  sky: { stem: 'sil', lines: [
    [[.1,.48],[.28,.76],[.5,.86],[.72,.76],[.9,.48]], [[.37,.44],[.5,.26],[.63,.44]],
  ] },
  visitor: { stem: 'wan', lines: VISITOR_SIGN },
} as const

// Three vocal tract resonances, then excitation from the throat and from air.
// Lips stay together for m. A tongue closure, a glide and a burst of air need
// quite different approaches to the same open vowel.
export type YetiShape = readonly [f1Hz: number, f2Hz: number, f3Hz: number, voice: number, air: number]
export const YETI_TRACT: Readonly<Record<string, YetiShape>> = {
  m: [245, 960, 2110, .28, .004],
  n: [300, 1650, 2510, .37, .007],
  w: [260, 610, 2040, .48, .009],
  l: [380, 1240, 2640, .54, .012],
  k: [530, 1950, 2400, 0, .32],
  s: [2200, 3910, 5300, 0, .15],
  h: [680, 1320, 2470, 0, .20],
  a: [760, 1240, 2510, 1, .025],
  i: [310, 2260, 3020, .62, .016],
  u: [350, 820, 2180, .62, .019],
}

// The murmur holds the lips together. Each row gives the fraction of the
// utterance, force, pitch ratio and pitch change with the speaker's emphasis.
export const YETI_MURMUR = [
  [0, 0, .94, 0],
  [.23, .88, 1.07, 0],
  [.57, .63, .91, 0],
  [.76, .75, .96, .12],
  [1, 0, .81, 0],
] as const

// Times are fractions of one syllable unless named Seconds. Force scales
// the excitation above. Pitch ratios multiply the speaker's resting pitch.
export const YETI_SPEECH = {
  bands: [{ q: 4, gain: 1 }, { q: 7, gain: .82 }, { q: 9, gain: .46 }],
  level: .45,
  speaker: {
    minSize: .3, maxSize: 1.2, tractScale: .86, tractShift: .62,
    baseHz: 83, sizeHz: 158, pitchFloor: .95, pitchRange: .1,
  },
  first: { stress: 1, lift: 1.09, liftRange: .16, finish: .88, finishRange: .09 },
  second: { stress: .71, stressRange: .16, lift: .98, liftRange: .13, replyFinish: .83, callFinish: 1.09 },
  onset: {
    attack: .18, kSeconds: .016, maxSeconds: .05, startPitch: .92,
    // The rounded lips of a w last long enough to hear, or "wanu" passes for "malu" (a listener,
    // 24 December 2026). A small body holds them longer: its voice is higher and its words
    // shorter, and a phone speaker kept only the ending. The share guards the shortest words.
    wAttack: .42, wSeconds: .089, wSmallSeconds: .016,
    peak: .45, peakPitch: .98, endForce: .8, endPitch: 1.03,
    closureSeconds: .012, closure: .04,
  },
  vowel: {
    transitionSeconds: .033, transition: .15, force: .67, pitch: 1.04, swellSeconds: .01,
    shoulder: .63, shoulderForce: .85, shoulderPitchWeight: .48,
    tail: .84, tailForce: .54, releasePitch: .94,
  },
} as const

export const YETI_VOWELS = ['a', 'i', 'u'] as const
const accent = (seed: number) => hash2(seed, 1087, 37) % YETI_VOWELS.length

/**
 * Read two onset and vowel pairs from left to right. For example, "wani"
 * is w + a, then n + i. Only the last vowel changes with the local accent.
 * The One has a spoken name, without a written likeness.
 */
export function yetiWord(meaning: YetiMeaning | 'one', seed: number): string {
  return (meaning === 'one' ? 'lum' : roots[meaning].stem) + YETI_VOWELS[accent(seed)]
}

/** Normalized polylines, y up. Make once when laying out the textile. */
export function yetiGlyph(meaning: YetiMeaning, seed: number): Glyph {
  const rise = .05 * (accent(seed) - 1)
  if (meaning === 'visitor') return [...VISITOR_SIGN, [[.05,.075 - rise],[.35,.075 + rise]]]
  return [...roots[meaning].lines, [[.35,.1 - rise],[.65,.1 + rise]]]
}
