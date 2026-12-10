import { describe, expect, it } from 'vitest'
import { advanceCaptureClock, beginCaptureClock, captureRoomSeconds, capturing, endCaptureClock } from '../../src/core/clock'
import { ServerClock } from '../../src/net/Clock'

// Bugs caught: a capture (?capture=1, tools/cinema.mjs) that leaves the page on its stopped clock
// or seeded random after it ends, so play afterwards freezes or repeats; two runs of a scene that
// do not see the same time and random numbers, so their frames differ; a room clock sync landing
// mid-shot that steps the day, wind and sea.
describe('the capture clock', () => {
  it('drives performance.now, Date.now and Math.random only while capturing', () => {
    const now = performance.now, date = Date.now, random = Math.random
    beginCaptureClock({ epochMs: Date.UTC(2026, 11, 9), seed: 'scene' })
    try {
      expect(capturing()).toBe(true)
      const p0 = performance.now()
      expect(Date.now()).toBe(Date.UTC(2026, 11, 9))
      advanceCaptureClock(1000 / 60)
      expect(performance.now() - p0).toBeCloseTo(1000 / 60, 3)
      expect(Date.now() - Date.UTC(2026, 11, 9)).toBeCloseTo(1000 / 60, 3)
      expect(captureRoomSeconds()).toBeCloseTo(Date.UTC(2026, 11, 9) / 1000 + 1 / 60, 3)
    } finally { endCaptureClock() }
    expect(capturing()).toBe(false)
    expect(performance.now).toBe(now)
    expect(Date.now).toBe(date)
    expect(Math.random).toBe(random)
    expect(Math.abs(Date.now() - date())).toBeLessThan(1000)
  })

  it('gives two runs with the same seed the same random numbers', () => {
    const run = () => {
      beginCaptureClock({ epochMs: 0, seed: 'same' })
      try { return [Math.random(), Math.random(), Math.random()] } finally { endCaptureClock() }
    }
    const a = run(), b = run()
    expect(a).toEqual(b)
    for (const x of a) expect(x >= 0 && x < 1).toBe(true)
  })

  it('keeps the room clock on the capture timeline through a sync', () => {
    const clock = new ServerClock()
    clock.pong(performance.now() - 40, Date.now() / 1000)
    beginCaptureClock({ epochMs: 5_000_000, seed: 1 })
    try {
      expect(clock.now()).toBe(5_000)
      clock.pong(performance.now() - 10, 99_999)
      advanceCaptureClock(500)
      expect(clock.now()).toBeCloseTo(5_000.5, 6)
    } finally { endCaptureClock() }
  })
})
