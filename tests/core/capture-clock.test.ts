import { describe, expect, it } from 'vitest'
import {
  CAPTURE_PERF_BASE_MS, advanceCaptureClock, beginCaptureClock, capturing, endCaptureClock, enterCaptureStep, leaveCaptureStep, roomSeconds,
} from '../../src/core/clock'
import { ServerClock } from '../../src/net/Clock'

// Bugs caught: a capture (?capture=1, tools/cinema.mjs) that leaves the page on its stopped clock or
// seeded random after it ends, so play afterwards freezes or repeats; a capture that hands a seeded
// number or a fixed date to work outside its frames (saves, messages, ids); two runs of a scene that
// do not start from the same clock and random numbers, so their frames differ; a room clock sync
// landing mid-shot that steps the day, wind and sea.
describe('the capture clock', () => {
  it('drives performance.now from a fixed start, leaves Date.now alone, and restores everything', () => {
    const now = performance.now, date = Date.now, random = Math.random
    beginCaptureClock({ epochMs: Date.UTC(2026, 11, 9), seed: 'scene' })
    try {
      expect(capturing()).toBe(true)
      expect(performance.now()).toBe(CAPTURE_PERF_BASE_MS)
      expect(Date.now).toBe(date)
      advanceCaptureClock(1000 / 60)
      expect(performance.now()).toBe(CAPTURE_PERF_BASE_MS + 1000 / 60)
      expect(roomSeconds()).toBeCloseTo(Date.UTC(2026, 11, 9) / 1000 + 1 / 60, 3)
    } finally { endCaptureClock() }
    expect(capturing()).toBe(false)
    expect(performance.now).toBe(now)
    expect(Math.random).toBe(random)
    expect(Math.abs(roomSeconds() - Date.now() / 1000)).toBeLessThan(1)
  })

  it('gives stepped frames the same seeded numbers in every run, and nothing else', () => {
    const run = () => {
      beginCaptureClock({ epochMs: 0, seed: 'same' })
      try {
        const outside = Math.random()
        enterCaptureStep()
        const inside = [Math.random(), Math.random(), Math.random()]
        leaveCaptureStep()
        return { inside, outside }
      } finally { endCaptureClock() }
    }
    const a = run(), b = run()
    expect(a.inside).toEqual(b.inside)
    for (const x of a.inside) expect(x >= 0 && x < 1).toBe(true)
    // Outside a step the page's own random: (almost surely) not the seeded stream's first value.
    expect(a.outside).not.toBe(a.inside[0])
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
