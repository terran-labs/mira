import { expect, it } from 'vitest'
import { reyChirp } from '../../src/audio/reyChirp'

it('varies the chirp without clipping or popping even at maximum cue gain', () => {
  const calls = [0, .25, .5, .75, .999].map(value => reyChirp(() => value))
  expect(new Set(calls.map(call => call.length)).size).toBeGreaterThan(1)
  for (const call of calls) {
    expect(call[0]).toBe(0)
    expect(call.at(-1)).toBe(0)
    expect(call.every(sample => Number.isFinite(sample) && Math.abs(sample * 2) < 1)).toBe(true)
    expect(call.reduce((energy, sample) => energy + sample * sample, 0)).toBeGreaterThan(0)
  }
})
