import { describe, expect, it, vi } from 'vitest'
import { synthYetiVoice } from '../../src/audio/YetiVoice'
import { YETI_FAMILY } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import { onYetiPhrase, type YetiPhrase } from '../../src/world/yetiSpeech'
import {
  createYetiSpeechCue, createYetiSpeechEmitter, YETI_MEANINGS, yetiGlyph, yetiSpeechAt, yetiWord,
  FIRST_END, setYetiSpeechWindow, YETI_TRACT, YETI_VOWELS,
} from '../../src/world/yetiCamp/language'

const seed = 526290
const at = (seconds: number) => yetiSpeechAt(seed, seconds, createYetiSpeechCue())
const mouth = { x: 2, y: 3, z: 4 }

describe('speech by the hearth', () => {
  it('has an audible tract shape for both onset and vowel pairs in every accent', () => {
    const vowels = new Set<string>(YETI_VOWELS)
    for (const meaning of [...YETI_MEANINGS, 'one'] as const) {
      const word = yetiWord(meaning, seed)
      expect(word).toHaveLength(4)
      expect(vowels.has(word[3])).toBe(true)
      for (const ending of vowels) {
        const variant = word.slice(0, 3) + ending
        for (const offset of [0, 2]) {
          expect(vowels.has(variant[offset])).toBe(false)
          expect(vowels.has(variant[offset + 1])).toBe(true)
          for (const letter of [variant[offset], variant[offset + 1]]) {
            const shape = YETI_TRACT[letter]
            expect(shape, variant).toBeDefined()
            expect(shape.every(Number.isFinite)).toBe(true)
            expect(shape[3] + shape[4]).toBeGreaterThan(0)
          }
        }
      }
    }
  })

  it('keeps the visitor sign readable across accents and the words distinct', () => {
    const accents = new Map<string, string>()
    for (let tribe = seed; tribe < seed + 40; tribe++) {
      const words = YETI_MEANINGS.map(m => yetiWord(m, tribe))
      expect(new Set([...words, yetiWord('one', tribe)]).size).toBe(words.length + 1)
      const visitor = yetiGlyph('visitor', tribe)
      expect(visitor.slice(0, -1)).toEqual(yetiGlyph('visitor', seed).slice(0, -1))
      // The accent sits in the lower left hem, clear of the track and the sun.
      for (const [x, y] of visitor.at(-1)!) {
        expect(x).toBeGreaterThan(0)
        expect(x).toBeLessThan(.5)
        expect(y).toBeGreaterThan(0)
        expect(y).toBeLessThan(Math.min(...visitor.slice(0, -1).flat().map(point => point[1])))
      }
      const weft = JSON.stringify(visitor.at(-1))
      if (accents.has(weft)) expect(accents.get(weft)).toBe(yetiWord('visitor', tribe))
      accents.set(weft, yetiWord('visitor', tribe))
    }
    expect(new Set(accents.values()).size).toBeGreaterThan(1)
  })

  it('keeps a late arrival in time with the mouths and spaces exchanges when there is no song', () => {
    const previous = setYetiSpeechWindow(undefined)
    const emit = createYetiSpeechEmitter(), cue = createYetiSpeechCue()
    const heard: YetiPhrase[] = []
    const off = onYetiPhrase({ phrase: p => heard.push({ ...p }), cancel() {} })
    let previousEnd = -Infinity, lastCall: number | undefined
    try {
      for (let i = 0; i < 120 * 30; i++) {
        const seconds = i / 30
        yetiSpeechAt(seed, seconds, cue)
        if (i % 47 === 0) expect(cue).toEqual(at(seconds))
        if (cue.kind === 'murmur' || cue.speaker < 0 || cue.elapsed <= 0) expect(cue.voiceOpen).toBe(0)
        const before = heard.length
        emit(cue, mouth, 1)
        emit(cue, mouth, 1)
        if (heard.length === before) continue
        expect(heard.length).toBe(before + 1)
        const start = seconds - cue.elapsed
        expect(start).toBeGreaterThan(previousEnd)
        previousEnd = start + cue.duration
        if (cue.kind === 'call') {
          if (lastCall !== undefined) {
            expect(start - lastCall).toBeGreaterThanOrEqual(9)
            expect(start - lastCall).toBeLessThanOrEqual(15)
          }
          lastCall = start
        }
        if (cue.kind === 'reply') {
          const call = heard[before - 1]
          expect(call.kind).toBe('call')
          expect(call.meaning).toBe(cue.meaning)
          expect(call.speaker).not.toBe(cue.speaker)
        }
      }
      for (const kind of ['call', 'reply', 'murmur']) expect(heard.some(p => p.kind === kind)).toBe(true)
      expect(new Set(heard.map(p => p.meaning))).toEqual(new Set(YETI_MEANINGS))
    } finally { off(); setYetiSpeechWindow(previous) }
  })

  it('fits the whole lesson between verses and gives late arrivals the same turn', () => {
    const reused = createYetiSpeechCue()
    const sample = (t: number) => yetiSpeechAt(seed, t, reused)
    let length = 6
    const tribes: number[] = []
    const previous = setYetiSpeechWindow((tribe, t, out) => {
      tribes.push(tribe)
      out.slot = Math.floor((t - length) / 30) + 1
      out.start = out.slot * 30
      out.length = length
    })
    try {
      const heard = new Set<string>()
      for (let slot = 0; slot < YETI_MEANINGS.length; slot++) {
        const start = slot * 30
        const call = start + at(start).untilCall
        expect(sample(start + .29).speaker).toBe(-1)
        expect(sample(call - .2)).toMatchObject({ slot, speaker: 0, voiceOpen: 0 })
        const elder = at(call + .14)
        expect(elder.voiceOpen).toBeGreaterThan(0)
        heard.add(elder.meaning)
        const reply = call + elder.replyDelay + .14
        expect(sample(reply)).toMatchObject({ slot, speaker: 3, meaning: elder.meaning })
        expect(reused.voiceOpen).toBeGreaterThan(0)
        expect(sample(start + length)).toMatchObject({ speaker: -1, voiceOpen: 0 })
        expect(sample(start + 12)).toMatchObject({ speaker: -1, voiceOpen: 0 })
        expect(sample(reply)).toEqual(at(reply))
      }
      expect(heard).toEqual(new Set(YETI_MEANINGS))
      expect(tribes.length).toBeGreaterThan(0)
      expect(tribes.every(tribe => tribe === seed)).toBe(true)

      // The words fit but the elder would still be watching as the next verse starts.
      const { untilCall, replyDelay } = at(0)
      length = untilCall + replyDelay + 2.2
      for (const t of [untilCall - .2, untilCall + .14, untilCall + replyDelay + .14]) {
        expect(sample(t)).toMatchObject({ skipped: true, speaker: -1, voiceOpen: 0, duration: 0 })
      }
      setYetiSpeechWindow((_, __, out) => { out.start = Infinity; out.length = 0; out.slot = 0 })
      expect(sample(1)).toEqual(at(1))
      expect(reused).toMatchObject({ skipped: true, speaker: -1, voiceOpen: 0 })
    } finally { setYetiSpeechWindow(previous) }
  })

  it('cancels an upcoming word on cull without replaying it on re-entry', () => {
    const emit = createYetiSpeechEmitter(), cue = at(at(0).untilCall - .2)
    const phrase = vi.fn(), cancel = vi.fn(), off = onYetiPhrase({ phrase, cancel })
    try {
      emit(cue, null, 1)
      emit(cue, mouth, 0)
      expect(phrase).not.toHaveBeenCalled()
      emit(cue, mouth, .8)
      expect(phrase).toHaveBeenCalledWith(expect.objectContaining({ ...mouth, level: .8 }))
      emit(cue, null, 0)
      emit(cue, null, 0)
      emit(cue, mouth, .8)
      expect(cancel).toHaveBeenCalledWith(cue.speaker)
      expect(cancel).toHaveBeenCalledTimes(1)
      expect(phrase).toHaveBeenCalledTimes(1)
    } finally { off() }
  })
})

// Track both sources and every intermediate node, including when the clock
// stops before the browser can deliver an ended event.
function graph(over: Partial<YetiPhrase> = {}) {
  const schedule: number[] = []
  function record(value: number, time: number) {
    if (!Number.isFinite(value + time)) throw new Error('Invalid voice automation')
    schedule.push(value, time)
  }
  const param = () => ({ value: 0, setValueAtTime: record, linearRampToValueAtTime: record, cancelAndHoldAtTime() {} })
  const make = () => ({
    frequency: param(), gain: param(), Q: param(), onended: null as (() => void) | null,
    connect(target: unknown) { return target }, disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(),
  })
  const nodes: ReturnType<typeof make>[] = []
  function node() { const n = make(); nodes.push(n); return n }
  const throat = node(), air = node()
  const pitch: { value: number; time: number }[] = []
  throat.frequency.linearRampToValueAtTime = (value, time) => {
    record(value, time)
    pitch.push({ value, time: time - 1.2 })
  }
  const context = Object.assign(new EventTarget(), {
    currentTime: 1, state: 'running', sampleRate: 8000, createGain: node, createBiquadFilter: node,
    createOscillator: () => throat, createBufferSource: () => air,
  })
  const doneDisconnects: number[][] = []
  const done = vi.fn(() => {
    doneDisconnects.push(nodes.map(n => n.disconnect.mock.calls.length))
  })
  const stop = synthYetiVoice(context as unknown as BaseAudioContext, {} as AudioNode, { duration: 2 } as AudioBuffer,
    { ...at(at(0).untilCall), ...mouth, level: 1, size: 1, ...over }, 1.2, done)
  return { context, done, doneDisconnects, nodes, stop, throat, air, schedule, pitch }
}

it('opens the child’s jaw fully on the first vowel of the visitor word, after the rounded w', () => {
  for (let t = 0; t < 120; t += .1) {
    const cue = at(t)
    if (cue.meaning !== 'visitor' || cue.kind !== 'reply' || cue.speaker < 0) continue
    const start = t - cue.elapsed
    const voice = graph({ ...cue, size: YETI_FAMILY[cue.speaker].spec.scale })
    // The first syllable reaches its pitch accent when the vowel is fully open.
    const first = voice.pitch.filter(p => p.time < cue.duration * FIRST_END)
    const peak = first.reduce((a, b) => a.value > b.value ? a : b)
    voice.stop()
    expect(at(start + peak.time).voiceOpen).toBeCloseTo(1, 6)
    expect(at(start + peak.time - .01).voiceOpen).toBeLessThan(1)
    return
  }
  throw Error('The child never said the visitor word')
})

it('articulates distinct words even at identical timing and pitch, with a separate closed-mouth response', () => {
  const schedules = new Set<string>()
  for (const meaning of [...YETI_MEANINGS, 'one']) {
    const voice = graph({ meaning })
    schedules.add(JSON.stringify(voice.schedule))
    voice.stop()
  }
  const murmur = graph({ kind: 'murmur' })
  expect(schedules.has(JSON.stringify(murmur.schedule))).toBe(false)
  murmur.stop()
  expect(schedules.size).toBe(YETI_MEANINGS.length + 1)
})

it('never steps back in time inside a word, however short, so no sound jumps', () => {
  for (const meaning of [...YETI_MEANINGS, 'one']) for (const kind of ['call', 'reply'] as const) for (const duration of [.5, .67, .86]) for (const size of [0, .44, 1.2]) {
    const voice = graph({ meaning, kind, duration, size })
    const times = voice.schedule.filter((_, i) => i % 2 === 1)
    expect(times.every((time, i) => i === 0 || time >= times[i - 1]), `${meaning} ${kind} ${duration} ${size}`).toBe(true)
    voice.stop()
  }
})

it.each(['end', 'fade', 'before start', 'suspend'])('releases the whole voice once on %s', reason => {
  const { context, done, doneDisconnects, nodes, stop, throat, air } = graph()
  const ended = throat.onended!
  if (reason === 'suspend') {
    context.state = 'suspended'
    context.dispatchEvent(new Event('statechange'))
  } else if (reason !== 'end') {
    if (reason === 'fade') context.currentTime = 1.3
    stop()
    stop()
    for (const source of [throat, air]) {
      expect(source.stop.mock.calls.at(-1)?.[0]).toBeLessThanOrEqual(context.currentTime + .1)
    }
  }
  if (reason === 'end' || reason === 'fade') ended()
  expect(done).toHaveBeenCalledTimes(1)
  expect(doneDisconnects).toEqual([nodes.map(() => 1)])
  ended()
  stop()
  expect(done).toHaveBeenCalledTimes(1)
  expect(nodes.every(n => n.disconnect.mock.calls.length === 1)).toBe(true)
})
