import { hash2 } from '../../terrain/noise'
import { YETI_MEANINGS, type YetiMeaning } from './words'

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
}

export function createYetiSpeechCue(): YetiSpeechCue {
  return { seed: 0, slot: 0, speaker: -1, kind: 'call', meaning: 'welcome',
    elapsed: 0, duration: 0, voiceOpen: 0, untilCall: 0, replyDelay: 0 }
}

const unit = (slot: number, stream: number, seed: number) => hash2(slot, stream, seed) / 4294967296

// Normalized articulation shared by the jaw and the vocal tract.
export const SECOND_ONSET = .53
export const FIRST_END = .49
export const VOWEL_PEAK = .39
const ease = (x: number) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x)
function opening(t: number) {
  return ease((t - .13) / (VOWEL_PEAK - .13)) * ease((1 - t) / .35)
}

/** Read from room seconds plus the gathering's fixed phase. No local clock or accumulated time. */
export function yetiSpeechAt(seed: number, seconds: number, out: YetiSpeechCue): YetiSpeechCue {
  out.speaker = -1
  out.voiceOpen = out.elapsed = out.duration = 0
  if (!Number.isFinite(seconds) || !Number.isFinite(seed)) return out
  const slot = Math.floor(seconds / 7.5)
  const count = YETI_MEANINGS.length
  // Visit the whole vocabulary in each round, in a different starting place.
  const shift = hash2(Math.floor(slot / count), 1, seed) % count
  out.seed = seed
  out.slot = slot
  out.meaning = YETI_MEANINGS[((slot + shift) % count + count) % count]
  out.untilCall = .65 + 1.8 * unit(slot, 2, seed) - (seconds - slot * 7.5)
  out.replyDelay = 1.35 + .55 * unit(slot, 3, seed)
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
    out.voiceOpen = opening(t / FIRST_END) + .8 * opening((t - SECOND_ONSET) / (1 - SECOND_ONSET))
  }
  return out
}
