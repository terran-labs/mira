/**
 * UFO voice invariants (issue #630): every family's voicing is finite and audible for any seed
 * (silent is silent on purpose), and the distance and Doppler mix never goes non-finite or
 * past its limits for any input. No tuning numbers.
 */
import { describe, expect, it } from 'vitest'
import { VOICE_FAMILIES, playEvent, spatial, voicing } from '../../src/audio/ufo/voices'

describe('ufo voices', () => {
  it('each family has a finite voicing for any seed; only silent is silent', () => {
    for (const family of VOICE_FAMILIES) for (const seed of [0, 1, -5, 630, 2 ** 31 - 1]) {
      const v = voicing(family, seed)
      for (const n of [...v.tones, ...v.beats, ...v.weights, v.noiseHz, v.noiseQ, v.noiseLevel, v.swellHz, v.swellDepth, v.level]) expect(Number.isFinite(n)).toBe(true)
      if (family === 'silent') { expect(v.level).toBe(0); continue }
      expect(v.level).toBeGreaterThan(0)
      expect(v.tones.length).toBeGreaterThan(0)
      for (const f of v.tones) { expect(f).toBeGreaterThan(20); expect(f).toBeLessThan(20000) }
    }
  })

  it('the spatial mix stays finite and bounded for any distance and speed', () => {
    for (const d of [0, 1, 50, 5000, 1e9, -3, NaN, Infinity]) for (const v of [-1e6, -340, -20, 0, 20, 1e6, NaN]) for (const size of [0, 3, 320, NaN]) {
      const s = spatial(d, v, size)
      expect(Number.isFinite(s.gain) && s.gain >= 0 && s.gain <= 1).toBe(true)
      expect(Number.isFinite(s.cutoff) && s.cutoff > 0).toBe(true)
      expect(s.doppler).toBeGreaterThanOrEqual(0.5)
      expect(s.doppler).toBeLessThanOrEqual(2)
    }
  })

  it('a silent family makes no sound for any event: not one node is built', () => {
    // No Web Audio here: building any node would throw, so returning 0 is the whole proof.
    for (const kind of ['materialise', 'depart', 'squeal'] as const) for (const look of ['fold', 'shimmer', 'condense', 'pop'] as const) {
      expect(playEvent({} as BaseAudioContext, {} as AudioNode, kind, { seed: 5, family: 'silent', look, distance: 50, size: 40, level: 1 })).toBe(0)
    }
  })
})
