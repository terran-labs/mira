import { describe, expect, it } from 'vitest'
import { DIVE_NIGHT_DAY, DIVE_NIGHT_FADE, diveNightFade, diveNightShare } from '../../src/ui/galaxy/cameraRest'

// The bug this would catch: the dive's night light (lobby.diveNight, #1082) leaking into a dive
// by day or into the lobby before a dive, where the owner asked for nothing to change, or a bad
// number reaching the planet's colour. How bright the night is stays the owner's to tune.
describe('the dive\'s night light', () => {
  it('is nothing by day and before the flight is under way, all of it at midnight, and always a sound share', () => {
    for (let flight = -0.5; flight <= 1.5; flight += 0.02) for (let sun = -1; sun <= 1; sun += 0.02) {
      const share = diveNightShare(flight, sun)
      expect(share).toBeGreaterThanOrEqual(0); expect(share).toBeLessThanOrEqual(1)
      if (sun >= DIVE_NIGHT_DAY || flight <= 0) expect(share).toBe(0)
    }
    for (const bad of [NaN, Infinity, -Infinity]) { expect(diveNightShare(bad, -1)).toBe(0); expect(diveNightShare(1, bad)).toBe(0) }
    expect(diveNightShare(1, -1)).toBe(1)
  })
  // The bug: a flight cut short over a midnight site dropped the light to nothing in one frame
  // while the world still filled the view. Nothing on screen may jump.
  it('fades after a flight is cut short, never stepping more than one frame of the fade', () => {
    const frame = 1 / 60
    let share = diveNightShare(0.6, -1)
    expect(share).toBeGreaterThan(0)
    for (let i = 0; i < 120; i++) {
      const next = diveNightFade(share, frame)
      expect(next).toBeLessThanOrEqual(share); expect(share - next).toBeLessThanOrEqual(DIVE_NIGHT_FADE * frame + 1e-9)
      share = next
    }
    expect(share).toBe(0)
    expect(diveNightFade(NaN, frame)).toBe(0)
  })
})
