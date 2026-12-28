/**
 * The Yetis' language as the song engine reads it (#1087). The sounds and words belong to the
 * camp (src/world/yetiCamp/language/words.ts); this only changes their shape, so a word sung at
 * the fire is the word spoken there, in the same local accent.
 */
import { YETI_TRACT, YETI_VOWELS, yetiWord } from '../../world/yetiCamp/language/words'
import type { SongOnset, SongOnsetKind, SongTongue, SongVowel } from './people'

type Formants = readonly [number, number, number]
const formants = (letter: string): Formants => { const [a, b, c] = YETI_TRACT[letter]; return [a, b, c] }

/** What singing adds to a spoken vowel: how the upper formants balance, and how far the mouth opens. */
const SUNG: Record<typeof YETI_VOWELS[number], { tilt: readonly [number, number]; open: number }> = {
  a: { tilt: [0.5, 0.2], open: 1 },
  i: { tilt: [0.35, 0.2], open: 0.35 },
  u: { tilt: [0.3, 0.08], open: 0.4 },
}
const vowels: SongVowel[] = YETI_VOWELS.map(name => ({ name, f: formants(name), ...SUNG[name] }))
/** The family's murmur: m, held. */
const hum = vowels.push({ name: 'm', f: formants('m'), tilt: [0.08, 0.03], open: 0 }) - 1

// h and s carry no formants: they are breath in speech, and a voice sliding down from their
// resonances into the vowel would whistle. A k keeps its own, which is most of what tells it apart.
const KINDS: Record<string, { kind: SongOnsetKind; voiced: boolean }> = {
  m: { kind: 'nasal', voiced: true }, n: { kind: 'nasal', voiced: true },
  w: { kind: 'glide-low', voiced: true }, l: { kind: 'glide-low', voiced: true },
  k: { kind: 'stop', voiced: true }, h: { kind: 'breath', voiced: false }, s: { kind: 'breath', voiced: false },
}
const onsets: SongOnset[] = Object.entries(KINDS).map(([name, { kind, voiced }]) => voiced ? { name, kind, f: formants(name) } : { name, kind })

const onsetOf = new Map(onsets.map((o, i) => [o.name, i])), vowelOf = new Map(vowels.map((v, i) => [v.name, i]))
/** A word is onset and vowel pairs, read left to right. */
function syllables(word: string): [number, number][] {
  const out: [number, number][] = []
  for (let i = 0; i + 1 < word.length; i += 2) out.push([onsetOf.get(word[i]) ?? 0, vowelOf.get(word[i + 1]) ?? 0])
  return out
}

export const YETI_TONGUE: SongTongue = {
  vowels, hum, onsets,
  // The One comes first, so even the shortest refrain names it.
  refrainWords: seed => [syllables(yetiWord('one', seed)), syllables(yetiWord('fire', seed)), syllables(yetiWord('sky', seed))],
}
