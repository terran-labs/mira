/**
 * Issue 649: under the upper air's daylight hold the sky keeps the sun's own colour grade.
 * Bug caught: a sunrise climb through the air was graded for a sun about 24 degrees up (gradeHeight,
 * the brightest ground over the planet's edge), so the sky lost its warm dawn light from a few
 * hundred metres up while the hold still drew a daylit sky.
 */
import { describe, expect, it } from 'vitest'
import { brightestSunHeight, skyGradeHeight } from '../../src/world/sky/terminator'

const R = 770, TOP = 720, TO = 0.8, SUN = Math.sin(3 * Math.PI / 180)
/** The above-the-air grade as Environment works it out, for a camera this high with this share of air. */
const above = (altitude: number, air: number) => SUN + (brightestSunHeight(SUN, altitude, R) - SUN) * (1 - air) * 0.75 * 0.6

describe('the sky\'s colour grade under the upper-air hold (issue 649)', () => {
  it('is the sun\'s own while the hold draws a daylit sky', () => {
    for (const altitude of [200, 400, 520]) expect(skyGradeHeight(SUN, above(altitude, 0.03), 1, 1, TO, altitude, TOP)).toBeCloseTo(SUN, 9)
  })

  it('changes nothing with the hold off, kept at 0, or above the air', () => {
    for (const altitude of [200, 600, TOP, 2 * TOP]) {
      const g = above(altitude, 0.01)
      expect(skyGradeHeight(SUN, g, 0, 1, TO, altitude, TOP)).toBe(g)
      expect(skyGradeHeight(SUN, g, 1, 0, TO, altitude, TOP)).toBe(g)
    }
    expect(skyGradeHeight(SUN, above(TOP, 0), 1, 1, TO, TOP, TOP)).toBeCloseTo(above(TOP, 0), 9)
  })

  it('lets go toward space without a step', () => {
    let last = skyGradeHeight(SUN, above(0, 1), 1, 1, TO, 0, TOP)
    for (let altitude = 2; altitude <= 1.5 * TOP; altitude += 2) {
      const now = skyGradeHeight(SUN, above(altitude, Math.exp(-altitude / 120)), 1, 1, TO, altitude, TOP)
      expect(Number.isFinite(now)).toBe(true)
      expect(Math.abs(now - last)).toBeLessThan(0.05)
      last = now
    }
  })
})
