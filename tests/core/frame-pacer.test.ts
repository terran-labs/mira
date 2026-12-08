// FramePacer (src/core/Game.ts) paces capped play without beating against 60/120 Hz vsync.
// Bug it catches: rAF jitter causing a 60 fps cap to beat down to 30/40 fps or a 90 fps cap to lock at 60 fps.
import { describe, expect, it } from 'vitest'
import { FramePacer } from '../../src/core/Game'

function simulate(displayHz: number, capHz: number, seconds: number, jitterMs = 0): number[] {
  const pacer = new FramePacer()
  const vsync = 1000 / displayHz
  const drawn: number[] = []
  let seed = 42
  const nextJitter = () => {
    if (!jitterMs) return 0
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return ((seed / 4294967296) * 2 - 1) * jitterMs
  }
  const ticks = Math.round(displayHz * seconds)
  for (let i = 0; i < ticks; i++) {
    const now = Math.max(0.1, i * vsync + nextJitter())
    if (pacer.due(now, capHz)) {
      pacer.drawn(now, capHz)
      drawn.push(now)
    }
  }
  return drawn
}

describe('FramePacer', () => {
  it('holds 60 fps on a 120 Hz display even under +/- 2.5 ms rAF jitter', () => {
    const drawn = simulate(120, 60, 4, 2.5)
    expect(drawn.length / 4).toBeCloseTo(60, 0)
  })

  it('holds 60 fps on a 60 Hz display without dropping vsyncs under +/- 2.5 ms jitter', () => {
    const drawn = simulate(60, 60, 4, 2.5)
    expect(drawn.length / 4).toBeCloseTo(60, 0)
  })

  it('hits 90 fps (3 of 4 vsyncs) on a 120 Hz display', () => {
    const drawn = simulate(120, 90, 4, 1.0)
    expect(drawn.length / 4).toBeGreaterThanOrEqual(88)
    expect(drawn.length / 4).toBeLessThanOrEqual(92)
  })

  it('holds 30 fps on both 60 Hz and 120 Hz displays', () => {
    expect(simulate(60, 30, 4, 1.5).length / 4).toBeCloseTo(30, 0)
    expect(simulate(120, 30, 4, 1.5).length / 4).toBeCloseTo(30, 0)
  })

  it('re-anchors cleanly after a long stall without bursting frames', () => {
    const pacer = new FramePacer()
    expect(pacer.due(10, 60)).toBe(true); pacer.drawn(10, 60)
    // 100 ms stall
    expect(pacer.due(110, 60)).toBe(true); pacer.drawn(110, 60)
    // Immediate next 120 Hz tick (8.33 ms later) must still skip
    expect(pacer.due(118.33, 60)).toBe(false)
    // 2 vsyncs later (16.67 ms) draws normally
    expect(pacer.due(126.67, 60)).toBe(true)
  })
})
