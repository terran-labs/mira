/**
 * A placeholder for the Yetis' voice (#1087): one hummed note per phrase, so that the hook in
 * index.ts can be heard and tested before the real voice exists. src/audio/YetiVoice.ts, from the
 * Yeti lane, replaces this file and its import; the signature is the same.
 */
import type { YetiPhrase } from '../world/yetiSpeech'
import { holdGain } from './holdGain'
import { clampAudioHz } from './nyquist'

/** Seconds a voice takes to go when it is stopped early. */
const LETTING_GO = .08

/** Speak `phrase` from `startAt` on the audio clock. `onEnd` runs once, with every node disconnected. */
export function synthYetiVoice(
  context: BaseAudioContext, output: AudioNode, _noise: AudioBuffer,
  phrase: Readonly<YetiPhrase>, startAt: number, onEnd: () => void,
): () => void {
  const throat = context.createOscillator(), mouth = context.createBiquadFilter(), out = context.createGain()
  const end = startAt + phrase.duration, hz = 92 / Math.max(.3, phrase.size)
  throat.type = 'sawtooth'; mouth.type = 'lowpass'; mouth.frequency.value = clampAudioHz(context, hz * 5, 1)
  throat.frequency.setValueAtTime(clampAudioHz(context, hz * 1.12, 1), startAt)
  throat.frequency.linearRampToValueAtTime(clampAudioHz(context, hz * .94, 1), end)
  out.gain.setValueAtTime(0, startAt)
  out.gain.linearRampToValueAtTime(.12 * phrase.level, startAt + Math.min(.12, phrase.duration / 3))
  out.gain.setValueAtTime(.12 * phrase.level, end - Math.min(.2, phrase.duration / 3))
  out.gain.linearRampToValueAtTime(0, end)
  throat.connect(mouth).connect(out).connect(output)
  let ended = false, stopping = false
  throat.onended = () => {
    if (ended) return
    ended = true
    for (const node of [throat, mouth, out]) node.disconnect()
    onEnd()
  }
  throat.start(startAt); throat.stop(end + .02)
  return () => {
    if (ended || stopping) return
    stopping = true
    const now = context.currentTime
    holdGain(out.gain, now); out.gain.linearRampToValueAtTime(0, now + LETTING_GO)
    throat.stop(now + LETTING_GO)
  }
}
