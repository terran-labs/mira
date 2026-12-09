// The airless shadow floor (#510, light.airlessFloor). Bugs these catch: shadowed ground on the
// Moon drawn pure black (#000) at some sun height; the floor reaching a world with air; a
// non-finite light colour.
import { expect, it } from 'vitest'
import { airlessFloor, nightAmbient } from '../../src/world/sky/airlessLighting'
import { airlessBounce, airlessFloorOn, airlessPlanetshine, airlessStarlight } from '../../src/world/sky/airlessFloorParams'
import { moonAmount } from '../../src/world/sky/skyMath'
import { sunMoonIntensity, sunStarlight, sunIntensity } from '../../src/world/sky/skyParams'
import { PLANETS } from '../../src/world/planetRecipes'

const tune = (on = 1) => ({ on, starlight: airlessStarlight.def.default, bounce: airlessBounce.def.default, planetshine: airlessPlanetshine.def.default })
const ALBEDO: [number, number, number] = [.263, .263, .274]
const MOON_TINT = [.55, .65, 1]
const moonExposure = Number(PLANETS.find(r => r.id === 'moon')!.values['sky.exposure'])

/** three's ACESFilmicToneMapping, luminance only, then sRGB: the display level 0 to 255. */
function display(irradiance: number, exposure: number): number {
  const v = .263 / Math.PI * irradiance * exposure / .6
  const f = Math.max(0, (v * (v + .0245786) - .000090537) / (v * (.983729 * v + .4329510) + .238081))
  return 255 * (f <= .0031308 ? 12.92 * f : 1.055 * f ** (1 / 2.4) - .055)
}

it('is preview only: off in production, on in beta', () => {
  expect(airlessFloorOn.def.default).toBe(0)
  expect(airlessFloorOn.def.betaDefault).toBe(1)
})

it('never leaves an upward face in shadow black on the Moon, at any sun height', () => {
  for (let i = 0; i <= 200; i++) {
    const sunY = -1 + i / 100, moon = moonAmount(sunY)
    const fade = sunY > 0 ? 1 : 0
    const f = airlessFloor({ air: 0, sunY, sunlight: [sunIntensity.def.default * fade, sunIntensity.def.default * fade, sunIntensity.def.default * fade], albedo: ALBEDO, parent: 0, moon }, tune())
    // What the sky light already holds without air: the night fill (Environment.ts, hemi.color).
    const starlight = moon * sunStarlight.def.default
    const night = MOON_TINT.map(t => t * nightAmbient(starlight, moon, sunMoonIntensity.def.default, 0))
    const sky = .2126 * (f.sky[0] + night[0]) + .7152 * (f.sky[1] + night[1]) + .0722 * (f.sky[2] + night[2])
    const exposure = moonExposure * (1 + 5 * starlight)
    expect(display(sky, exposure), `sun height ${sunY.toFixed(2)}`).toBeGreaterThanOrEqual(1)
  }
})

it('leaves every world with air exactly as it was, and does nothing when off', () => {
  for (const air of [.05, .2, 1, 3]) {
    const f = airlessFloor({ air, sunY: .5, sunlight: [12, 12, 12], albedo: ALBEDO, parent: 1, moon: 0 }, tune())
    expect([...f.sky, ...f.ground]).toEqual([0, 0, 0, 0, 0, 0])
  }
  const off = airlessFloor({ air: 0, sunY: .5, sunlight: [12, 12, 12], albedo: ALBEDO, parent: 1, moon: 0 }, tune(0))
  expect([...off.sky, ...off.ground]).toEqual([0, 0, 0, 0, 0, 0])
})

it('stays finite and non-negative for broken inputs', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
    const f = airlessFloor({ air: 0, sunY: bad, sunlight: [bad, 1, 1], albedo: ALBEDO, parent: bad, moon: bad }, tune())
    for (const v of [...f.sky, ...f.ground]) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0) }
  }
})
