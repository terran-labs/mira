/**
 * The frame-rate meter under a frame-rate cap (4 December 2026). Bug this catches: a 60 cap on a
 * 120 Hz display read out as 112 because the meter timed animation frames, not the game's draws.
 */
import { describe, expect, it } from 'vitest'
import { sampleInterval } from '../../src/ui/FpsMeter'

describe('the meter\'s sample interval', () => {
  it('is the animation-frame interval when nothing paces play', () => {
    const state = { pendingMs: 0, lastDraws: 0 }
    expect(sampleInterval(state, 8.3, { paced: false, draws: 1 })).toBeCloseTo(8.3)
    expect(sampleInterval(state, 8.3)).toBeCloseTo(8.3)
    expect(sampleInterval(state, 16.7, { paced: false, draws: 2 })).toBeCloseTo(16.7)
  })
  it('is the interval between draws while a cap paces play, and nothing in between', () => {
    const state = { pendingMs: 0, lastDraws: 0 }
    // 120 Hz animation frames, a draw on every other one: the meter reads 60, not 120.
    let draws = 0
    const seen: number[] = []
    for (let i = 1; i <= 8; i++) {
      if (i % 2 === 0) draws++
      const dt = sampleInterval(state, 1000 / 120, { paced: true, draws })
      if (dt > 0) seen.push(dt)
    }
    expect(seen).toHaveLength(4)
    for (const dt of seen) expect(dt).toBeCloseTo(1000 / 60)
    // Leaving the cap (the lobby, or Max) goes back to animation frames at once, with nothing carried over.
    state.pendingMs = 5
    expect(sampleInterval(state, 8, { paced: false, draws })).toBe(8)
    expect(state.pendingMs).toBe(0)
  })
})
