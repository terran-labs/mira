/**
 * Issue 640: sky.terminatorScale spreads the round planet's day and night N times wider near the
 * ground. Bugs caught: the surfaces (spread through the frame's 1 / R) and the clouds and sky
 * (spread through the angle round the planet) putting night in different places; and the spread
 * not letting go above the air, which would wrap the lit half round more than half the globe from orbit.
 */
import { describe, expect, it } from 'vitest'
import { airSunHeight, blendLightDirection, duskLiftAtSun, duskLiftAway, localSunHeight, sphereUp, spreadSunHeight, terminatorSpread } from '../../src/world/sky/terminator'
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

  it('blends the sun light\'s direction without passing through zero length (issue 647)', () => {
    // Bug caught: normalize(mix(own, cam, w)) has no length where the place's light opposes the camera's
    // (a dusk place under a full moon), which gave a non-finite light direction.
    const unit = (v: number[]) => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l] as [number, number, number] }
    const pairs: [number, number, number][][] = [
      [[0, 1, 0], [0, -1, 0]], [[1, 0, 0], [-1, 0, 0]], [unit([0.3, 0.2, -0.9]), unit([-0.3, -0.2, 0.9])],
      [unit([0.3, 0.2, -0.9]), unit([-0.31, -0.19, 0.9])], [[0, 1, 0], unit([0.2, 0.98, 0])],
    ]
    for (const [own, cam] of pairs) for (let w = 0; w <= 1.0001; w += 0.01) {
      const d = blendLightDirection(own, cam, w)
      expect(d.every(Number.isFinite), `${own} ${cam} ${w}`).toBe(true)
      expect(Math.hypot(d[0], d[1], d[2])).toBeCloseTo(1, 9)
    }
    // The ends are the two directions themselves.
    expect(blendLightDirection([1, 0, 0], [0, 1, 0], 0)).toEqual([1, 0, 0])
    expect(blendLightDirection([1, 0, 0], [0, 1, 0], 1)).toEqual([0, 1, 0])
  })

  it('lets air see the sun over its own horizon, no higher than straight up, and only when asked (issue 654)', () => {
    // Bug caught: air over ground already in night, but high enough to see the sun over the planet's edge,
    // was lit as the night ground below it, so a sunset sky away from the sun went night-dark over sunlit land.
    for (const y of [-0.9, -0.3, -0.05, 0, 0.027, 0.5, 1]) {
      expect(airSunHeight(y, 300, R, 0)).toBeCloseTo(y, 12)
      expect(airSunHeight(y, 0, R, 1)).toBeCloseTo(y, 12)
      let last = y
      for (const h of [10, 50, 150, 400, 720, 2000]) {
        const a = airSunHeight(y, h, R, 1)
        expect(Number.isFinite(a)).toBe(true)
        expect(a).toBeLessThanOrEqual(1 + 1e-12)
        expect(a).toBeGreaterThanOrEqual(last - 1e-12)
        last = a
      }
    }
    // A sun 1.5 degrees up is well up for air 300 m above a 770 m planet, whose horizon dips about 44 degrees.
    expect(airSunHeight(0.027, 300, R, 1)).toBeGreaterThan(0.6)
  })

  it('lifts the dusk and dawn sky away from the sun only, and never at midday or in deep night (issue 654)', () => {
    // What it must not do: brighten a midday or night sky, or the sky toward the sun, where nothing was wrong.
    expect(duskLiftAtSun(1, 0.8)).toBe(0)
    expect(duskLiftAtSun(1, 0.5)).toBe(0)
    expect(duskLiftAtSun(1, -0.5)).toBe(0)
    expect(duskLiftAtSun(0, 0.02)).toBe(0)
    expect(duskLiftAtSun(1, 0.02)).toBeCloseTo(1, 9)
    expect(duskLiftAway(1)).toBe(0)
    expect(duskLiftAway(0.5)).toBe(0)
    expect(duskLiftAway(-1)).toBe(1)
    // No step anywhere in either weight.
    let last = duskLiftAtSun(1, -1)
    for (let y = -1; y <= 1.0001; y += 0.001) { const now = duskLiftAtSun(1, y); expect(Math.abs(now - last)).toBeLessThan(0.02); last = now }
    last = duskLiftAway(-1)
    for (let c = -1; c <= 1.0001; c += 0.001) { const now = duskLiftAway(c); expect(Math.abs(now - last)).toBeLessThan(0.02); last = now }
  })
})
