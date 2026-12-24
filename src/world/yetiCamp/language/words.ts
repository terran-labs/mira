import { hash2 } from '../../terrain/noise'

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
  visitor: { stem: 'wan', lines: [
    [[.16,.84],[.12,.64],[.17,.45],[.31,.31],[.5,.26],[.69,.31],[.83,.45],[.88,.64],[.84,.84]],
    [[.5,.92],[.5,.52]],
  ] },
} as const

const endings = ['a', 'i', 'u'] as const
const accent = (seed: number) => hash2(seed, 1087, 37) % endings.length

/** The One has a spoken name, without a written likeness. */
export function yetiWord(meaning: YetiMeaning | 'one', seed: number): string {
  return (meaning === 'one' ? 'lum' : roots[meaning].stem) + endings[accent(seed)]
}

/** Normalized polylines, y up. Make once when laying out the textile. */
export function yetiGlyph(meaning: YetiMeaning, seed: number): Glyph {
  const rise = .05 * (accent(seed) - 1)
  return [...roots[meaning].lines, [[.35,.1 - rise],[.65,.1 + rise]]]
}
