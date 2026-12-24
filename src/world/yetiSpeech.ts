/**
 * A Yeti said something (#1087). The camp says so here and the audio listens
 * (src/audio/index.ts); neither imports the other, as with creatureSounds.ts.
 *
 * Emit once per phrase, 0.2 to 0.5 s before it starts, timed by the room's clock so that everyone
 * in a room hears it with the same mouth and hands. A phrase already more than YETI_LATE seconds
 * old, or more than YETI_EARLY ahead, is not played. Emit nothing for a Yeti that is not there or
 * not drawn.
 */

/** The longest one phrase may last, seconds. */
export const YETI_PHRASE_MAX = 4
/** A phrase older than this when it is emitted is dropped, seconds: a stalled tab must not come back to a crowd talking at once. */
export const YETI_LATE = .25
/** And one further ahead than this: it would hold a place among the voices without a sound. */
export const YETI_EARLY = 1

export interface YetiPhrase {
  /** Which Yeti, the same number every time. A new phrase from it ends its last one. */
  speaker: number
  /** The mouth, in world metres, when the phrase starts. The voice stays there. */
  x: number; y: number; z: number
  /** Seconds into the phrase; below 0 when it has not started yet. */
  elapsed: number
  /** Seconds the whole phrase lasts, YETI_PHRASE_MAX at most. */
  duration: number
  /** 0 to 1. The hour's weight goes here. */
  level: number
  /** The body, 1 for a grown Yeti. A smaller one speaks higher. */
  size: number
  /** What the voice builds its syllables from, alike for everyone in the room. */
  seed: number; slot: number
  kind: 'call' | 'reply' | 'murmur'
  meaning: string
}

export interface YetiListener {
  /** The phrase may be one reused object: read it before returning. */
  phrase(phrase: Readonly<YetiPhrase>): void
  cancel(speaker: number): void
}

const listeners: YetiListener[] = []

/** Hear every phrase until the returned function is called. */
export function onYetiPhrase(listener: YetiListener): () => void {
  listeners.push(listener)
  return () => {
    const i = listeners.indexOf(listener)
    if (i >= 0) listeners.splice(i, 1)
  }
}

export function emitYetiPhrase(phrase: Readonly<YetiPhrase>): void {
  for (let i = 0; i < listeners.length; i++) listeners[i].phrase(phrase)
}

/** That Yeti went out of sight: its voice fades at once. Nothing happens if it was silent. */
export function cancelYetiPhrase(speaker: number): void {
  for (let i = 0; i < listeners.length; i++) listeners[i].cancel(speaker)
}
