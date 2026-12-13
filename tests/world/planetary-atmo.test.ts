import { afterEach, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { skyAtmoSunPath, skyPlanetaryAtmo, skyUpperDaylightFrom, skyUpperDaylightStarsFrom, skyUpperDaylightStarsTo, skyUpperDaylightTo } from '../../shared/previewParams'
import { curveOffset, curveParam, curveRadius, updateCurve } from '../../src/world/curve'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import {
  ATMO_COLUMN_MAX, ATMO_LUT_SIZE, EARTH_ATMO_RATIO, atmoLive, atmoMarch, atmoSunlight, atmoSunPathCloudTint, atmoRadius, buildAtmoLut, createAtmoState, horizonDip, limbSine,
  orbitFar, planetarySkyRadiance, sampleAtmoLut, sampleAtmoSunLut, sunPathPin, sunPathRatio, updateAtmoState, upperDaylightGain, upperDaylightLift, upperDaylightStars, airAt, daylightStarShare, zenithSkyShare, FLAT_WORLD_RADIUS,
} from '../../src/world/sky/planetaryAtmo'
import { horizonColors, luminance, skyRadiance, type Vec3 } from '../../src/world/sky/skyMath'
import { currentSkyParams, skyAtmoDensity, skyAtmoHeight } from '../../src/world/sky/skyParams'
import { AERIAL_HEIGHT, aerialHeightNow } from '../../src/world/weather/fog'
import { aerialLive, aerialPerspective, updateAerialLive } from '../../src/world/sky/aerialPerspective'

it('preserves ground depth precision and keeps the globe in range on a high climb', () => {
  const base = 20000, shell = 720, altitude = base * 2
  expect(orbitFar(base, 0, shell, true)).toBe(base)
  expect(orbitFar(base, altitude, shell, false)).toBe(base)
  expect(orbitFar(base, altitude, shell, true)).toBeGreaterThan(altitude + 2 * R)
})

const SIZE = 2048
const R = curveRadius(SIZE, 0.75)
const SUN: Vec3 = [0.5, Math.sqrt(0.75), 0]
const atmoFor = (planet: string, steps = 8) => {
  applyPlanet(planet, 1)
  const sky = { ...currentSkyParams(), rayleighColor: [...currentSkyParams().rayleighColor] as [number, number, number] }
  return { sky, atmo: updateAtmoState(createAtmoState(), sky, R, skyAtmoHeight.value, skyAtmoDensity.value, steps) }
}
const lum = (planet: ReturnType<typeof atmoFor>, dir: Vec3, altitude: number, sun = SUN) =>
  luminance(planetarySkyRadiance(dir, sun, altitude, planet.atmo, planet.sky))

afterEach(() => { applyPlanet('volcanic', 1); curveParam.value = curveParam.def.default; atmoLive.on = 0 })

describe('the optical depth table', () => {
  const lut = buildAtmoLut({ radius: R, height: 720 })
  const at = (i: number, j: number, c: number) => lut.data[(j * ATMO_LUT_SIZE + i) * 4 + c]

  it('is finite and within its range everywhere, the planet\'s shadow included', () => {
    for (const v of lut.data) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(ATMO_COLUMN_MAX) }
    // Straight up from the ground is one scale height of each; straight down is the planet.
    expect(at(0, ATMO_LUT_SIZE - 1, 0)).toBeCloseTo(1, 1)
    expect(at(0, ATMO_LUT_SIZE - 1, 1)).toBeCloseTo(1, 1)
    expect(at(0, 0, 0)).toBe(ATMO_COLUMN_MAX)
  })

  it('never has more air toward a higher sun, nor from higher up with the sun above level', () => {
    for (let c = 0; c < 2; c++) {
      for (let i = 0; i < ATMO_LUT_SIZE; i++) for (let j = 1; j < ATMO_LUT_SIZE; j++) expect(at(i, j, c)).toBeLessThanOrEqual(at(i, j - 1, c) + 1e-6)
      for (let j = ATMO_LUT_SIZE / 2; j < ATMO_LUT_SIZE; j++) for (let i = 1; i < ATMO_LUT_SIZE; i++) expect(at(i, j, c)).toBeLessThanOrEqual(at(i - 1, j, c) + 1e-6)
    }
  })

  it('is read between texels as the GPU reads it', () => {
    const a = sampleAtmoLut(lut, 0, 1)
    expect(a[0]).toBe(at(0, ATMO_LUT_SIZE - 1, 0))
    const mid = sampleAtmoLut(lut, 0.5 / (ATMO_LUT_SIZE - 1), 1)
    expect(mid[0]).toBeCloseTo((at(0, ATMO_LUT_SIZE - 1, 0) + at(1, ATMO_LUT_SIZE - 1, 0)) / 2, 6)
  })
})

describe('the sky from the ground up', () => {
  it('darkens overhead as the camera climbs out of the air: ground, 500 m, 1,200 m', () => {
    const p = atmoFor('archipelago')
    const ground = lum(p, [0, 1, 0], 2), mid = lum(p, [0, 1, 0], 500), high = lum(p, [0, 1, 0], 1200)
    expect(ground).toBeGreaterThan(0.1)
    expect(mid).toBeLessThan(ground * 0.05)
    expect(high).toBeLessThan(mid)
    expect(high).toBeLessThan(1e-4)
  })

  it('has no wall of horizon colour at eye level from a jet\'s hover height', () => {
    // The fault this replaces (#284): from 511 m the flat-world sky drew its horizon colour
    // from level down to the planet's edge, 53 degrees below.
    const p = atmoFor('archipelago')
    const groundHorizon = lum(p, [0.9995, 0.03, 0], 2)
    const level = lum(p, [1, 0, 0], 511)
    expect(level).toBeLessThan(groundHorizon * 0.02)
    // The air is a rim on the planet instead: bright just over its edge, gone 30 degrees above it.
    const dip = horizonDip(R, 511)
    const over = (degrees: number): Vec3 => { const e = -dip + degrees * Math.PI / 180; return [Math.cos(e), Math.sin(e), 0] }
    expect(lum(p, over(2), 511)).toBeGreaterThan(level * 50)
    expect(lum(p, over(30), 511)).toBeLessThan(lum(p, over(2), 511) * 0.1)
  })

  it('keeps each planet\'s own day sky as bright overhead as the flat-world sky', () => {
    for (const planet of PLANETS) {
      const p = atmoFor(planet.id)
      if (p.atmo.air === 0) continue // no air, no sky: held by the next test
      const flat = luminance(skyRadiance([0, 1, 0], SUN, p.sky))
      expect(lum(p, [0, 1, 0], 2), planet.id).toBeGreaterThan(flat * 0.6)
      expect(lum(p, [0, 1, 0], 2), planet.id).toBeLessThan(flat * 1.6)
    }
  })

  it('scatters nothing on a world with no air, from the ground to orbit, by day and at dusk', () => {
    const p = atmoFor('moon')
    expect(p.atmo.sunScale).toBe(0)
    for (const altitude of [2, 100, 511, 2000]) for (const sun of [SUN, [0.999, 0.03, 0] as Vec3, [0.99, -0.1, 0] as Vec3]) {
      for (const dir of [[0, 1, 0], [1, 0, 0], [0.8, -0.6, 0], [-0.6, 0.8, 0]] as Vec3[]) expect(lum(p, dir, altitude, sun)).toBe(0)
    }
  })

  it('goes dark when the flat-world sky does: no sunlight in it after the sun has set', () => {
    const p = atmoFor('alpine')
    const night: Vec3 = [0.8, -0.6, 0]
    const flat = luminance(skyRadiance([0, 1, 0], night, p.sky))
    // The same moonlit night, to within the little the two skies' own air differs.
    expect(Math.abs(lum(p, [0, 1, 0], 2, night) - flat)).toBeLessThan(flat * 0.1)
  })

  it('ends the day on a hilltop when it ends on the shore, and from orbit when the sun meets the planet\'s edge', () => {
    const shape = { radius: R, height: 720 }
    for (const sunY of [0.3, 0, -0.03, -0.1]) expect(atmoSunlight(sunY, shape, 60)).toBe(atmoSunlight(sunY, shape, 2))
    expect(atmoSunlight(-0.1, shape, 60)).toBe(0)
    // From 511 m the planet's edge is 53 degrees down: a sun 20 degrees below level is still up.
    expect(atmoSunlight(Math.sin(-20 * Math.PI / 180), shape, 511)).toBeGreaterThan(0.5)
    expect(atmoSunlight(Math.sin(-60 * Math.PI / 180), shape, 511)).toBe(0)
  })

  it('stays finite for every planet, height, direction and sun', () => {
    for (const planet of PLANETS) {
      const p = atmoFor(planet.id, planet.id === 'desert' ? 4 : 12)
      for (const altitude of [0, 2, 300, 719, 721, 5000]) for (const sunY of [1, 0.2, 0, -0.04, -0.5]) for (const y of [1, 0.3, 0, -0.3, -0.9, -1]) {
        const s = Math.sqrt(1 - y * y), c = planetarySkyRadiance([s, y, 0], [Math.sqrt(1 - sunY * sunY), sunY, 0], altitude, p.atmo, p.sky)
        for (const v of c) { expect(Number.isFinite(v), `${planet.id} ${altitude} ${sunY} ${y}`).toBe(true); expect(v).toBeGreaterThanOrEqual(0) }
      }
    }
  })
})

describe('the upper air\'s daylight hold (issue 556)', () => {
  // The hold is a beta preview (production has it off), so it is held to the release it ships with there.
  const HOLD_TO = skyUpperDaylightTo.def.betaDefault ?? skyUpperDaylightTo.def.default
  // A morning sun 12 degrees up, the sight line level and 40 degrees round from it: the weekly video's sunrise climb.
  const sun: Vec3 = [Math.cos(0.21), Math.sin(0.21), 0]
  const level: Vec3 = [Math.cos(0.7), 0, Math.sin(0.7)]
  const FROM = skyUpperDaylightFrom.def.default
  const held = (strength: number) => {
    const p = atmoFor('alpine')
    p.atmo.daylight = { strength, from: FROM, to: HOLD_TO }
    return p
  }

  it('changes nothing off, near the ground, or above the air', () => {
    const on = held(1), off = held(0), H = on.atmo.shape.height
    for (const altitude of [2, (FROM - 0.01) * H, H, 1.5 * H]) {
      for (const dir of [level, [0, 1, 0] as Vec3, [0.6, -0.8, 0] as Vec3]) expect(lum(on, dir, altitude, sun)).toBeCloseTo(lum(off, dir, altitude, sun), 10)
    }
    expect(upperDaylightLift(0.6 * H, H, 0, FROM, 0.8)).toBe(0)
    expect(upperDaylightGain(1.2, 3)).toBe(1)
  })

  it('keeps the day sky from darkening through the hold, and lets it go to space without a step', () => {
    const p = held(1), H = p.atmo.shape.height
    const zenith: Vec3 = [0, 1, 0]
    const atFrom = lum(p, level, FROM * H, sun), zenithAtFrom = lum(p, zenith, FROM * H, sun)
    for (const share of [(FROM + HOLD_TO) / 2, HOLD_TO - 0.05, HOLD_TO - 0.01]) {
      expect(lum(p, level, share * H, sun)).toBeGreaterThan(atFrom * 0.9)
      // Looking straight up too: the film's report of a near black zenith at 500 m.
      expect(lum(p, zenith, share * H, sun)).toBeGreaterThan(zenithAtFrom * 0.75)
    }
    // From the ground to past the top, 2 m at a time: the sky never jumps between neighbours and ends black.
    let last = lum(p, level, 2, sun)
    for (let altitude = 4; altitude <= 1.2 * H; altitude += 2) {
      const now = lum(p, level, altitude, sun)
      expect(Number.isFinite(now)).toBe(true)
      expect(Math.abs(now - last)).toBeLessThan(0.02 + 0.06 * Math.max(now, last))
      last = now
    }
    expect(lum(p, level, 0.99 * H, sun)).toBeLessThan(atFrom * 0.01)
  })

  it('lets the day\'s stars back as the held zenith goes black near the top of the air, without a step (issue 645)', () => {
    // Bug caught: the stars were hidden whenever the hold lifted, so near the top of the air, where the
    // held sky is already black, the zenith showed neither day nor stars.
    const p = held(1), H = p.atmo.shape.height, TO = HOLD_TO
    const zenith: Vec3 = [0, 1, 0]
    // upperDaylightStars' own math, at the thresholds it was written for (the live gate is daylightStarShare, issue 654).
    const from = 0.02, to = 0.16
    const stars = (altitude: number) => upperDaylightStars(airAt(altitude, p.atmo.shape), upperDaylightLift(altitude, H, 1, FROM, TO), from, to)
    for (const c of [0, 0.01, 0.5, 1]) expect(upperDaylightStars(c, 0, from, to)).toBe(1)
    const zenithAtFrom = lum(p, zenith, FROM * H, sun)
    // Where the hold keeps a day sky overhead the stars stay hidden (film take 18T, issue 556).
    for (const share of [0.5, 0.6]) expect(stars(share * H)).toBeLessThan(0.05)
    let last = stars(FROM * H), sawBlack = false
    for (let altitude = FROM * H; altitude <= 1.2 * H; altitude += 2) {
      const now = stars(altitude)
      expect(Number.isFinite(now)).toBe(true)
      // No step: a fade over at least 20 m of climb. How quickly is tuned (sky.upperDaylightStars*), not held here.
      expect(Math.abs(now - last)).toBeLessThan(0.1)
      last = now
      // A held zenith gone black shows its stars.
      if (lum(p, zenith, altitude, sun) < zenithAtFrom * 0.05) { sawBlack = true; expect(now, `${altitude} m`).toBeGreaterThan(0.5) }
    }
    expect(sawBlack).toBe(true)
  })

  it('lets go evenly in log light from the release to the top of the air (issue 649)', () => {
    // Bug caught: the release put most of the sky's fall to black into a few tens of metres near its middle,
    // a snap on a climb ("extremely smooth and gradual", the owner). The held zenith's log light must fall
    // by the same amount for each metre climbed through the release, and never step.
    const p = held(1), H = p.atmo.shape.height, TO = HOLD_TO
    const logHeld = (altitude: number) => Math.log(Math.min(1, airAt(altitude, p.atmo.shape) * Math.exp(upperDaylightLift(altitude, H, 1, FROM, TO))))
    const start = TO * H, step = 2
    const rate = (logHeld(H) - logHeld(start)) / (H - start)
    expect(rate).toBeLessThan(0)
    for (let altitude = start; altitude + step <= H; altitude += step) {
      const local = (logHeld(altitude + step) - logHeld(altitude)) / step
      expect(local, `${altitude} m`).toBeCloseTo(rate, 9)
    }
    // Continuous where the release starts and at the top.
    expect(Math.abs(logHeld(start + 1e-6) - logHeld(start - 1e-6))).toBeLessThan(1e-5)
    expect(Math.abs(logHeld(H + 1e-6) - logHeld(H - 1e-6))).toBeLessThan(1e-5)
  })

  it('shows the day\'s stars under a dark drawn sky and hides them under a lit one (issue 654)', () => {
    // Bugs caught: stars over sunlit land at sunset; and, the other way, a sun-height gate that hid the stars
    // a dark sky shows a few hundred metres up on a small planet with the sun up and the hold off.
    const from = skyUpperDaylightStarsFrom.def.default, to = skyUpperDaylightStarsTo.def.default
    const p = atmoFor('desert'); p.atmo.local = 1; p.atmo.daylight = { strength: 0, from: 0.2, to: 0.8 }
    const sunAt = (deg: number): Vec3 => [Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180), 0]
    const stars = (deg: number, h: number) => daylightStarShare(zenithSkyShare(sunAt(deg), h, p.atmo, p.sky), from, to)
    expect(stars(90, 2)).toBe(0)
    expect(stars(45, 2)).toBe(0)
    // (Night stars are drawn by the night's own path, sky.starBrightness, which this gate does not touch.)
    for (const h of [400, 480, 560]) expect(stars(10, h), `${h} m`).toBe(1)
    expect(daylightStarShare(0, from, to)).toBe(1)
    expect(daylightStarShare(1, from, to)).toBe(0)
    // Continuous in the sun's height and in altitude.
    let last = stars(-20, 2)
    for (let deg = -19.5; deg <= 40; deg += 0.5) { const now = stars(deg, 2); expect(Math.abs(now - last), `${deg} deg`).toBeLessThan(0.2); last = now }
    last = stars(20, 2)
    for (let h = 4; h <= 900; h += 4) { const now = stars(20, h); expect(Math.abs(now - last), `${h} m`).toBeLessThan(0.2); last = now }
    // The Moon: no air to light, so its day stars show from the ground.
    const moon = atmoFor('moon'); moon.atmo.local = 1
    expect(daylightStarShare(zenithSkyShare([0, 1, 0], 2, moon.atmo, moon.sky), from, to)).toBe(1)
  })

  it('leaves the limb the brightest air in view', () => {
    const p = held(1), off = held(0), H = p.atmo.shape.height
    const altitude = 0.6 * H, limb = Math.acos(p.atmo.shape.radius / (p.atmo.shape.radius + altitude))
    const toLimb: Vec3 = [Math.cos(limb - 0.02), -Math.sin(limb - 0.02), 0]
    expect(lum(p, toLimb, altitude, sun)).toBeCloseTo(lum(off, toLimb, altitude, sun), 6)
    expect(lum(p, toLimb, altitude, sun)).toBeGreaterThan(lum(p, level, altitude, sun))
  })
})

describe('the planet\'s edge', () => {
  it('is where curve.ts draws the sea\'s horizon', () => {
    curveParam.value = 0.75
    for (const height of [20, 511, 1200, 2500, 3000]) {
      updateCurve(new Vector3(0, height, 0), SIZE)
      const dip = horizonDip(R, height)
      // The sea's horizon is the point round the planet by the dip; curve.ts places it.
      const d = R * dip, o = curveOffset(d, 0, 0, { x: 0, y: 0, z: 0 })
      const elevation = Math.atan2(o.y - height, d + o.x)
      expect(elevation).toBeCloseTo(-dip, 6)
      // A sky ray just over it misses the planet, one just under it ends on it.
      const p = atmoFor('archipelago')
      const ray = (e: number) => atmoMarch([Math.cos(e), Math.sin(e), 0], SUN, height, p.atmo)
      expect(ray(-dip + 0.002).ground).toBe(false)
      expect(ray(-dip - 0.002).ground).toBe(true)
    }
    // The sky's ornaments stay level on the ground and drop with the edge from high up.
    expect(limbSine(R, 2)).toBe(0)
    expect(limbSine(R, 511)).toBeCloseTo(Math.sin(horizonDip(R, 508)), 9)
  })

  it('bends round a large planet when the world is drawn flat', () => {
    expect(atmoRadius(1 / R)).toBeCloseTo(R, 9)
    expect(atmoRadius(0)).toBe(FLAT_WORLD_RADIUS)
    // No jump on the way to flat: a nearly flat world is already at the fallback.
    expect(atmoRadius(1 / (FLAT_WORLD_RADIUS * 2))).toBe(FLAT_WORLD_RADIUS)
    const p = atmoFor('alpine')
    updateAtmoState(p.atmo, p.sky, FLAT_WORLD_RADIUS, 720, 1, 8)
    expect(lum(p, [0, 1, 0], 2)).toBeGreaterThan(0.1)
    expect(Number.isFinite(lum(p, [1, 0, 0], 2))).toBe(true)
  })
})

describe('Earth-like sun optical path (issue 649)', () => {
  const withSunPath = (planet: string, sunPath: number) => {
    applyPlanet(planet, 1)
    const sky = { ...currentSkyParams(), rayleighColor: [...currentSkyParams().rayleighColor] as [number, number, number] }
    return { sky, atmo: updateAtmoState(createAtmoState(), sky, R, skyAtmoHeight.value, skyAtmoDensity.value, 8, sunPath) }
  }

  it('has production default 0 with exact zero change to rays, tables and radiance', () => {
    expect(skyAtmoSunPath.def.default).toBe(0)
    expect(skyAtmoSunPath.def.betaDefault).toBeGreaterThan(0)
    const shape = { radius: R, height: 720 }
    expect(sunPathRatio(shape, 0)).toBe(R / 720)
    for (const altitude of [0, 30, 360, 720, 1500]) expect(sunPathPin(altitude, shape, 0)).toBe(0)

    const base = atmoFor('archipelago')
    const zero = withSunPath('archipelago', 0)
    expect(zero.atmo.sunScale).toBe(base.atmo.sunScale)
    expect(sampleAtmoSunLut(zero.atmo, 0, 0.035)).toEqual(sampleAtmoLut(base.atmo.lut, 0, 0.035))

    const suns: Vec3[] = [SUN, [Math.cos(2 * Math.PI / 180), Math.sin(2 * Math.PI / 180), 0], [0.8, -0.6, 0]]
    const dirs: Vec3[] = [[0, 1, 0], [Math.cos(15 * Math.PI / 180), Math.sin(15 * Math.PI / 180), 0], [-0.7, 0.7, 0], [0.8, -0.6, 0]]
    for (const altitude of [2, 100, 500, 1500]) for (const sun of suns) for (const dir of dirs) {
      expect(atmoMarch(dir, sun, altitude, zero.atmo)).toEqual(atmoMarch(dir, sun, altitude, base.atmo))
      expect(planetarySkyRadiance(dir, sun, altitude, zero.atmo, zero.sky)).toEqual(planetarySkyRadiance(dir, sun, altitude, base.atmo, base.sky))
    }
    expect(atmoSunPathCloudTint(zero.atmo, Math.sin(2 * Math.PI / 180), 380)).toEqual([1, 1, 1])
  })

  it('reddens grazing sunrise rays while keeping small-planet geometry, view transmittance and midday intact', () => {
    const off = withSunPath('archipelago', 0)
    const half = withSunPath('archipelago', 0.5)
    const earth = withSunPath('archipelago', 1)
    expect(sunPathRatio(earth.atmo.shape, 1)).toBeCloseTo(EARTH_ATMO_RATIO, 6)

    // A 2 degree sunrise, looking 15 degrees up toward the sun (the #649 reference pose).
    const sun2: Vec3 = [Math.cos(2 * Math.PI / 180), Math.sin(2 * Math.PI / 180), 0]
    const dir15: Vec3 = [Math.cos(15 * Math.PI / 180), Math.sin(15 * Math.PI / 180), 0]

    // Grazing optical depth toward the low sun is much deeper than on the 770 m shell.
    const colOff = sampleAtmoSunLut(off.atmo, 0, sun2[1])
    const colEarth = sampleAtmoSunLut(earth.atmo, 0, sun2[1])
    expect(colEarth[0]).toBeGreaterThan(colOff[0] * 3)

    // Stronger reddening (higher R/B) at ground, 30 m and 100 m, increasing monotonically with sunPath.
    const dir6: Vec3 = [Math.cos(6 * Math.PI / 180), Math.sin(6 * Math.PI / 180), 0]
    for (const altitude of [2, 30, 100]) {
      const c0 = planetarySkyRadiance(dir15, sun2, altitude, off.atmo, off.sky)
      const cHalf = planetarySkyRadiance(dir15, sun2, altitude, half.atmo, half.sky)
      const c1 = planetarySkyRadiance(dir15, sun2, altitude, earth.atmo, earth.sky)
      const rb0 = c0[0] / Math.max(c0[2], 1e-9)
      const rbHalf = cHalf[0] / Math.max(cHalf[2], 1e-9)
      const rb1 = c1[0] / Math.max(c1[2], 1e-9)
      expect(rbHalf, `${altitude} m half`).toBeGreaterThan(rb0)
      expect(rb1, `${altitude} m full`).toBeGreaterThan(rbHalf)
      // Near the sunrise horizon red overtakes blue and stays luminous (not darkened to dark copper).
      const horizonWarm = planetarySkyRadiance(dir6, sun2, altitude, earth.atmo, earth.sky)
      const horizonOff = planetarySkyRadiance(dir6, sun2, altitude, off.atmo, off.sky)
      expect(horizonWarm[0], `${altitude} m 6 deg horizon R > G`).toBeGreaterThan(horizonWarm[1])
      expect(horizonWarm[1], `${altitude} m 6 deg horizon G > B`).toBeGreaterThan(horizonWarm[2])
      expect(luminance(horizonWarm), `${altitude} m 6 deg horizon luminous`).toBeGreaterThan(luminance(horizonOff) * 0.5)
    }

    // Warm low-sun volumetric cloud tint: neutral [1, 1, 1] at noon and production default 0,
    // luminous warm amber-peach (R > 1 > G > B, luminance ~ 1) at 2 deg sunrise.
    expect(atmoSunPathCloudTint(earth.atmo, SUN[1], 380)).toEqual([1, 1, 1])
    const cloudSunrise = atmoSunPathCloudTint(earth.atmo, sun2[1], 380)
    expect(cloudSunrise[0]).toBeGreaterThan(1.2)
    expect(cloudSunrise[0]).toBeGreaterThan(cloudSunrise[1])
    expect(cloudSunrise[1]).toBeGreaterThan(cloudSunrise[2])
    expect(cloudSunrise[2]).toBeLessThan(0.75)
    expect(luminance(cloudSunrise)).toBeGreaterThan(0.85)
    expect(luminance(cloudSunrise)).toBeLessThan(1.15)

    // Small-planet view geometry, horizon dip and view transmittance stay identical.
    for (const altitude of [30, 511]) {
      const dip = horizonDip(R, altitude)
      for (const e of [15 * Math.PI / 180, -dip + 0.002, -dip - 0.002]) {
        const dir: Vec3 = [Math.cos(e), Math.sin(e), 0]
        const rOff = atmoMarch(dir, sun2, altitude, off.atmo)
        const rEarth = atmoMarch(dir, sun2, altitude, earth.atmo)
        expect(rEarth.ground).toBe(rOff.ground)
        expect(rEarth.column).toBeCloseTo(rOff.column, 9)
        expect(rEarth.through[0]).toBeCloseTo(rOff.through[0], 9)
        expect(rEarth.through[1]).toBeCloseTo(rOff.through[1], 9)
        expect(rEarth.through[2]).toBeCloseTo(rOff.through[2], 9)
      }
    }

    // Above the atmosphere (2 km and 8 km orbit), aerial perspective eases back to the small-planet
    // optical path (exact sp=0 parity) so the orbital ocean never turns brown, while ground/glide stay warm.
    const air0 = { ...aerialLive, tauR: [0, 0, 0] as [number, number, number], tauM: [0, 0, 0] as [number, number, number], warm: [0, 0, 0] as [number, number, number], ambient: [0, 0, 0] as [number, number, number] }
    const air1 = { ...aerialLive, tauR: [0, 0, 0] as [number, number, number], tauM: [0, 0, 0] as [number, number, number], warm: [0, 0, 0] as [number, number, number], ambient: [0, 0, 0] as [number, number, number] }
    updateAerialLive(off.atmo, off.sky, sun2[1], 100, true, 1, 1, true, air0)
    updateAerialLive(earth.atmo, earth.sky, sun2[1], 100, true, 1, 1, true, air1)
    expect(air1.sunColR).toBeGreaterThan(air0.sunColR * 3)
    for (const orbAlt of [720, 2000, 8000]) {
      updateAerialLive(off.atmo, off.sky, sun2[1], orbAlt, true, 1, 1, true, air0)
      updateAerialLive(earth.atmo, earth.sky, sun2[1], orbAlt, true, 1, 1, true, air1)
      expect(air1.sunColR, `orbit ${orbAlt} m sunColR`).toBeCloseTo(air0.sunColR, 9)
      expect(air1.sunColM, `orbit ${orbAlt} m sunColM`).toBeCloseTo(air0.sunColM, 9)
      const res0 = aerialPerspective(air0, 0, orbAlt, 0, 1, 1)
      const res1 = aerialPerspective(air1, 0, orbAlt, 0, 1, 1)
      expect(res1.light[0] / res1.light[2], `orbit ${orbAlt} m R/B`).toBeCloseTo(res0.light[0] / res0.light[2], 3)
      expect(res1.light[1] / res1.light[2], `orbit ${orbAlt} m G/B`).toBeCloseTo(res0.light[1] / res0.light[2], 3)
      expect(luminance(res1.light) / luminance(res0.light), `orbit ${orbAlt} m lum`).toBeCloseTo(1, 0)
    }

    // Midday overhead brightness stays calibrated; pin eases smoothly to 0 in orbit; all values finite.
    expect(lum(earth, [0, 1, 0], 2, SUN)).toBeCloseTo(lum(off, [0, 1, 0], 2, SUN), 2)
    expect(sunPathPin(30, earth.atmo.shape, 1)).toBeGreaterThan(0.95)
    expect(sunPathPin(earth.atmo.shape.height, earth.atmo.shape, 1)).toBe(0)
    expect(sunPathPin(1500, earth.atmo.shape, 1)).toBe(0)
    let lastPin = sunPathPin(0, earth.atmo.shape, 1)
    for (let h = 10; h <= 900; h += 10) {
      const now = sunPathPin(h, earth.atmo.shape, 1)
      expect(now).toBeLessThanOrEqual(lastPin + 1e-9)
      expect(Math.abs(now - lastPin)).toBeLessThan(0.08)
      lastPin = now
    }
    for (const planet of PLANETS) {
      const p = withSunPath(planet.id, 1)
      for (const altitude of [2, 100, 500, 1500]) for (const sunY of [1, 0.035, 0, -0.1]) {
        const sun: Vec3 = [Math.sqrt(1 - sunY * sunY), sunY, 0]
        const c = planetarySkyRadiance(dir15, sun, altitude, p.atmo, p.sky)
        for (const v of c) { expect(Number.isFinite(v), `${planet.id} ${altitude} ${sunY}`).toBe(true); expect(v).toBeGreaterThanOrEqual(0) }
      }
    }
  })
})

describe('shipped off', () => {
  it('is enabled by default, and off leaves the fog and the horizon colours alone', () => {
    expect(skyPlanetaryAtmo.def.default).toBe(1)
    expect(skyPlanetaryAtmo.value).toBe(1)
    atmoLive.on = 0
    expect(aerialHeightNow()).toBe(AERIAL_HEIGHT)
    atmoLive.on = 1; atmoLive.height = 720
    expect(aerialHeightNow()).toBe(120)
    atmoLive.on = 0
    const p = atmoFor('alpine')
    expect(horizonColors(SUN, p.sky)).toEqual(horizonColors(SUN, p.sky, undefined, skyRadiance))
  })
})
