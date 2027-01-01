// Songs by rule (#1087, src/audio/song/). Bugs these catch: two players in a room hearing
// different verses; a non-finite or out-of-range value thrown by an AudioParam, which stops the
// frame's whole audio update; more voices than the cap on a phone; a camp nobody can hear still
// costing scheduling and audio work. Nothing here pins a melody.
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { motorLevel, voiceProfile } from '../../src/audio/Engine'
import { engineIdle } from '../../src/audio/params'
import { VEHICLE_KINDS } from '../../shared/protocol'
import { ChimeSong, harmony, vehicleName } from '../../src/audio/song/ChimeSong'
import { duet, tunes, contactTime } from '../../src/audio/song/duet'
import { drumImpulse, iceImpulse } from '../../src/audio/song/drumVoice'
import { harpTuning } from '../../src/world/yetiCamp/life/harpTune'
import { HarpVoice } from '../../src/audio/song/HarpVoice'
import { drumStage, harpStage } from '../../src/audio/song/harpStage'
import { chimeStage, ChimePart } from '../../src/audio/song/chimeStage'
import { pitchOf, wordFor } from '../../src/world/chime/figure'
import { chimeCue } from '../../src/world/creatures/obsidianFauna/chimeEncounter'
import { PART_ANSWER, PART_CALL, PART_PULSE, PART_REFRAIN, callerOf, degreeHz, hashU, singerPose, sings, songNotes, sungNote, tribeOf, type SongNote } from '../../src/audio/song/compose'
import { songMaxVoices, songRange, songVolume } from '../../src/audio/song/params'
import { YETI, type SongPeople } from '../../src/audio/song/people'
import { POOL, SongVoice, nearGain, nearTrim, songCutoff, songLevel, strikeShape } from '../../src/audio/song/SongVoice'
import { nextRest, yetiSongRest } from '../../src/audio/song/rest'
import { songStage, type SongCircle } from '../../src/audio/song/stage'
import { yetiSongCircle, yetiSongListener } from '../../src/audio/song/yetiCircle'
import { yetiWord } from '../../src/world/yetiCamp/language/words'

const SEEDS = [0, 1, 7, 42, 1087, 123456, -99, 2 ** 31, 2 ** 40 + 3]
const copy = (notes: SongNote[], n: number) => notes.slice(0, n).map(x => ({ ...x }))
const byTime = (a: SongNote, b: SongNote) => a.time - b.time || a.part - b.part || a.degree - b.degree

// Keep exercising the general vocal graph without enabling it for an actual Yeti camp.
const VOCAL: SongPeople = { ...YETI, id: 'vocal-fixture' }
/** A people with no pulse, long glides and long notes: the shape whale song will need (#1089). */
const SLOW: SongPeople = { ...YETI, id: 'slow', pulse: null, glide: 1.5, longest: 12, step: [1.5, 2.5], form: ['call', 'rest', 'answer', 'rest'] }

/** Records every AudioParam write so a test can check each value and time. */
interface Write { param: string; method: string; value: number; time: number }
function fakeContext(sampleRate = 48000) {
  const writes: Write[] = []
  let made = 0
  const connections = new Map<object, Set<object>>()
  const param = (name: string, value = 0) => {
    const p: Record<string, unknown> = { value, automationRate: 'a-rate' }
    for (const method of ['setValueAtTime', 'setTargetAtTime', 'linearRampToValueAtTime', 'exponentialRampToValueAtTime']) {
      p[method] = (v: number, t: number, tau?: number) => { writes.push({ param: name, method, value: v, time: t }); if (tau !== undefined) writes.push({ param: name, method: 'tau', value: tau, time: t }); return p }
    }
    p.cancelScheduledValues = () => p
    p.cancelAndHoldAtTime = () => p
    return new Proxy(p, { set(target, key, v) { if (key === 'value') writes.push({ param: name, method: 'value', value: v as number, time: 0 }); target[key as string] = v; return true } })
  }
  const node = (kind: string, ps: string[]) => {
    made++
    const n: Record<string, unknown> = { kind, start() {}, stop() {} }
    for (const p of ps) n[p] = param(`${kind}.${p}`)
    n.connect = (to: object) => { (connections.get(n) ?? connections.set(n, new Set()).get(n)!).add(to); return to }
    n.disconnect = (to?: object) => { if (to) connections.get(n)?.delete(to); else connections.delete(n) }
    return n
  }
  const context = {
    sampleRate, currentTime: 0,
    createGain: () => node('gain', ['gain']),
    createConstantSource: () => node('constant', ['offset']),
    createBuffer: (_channels: number, length: number, rate: number) => {
      const data = new Float32Array(length)
      return { length, duration: length / rate, numberOfChannels: 1, sampleRate: rate, getChannelData: () => data }
    },
    createOscillator: () => node('osc', ['frequency', 'detune']),
    createBiquadFilter: () => node('biquad', ['frequency', 'Q', 'gain']),
    createPanner: () => node('panner', ['positionX', 'positionY', 'positionZ']),
    createBufferSource: () => node('noise', ['playbackRate']),
  }
  const output = node('output', [])
  return { context: context as unknown as BaseAudioContext, output: output as unknown as AudioNode, writes, connections, get made() { return made } }
}

function circleOf(count: number, over: Partial<SongCircle> = {}): SongCircle {
  const singers = Array.from({ length: count }, (_, i) => {
    const a = (i / Math.max(1, count)) * Math.PI * 2
    return { x: Math.cos(a) * 5, y: 0, z: Math.sin(a) * 5, size: i % 3 === 2 ? 0.2 : 1, seated: true }
  })
  return { id: 1, people: VOCAL, tribeSeed: 1087, phase: 0, fire: { x: 0, y: 0, z: 0 }, burning: true, singers, ...over }
}

/** Run the voice like a game would: `seconds` of frames at `fps`. */
function run(voice: SongVoice, context: BaseAudioContext, circles: readonly SongCircle[], listener: { x: number; y: number; z: number }, seconds: number, fps = 60, room0 = 5000) {
  const c = context as { currentTime: number }, t0 = c.currentTime
  for (let f = 0; f <= seconds * fps; f++) {
    c.currentTime = t0 + f / fps
    voice.update(circles, listener, true, c.currentTime, room0 + c.currentTime)
  }
}

afterEach(() => { for (const p of [songVolume, songRange, songMaxVoices]) params.set(p.def.id, p.def.default); songStage.clear() })

describe('songs by rule: what is sung', () => {
  it('gives two clients the same notes for the same seed and clock, however each slices time', () => {
    for (const seed of SEEDS) {
      const tribe = tribeOf(YETI, seed), start = 1_766_600_000 + seed % 1000
      const whole: SongNote[] = [], parts: SongNote[] = [], scratch: SongNote[] = []
      const all = copy(whole, songNotes(tribe, start, start + 180, whole))
      // The other client: a different frame rate, so different block edges.
      for (let t = start; t < start + 180;) {
        const next = Math.min(start + 180, t + 0.13 + 0.61 * hashU(seed, 1, Math.round(t * 100)))
        parts.push(...copy(scratch, songNotes(tribe, t, next, scratch)))
        t = next
      }
      expect(all.length).toBeGreaterThan(20)
      expect(parts.sort(byTime)).toEqual(all.sort(byTime))
      // And a fresh look at the same tribe is the same tribe.
      expect(copy(scratch, songNotes(tribeOf({ ...YETI }, seed), start, start + 180, scratch)).sort(byTime)).toEqual(all)
    }
  })

  it('gives every seed a finite scale of its own that is not the piano\'s', () => {
    const scales = new Set<string>()
    for (let seed = -20; seed < 400; seed++) {
      const tribe = tribeOf(YETI, seed)
      expect(tribe.cents.length === 5 || tribe.cents.length === 6).toBe(true)
      expect(tribe.cents[0]).toBe(0)
      let off = 0
      for (let i = 1; i < tribe.cents.length; i++) {
        expect(tribe.cents[i] - tribe.cents[i - 1]).toBeGreaterThanOrEqual(YETI.scale.step[0] - 1e-6)
        const r = tribe.cents[i] % 100
        if (Math.min(r, 100 - r) >= 25) off++
      }
      expect(tribe.octave - tribe.cents[tribe.cents.length - 1]).toBeGreaterThanOrEqual(YETI.scale.step[0] - 1e-6)
      expect(off, `seed ${seed}`).toBeGreaterThanOrEqual(2)
      for (const v of [tribe.rootHz, tribe.step, tribe.bar, tribe.verse, ...tribe.droneHz, ...tribe.droneBeat]) expect(Number.isFinite(v) && v > 0).toBe(true)
      scales.add(tribe.cents.map(c => Math.round(c)).join(','))
    }
    // A tribe's music differs from the next tribe's.
    expect(scales.size).toBeGreaterThan(300)
  })

  it('keeps every note finite, in order of the form, and inside a singable range for odd seeds and clocks', () => {
    const out: SongNote[] = []
    for (const people of [YETI, SLOW]) for (const seed of [...SEEDS, NaN, Infinity]) {
      const tribe = tribeOf(people, seed)
      for (const from of [0, -500.25, 1e9, 1.7e9 + 0.123]) {
        const n = songNotes(tribe, from, from + 4 * tribe.verse, out)
        expect(n).toBeGreaterThan(0)
        for (let i = 0; i < n; i++) {
          const s = out[i]
          expect(Number.isFinite(s.time) && s.time >= from && s.time < from + 4 * tribe.verse).toBe(true)
          expect(s.dur > 0 && s.dur <= (people.longest + 4) * tribe.step).toBe(true)
          if (s.part === PART_PULSE) { expect(people.pulse).not.toBeNull(); continue }
          // A caller can hold the last vowel past the usual phrase length.
          if (s.part === PART_CALL && s.last) {
            const pose = { singing: 0, pitch: 0, open: 0, part: -1, beat: 0, bar: 0 }
            expect(singerPose(tribe, s.time + s.dur - .1, true, 3, pose).singing).toBeGreaterThan(0)
          }
          const hz = degreeHz(tribe, s.degree + tribe.cents.length + 2)
          expect(hz > 30 && hz < 2000, `${people.id}/${seed}: ${hz}`).toBe(true)
        }
      }
      for (const window of [[NaN, 1], [0, NaN], [5, 5], [5, 1], [0, Infinity], [-Infinity, 0]]) expect(songNotes(tribe, window[0], window[1], out)).toBe(0)
    }
  })

  it('brings the refrain back unchanged while the calls around it vary', () => {
    for (const seed of SEEDS) {
      const tribe = tribeOf(YETI, seed), out: SongNote[] = []
      const shape = (verse: number, part: number) => copy(out, songNotes(tribe, verse * tribe.verse - tribe.step, (verse + 1) * tribe.verse - tribe.step, out))
        .filter(s => s.part === part).map(s => `${Math.round((s.time - verse * tribe.verse) / tribe.step)}:${s.degree}:${s.dur.toFixed(3)}`).join(' ')
      const refrain = shape(0, PART_REFRAIN), calls = new Set<string>()
      expect(refrain.length).toBeGreaterThan(0)
      for (let verse = 1; verse < 40; verse++) { expect(shape(verse, PART_REFRAIN)).toBe(refrain); calls.add(shape(verse, PART_CALL)) }
      expect(calls.size).toBeGreaterThan(3)
    }
  })

  it('tells the camp when nobody sings, so talk never lands on a line', () => {
    const out: SongNote[] = [], rest = { start: 0, length: 0, slot: 0 }
    for (const seed of SEEDS) {
      const tribe = tribeOf(YETI, seed), t0 = 1_766_600_000, starts = new Set<number>()
      let before = { start: -Infinity, slot: NaN }
      for (let t = t0; t < t0 + 4 * tribe.verse; t += 0.83) {
        yetiSongRest(seed, t, rest)
        const { start, length, slot } = rest
        expect(length).toBeGreaterThan(tribe.bar * 0.9)
        expect(start + length).toBeGreaterThan(t)
        expect(start - t).toBeLessThan(tribe.verse)
        // Asked fresh or in passing, on any client, it is the same rest.
        nextRest(tribeOf(YETI, seed + 1), t, rest)
        expect(yetiSongRest(seed, t, rest)).toEqual({ start, length, slot })
        starts.add(start)
        // Each rest is counted once, so the lesson moves on by one word at a time.
        if (before.slot === before.slot) expect(slot - before.slot).toBe(start > before.start ? 1 : 0)
        before = { start, slot }
        for (const s of copy(out, songNotes(tribe, start - tribe.bar, start + length, out))) {
          if (s.part !== PART_PULSE) expect(s.time + s.dur).toBeLessThanOrEqual(start + 1e-6)
        }
      }
      expect(starts.size).toBeGreaterThanOrEqual(4)
    }
    expect(nextRest(tribeOf({ ...YETI, id: 'restless', form: ['call', 'answer'] }, 1), 5, rest).length).toBe(0)
    expect(nextRest(tribeOf(YETI, 1), NaN, rest).length).toBe(0)
  })

  it('has one alone hum every line, a caller call only with someone to answer, and the same caller as others sit', () => {
    expect(sings(PART_CALL, true, 1) && sings(PART_ANSWER, true, 1) && sings(PART_REFRAIN, true, 1)).toBe(true)
    expect(sings(PART_CALL, true, 2) && !sings(PART_CALL, false, 2) && sings(PART_ANSWER, false, 2) && !sings(PART_ANSWER, true, 2)).toBe(true)
    expect(sings(PART_REFRAIN, false, 0) || sings(PART_PULSE, true, 5)).toBe(false)
    const tribe = tribeOf(YETI, 9), circle = circleOf(6)
    const caller = callerOf(tribe, circle.singers)
    expect(circle.singers[caller].size).toBeGreaterThanOrEqual(YETI.childBelow)
    const fewer = circle.singers.map((s, i) => ({ ...s, seated: i === caller || i % 2 === 0 }))
    expect(callerOf(tribe, fewer)).toBe(caller)
    expect(callerOf(tribe, circle.singers.map(s => ({ ...s, seated: false })))).toBe(-1)
  })

  it('poses every singer the same way on every client, and silent ones not at all', () => {
    const circle = circleOf(5)
    songStage.setCircles([circle])
    let sang = 0
    for (let t = 9000; t < 9120; t += 0.37) {
      for (let i = 0; i < 5; i++) {
        const a = { ...songStage.voiceAt(1, i, t) }, b = { ...songStage.voiceAt(1, i, t) }
        expect(a).toEqual(b)
        for (const v of [a.singing, a.pitch, a.open, a.beat, a.bar]) expect(v >= 0 && v <= 1).toBe(true)
        if (a.singing > 0) sang++
      }
    }
    expect(sang).toBeGreaterThan(50)
    circle.singers[2].seated = false
    for (let t = 9000; t < 9120; t += 0.37) expect(songStage.voiceAt(1, 2, t).singing).toBe(0)
    expect(songStage.voiceAt(99, 0, 9000).singing).toBe(0)
    expect(songStage.voiceAt(1, 0, NaN).singing).toBe(0)
    circle.burning = false
    for (let t = 9000; t < 9120; t += 0.37) expect(songStage.voiceAt(1, 0, t).singing).toBe(0)
    const pose = { singing: 0, pitch: 0, open: 0, part: -1, beat: 0, bar: 0 }
    expect(Object.values(singerPose(tribeOf(YETI, 1), Infinity, true, 3, pose)).every(Number.isFinite)).toBe(true)
  })

  it('sings the refrain in whole words of the tribe\'s own language, the One first', () => {
    const accents = new Set<string>()
    for (let seed = 0; seed < 200; seed++) {
      const tribe = tribeOf(YETI, seed), { onsets, vowels } = YETI.tongue
      const sung = Array.from(tribe.refrain.syl, s => onsets[tribe.syllables[s][0]].name + vowels[tribe.syllables[s][1]].name)
      const words = [yetiWord('one', seed), yetiWord('fire', seed), yetiWord('sky', seed)]
      // Notes left over hold the last syllable, so drop its repeats before reading the words.
      while (sung.length > 2 && sung[sung.length - 1] === sung[sung.length - 2]) sung.pop()
      const text = sung.join('')
      expect(text.length % 4, `seed ${seed}: ${text}`).toBe(0)
      for (let i = 0; i < text.length; i += 4) expect(text.slice(i, i + 4)).toBe(words[(i / 4) % 3])
      accents.add(words[0])
    }
    expect(accents.size).toBeGreaterThan(1)
  })

  it('maps a Yeti gathering to a circle, seating only those at their own seat', () => {
    const at = (x: number, z: number, moving = false) => ({ pose: { x, z, moving } })
    const gathering = { seed: 77, phase: 12.5, stop: 0, hearth: { x: 10, y: 3, z: -4 }, approach: { x: 0, z: 1 }, parking: { x: 10, z: 8 }, seats: [{ x: 12, y: 3, z: -4, hx: -1, hz: 0, size: 1 }, { x: 8, y: 3, z: -4, hx: 1, hz: 0, size: 0.9 }, { x: 10, y: 3, z: -2, hx: 0, hz: -1, size: 0.1 }] }
    const circle = yetiSongCircle(gathering, 4, true, [at(12, -4), at(30, 30), at(10.1, -2.1)])
    expect(circle).toMatchObject({ id: 4, tribeSeed: 77, phase: 12.5, burning: true, fire: { x: 10, y: 3, z: -4 } })
    expect(circle.singers.map(s => s.seated)).toEqual([true, false, true])
    expect(yetiSongCircle(gathering, 4, false, undefined, circle)).toBe(circle)
    expect(circle.singers.every(s => s.seated)).toBe(true)
    expect(circle.singers.map(s => s.size)).toEqual([1, 0.9, 0.1])
    // As the camp publishes it: a walker passing its seat, away on a trip or missing does not
    // sing, day is quiet, and leaving the world empties the stage but for another camp's circle.
    const hear = yetiSongListener()
    hear({ plan: gathering, active: true, level: .25, walkers: [at(12, -4), at(8, -4, true), { ...at(10, -2), trip: {} }] })
    expect(songStage.circles).toHaveLength(1)
    const live = songStage.circles[0]
    expect(live.level).toBe(.25)
    expect(live.singers.map(s => s.seated)).toEqual([true, false, false])
    hear({ plan: gathering, active: true, walkers: [undefined, at(8, -4)] })
    expect(songStage.circles[0]).toBe(live)
    expect(live.level).toBe(1)
    expect(live.singers.map(s => s.seated)).toEqual([false, true, false])
    hear({ plan: gathering, active: false, walkers: [at(12, -4)] })
    expect(live.burning).toBe(false)
    hear({ plan: { ...gathering, seed: 78 }, active: true, walkers: [] })
    expect(songStage.circles.map(c => c.tribeSeed)).toEqual([78])
    hear(undefined)
    expect(songStage.circles).toHaveLength(0)
    const other = [circle]
    songStage.setCircles(other)
    hear(undefined)
    expect(songStage.circles).toBe(other)
  })
})

describe('Chime voice', () => {
  it('recognises a vehicle by kind regardless of the listener’s tuning', () => {
    const classic = vehicleName('buggy-classic')
    try {
      params.set(engineIdle.def.id, engineIdle.def.max!)
      expect(vehicleName('buggy-classic')).toBe(classic)
    } finally { params.set(engineIdle.def.id, engineIdle.def.default) }
    for (const kind of VEHICLE_KINDS) {
      const parked = { kind, speed: 0, throttle: 0, airborne: false }
      if (!motorLevel(parked)) {
        expect(vehicleName(kind)).toBe(vehicleName(undefined))
        continue
      }
      const idle = voiceProfile(parked).pitch
      const octaves = Math.log2(vehicleName(kind) / idle)
      expect(Number.isInteger(octaves)).toBe(true)
    }
    expect(vehicleName('buggy')).not.toBe(vehicleName('hovercraft'))
  })

  it('gives every vehicle a true interval, even when the nearest glass pitch is out of tune', () => {
    for (const kind of VEHICLE_KINDS) {
      const root = vehicleName(kind)
      expect([3/2, 4/3, 5/4, 6/5, 5/3, 8/5].some(r => root*r === harmony(kind))).toBe(true)
    }
    expect(harmony('buggy')).toBe(vehicleName('buggy') * 3/2)
    expect(harmony('hovercraft')).toBe(vehicleName('hovercraft') * 3/2)
  })

  const listener = { x: 0, y: 0, z: 0 }
  afterEach(() => chimeStage.part?.clear())

  it('takes one breath for the four glass beats, then answers in harmony without building more nodes', () => {
    const fake = fakeContext(), voice = new ChimeSong(fake.context, fake.output)
    const part = new ChimePart(982014, 2)
    const word = wordFor(982014, 2).map(pitchOf)
    const made = fake.made
    expect(voice.nodeCount).toBe(made - 1) // The output belongs to the mixer.
    for (const beat of [0, 1, 2, 3, 4]) {
      const at = 30 + beat * 4
      const cue = chimeCue(at - 1.42, at, Math.min(3, beat), beat === 4 ? 7 : undefined)
      part.publish(12, 0, 0, { ...cue, vehicle: 'buggy' })
      const tick = () => voice.update(listener, true, beat*4, cue.breathAt)
      fake.writes.length = 0
      expect(tick()).toBe(true)
      expect(tick()).toBe(false)
      expect(voice.nodeCount).toBe(made - 1)
      const pitches = fake.writes.filter(w => w.param === 'osc.frequency')
      const name = vehicleName('buggy')
      const wanted = beat === 4 ? [name, harmony('buggy')] : beat === 3 ? word : [word[beat]]
      for (const hz of wanted) expect(pitches.map(w => w.value)).toContain(hz)
      if (beat === 4) {
        const first = pitches.find(w => w.value === name)!
        const second = pitches.find(w => w.value === harmony('buggy'))!
        expect(second.time - first.time).toBeCloseTo(.28)
      }
      const intakes = fake.writes.filter(w => w.param === 'biquad.frequency' && w.method === 'exponentialRampToValueAtTime')
      expect(intakes.length).toBe(beat === 0 || beat === 4 ? 1 : 0)
    }
    expect(fake.made).toBe(made)
    voice.dispose()
    voice.dispose()
    expect(voice.nodeCount).toBe(0)
    expect(fake.connections.size).toBe(0)
  })

  it('sings the plain name for an older room and schedules the same note on two different audio clocks', () => {
    const part = new ChimePart(4, 0)
    const cue = chimeCue(17.3, 17.3, 3, 8)
    for (const lag of [.016, .102]) {
      const fake = fakeContext(), voice = new ChimeSong(fake.context, fake.output)
      const local = lag * 1000
      part.publish(0, 0, 10)
      voice.update(listener, true, local - .1, cue.breathAt - .1)
      part.publish(0, 0, 10, cue)
      expect(voice.update(listener, true, local + lag, cue.breathAt + lag)).toBe(true)
      const root = fake.writes.find(w => w.param === 'osc.frequency' && w.value === vehicleName(undefined))!
      expect(root.time - local + cue.breathAt).toBeCloseTo(cue.noteAt, 7)
      voice.dispose()
    }
  })

  it('waits for a whole breath after a reload or unmute and goes silent off stage', () => {
    const fake = fakeContext(8000), voice = new ChimeSong(fake.context, fake.output)
    const part = new ChimePart(4, 0)
    const tick = (t: number, enabled = true) => {
      const beat = Math.floor((t % 30) / 4)
      const cue = beat < 4 ? chimeCue(t - (t % 30) % 4, t, beat) : undefined
      part.publish(12, 0, 0, cue)
      return voice.update(listener, enabled, t, t)
    }
    expect(tick(2)).toBe(false)
    expect(tick(4)).toBe(false)
    expect(voice.plugged).toBe(false)
    expect(tick(60)).toBe(true)
    expect(tick(62, false)).toBe(false)
    expect(voice.nearby).toBe(false)
    expect(tick(62.1)).toBe(false)
    expect(voice.plugged).toBe(false)
    expect(tick(64)).toBe(false)
    expect(tick(120)).toBe(true)
    expect(tick(124)).toBe(true)
    expect(tick(128)).toBe(true)
    expect(tick(132)).toBe(true)
    expect(tick(136)).toBe(false)
    expect(voice.nearby).toBe(true)
    expect(voice.plugged).toBe(false)
    part.clear()
    expect(voice.update(listener, true, 137, 137)).toBe(false)
    expect(voice.nearby).toBe(false)
    for (const w of fake.writes) {
      expect(Number.isFinite(w.value)).toBe(true)
      if (w.param.endsWith('.frequency')) expect(w.value).toBeLessThanOrEqual(fake.context.sampleRate / 2)
    }
    voice.dispose()
    expect(tick(180)).toBe(false)
  })

  it('places the voice across the seam and eases a reply under either pedal without ducking a word', () => {
    const fake = fakeContext(), voice = new ChimeSong(fake.context, fake.output)
    const part = new ChimePart(4, 0)
    const gains = (throttle: number, time: number) => {
      fake.writes.length = 0
      voice.update(listener, true, time, time, 1, 1, 2048, throttle)
      return fake.writes.find(w => w.param === 'gain.gain' && w.method === 'setTargetAtTime')!.value
    }
    part.publish(2036, 0, 0, { ...chimeCue(18, 18, 3, 7), vehicle: 'hovercraft' })
    const idle = gains(NaN, 18)
    expect(voice.nearby).toBe(true)
    expect(fake.writes.find(w => w.param === 'panner.positionX')?.value).toBe(-12)
    expect(gains(-1, 18.1)).toBeLessThan(idle)
    expect(gains(1, 18.2)).toBeCloseTo(gains(-1, 18.3))
    part.publish(2036, 0, 0, { ...chimeCue(22, 22, 3, 8), vehicle: 'buggy' })
    expect(gains(0, 22)).toBeCloseTo(idle)
    expect(gains(1, 22.1)).toBeLessThan(idle)
    expect(gains(-1, 22.2)).toBeCloseTo(gains(1, 22.3))
    part.publish(2036, 0, 0, chimeCue(30-1.42, 30, 0))
    expect(gains(1, 30-1.42)).toBeCloseTo(idle)
    expect(voice.update(listener, true, NaN, 30)).toBe(false)
    voice.update({ ...listener, x: Infinity }, true, 30, 30)
    expect(voice.nearby).toBe(false)
    part.publish(NaN, 0, 0, chimeCue(60-1.42, 60, 0))
    expect(voice.update(listener, true, 60-1.42, 60-1.42, 1, 1, 2048)).toBe(false)
    expect(voice.nearby).toBe(false)
    voice.dispose()
  })
})

describe('songs by rule: the live voice', () => {
  it('writes only finite values in range, whatever the listener, clock, circle and settings do', () => {
    const odd = [0, 1e-9, 3, 1e6, -1e6, Infinity, -Infinity, NaN]
    for (const rate of [48000, 32000, 8000]) for (const people of [VOCAL, SLOW]) {
      const { context, output, writes } = fakeContext(rate)
      const voice = new SongVoice(context, output, {} as AudioBuffer)
      const circle = circleOf(9, { people })
      run(voice, context, [circle], { x: 3, y: 1, z: 2 }, 40)
      for (const v of odd) for (const w of odd) {
        params.set(songVolume.def.id, 1); params.set(songRange.def.id, 320)
        const bent = circleOf(4, { people, tribeSeed: v, phase: w, fire: { x: v, y: w, z: 0 }, singers: [{ x: v, y: w, z: v, size: w, seated: true }, { x: 1, y: 0, z: 1, size: v, seated: true }] })
        const c = context as { currentTime: number }
        c.currentTime += 0.4
        voice.update([bent, circle], { x: v, y: 0, z: w }, true, c.currentTime, 5000 + c.currentTime, w, v, v)
        voice.update([circle], { x: 1, y: v, z: 1 }, true, c.currentTime, w, 1, 1, w)
        voice.update([circle], { x: 1, y: 0, z: 1 }, true, v, 5000, 1, 1)
        voice.update([bent], { x: 1, y: 2, z: 3 }, true, c.currentTime, 5000 + c.currentTime, 1, 1, 4000)
      }
      run(voice, context, [circle], { x: 2, y: 1, z: 2 }, 20)
      expect(writes.length).toBeGreaterThan(500)
      for (const w of writes) {
        expect(Number.isFinite(w.value) && Number.isFinite(w.time) && w.time >= 0, `${w.param} ${w.method} ${w.value} @ ${w.time}`).toBe(true)
        if (w.method === 'tau') expect(w.value).toBeGreaterThan(0)
        else if (w.param.endsWith('.frequency')) expect(w.value > 0 && w.value <= rate / 2, `${w.param} ${w.value}`).toBe(true)
        else if (w.param === 'gain.gain') expect(w.value >= 0 && w.value <= 50, `gain ${w.value}`).toBe(true)
      }
    }
    for (const d of odd) for (const r of odd) {
      const level = songLevel(d, r)
      expect(level >= 0 && level <= 1).toBe(true)
      expect(Number.isFinite(songCutoff(d)) && songCutoff(d) > 0).toBe(true)
      const near = nearGain(d, r)
      expect(near >= 0.4 && near <= 2.5).toBe(true)
      expect(nearTrim(d, r) >= 0.7 && nearTrim(d, r) <= 1).toBe(true)
    }
    const out = { hz: 0, late: 0, detune: 0 }
    for (const v of odd) {
      const s = sungNote(tribeOf(YETI, v), v, v, { time: 5, dur: 1, degree: 3, part: PART_ANSWER, syl: 0, last: false }, false, out)
      expect(Number.isFinite(s.hz) && s.hz > 0 && Number.isFinite(s.late) && Number.isFinite(s.detune)).toBe(true)
    }
  })

  it('only ever gets quieter as you walk away from the fire', () => {
    for (const range of [60, 320, 900]) for (let d = 0; d < range; d += range / 200) {
      const loud = (m: number) => songLevel(m, range) * nearTrim(m, range)
      expect(loud(d + range / 200), `${d} of ${range} m`).toBeLessThan(loud(d))
    }
  })

  it('falls silent at the drawing limit and comes back when the listener returns', () => {
    const { context, output } = fakeContext()
    const voice = new SongVoice(context, output, {} as AudioBuffer)
    const circle = circleOf(6), ear = { x: 90, y: 1, z: 0 }
    const gain = () => voice.update([circle], ear, true, context.currentTime, 5000 + context.currentTime)
    const full = gain()
    expect(full).toBeGreaterThan(0)
    for (const level of [1, 0, .5, NaN, -1, 2, 1]) {
      circle.level = level
      expect(gain()).toBeCloseTo(level > 0 ? full * Math.min(1, level) : 0)
      run(voice, context, [circle], ear, 4)
      expect(voice.plugged).toBe(level > 0)
    }
    voice.dispose()
  })

  it('never voices more singers than the cap, keeps the caller, and builds nothing after it is made', () => {
    for (const cap of [1, 3, 5, 8, 12, 40]) {
      params.set(songMaxVoices.def.id, cap)
      const fake = fakeContext(), { context, output } = fake
      const voice = new SongVoice(context, output, {} as AudioBuffer)
      const built = fake.made
      const circle = circleOf(30), tribe = tribeOf(YETI, circle.tribeSeed)
      const caller = callerOf(tribe, circle.singers)
      // Park on the far side from the caller, so the caller is the first the distance rule would drop.
      const c = circle.singers[caller], listener = { x: -c.x * 0.9, y: 1, z: -c.z * 0.9 }
      let most = 0
      const c2 = context as { currentTime: number }
      for (let f = 0; f < 60 * 60; f++) {
        c2.currentTime = f / 60
        if (f === 1800) for (let i = 0; i < 30; i += 2) if (i !== caller) circle.singers[i].seated = false
        if (f === 2700) for (const s of circle.singers) s.seated = true
        voice.update([circle], listener, true, c2.currentTime, 700 + c2.currentTime)
        most = Math.max(most, voice.voicesInUse)
        const slots = (voice as unknown as { slots: { owner: number }[] }).slots
        const owners = slots.filter(s => s.owner >= 0).map(s => s.owner)
        expect(new Set(owners).size).toBe(owners.length)
        if (f > 0) expect(owners).toContain(caller)
      }
      expect(most).toBe(Math.min(cap, POOL))
      expect(fake.made).toBe(built)
      expect(voice.nodeCount).toBe(built - 1)
    }
  })

  // A listener, 24 December 2026, heard those who rose begin one more vowel before they stopped.
  it('lets a singer who leaves finish its note and start no other', () => {
    const { context, output } = fakeContext()
    const voice = new SongVoice(context, output, {} as AudioBuffer)
    const circle = circleOf(6), caller = callerOf(tribeOf(YETI, circle.tribeSeed), circle.singers)
    const gone = (caller + 1) % 6, listener = { x: 1, y: 1, z: 1 }
    let sang = 0
    for (let trial = 0; trial < 40; trial++) {
      circle.singers[gone].seated = true
      run(voice, context, [circle], listener, 3 + trial * 0.137)
      const slot = (voice as unknown as { slots: { owner: number; env: { gain: Record<string, unknown> } }[] }).slots.find(s => s.owner === gone)!
      const env = slot.env.gain, kept = env.setTargetAtTime, now = context.currentTime
      let mine: { v: number; t: number }[] = []
      env.setTargetAtTime = (v: number, t: number) => { mine.push({ v, t }); return env }
      env.cancelScheduledValues = (t: number) => { mine = mine.filter(e => e.t < t); return env }
      // Two more seconds of booking with it seated, then it stands.
      run(voice, context, [circle], listener, 2)
      circle.singers[gone].seated = false
      const left = context.currentTime, peak = Math.max(0, ...mine.map(e => e.v))
      run(voice, context, [circle], listener, 4)
      expect(left).toBeGreaterThan(now)
      if (peak > 0) {
        sang++
        // A note begins at full level; the only thing left to come is the end of the one under way.
        expect(mine.filter(e => e.t > left + 0.02 && e.v > peak * 0.7)).toEqual([])
        expect(mine.sort((a, b) => a.t - b.t).at(-1)!.v).toBe(0)
      }
      expect(slot.owner).toBe(-1)
      env.setTargetAtTime = kept; env.cancelScheduledValues = () => env
    }
    expect(sang).toBeGreaterThan(5)
  })

  it('releases the music when the listener leaves, the family stops or the fire vanishes', () => {
    const { context, output } = fakeContext()
    const voice = new SongVoice(context, output, {} as AudioBuffer)
    const circle = circleOf(5)
    let now = 0
    const near = (x: number) => {
      now += .1
      voice.update([circle], { x, y: 1, z: 0 }, true, now, 900 + now)
      return voice.nearby
    }
    expect(near(5)).toBe(true)
    expect(near(5000)).toBe(false)
    expect(near(5)).toBe(true)
    circle.burning = false
    expect(near(5)).toBe(false)
    circle.burning = true
    expect(near(5)).toBe(true)
    circle.level = 0
    expect(near(5)).toBe(false)
    voice.dispose()
  })

  it('is silent, unplugged and does no work when nobody is in earshot, seated, or listening', () => {
    const far = { x: 5000, y: 0, z: 0 }, near = { x: 4, y: 1, z: 0 }
    const cases: [string, (c: SongCircle) => readonly SongCircle[], { x: number; y: number; z: number }, boolean][] = [
      ['out of range', c => [c], far, true],
      ['no circles', () => [], near, true],
      ['fire out', c => { c.burning = false; return [c] }, near, true],
      ['nobody seated', c => { for (const s of c.singers) s.seated = false; return [c] }, near, true],
      ['lobby', c => [c], near, false],
      ['volume 0', c => { params.set(songVolume.def.id, 0); return [c] }, near, true],
    ]
    for (const [name, make, listener, enabled] of cases) {
      params.set(songVolume.def.id, 1)
      const { context, output, writes, connections } = fakeContext()
      const voice = new SongVoice(context, output, {} as AudioBuffer)
      const air = [...connections.keys()].find(n => [...connections.get(n)!].includes(output))
      expect(air, name).toBeUndefined()
      const circles = make(circleOf(6)), c = context as { currentTime: number }
      const made = writes.length
      for (let f = 0; f < 600; f++) { c.currentTime = f / 60; expect(voice.update(circles, listener, enabled, c.currentTime, 900 + c.currentTime), name).toBe(0) }
      expect(writes.length, name).toBe(made)
      expect(voice.written, name).toBe(0)
      expect(voice.plugged || voice.singing, name).toBe(false)
    }
    // And after a song: leaving earshot stops the writes and unplugs within a few seconds.
    params.set(songVolume.def.id, 1)
    const { context, output, writes } = fakeContext()
    const voice = new SongVoice(context, output, {} as AudioBuffer)
    const circle = circleOf(6)
    run(voice, context, [circle], near, 20)
    expect(voice.plugged && voice.singing && voice.written > 10).toBe(true)
    run(voice, context, [circle], far, 4)
    const settled = writes.length
    run(voice, context, [circle], far, 30)
    expect(writes.length).toBe(settled)
    expect(voice.plugged || voice.singing).toBe(false)
    // Coming back, it sings again from where the room's clock is.
    run(voice, context, [circle], near, 10)
    expect(voice.plugged && voice.singing && writes.length > settled).toBe(true)
    voice.dispose()
    expect(voice.nodeCount).toBe(0)
    expect(voice.update([circle], near, true, 99, 99)).toBe(0)
  })

  // Bugs caught: two players hearing different knocks; every knock identical (a listener, 24 December
  // 2026, found the identical knocks the first thing to tire); a knock thrown out of range.
  it('strikes no two strokes alike, the same on every client, within bounds', () => {
    const a = { level: 0, ring: 0, cents: 0, click: 0 }, b = { level: 0, ring: 0, cents: 0, click: 0 }
    for (const seed of SEEDS) {
      const tribe = tribeOf(YETI, seed), out: SongNote[] = [], seen = new Set<string>()
      const n = songNotes(tribe, 4000, 4000 + 2 * tribe.verse, out)
      let strokes = 0
      for (let i = 0; i < n; i++) {
        if (out[i].part !== PART_PULSE) continue
        strokes++
        strikeShape(tribe.seed, out[i].time, a); strikeShape(tribe.seed, out[i].time, b)
        expect(a).toEqual(b)
        expect(a.level >= 0.7 && a.level <= 1.12 && a.ring >= 0.75 && a.ring <= 1.3 && Math.abs(a.cents) <= 18 && a.click >= 0.45 && a.click <= 1.1).toBe(true)
        seen.add(`${a.level.toFixed(3)}:${a.ring.toFixed(3)}:${a.cents.toFixed(1)}`)
      }
      expect(strokes).toBeGreaterThan(10)
      expect(seen.size).toBeGreaterThan(strokes * 0.9)
    }
    for (const v of [NaN, Infinity, -Infinity, 1e12]) expect(Object.values(strikeShape(v, v, a)).every(Number.isFinite)).toBe(true)
  })

  it('writes each note once, a second or so ahead, and starts over cleanly when the room clock jumps', () => {
    const { context, output } = fakeContext()
    const voice = new SongVoice(context, output, {} as AudioBuffer)
    const circle = circleOf(2), tribe = tribeOf(YETI, circle.tribeSeed), out: SongNote[] = []
    params.set(songMaxVoices.def.id, 2)
    run(voice, context, [circle], { x: 1, y: 1, z: 1 }, 120, 60, 3000)
    // Two seated: every call, answer and refrain note is sung by exactly one or two voices, each stroke once.
    const n = songNotes(tribe, 3000.02, 3121.25, out)
    let expected = 0
    for (let i = 0; i < n; i++) expected += out[i].part === PART_REFRAIN ? 2 : 1
    expect(Math.abs(voice.written - expected)).toBeLessThanOrEqual(6)
    const c = context as { currentTime: number }
    c.currentTime += 1 / 60
    voice.update([circle], { x: 1, y: 1, z: 1 }, true, c.currentTime, 90000)
    expect(voice.written).toBeLessThan(20)
  })
})

describe('the Yeti duet', () => {
  const ear = { x: 3, y: 1, z: 4 }
  afterEach(() => { harpStage.part = drumStage.part = undefined })

  it('does not sing, hum or pulse even if another circle has already built the vocal graph', () => {
    const { context, output } = fakeContext()
    const voice = new SongVoice(context, output)
    const camp = circleOf(6, { people: YETI })
    run(voice, context, [camp], ear, 40)
    expect(voice.singing).toBe(false)
    expect(voice.plugged).toBe(false)
    expect(voice.written).toBe(0)
    run(voice, context, [camp, circleOf(2, { id: 2 })], ear, 2)
    expect(voice.singing).toBe(true)
    run(voice, context, [camp], ear, 4)
    expect(voice.plugged).toBe(false)
    expect(voice.written).toBe(0)
    voice.dispose()
  })

  function trace(stage: typeof harpStage) {
    const { context, output } = fakeContext()
    const voice = new HarpVoice(context, output, stage)
    const starts: { at: number; pcm: Float32Array }[] = []
    const make = context.createBufferSource.bind(context)
    context.createBufferSource = () => {
      const source = make()
      source.start = (at = 0) => { starts.push({ at, pcm: source.buffer!.getChannelData(0) }) }
      return source
    }
    return { voice, starts }
  }

  it.each([20, 60])('makes exactly one pitched one shot per sampled contact at %i fps, including grace strokes', fps => {
    const start = 1_800_000_000.017, { ice, drum } = duet(5, start, start + 72, 0)
    const tuning = harpTuning(5).hz, bass = tuning[4] / 4
    for (const [stage, notes, hz] of [[harpStage, ice, tuning], [drumStage, drum, [bass, bass * 1.5]]] as const) {
      const { voice, starts } = trace(stage)
      const part = stage.part = { ...ear, hz, notes, time: start - 1 }
      const waves = hz.map((pitch, i) => stage === harpStage ? iceImpulse(pitch) : drumImpulse(pitch, i === 1))
      let previous = part.time
      for (let frame = 1; frame <= 73 * fps; frame++) {
        const now = frame / fps, room = start - 1 + now
        part.time = contactTime(notes, previous, room)
        const n = starts.length
        voice.update(ear, true, now)
        voice.update(ear, true, now)
        if (starts.length > n) {
          expect(starts.length).toBe(n + 1)
          expect(notes[n].time).toBe(part.time)
          expect(starts[n].at).toBe(now)
          const expected = waves[notes[n].blade], actual = starts[n].pcm
          expect(actual.length === expected.length && actual.every((v, i) => v === expected[i])).toBe(true)
        }
        previous = room
      }
      expect(starts).toHaveLength(notes.length)
      voice.dispose()
      expect(voice.nodeCount).toBe(0)
    }
  })

  it('never queues a future hit or catches up on entry, mute, loss of the player or a seek', () => {
    const { voice, starts } = trace(drumStage)
    const hit = { time: 1000, blade: 0, force: .6, hand: 'R' as const }
    const part = drumStage.part = { ...ear, hz: [82], notes: [hit], time: 999.85 }
    voice.update(ear, true, 0)
    part.time = 1000
    drumStage.part = undefined
    voice.update(ear, true, .15)
    drumStage.part = part
    voice.update(ear, false, .16)
    voice.update({ ...ear, x: 500 }, true, .17)
    params.set(songVolume.def.id, 0)
    voice.update(ear, true, .18)
    params.set(songVolume.def.id, 1)
    voice.update(ear, true, .19)
    part.time = 1000.05
    voice.update(ear, true, .20)
    expect(starts).toEqual([])
    drumStage.part = { ...part, time: 1001, notes: [{ ...hit, time: 1001 }, { ...hit, time: 1001, hand: 'L' }] }
    voice.update(ear, true, 1)
    voice.update(ear, true, 1)
    expect(starts.map(s => s.at)).toEqual([1, 1])
    voice.dispose()
  })

  it('answers each motif, breathes together and returns to the long blade', () => {
    const calls = new Set<string>()
    for (const [i, tune] of tunes.entries()) {
      const span = 2 * tune.bar * tune.eighth
      const { ice, drum } = duet(2, 0, 4 * span, i)
      const lines = [0, 1, 2, 3].map(k => ice.filter(n => n.time >= k * span && n.time < (k + 1) * span).map(n => n.blade))
      calls.add(lines[0].join())
      expect(lines[1].slice(0, 3)).toEqual(lines[0].slice(0, 3))
      expect(lines[2]).not.toEqual(lines[0])
      expect(lines[3].at(-1)).toBe(4)
      expect(new Set(ice.map(n => n.blade)).size).toBe(5)
      expect(new Set(drum.map(n => n.blade)).size).toBe(2)
      for (const notes of [ice, drum]) {
        expect(notes.every((n, j) => n.force > 0 && n.force <= 1 && (!j || n.time > notes[j - 1].time))).toBe(true)
        for (let k = 1; k <= 4; k++) expect(notes.some(n => n.time > k * span - 1.2 && n.time < k * span)).toBe(false)
      }
    }
    expect(calls.size).toBe(tunes.length)
  })
})
