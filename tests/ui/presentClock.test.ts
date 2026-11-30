// Issue 89: a late frame must not make the lobby's planets jump along their orbits, and the
// orbits must keep their real rate when frames are steady.
import { describe, expect, it } from 'vitest'
import { PresentClock } from '../../src/ui/galaxy/presentClock'

const run = (clock: PresentClock, gaps: number[], start = 0) => {
  let wall = start
  return gaps.map(gap => clock.advance(wall += gap))
}

describe('PresentClock', () => {
  it('keeps time with the wall clock at any steady frame rate', () => {
    for (const gap of [1000 / 120, 1000 / 60, 1000 / 30, 50, 100]) {
      const clock = new PresentClock(0)
      run(clock, Array(600).fill(gap))
      expect(clock.now).toBeCloseTo(600 * gap, 0)
    }
  })
  it('follows a device that is slow throughout at its own rate', () => {
    const clock = new PresentClock(0)
    run(clock, Array(600).fill(80))
    expect(clock.now / (600 * 80)).toBeGreaterThan(0.97)
  })
  it('moves a stalled frame by about one ordinary frame, then catches up smoothly', () => {
    const clock = new PresentClock(0)
    const steps = run(clock, [...Array(120).fill(1000 / 60), 400, ...Array(120).fill(1000 / 60)])
    const stall = steps[120]
    expect(stall).toBeLessThanOrEqual(1000 / 30 + 1e-9)
    // No step after the stall is more than a quarter longer than the frame it stands for.
    for (const step of steps.slice(121)) expect(step).toBeLessThanOrEqual((1000 / 60) * 1.25 + 1e-9)
    // A quarter second of the stall is paid back; the rest is let go.
    expect(clock.now).toBeCloseTo(240 * (1000 / 60) + 400 - (400 - PresentClock.MAX_OWED - 1000 / 30), 0)
  })
  it('starts again without the hidden time after resume', () => {
    const clock = new PresentClock(0)
    run(clock, Array(30).fill(1000 / 60))
    const before = clock.now
    clock.resume(60_000)
    expect(clock.advance(60_000 + 1000 / 60)).toBeCloseTo(1000 / 60, 6)
    expect(clock.now - before).toBeCloseTo(1000 / 60, 6)
  })
})
