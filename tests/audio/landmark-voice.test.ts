// The landmark's chord (src/audio/landmarkVoice.ts). Bugs these catch: a non-finite gain,
// cutoff or frequency makes setTargetAtTime throw and stops the frame's whole audio update; a
// landmark heard with world.monumentEffect at 0 or in the lobby.
import { describe, expect, it } from 'vitest'
import { LANDMARK_MODES, landmarkChord, landmarkMix, scheduleSanctuaryThunder } from '../../src/audio/landmarkVoice'
import { landmarkResonance, stepResonance, type LandmarkResonance } from '../../src/world/terrain/landmarkResonance'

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
        for (const hz of [...c.tones, ...c.shimmer]) expect(hz > 40 && hz < 4000, `${kind}/${seed}: ${hz}`).toBe(true)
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
