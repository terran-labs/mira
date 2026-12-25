/**
 * The Chime's ash writing (issue 1095): one invariant.
 *
 * The bug it catches: two players in a room reading different signs for the same note, or a plate
 * going blank (a non-finite number reaching the shader or a grain's position) when a note is
 * silent, absurd, or dead on one of the plate's resonances.
 */
import { describe, expect, it } from 'vitest'
import { HOME_STRIDE, MAX_NOTES, REST_STRIDE, energyAt, figureFor, grainHomes, pitchOf, plateTuning, settleGrains, type PlateNote } from '../../src/world/chime/figure'

describe('Chime ash figure', () => {
  it('writes the same sign for the same note, and nothing non-finite for any note', () => {
    const tuning = plateTuning(7)
    const homes = grainHomes(400, 7)
    const onResonance = tuning.modes[9].hz
    const cases: (readonly PlateNote[])[] = [
      [{ hz: pitchOf(0), gain: 1 }],
      [{ hz: pitchOf(7), gain: 0.8 }, { hz: pitchOf(0), gain: 1 }, { hz: pitchOf(4), gain: 0.6 }],
      [{ hz: onResonance, gain: 1 }],
      [{ hz: 0, gain: 1 }], [{ hz: -40, gain: 1 }], [{ hz: NaN, gain: 1 }], [{ hz: Infinity, gain: 1 }],
      [{ hz: 440, gain: NaN }], [{ hz: 1e-9, gain: 1 }], [{ hz: 1e12, gain: 1 }], [],
      [1, 2, 3, 4, 5, 6].map(i => ({ hz: 100 * i, gain: 1 })),
    ]
    for (const notes of cases) {
      const a = figureFor(tuning, notes), b = figureFor(plateTuning(7), [...notes].reverse())
      expect(b.key).toBe(a.key)
      expect(Array.from(b.data)).toEqual(Array.from(a.data))
      const restA = settleGrains(a, homes), restB = Float32Array.from(settleGrains(b, grainHomes(400, 7)))
      expect(Array.from(restB)).toEqual(Array.from(restA))
      for (const value of a.data) expect(Number.isFinite(value)).toBe(true)
      for (let i = 0; i < restA.length; i++) expect(Number.isFinite(restA[i])).toBe(true)
      for (let i = 0; i < 400; i++) {
        expect(Math.abs(restA[i * REST_STRIDE])).toBeLessThanOrEqual(1)
        expect(Math.abs(restA[i * REST_STRIDE + 1])).toBeLessThanOrEqual(1)
        const e = energyAt(a, homes[i * HOME_STRIDE] * 0.5 + 0.5, homes[i * HOME_STRIDE + 1] * 0.5 + 0.5)
        expect(e).toBeGreaterThanOrEqual(0)
        expect(e).toBeLessThanOrEqual(MAX_NOTES + 0.000001)
      }
    }
    // A different note is a different sign, and a silent plate has none.
    expect(figureFor(tuning, [{ hz: pitchOf(0), gain: 1 }]).key).not.toBe(figureFor(tuning, [{ hz: pitchOf(2), gain: 1 }]).key)
    expect(figureFor(tuning, [{ hz: NaN, gain: 1 }]).count).toBe(0)
  })
})
