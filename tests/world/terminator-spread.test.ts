/**
 * Issue 640: sky.terminatorScale spreads the round planet's day and night N times wider near the
 * ground. Bugs caught: the surfaces (spread through the frame's 1 / R) and the clouds and sky
 * (spread through the angle round the planet) putting night in different places; and the spread
 * not letting go above the air, which would wrap the lit half round more than half the globe from orbit.
 */
import { describe, expect, it } from 'vitest'
import { localSunHeight, sphereUp, spreadSunHeight, terminatorSpread } from '../../src/world/sky/terminator'
import type { Vec3 } from '../../src/world/sky/skyMath'

const R = 770, invR = 1 / R
const sunAt = (deg: number, bearing = 0.4): Vec3 => {
  const e = deg * Math.PI / 180
  return [Math.cos(e) * Math.cos(bearing), Math.sin(e), Math.cos(e) * Math.sin(bearing)]
}

describe('the round planet\'s spread day and night (issue 640)', () => {
  it('puts night in the same place for the surfaces as for the clouds and the sky', () => {
    for (const n of [1, 4, 8]) for (const deg of [16, 1.6, -5]) {
      const sun = sunAt(deg)
      for (const [dx, dz] of [[0, 0], [300, 0], [-900, 400], [1500, -1200], [0, 2400]]) {
        const surface = localSunHeight(dx, dz, invR / n, sun)
        const up = sphereUp(dx, dz, invR)
        const sky = spreadSunHeight(up[0], up[1], up[2], sun, 1 / n)
        expect(sky, `N ${n}, sun ${deg} deg, at ${dx}, ${dz}`).toBeCloseTo(surface, 6)
      }
    }
  })

  it('is the drawn sphere\'s own at a spread of 1', () => {
    const sun = sunAt(12), up = sphereUp(640, -300, invR)
    expect(spreadSunHeight(up[0], up[1], up[2], sun, 1)).toBeCloseTo(up[0] * sun[0] + up[1] * sun[1] + up[2] * sun[2], 12)
  })

  it('spreads near the ground and lets go by the top of the air, without a step', () => {
    const TOP = 720
    expect(terminatorSpread(8, 0.5, 2, TOP)).toBe(8)
    expect(terminatorSpread(8, 0.5, TOP, TOP)).toBeCloseTo(1, 12)
    expect(terminatorSpread(8, 0.5, 3 * TOP, TOP)).toBeCloseTo(1, 12)
    expect(terminatorSpread(1, 0.5, 100, TOP)).toBe(1)
    expect(terminatorSpread(Number.NaN, 0.5, 100, TOP)).toBe(1)
    let last = terminatorSpread(8, 0.5, 0, TOP)
    for (let altitude = 2; altitude <= 1.5 * TOP; altitude += 2) {
      const now = terminatorSpread(8, 0.5, altitude, TOP)
      expect(now).toBeLessThanOrEqual(last + 1e-12)
      expect(last - now).toBeLessThan(0.25)
      last = now
    }
  })
})
