import { YETI_FAMILY } from '../../creatures/glacialFauna/yetiSpecies'
import { cancelYetiPhrase, emitYetiPhrase, YETI_LATE, type YetiPhrase } from '../../yetiSpeech'
import type { YetiSpeechCue } from './timing'

export * from './timing'
export * from './words'

type Mouth = { x: number; y: number; z: number }

/**
 * Keep one per gathering. Pass null for a hidden mouth, including on teardown.
 * An interrupted word stays spent even if that Yeti comes straight back into view.
 */
export function createYetiSpeechEmitter() {
  let active = false
  const phrase: YetiPhrase = {
    speaker: -1, seed: 0, slot: 0, kind: 'call', meaning: 'welcome',
    elapsed: 0, duration: 0, level: 0, size: 1, x: 0, y: 0, z: 0,
  }
  return (cue: Readonly<YetiSpeechCue>, mouth: Mouth | null, weight: number): void => {
    const same = phrase.seed === cue.seed && phrase.slot === cue.slot &&
      phrase.speaker === cue.speaker && phrase.kind === cue.kind
    const member = YETI_FAMILY[cue.speaker]
    const visible = member && mouth && Number.isFinite(mouth.x + mouth.y + mouth.z) && weight > 0
    if (active && (!same || !visible)) {
      active = false
      cancelYetiPhrase(phrase.speaker)
    }
    if (!visible || !mouth || same || cue.elapsed > YETI_LATE) return
    phrase.speaker = cue.speaker
    phrase.seed = cue.seed
    phrase.slot = cue.slot
    phrase.kind = cue.kind
    phrase.meaning = cue.meaning
    phrase.elapsed = cue.elapsed
    phrase.duration = cue.duration
    phrase.level = Math.min(1, weight)
    phrase.size = member.spec.scale
    phrase.x = mouth.x
    phrase.y = mouth.y
    phrase.z = mouth.z
    active = true
    emitYetiPhrase(phrase)
  }
}
