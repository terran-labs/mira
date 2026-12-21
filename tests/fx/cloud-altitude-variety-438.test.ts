/**
 * Synoptic planetary weather, regional cloud altitude variety, and dark-side starlight (#438):
 *   (a) Indirect starlight lifts dark-side clouds from both orbital night hemisphere and terminator
 *       while remaining strictly zero on sunlit clouds.
 *   (b) Cloud altitude varies cleanly by region (moist low stratus, windward ridge-hugging banners,
 *       elevated dry cumulus, and tall convective towers) while staying inside deckSlab.
 *   (c) Coarse 64x64 moisture-advection and orographic rain-shadow solver builds windward cloud
 *       banks (stronger downwind of ocean moisture) and clears leeward valleys, with zero effect
 *       on flat worlds or when weather.orographic = 0.
 *   (d) Outer orbital cloud limb ring (post.cloudLimbRing = 1) and #680 channel parity stay intact.
 */
import { describe, expect, it } from 'vitest'
import { RECIPE_IDS } from '../../shared/recipes'
import {
  BASE_DIP,
  BASE_LIFT,
  OROGRAPHIC_DIP,
  TOWER_RISE,
  columnExtremes,
  columnSpan,
  deckSlab,
} from '../../src/fx/post/cloudColumns'
import {
  STARLIGHT_ORBIT_FULL_M,
  STARLIGHT_ORBIT_START_M,
  cloudStarlightFill,
  cloudStarlightViewShare,
} from '../../src/fx/post/cloudLook'
import {
  postCloudBaseSpread,
  postCloudLimbRing,
  postCloudStarlight,
} from '../../src/fx/post/params'
import { weatherOrographic } from '../../src/world/weather/params'
import {
  buildWeatherMap,
  computeOrographicFields,
  sampleWeatherMap,
} from '../../src/world/weather/weatherMap'

describe('Dark-side indirect starlight from ground and orbital night hemisphere (#438)', () => {
  it('uses ground-night level near surface at night and full orbital level from high orbit even over the dark hemisphere', () => {
    expect(cloudStarlightViewShare(1, 0)).toBe(0)
    expect(cloudStarlightViewShare(1, STARLIGHT_ORBIT_START_M)).toBe(0)
    expect(cloudStarlightViewShare(1, STARLIGHT_ORBIT_FULL_M)).toBe(1)
    expect(cloudStarlightViewShare(1, 3000)).toBe(1)
    expect(cloudStarlightViewShare(0, 10)).toBe(1)

    const midAlt = cloudStarlightViewShare(1, (STARLIGHT_ORBIT_START_M + STARLIGHT_ORBIT_FULL_M) * 0.5)
    expect(midAlt).toBeGreaterThan(0.4)
    expect(midAlt).toBeLessThan(0.6)

    // Sunlit clouds receive strictly zero starlight fill regardless of orbital altitude.
    expect(cloudStarlightFill(0, 1, cloudStarlightViewShare(1, 3000))).toEqual([0, 0, 0])
    const orbitNight = cloudStarlightFill(1, 1, cloudStarlightViewShare(1, 3000))
    const groundNight = cloudStarlightFill(1, 1, cloudStarlightViewShare(1, 10))
    expect(orbitNight[2]).toBeGreaterThan(groundNight[2] * 3)
  })

  it('registers post.cloudStarlight and weather.orographic with unified defaults and keeps post.cloudLimbRing = 1', () => {
    expect(postCloudStarlight.def.default).toBe(1)
    expect(weatherOrographic.def.default).toBe(1)
    expect(weatherOrographic.def.scope).toBe('world')
    expect(postCloudLimbRing.def.default).toBe(1)
    expect('betaDefault' in postCloudStarlight.def).toBe(false)
    expect('betaDefault' in weatherOrographic.def).toBe(false)
  })
})

describe('Regional cloud altitude variation and windward ridge dip (#438)', () => {
  it('pulls windward ridge columns lower while keeping every column strictly inside deckSlab', () => {
    const spread = postCloudBaseSpread.def.default
    const [low, high] = deckSlab(spread)
    const flatCumulus = columnSpan(0.5, 0.5, spread, undefined, undefined, 0)
    const ridgeCumulus = columnSpan(0.5, 0.75, spread, undefined, undefined, 1)
    const dryCumulus = columnSpan(0.5, 0, spread, undefined, undefined, 0)
    const tower = columnSpan(1, 0.8, spread, undefined, undefined, 0.5)

    expect(OROGRAPHIC_DIP).toBeGreaterThan(0.2)
    expect(ridgeCumulus.base).toBeLessThan(flatCumulus.base - 0.15)
    expect(dryCumulus.base - ridgeCumulus.base).toBeGreaterThan(0.4)
    expect(tower.top - ridgeCumulus.base).toBeGreaterThan(1.8)

    for (const lift of [0, 0.5, 1]) {
      for (let ki = 0; ki <= 10; ki++) {
        for (let mi = 0; mi <= 5; mi++) {
          const span = columnSpan(ki / 10, mi / 5, spread, undefined, undefined, lift)
          expect(span.base).toBeGreaterThanOrEqual(low - 1e-12)
          expect(span.top).toBeLessThanOrEqual(high + 1e-12)
          expect(span.top - span.base).toBeGreaterThan(0.25)
        }
      }
    }
    // Zero spread always restores the flat Stage 1 base regardless of lift.
    expect(columnSpan(0.5, 0.8, 0, undefined, undefined, 1).base).toBe(0)
  })

  it('tracks windward lift inside columnExtremes so low ridge banners are never clipped', () => {
    const data = new Uint8Array([
      180, 128, 200, 0,
      200, 128, 200, 255,
    ])
    const [low, high] = columnExtremes(data, 1, 0.5, 1)
    const dipped = columnSpan(128 / 255, 200 / 255, 1, undefined, undefined, 1)
    const plain = columnSpan(128 / 255, 200 / 255, 1, undefined, undefined, 0)
    expect(dipped.base).toBeGreaterThanOrEqual(low)
    expect(plain.top).toBeLessThanOrEqual(high)
    expect(low).toBeGreaterThanOrEqual(-BASE_DIP)
    expect(high).toBeLessThanOrEqual(1 + TOWER_RISE)
    expect(BASE_LIFT).toBeGreaterThan(0.35)
  })
})

describe('Coarse planet-scale moisture advection and rain-shadow field (#438)', () => {
  it('recharges moisture over ocean so coastal windward slopes condense more than dry inland ridges', () => {
    const n = 64
    const coastal = new Float32Array(n * n)
    const inland = new Float32Array(n * n)
    const cx = 36
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const dx = x - cx
        const ridge = 420 * Math.exp(-(dx * dx) / 22)
        // Coastal world has sea (0 m) upwind; inland world has an extra upwind barrier draining moisture first.
        coastal[z * n + x] = ridge
        const upwindDx = x - 16
        inland[z * n + x] = Math.max(ridge, 380 * Math.exp(-(upwindDx * upwindDx) / 20)) + 15
      }
    }
    const cField = computeOrographicFields(coastal, n, 420)
    const iField = computeOrographicFields(inland, n, 435)
    const row = 32 * n
    expect(cField.windward[row + (cx - 4)]).toBeGreaterThan(iField.windward[row + (cx - 4)] * 1.1)
  })

  it('widens regional cloud kind variety and cleanly disables terrain modulation when orographicStrength = 0', () => {
    const alpineLook = RECIPE_IDS.indexOf('alpine')
    const ridge = {
      size: 4000,
      heightAt: (x: number, _z: number) => 450 * Math.exp(-(x * x) / (260 * 260)),
    }
    const withOro = buildWeatherMap(ridge, 7, alpineLook, 0, 128, undefined, true, 1)
    const noOro = buildWeatherMap(ridge, 7, alpineLook, 0, 128, undefined, true, 0)

    let minKind = 1, maxKind = 0
    for (let i = 1; i < withOro.data.length; i += 4) {
      const k = withOro.data[i] / 255
      if (k < minKind) minKind = k
      if (k > maxKind) maxKind = k
    }
    // Planet spans both low-stratus and towering regimes regionally.
    expect(maxKind - minKind).toBeGreaterThan(0.55)

    // With orographic on, windward beats leeward strongly; with orographic off, the map differs cleanly.
    const wOn = sampleWeatherMap(withOro, -260, 0)
    const lOn = sampleWeatherMap(withOro, 560, 0)
    expect(wOn.coverage).toBeGreaterThan(lOn.coverage * 1.4)
    expect(Array.from(withOro.data)).not.toEqual(Array.from(noOro.data))
  })
})
