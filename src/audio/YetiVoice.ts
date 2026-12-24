import type { YetiPhrase } from '../world/yetiSpeech'
import { hash2 } from '../world/terrain/noise'
import { FIRST_END, SECOND_ONSET, VOWEL_PEAK } from '../world/yetiCamp/language/timing'
import { YETI_MEANINGS, yetiWord } from '../world/yetiCamp/language/words'
import { holdGain } from './holdGain'
import { clampAudioHz } from './nyquist'

// Three vocal tract resonances, then excitation from the throat and from air.
// Lips stay together for m. A tongue closure, a glide and a burst of air need
// quite different approaches to the same open vowel.
type Shape = readonly [number, number, number, number, number]
const tract: Record<string, Shape> = {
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
  const bands = [4, 7, 9].map((q, i) => {
    const filter = context.createBiquadFilter(), trim = context.createGain()
    filter.type = 'bandpass'
    filter.Q.value = q
    trim.gain.value = [1, .82, .46][i]
    voiced.connect(filter)
    breath.connect(filter)
    filter.connect(trim).connect(out)
    nodes.push(filter, trim)
    return filter.frequency
  })
  out.gain.value = .45 * phrase.level
  out.connect(output)

  const { seed, slot, speaker, duration, kind, meaning } = phrase
  const end = startAt + duration
  const small = 1 - Math.max(.3, Math.min(1.2, phrase.size))
  const lengthScale = .86 + .62 * small
  const pitch = (83 + 158 * small) * (.95 + .1 * hash2(speaker, 1, seed) / 4294967296)
  const emphasis = hash2(slot, speaker, seed) / 4294967296
  const set = (param: AudioParam, value: number, time: number) => {
    if (time === startAt) param.setValueAtTime(value, time)
    else param.linearRampToValueAtTime(value, time)
  }
  function shape(time: number, target: Shape, force: number, inflection: number) {
    for (let i = 0; i < bands.length; i++) {
      set(bands[i], clampAudioHz(context, target[i] * lengthScale, 1), time)
    }
    set(voiced.gain, target[3] * force, time)
    set(breath.gain, target[4] * force, time)
    set(throat.frequency, pitch * inflection, time)
  }

  if (kind === 'murmur') {
    shape(startAt, tract.m, 0, .94)
    shape(startAt + duration * .23, tract.m, .88, 1.07)
    shape(startAt + duration * .57, tract.m, .63, .91)
    shape(startAt + duration * .76, tract.m, .75, .96 + .12 * emphasis)
    shape(end, tract.m, 0, .81)
  } else {
    const word = yetiWord(meaning === 'one' ? meaning : YETI_MEANINGS.find(m => m === meaning) ?? 'welcome', seed)
    // Carry the root into the child's reply. The elder lifts the last vowel
    // slightly, while the child stresses the beginning and trails off.
    function syllable(offset: number, from: number, to: number, stress: number, finish: number) {
      const onset = tract[word[offset]], vowel = tract[word[offset + 1]]
      const span = to - from
      const attack = Math.min(span * .18, word[offset] === 'k' ? .016 : .05)
      const lift = offset === 0 ? 1.09 + .16 * emphasis : .98 + .13 * (1 - emphasis)
      shape(from, onset, 0, .92)
      shape(from + attack * .45, onset, stress, .98)
      // Close the air after a burst before moving the resonances into
      // the vowel. Otherwise a hiss sweeps through the whole voice.
      if (onset[3] === 0) {
        shape(from + attack, onset, 0, 1.03)
        shape(from + attack + Math.min(.012, .04 * span), vowel, 0, 1.03)
      } else shape(from + attack, onset, stress * .8, 1.03)
      shape(from + attack + Math.min(.033, .15 * span), vowel, .67 * stress, 1.04)
      shape(from + span * VOWEL_PEAK, vowel, stress, lift)
      shape(from + span * .63, vowel, .85 * stress, (lift + finish) * .48)
      shape(from + span * .84, vowel, .54 * stress, finish)
      shape(to, vowel, 0, finish * .94)
    }
    syllable(0, startAt, startAt + duration * FIRST_END, 1, .88 + .09 * emphasis)
    syllable(2, startAt + duration * SECOND_ONSET, end, .71 + .16 * emphasis, kind === 'reply' ? .83 : 1.09)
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
