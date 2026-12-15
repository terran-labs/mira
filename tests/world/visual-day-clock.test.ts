import { describe, expect, it } from 'vitest'
import { VisualDayClock } from '../../src/world/sky/visualDayClock'

describe('visual day clock after a pause', () => {
  it.each([
    { seconds: 2, from: 16, to: 16.2 },
    { seconds: 600, from: 23, to: 1 },
  ])('keeps the first frame continuous after $seconds seconds, then rejoins the room', ({ seconds, from, to }) => {
    const clock = new VisualDayClock()
    clock.update(100, from, 0, 1)
    clock.resume()
    clock.update(100 + seconds, to, 0.1, 1)
    expect(clock.now).toBe(100)
    expect(clock.hour).toBeCloseTo(from)
    expect(clock.catchingUp).toBe(true)
    clock.update(100 + seconds + 0.5, to + 0.05, 0.5, 1)
    expect(clock.now).toBeGreaterThan(100)
    expect(clock.now).toBeLessThan(100 + seconds)
    expect(clock.hour).toBeCloseTo(((from + (to < from ? to + 24 : to)) / 2 + 0.05) % 24)
    clock.update(100 + seconds + 1, to + 0.1, 0.5, 1)
    expect(clock.now).toBe(100 + seconds + 1)
    expect(clock.hour).toBe(to + 0.1)
    expect(clock.catchingUp).toBe(false)
  })

  it('starts a second resume from the interrupted transition', () => {
    const clock = new VisualDayClock()
    clock.update(100, 9, 0, 1)
    clock.resume()
    clock.update(150, 14, 0.1, 1)
    clock.update(150.5, 14.05, 0.5, 1)
    const { now, hour } = clock
    clock.resume()
    clock.update(180, 17, 0.1, 1)
    expect(clock.now).toBe(now)
    expect(clock.hour).toBeCloseTo(hour)
    expect(clock.catchingUp).toBe(true)
  })

  it('draws the current room time immediately after a background-only return', () => {
    const clock = new VisualDayClock()
    clock.update(100, 21, 0, 1)
    clock.resume()
    clock.update(150, 23, 0.1, 1)
    expect(clock.catchingUp).toBe(true)

    // Switching away during a catch-up must not bring that stale sky back.
    clock.resume(false)
    clock.update(220, 1, 0, 1)
    expect(clock.now).toBe(220)
    expect(clock.hour).toBe(1)
    expect(clock.catchingUp).toBe(false)
  })
})
