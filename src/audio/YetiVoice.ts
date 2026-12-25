import type { YetiPhrase } from '../world/yetiSpeech'
import { hash2 } from '../world/terrain/noise'
import { FIRST_END, SECOND_ONSET, VOWEL_PEAK } from '../world/yetiCamp/language/timing'
import {
  YETI_MEANINGS, YETI_MURMUR, YETI_SPEECH as speech, YETI_TRACT as tract, yetiWord, type YetiShape,
} from '../world/yetiCamp/language/words'
import { holdGain } from './holdGain'
import { clampAudioHz } from './nyquist'

/** One short utterance on the mixer's positioned output. All times on the audio clock. */
export function synthYetiVoice(
  context: BaseAudioContext, output: AudioNode, noise: AudioBuffer,
  phrase: Readonly<YetiPhrase>, startAt: number, onEnd: () => void,
): () => void {
  const throat = context.createOscillator(), air = context.createBufferSource()
  const voiced = context.createGain(), breath = context.createGain(), out = context.createGain()
  const nodes: AudioNode[] = [throat, air, voiced, breath, out]
  throat.type = 'sawtooth'
  air.buffer = noise
  air.loop = true
  throat.connect(voiced)
  air.connect(breath)
  const bands = speech.bands.map(({ q, gain }) => {
    const filter = context.createBiquadFilter(), trim = context.createGain()
    filter.type = 'bandpass'
    filter.Q.value = q
    trim.gain.value = gain
    voiced.connect(filter)
    breath.connect(filter)
    filter.connect(trim).connect(out)
    nodes.push(filter, trim)
    return filter.frequency
  })
  out.gain.value = speech.level * phrase.level
  out.connect(output)

  const { seed, slot, speaker, duration, kind, meaning } = phrase
  const end = startAt + duration
  const { speaker: body, first, second, onset: attackShape, vowel: release } = speech
  const small = 1 - Math.max(body.minSize, Math.min(body.maxSize, phrase.size))
  const lengthScale = body.tractScale + body.tractShift * small
  const pitch = (body.baseHz + body.sizeHz * small) * (body.pitchFloor + body.pitchRange * hash2(speaker, 1, seed) / 4294967296)
  const emphasis = hash2(slot, speaker, seed) / 4294967296
  const set = (param: AudioParam, value: number, time: number) => {
    if (time === startAt) param.setValueAtTime(value, time)
    else param.linearRampToValueAtTime(value, time)
  }
  function shape(time: number, target: YetiShape, force: number, inflection: number) {
    for (let i = 0; i < bands.length; i++) {
      set(bands[i], clampAudioHz(context, target[i] * lengthScale, 1), time)
    }
    set(voiced.gain, target[3] * force, time)
    set(breath.gain, target[4] * force, time)
    set(throat.frequency, pitch * inflection, time)
  }

  if (kind === 'murmur') {
    for (const [at, force, ratio, range] of YETI_MURMUR) {
      shape(startAt + duration * at, tract.m, force, ratio + range * emphasis)
    }
  } else {
    const word = yetiWord(meaning === 'one' ? meaning : YETI_MEANINGS.find(m => m === meaning) ?? 'welcome', seed)
    // Carry the root into the child's reply. The elder lifts the last vowel
    // slightly, while the child stresses the beginning and trails off.
    function syllable(offset: number, from: number, to: number, stress: number, finish: number) {
      const onset = tract[word[offset]], vowel = tract[word[offset + 1]]
      const span = to - from
      const attack = word[offset] === 'w'
        ? Math.min(span * attackShape.wAttack, attackShape.wSeconds + attackShape.wSmallSeconds * small)
        : Math.min(span * attackShape.attack, word[offset] === 'k' ? attackShape.kSeconds : attackShape.maxSeconds)
      const lift = offset === 0 ? first.lift + first.liftRange * emphasis : second.lift + second.liftRange * (1 - emphasis)
      shape(from, onset, 0, attackShape.startPitch)
      shape(from + attack * attackShape.peak, onset, stress, attackShape.peakPitch)
      // Close the air after a burst before moving the resonances into
      // the vowel. Otherwise a hiss sweeps through the whole voice.
      if (onset[3] === 0) {
        shape(from + attack, onset, 0, attackShape.endPitch)
        shape(from + attack + Math.min(attackShape.closureSeconds, attackShape.closure * span), vowel, 0, attackShape.endPitch)
      } else shape(from + attack, onset, stress * attackShape.endForce, attackShape.endPitch)
      const open = attack + Math.min(release.transitionSeconds, release.transition * span)
      shape(from + open, vowel, release.force * stress, release.pitch)
      // A long w in a short word takes its time from the vowel, whose peak then waits for it.
      shape(from + Math.max(span * VOWEL_PEAK, open + release.swellSeconds), vowel, stress, lift)
      shape(from + span * release.shoulder, vowel, release.shoulderForce * stress, (lift + finish) * release.shoulderPitchWeight)
      shape(from + span * release.tail, vowel, release.tailForce * stress, finish)
      shape(to, vowel, 0, finish * release.releasePitch)
    }
    syllable(0, startAt, startAt + duration * FIRST_END, first.stress, first.finish + first.finishRange * emphasis)
    syllable(2, startAt + duration * SECOND_ONSET, end, second.stress + second.stressRange * emphasis,
      kind === 'reply' ? second.replyFinish : second.callFinish)
  }

  let ended = false, stopping = false
  function disconnect() {
    if (ended) return
    ended = true
    throat.onended = null
    context.removeEventListener('statechange', interrupted)
    for (const node of nodes) node.disconnect()
    onEnd()
  }
  function interrupted() {
    if (context.state !== 'running') {
      throat.stop()
      air.stop()
      disconnect()
    }
  }
  context.addEventListener('statechange', interrupted)
  throat.onended = disconnect
  throat.start(startAt)
  air.start(startAt, emphasis * noise.duration)
  throat.stop(end)
  air.stop(end)
  return () => {
    if (ended || stopping) return
    stopping = true
    const now = context.currentTime
    if (now <= startAt || now >= end || context.state !== 'running') {
      throat.stop(now)
      air.stop(now)
      disconnect()
      return
    }
    const until = Math.min(end, now + .045)
    holdGain(out.gain, now)
    out.gain.linearRampToValueAtTime(0, until)
    throat.stop(until)
    air.stop(until)
  }
}
