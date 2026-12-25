import { YETI_FAMILY } from '../../creatures/glacialFauna/yetiSpecies'
import { hash2 } from '../../terrain/noise'
import { YETI_MEANINGS, YETI_SPEECH, yetiWord, type YetiMeaning } from './words'

export interface YetiSpeechCue {
  seed: number
  slot: number
  /** -1 between turns. A speaker is selected a little early for audio scheduling. */
  speaker: number
  kind: 'call' | 'reply' | 'murmur'
  meaning: YetiMeaning
  elapsed: number
  duration: number
  voiceOpen: number
  untilCall: number
  replyDelay: number
  /** No room for a whole exchange, including the hand lesson. */
  skipped: boolean
}

export function createYetiSpeechCue(): YetiSpeechCue {
  return { seed: 0, slot: 0, speaker: -1, kind: 'call', meaning: 'welcome',
    elapsed: 0, duration: 0, voiceOpen: 0, untilCall: 0, replyDelay: 0, skipped: false }
}

const unit = (slot: number, stream: number, seed: number) => hash2(slot, stream, seed) / 4294967296

interface SpeechWindow { start: number; length: number; slot: number }
type WindowReader = (seed: number, seconds: number, out: SpeechWindow) => void
const windowOut: SpeechWindow = { start: 0, length: 0, slot: 0 }
let readWindow: WindowReader | undefined

/** Install the shared verse clock once, even for muted players. Camps without
 * songs keep their usual conversation. Both clocks include the tribe's phase. */
export function setYetiSpeechWindow(reader?: WindowReader): WindowReader | undefined {
  const previous = readWindow
  readWindow = reader
  return previous
}

// The child looks up before the first word. The elder watches the reply
// until its last nod, slightly longer than the longest closing murmur.
const FADE = .30
const CONVERSATION_PERIOD = 12
export const LOOK_UP = .35, WATCH_BEFORE_REPLY = .33, WATCH_DURATION = 2.6

// Normalized articulation shared by the jaw and the vocal tract.
export const SECOND_ONSET = .53
export const FIRST_END = .49
export const VOWEL_PEAK = .39
const { speaker, onset, vowel } = YETI_SPEECH
export const smallness = (size: number) => 1 - Math.max(speaker.minSize, Math.min(speaker.maxSize, size))

/** Seconds from the start of one syllable. A long rounded w delays the
 * open vowel in a child's short reply without moving the next syllable. */
export function syllableTiming(letter: string, span: number, small: number,
  out: { attack: number; open: number; peak: number }) {
  out.attack = letter === 'w'
    ? Math.min(span * onset.wAttack, onset.wSeconds + onset.wSmallSeconds * small)
    : Math.min(span * onset.attack, letter === 'k' ? onset.kSeconds : onset.maxSeconds)
  out.open = out.attack + Math.min(vowel.transitionSeconds, vowel.transition * span)
  out.peak = Math.max(span * VOWEL_PEAK, out.open + vowel.swellSeconds)
  return out
}

// Only the final vowel varies with the tribe. Cache the consonants for both syllables.
const words = YETI_MEANINGS.map(meaning => yetiWord(meaning, 0))
const jaw = { attack: 0, open: 0, peak: 0 }
const ease = (x: number) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x)
function opening(t: number, letter: string, span: number, small: number) {
  if (t <= .13 || t >= 1) return 0
  const peak = syllableTiming(letter, span, small, jaw).peak / span
  return ease((t - .13) / (peak - .13)) * ease((1 - t) / .35)
}

/** Read from room seconds plus the gathering's fixed phase. No local clock or accumulated time. */
export function yetiSpeechAt(seed: number, seconds: number, out: YetiSpeechCue): YetiSpeechCue {
  out.speaker = -1
  out.voiceOpen = out.elapsed = out.duration = 0
  out.skipped = true
  out.kind = 'call'
  out.seed = out.slot = 0
  out.meaning = 'welcome'
  out.untilCall = out.replyDelay = 0
  if (!Number.isFinite(seconds) || !Number.isFinite(seed)) return out
  let slot: number, untilCall: number, available = Infinity
  if (readWindow) {
    readWindow(seed, seconds, windowOut)
    const { start, length } = windowOut
    slot = windowOut.slot
    if (!Number.isFinite(start + length) || !Number.isSafeInteger(slot)) return out
    untilCall = start - seconds + FADE + LOOK_UP
    available = length - FADE - LOOK_UP
  } else {
    slot = Math.floor(seconds / CONVERSATION_PERIOD)
    untilCall = .65 + 1.8 * unit(slot, 2, seed) - (seconds - slot * CONVERSATION_PERIOD)
  }
  const count = YETI_MEANINGS.length
  // Visit the whole vocabulary in each round, in a different starting place.
  const shift = hash2(Math.floor(slot / count), 1, seed) % count
  out.seed = seed
  out.slot = slot
  const wordIndex = ((slot + shift) % count + count) % count
  out.meaning = YETI_MEANINGS[wordIndex]
  out.untilCall = untilCall
  out.replyDelay = 1.35 + .55 * unit(slot, 3, seed)
  if (available < out.replyDelay - WATCH_BEFORE_REPLY + WATCH_DURATION) return out
  out.skipped = false
  const afterCall = -out.untilCall
  const murmurAt = out.replyDelay + 1.25 + .48 * unit(slot, 4, seed)
  const murmur = afterCall >= murmurAt - .3
  const reply = afterCall >= out.replyDelay - .3
  out.kind = murmur ? 'murmur' : reply ? 'reply' : 'call'
  if (murmur && unit(slot, 5, seed) < .4) return out
  const elapsed = afterCall - (murmur ? murmurAt : reply ? out.replyDelay : 0)
  const duration = murmur ? .26 + .18 * unit(slot, 6, seed)
    : reply ? .50 + .17 * unit(slot, 7, seed) : .68 + .18 * unit(slot, 8, seed)
  if (elapsed < -.3 || elapsed >= duration) return out
  out.speaker = reply && !murmur ? 3 : 0
  out.elapsed = elapsed
  out.duration = duration
  if (!murmur) {
    const t = elapsed / duration
    const small = smallness(YETI_FAMILY[out.speaker].spec.scale)
    const word = words[wordIndex]
    out.voiceOpen = opening(t / FIRST_END, word[0], duration * FIRST_END, small)
      + .8 * opening((t - SECOND_ONSET) / (1 - SECOND_ONSET), word[2], duration * (1 - SECOND_ONSET), small)
  }
  return out
}
