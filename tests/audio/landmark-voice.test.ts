// The landmark's chord (src/audio/landmarkVoice.ts). Bugs these catch: a non-finite gain,
// cutoff or frequency makes setTargetAtTime throw and stops the frame's whole audio update; a
// landmark heard with world.monumentEffect at 0 or in the lobby.
import { describe, expect, it } from 'vitest'
import { LANDMARK_MODES, landmarkChord, landmarkMix, landmarkTuneGain, scheduleSanctuaryThunder, stoneImpulse } from '../../src/audio/landmarkVoice'
import { GATHER_FULL, GATHER_NONE, chorusLight, countGathered, landmarkResonance, stepChorus, stepResonance, type GatherPerson, type LandmarkResonance } from '../../src/world/terrain/landmarkResonance'
import { TUNE_STEP, TUNE_TOP, TUNE_VERSE, newTune, stepTune } from '../../src/world/terrain/landmarkTune'

const right = { x: 1, y: 0, z: 0 }
const state = (over: Partial<LandmarkResonance> = {}): LandmarkResonance =>
  ({ ...landmarkResonance, active: true, x: 0, y: 4, z: 0, radius: 15, swell: 1, clock: 3, effect: 1, ...over })
const finite = (o: Record<string, number>) => Object.values(o).every(Number.isFinite)

describe('landmark voice', () => {
  it('schedules an audible thunderclap that returns to silence', () => {
    const envelope: { gain: number; time: number }[] = []
    const record = (gain: number, time: number) => envelope.push({ gain, time })
    scheduleSanctuaryThunder({
      cancelScheduledValues: () => {},
      setValueAtTime: record, exponentialRampToValueAtTime: record, linearRampToValueAtTime: record,
    } as unknown as AudioParam, 10)
    expect(envelope.every((v, i) => Number.isFinite(v.gain) && (i === 0 || v.time > envelope[i - 1].time))).toBe(true)
    expect(Math.max(...envelope.map(v => v.gain))).toBeGreaterThan(0)
    expect(envelope[envelope.length - 1].gain).toBe(0)
  })
  it('gives every biome and seed a finite, audible chord', () => {
    for (let kind = -1; kind <= LANDMARK_MODES.length; kind++) {
      for (const seed of [0, 1, 7, 123456, -99, 2 ** 31, NaN]) {
        const c = landmarkChord(kind, seed)
        for (const hz of [...c.tones, ...c.shimmer, ...c.tune]) expect(hz > 40 && hz < 4000, `${kind}/${seed}: ${hz}`).toBe(true)
        expect(c.tune.length).toBe(TUNE_TOP + 1)
        for (const b of c.beats) expect(b > 0 && b < 1).toBe(true)
      }
    }
    landmarkChord(NaN, NaN)
  })

  it('stays finite for any distance, swell, clock or setting', () => {
    const odd = [0, 1e-9, 30, 1e6, Infinity, -Infinity, NaN]
    for (const d of odd) for (const v of odd) {
      const s = state({ swell: v, clock: v, effect: v, x: d })
      expect(finite({ ...landmarkMix(s, 0, 0, 0, right, true, v, v, v) })).toBe(true)
      expect(finite({ ...landmarkMix(s, d, d, d, { x: v, y: v, z: v }, true) })).toBe(true)
    }
  })

  it('is silent with the landmark effect at 0, in the lobby, and out of range', () => {
    expect(landmarkMix(state(), 0, 4, 0, right, true).gain).toBeGreaterThan(0)
    expect(landmarkMix(state({ effect: 0 }), 0, 4, 0, right, true)).toMatchObject({ gain: 0, shimmer: 0 })
    expect(landmarkMix(state(), 0, 4, 0, right, false)).toMatchObject({ gain: 0, shimmer: 0 })
    expect(landmarkMix(state({ active: false }), 0, 4, 0, right, true)).toMatchObject({ gain: 0, shimmer: 0 })
    expect(landmarkMix(state(), 5000, 4, 0, right, true, 1, 360)).toMatchObject({ gain: 0, shimmer: 0 })
  })

  it('keeps the shared answer finite and in 0..1 whatever the frame times and camera do', () => {
    const s = state({ swell: 0, speed: 0 })
    const last = { x: 0, y: 0, z: 0, set: false }
    for (const [dt, x] of [[1 / 60, 50], [NaN, 40], [-1, 30], [10, Infinity], [1 / 60, NaN], [1 / 60, 0], [1 / 60, 0.5]]) {
      stepResonance(s, dt, x, 4, 0, last)
      expect(s.swell >= 0 && s.swell <= 1).toBe(true)
      expect(Number.isFinite(s.speed) && Number.isFinite(s.clock)).toBe(true)
    }
  })
})

// The chorus at the landmark (#939). Bugs these catch: two players at the same landmark hearing
// different notes; a part stepping in or out as someone crosses the ring's edge; a non-finite gain
// stopping the frame's audio; a note that never dies away; and the landmark changing for a room that has the chorus off.
describe('landmark chorus', () => {
  const R = 15
  const at = (id: number, x: number, z = 0, y = 4): GatherPerson => ({ id, x, y, z })
  /** A client: its own smoothed state. */
  const client = () => {
    const s = state({ swell: 0, gathered: 0, chorus: 1 })
    return { s, step: (people: GatherPerson[], size = 0, dt = 1 / 60) => { stepChorus(s, dt, countGathered(s, people, size)); return s.gathered } }
  }

  it('gives every client the same count and chorus from the same positions', () => {
    const SIZE = 4096
    const people = [at(1, 3), at(2, -20, 10), at(7, 0, R * GATHER_FULL - 5), at(9, 400), at(4, 12, -12, 9)]
    // The second client lists the same people in another order, a world's width away.
    const shifted = [...people].reverse().map(p => at(p.id, p.x + SIZE, p.z - SIZE, p.y))
    const a = client(), b = client()
    for (let i = 0; i < 600; i++) {
      expect(a.step(people, SIZE)).toBe(b.step(shifted, SIZE))
      expect(a.s.chorus).toBe(b.s.chorus)
    }
    expect(a.s.gathered).toBe(4)
    // Somebody leaving is agreed on too, and their part goes with them.
    const fewer = people.slice(0, 2)
    for (let i = 0; i < 1200; i++) expect(a.step(fewer, SIZE)).toBe(b.step(fewer, SIZE))
    expect(a.s.chorus).toBe(b.s.chorus)
    expect(a.s.chorus).toBe(2)
  })

  it('sounds the same to somebody who joins later, wherever the others are parked', () => {
    // One person is in the courtyard, another drove in and backed out to the edge of the ring.
    const early = client(), edge = R * (GATHER_FULL + GATHER_NONE) / 2
    for (let i = 0; i < 600; i++) early.step([at(1, 0), at(2, 5)])
    for (let i = 0; i < 1200; i++) early.step([at(1, 0), at(2, edge)])
    const late = client()
    for (let i = 0; i < 1200; i++) late.step([at(1, 0), at(2, edge)])
    expect(late.s.gathered).toBe(early.s.gathered)
    expect(late.s.chorus).toBeCloseTo(early.s.chorus, 2)
  })

  it('lets a person out across the edge without a step, and forgets one who left the room', () => {
    const count = (d: number) => countGathered(state(), [at(1, 0), at(2, d)], 0)
    expect(count(0)).toBe(2)
    expect(count(R * GATHER_NONE + 1)).toBe(1)
    for (let d = R * GATHER_FULL - 2; d < R * GATHER_NONE + 2; d += 0.05) {
      const lost = count(d) - count(d + 0.05)
      expect(lost > -1e-9 && lost < 0.05, `${d} m: ${lost}`).toBe(true)
    }
    expect(countGathered(state(), [at(1, 0)], 0)).toBe(1)
  })

  it('stays finite whatever the positions, frame times and state', () => {
    const odd = [0, 1e-9, 30, 1e6, Infinity, -Infinity, NaN]
    for (const v of odd) for (const w of odd) {
      const s = state({ x: v, radius: w, chorus: w, effect: v })
      const n = countGathered(s, [at(1, w, v, w), at(2, v, w, v), at(NaN, 0)], v)
      expect(n >= 0 && n <= 3).toBe(true)
      stepChorus(s, w, v)
      expect(s.chorus >= 1 && s.chorus <= 4 && Number.isFinite(s.gathered)).toBe(true)
      expect(Number.isFinite(chorusLight(w))).toBe(true)
      for (const u of odd) expect(Number.isFinite(landmarkTuneGain(v, w, u))).toBe(true)
      const t = newTune()
      for (const room of [1e9, v, 1e9 + 0.3, w, 1e9 + 0.6]) {
        stepTune(t, state({ chorus: w }), v, room)
        expect(Number.isFinite(t.glow) && t.glow >= 0 && t.glow <= 1 && t.struck <= 3).toBe(true)
      }
    }
    // A person with no real position is nobody, not somebody standing in the core.
    expect(countGathered(state(), [at(1, NaN), at(2, 0, 0, Infinity)], 4096)).toBe(0)
  })

  /** Play `seconds` of the tune for `people` at a frame rate: each note as `step person degree force`. */
  const play = (people: number, from: number, seconds: number, fps: number) => {
    const t = newTune(), s = state({ chorus: people, gathered: people }), heard: string[] = []
    let glow = 0
    for (let i = 0; i <= seconds * fps; i++) {
      const room = from + i / fps
      stepTune(t, s, 1 / fps, room)
      glow = Math.max(glow, t.glow)
      for (let k = 0; k < t.struck; k++) {
        expect(t.late >= 0 && t.late <= 1 / fps + 1e-6).toBe(true)
        heard.push(`${t.step} ${t.notes[k].person} ${t.notes[k].degree} ${t.notes[k].force.toFixed(6)}`)
      }
    }
    return { heard, glow, t, s }
  }
  const verse = TUNE_VERSE * TUNE_STEP, start = Math.floor(1.8e9 / (verse * 4)) * verse * 4 - 0.01

  it('strikes the same notes for every player, whatever their frame rate and whenever they arrived', () => {
    const sixty = play(4, start, verse * 4, 60)
    expect(sixty.heard.length).toBeGreaterThan(20)
    for (const fps of [144, 30, 12]) expect(play(4, start, verse * 4, fps).heard).toEqual(sixty.heard)
    // Somebody who joins half way through a verse hears what is left of it, and no note twice or late.
    const late = play(4, start + verse * 1.5, verse * 2.5, 30).heard
    expect(late.length).toBeGreaterThan(5)
    expect(sixty.heard.slice(-late.length)).toEqual(late)
  })

  it('adds a part with each person, and rests between verses', () => {
    const count = (people: number) => play(people, start, verse * 4, 60).heard.length
    const [two, three, four] = [2, 3, 4].map(count)
    expect(two > 0 && three > two && four > three).toBe(true)
    // Four people or twelve: a crowd brings no more notes.
    const s = state({ gathered: 0, chorus: 1 })
    for (let i = 0; i < 600; i++) stepChorus(s, 1 / 60, 12)
    expect(s.chorus).toBe(4)
    // Every round ends in a few seconds without a note, heard here up to the first note of the next.
    const steps = play(4, start, verse * 4 + 0.1, 60).heard.map(row => Number(row.split(' ')[0]))
    expect(Math.max(...steps.slice(1).map((step, i) => step - steps[i])) * TUNE_STEP).toBeGreaterThan(3)
  })

  it('lets every note and its light die away', () => {
    for (const hz of landmarkChord(2, 7).tune) {
      const pcm = stoneImpulse(hz)
      const peak = (from: number, to: number) => pcm.slice(from * pcm.length, to * pcm.length).reduce((top, v) => Math.max(top, Math.abs(v)), 0)
      expect(pcm.every(Number.isFinite)).toBe(true)
      expect(peak(0, 0.2)).toBeGreaterThan(0.2)
      expect(peak(0, 1)).toBeLessThanOrEqual(1.2)
      expect(peak(0.9, 1)).toBeLessThan(peak(0, 0.2) * 0.05)
      expect(pcm[pcm.length - 1]).toBeCloseTo(0, 6)
    }
    const { t, s, glow } = play(4, start, verse, 60)
    expect(glow).toBeGreaterThan(0.3)
    s.chorus = 1
    for (let i = 0; i < 300; i++) { stepTune(t, s, 1 / 60, start + verse + i / 60); expect(t.struck).toBe(0) }
    expect(t.glow).toBe(0)
  })

  it('changes nothing with the chorus off or one person, and adds only light in a vacuum', () => {
    // Off, MonumentSystem counts nobody: the state rests on 1, which adds no note and no light.
    const s = state({ gathered: 0, chorus: 1 })
    for (const n of [0, 1]) for (let i = 0; i < 300; i++) {
      stepChorus(s, 1 / 60, n)
      expect(s.chorus).toBe(1)
      expect(chorusLight(s.chorus)).toBe(0)
    }
    expect(play(1, start, verse * 4, 30)).toMatchObject({ heard: [], glow: 0 })
    // In a vacuum the notes make no sound, and the light is there.
    expect(landmarkTuneGain(0.1, 0.1, 1)).toBeGreaterThan(0)
    expect(landmarkTuneGain(0.1, 0.1, 0)).toBe(0)
    // A silenced landmark lets its parts go.
    for (let i = 0; i < 1200; i++) stepChorus(s, 1 / 60, 4)
    expect(chorusLight(s.chorus)).toBeGreaterThan(0)
    s.effect = 0
    for (let i = 0; i < 3000; i++) stepChorus(s, 1 / 60, 4)
    expect(s.chorus).toBe(1)
  })

  it('makes room for the sanctuary pillar', () => {
    for (const strength of [0.1, 0.5, 1, 3]) expect(landmarkTuneGain(0.1, 0.1 * (1 + strength), 1)).toBeLessThan(landmarkTuneGain(0.1, 0.1, 1))
  })
})
