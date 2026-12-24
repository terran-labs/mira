// The landmark's chord (src/audio/landmarkVoice.ts). Bugs these catch: a non-finite gain,
// cutoff or frequency makes setTargetAtTime throw and stops the frame's whole audio update; a
// landmark heard with world.monumentEffect at 0 or in the lobby.
import { describe, expect, it } from 'vitest'
import { LANDMARK_MODES, landmarkChord, landmarkChorusMix, landmarkMix, scheduleSanctuaryThunder } from '../../src/audio/landmarkVoice'
import { GATHER_ENTER, GATHER_LEAVE, chorusLight, countGathered, landmarkResonance, stepChorus, stepResonance, type GatherPerson, type LandmarkResonance } from '../../src/world/terrain/landmarkResonance'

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
        for (const hz of [...c.tones, ...c.shimmer, ...c.chorus]) expect(hz > 40 && hz < 4000, `${kind}/${seed}: ${hz}`).toBe(true)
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
// different chords; a voice flickering for someone parked on the ring's edge; a non-finite gain
// stopping the frame's audio; and the landmark changing for a room that has the chorus off.
describe('landmark chorus', () => {
  const R = 15
  const at = (id: number, x: number, z = 0, y = 4): GatherPerson => ({ id, x, y, z })
  /** A client: its own memory of who is inside, and its own smoothed state. */
  const client = () => {
    const s = state({ swell: 0, gathered: 0, chorus: 1 })
    const inside = new Map<number, boolean>()
    return { s, step: (people: GatherPerson[], size = 0, dt = 1 / 60) => { stepChorus(s, dt, countGathered(s, people, size, inside)); return s.gathered } }
  }
  const voicing = (s: LandmarkResonance) => ({ ...landmarkChorusMix(s, 0.1, 0.1, 1) })

  it('gives every client the same count and voicing from the same positions', () => {
    const SIZE = 4096
    const people = [at(1, 3), at(2, -20, 10), at(7, 0, R * GATHER_ENTER - 1), at(9, 400), at(4, 12, -12, 9)]
    // The second client lists the same people in another order, a world's width away.
    const shifted = [...people].reverse().map(p => at(p.id, p.x + SIZE, p.z - SIZE, p.y))
    const a = client(), b = client()
    for (let i = 0; i < 600; i++) {
      expect(a.step(people, SIZE)).toBe(b.step(shifted, SIZE))
      expect(voicing(a.s)).toEqual(voicing(b.s))
    }
    expect(a.s.gathered).toBe(4)
    // Somebody leaving is agreed on too, and their voice goes with them.
    const fewer = people.slice(0, 2)
    for (let i = 0; i < 1200; i++) expect(a.step(fewer, SIZE)).toBe(b.step(fewer, SIZE))
    expect(voicing(a.s)).toEqual(voicing(b.s))
    expect(voicing(a.s).overtone).toBe(0)
  })

  it('keeps a person parked on the ring edge counted without flicker', () => {
    const c = client()
    const edge = R * GATHER_ENTER, band = R * (GATHER_LEAVE - GATHER_ENTER)
    expect(c.step([at(1, 0), at(2, edge + 0.5 * band)])).toBe(1)
    expect(c.step([at(1, 0), at(2, edge - 0.01)])).toBe(2)
    // Rocking across the edge they came in by, anywhere short of the leave edge.
    for (let i = 0; i < 400; i++) expect(c.step([at(1, 0), at(2, edge + (i % 2 ? 0.9 : -0.9) * band * Math.sin(i))])).toBe(2)
    expect(c.step([at(1, 0), at(2, R * GATHER_LEAVE + 0.01)])).toBe(1)
    // Someone who left the room is forgotten, not held open.
    expect(c.step([at(1, 0), at(2, 0)])).toBe(2)
    expect(c.step([at(1, 0)])).toBe(1)
  })

  it('stays finite whatever the positions, frame times and state', () => {
    const odd = [0, 1e-9, 30, 1e6, Infinity, -Infinity, NaN]
    const inside = new Map<number, boolean>()
    for (const v of odd) for (const w of odd) {
      const s = state({ x: v, radius: w, chorus: w, effect: v })
      const n = countGathered(s, [at(1, w, v, w), at(2, v, w, v), at(NaN, 0)], v, inside)
      expect(Number.isInteger(n) && n >= 0).toBe(true)
      stepChorus(s, w, v)
      expect(s.chorus >= 1 && s.chorus <= 4 && Number.isInteger(s.gathered)).toBe(true)
      expect(Number.isFinite(chorusLight(w))).toBe(true)
      for (const u of odd) expect(finite({ ...landmarkChorusMix(state({ chorus: u }), v, w, u) })).toBe(true)
    }
    // A person with no real position is nobody, not somebody standing in the core.
    expect(countGathered(state(), [at(1, NaN), at(2, 0, 0, Infinity)], 4096, new Map())).toBe(0)
  })

  it('changes nothing with the chorus off or one person, and adds only light in a vacuum', () => {
    // Off, MonumentSystem counts nobody: the state rests on 1, which adds no voice and no light.
    const s = state({ gathered: 0, chorus: 1 })
    for (const n of [0, 1]) for (let i = 0; i < 300; i++) {
      stepChorus(s, 1 / 60, n)
      expect(s.chorus).toBe(1)
      expect(chorusLight(s.chorus)).toBe(0)
      expect(landmarkChorusMix(s, 0.1, 0.1, 1)).toEqual({ two: 0, three: 0, overtone: 0 })
    }
    // Four people: every voice sounds in air, none in a vacuum, and the light is there in both.
    for (let i = 0; i < 1200; i++) stepChorus(s, 1 / 60, 4)
    const air = landmarkChorusMix(s, 0.1, 0.1, 1)
    expect(air.two > 0 && air.three > 0 && air.overtone > 0).toBe(true)
    expect(landmarkChorusMix(s, 0.1, 0.1, 0)).toEqual({ two: 0, three: 0, overtone: 0 })
    expect(chorusLight(s.chorus)).toBeGreaterThan(0)
    // A crowd of twelve sounds like four, and a silenced landmark lets its voices go.
    const four = { ...air }
    for (let i = 0; i < 600; i++) stepChorus(s, 1 / 60, 12)
    expect(landmarkChorusMix(s, 0.1, 0.1, 1)).toEqual(four)
    s.effect = 0
    for (let i = 0; i < 3000; i++) stepChorus(s, 1 / 60, 4)
    expect(s.chorus).toBe(1)
  })

  it('never adds more under the sanctuary pillar than it adds without it', () => {
    const s = state({ gathered: 4, chorus: 4 })
    const sum = (m: { two: number; three: number; overtone: number }) => m.two + m.three + m.overtone
    const plain = sum(landmarkChorusMix(s, 0.1, 0.1, 1))
    for (const strength of [0, 0.1, 0.5, 1, 3]) expect(sum(landmarkChorusMix(s, 0.1, 0.1 * (1 + strength), 1))).toBeLessThanOrEqual(plain)
  })
})
