/**
 * `sky.milkyWayAltitude` (issue 613) sets how much brighter the Milky Way grows as the air thins.
 * Bugs it catches: the setting changing the ground look, or 0 still letting the band brighten
 * with altitude. Checked on the CPU mirrors of both looks, which the sky shader follows.
 */
import { expect, it } from 'vitest'
import { MILKY_WAY_DEFAULTS, galacticBandRGB, organicBandRGB } from '../../src/world/sky/galacticSky'

type RGB = [number, number, number]
const lum = (c: readonly number[]) => c[0] + c[1] + c[2]
// Directions across the band's plane and along it.
const dirs: RGB[] = []
for (let k = 0; k < 40; k++) { const a = k * 0.7, y = Math.sin(k * 0.37) * 0.5, r = Math.sqrt(1 - y * y); dirs.push([r * Math.cos(a), y, r * Math.sin(a)]) }

it('keeps the ground look at any setting and holds the band to it at 0', () => {
  for (const d of dirs) {
    for (const [name, at] of [
      ['soft', (clarity: number, altitude: number) => lum(organicBandRGB(d, clarity, 1, { ...MILKY_WAY_DEFAULTS, altitude }))],
      ['shipped', (clarity: number, altitude: number) => lum(galacticBandRGB(d, clarity, 1, altitude))],
    ] as const) {
      const ground = at(0, 1)
      for (const altitude of [0, 0.5, 1]) expect(at(0, altitude), `${name} ground at ${altitude}`).toBeCloseTo(ground, 9)
      expect(at(1, 0), `${name} clear air at 0`).toBeCloseTo(ground, 9)
      expect(at(1, 0.5), `${name} clear air at 0.5`).toBeLessThanOrEqual(at(1, 1) + 1e-12)
    }
  }
})
