/**
 * Cloud follow-up (#614): indirect starlight illumination on dark-side clouds,
 * widened multi-tier cloud altitude variation, and terrain-aware windward orographic
 * lift plus downwind rain-shadow distribution.
 */
import { describe, expect, it } from 'vitest'
import { RECIPE_IDS } from '../../shared/recipes'
import {
  BASE_DIP,
  BASE_LIFT,
  TOWER_RISE,
  columnSpan,
  deckSlab,
} from '../../src/fx/post/cloudColumns'
import {
  STARLIGHT_CLOUD_COLOR,
  STARLIGHT_GROUND_LEVEL,
  STARLIGHT_ORBIT_LEVEL,
  cloudStarlightFill,
} from '../../src/fx/post/cloudLook'
import {
  postCloudBaseSpread,
  postCloudCirrusHeight,
  postCloudLimbRing,
} from '../../src/fx/post/params'
import {
  WEATHER_MIN_RELIEF,
  buildWeatherMap,
  computeOrographicFields,
  sampleWeatherMap,
} from '../../src/world/weather/weatherMap'

describe('Dark-side starlight cloud illumination (#614)', () => {
  it('adds zero light on sunlit clouds and scales smoothly on the dark side from ground and orbit', () => {
    expect(cloudStarlightFill(0, 1, 0)).toEqual([0, 0, 0])
    expect(cloudStarlightFill(0, 1, 1)).toEqual([0, 0, 0])
    expect(cloudStarlightFill(1, 0, 1)).toEqual([0, 0, 0])

    const groundNight = cloudStarlightFill(1, 1, 0)
    const orbitDarkSide = cloudStarlightFill(1, 1, 1)
    for (let i = 0; i < 3; i++) {
      expect(groundNight[i]).toBeCloseTo(STARLIGHT_CLOUD_COLOR[i] * STARLIGHT_GROUND_LEVEL, 12)
      expect(orbitDarkSide[i]).toBeCloseTo(STARLIGHT_CLOUD_COLOR[i] * STARLIGHT_ORBIT_LEVEL, 12)
      expect(orbitDarkSide[i]).toBeGreaterThan(groundNight[i])
    }
    // Cool blue-silver starlight hue: blue channel exceeds green and red.
    expect(orbitDarkSide[2]).toBeGreaterThan(orbitDarkSide[1])
    expect(orbitDarkSide[1]).toBeGreaterThan(orbitDarkSide[0])

    // Monotonic in local placeNight and nightClouds slider, and bounded for out-of-range inputs.
    const twilight = cloudStarlightFill(0.4, 1, 1)
    expect(twilight[2]).toBeGreaterThan(0)
    expect(twilight[2]).toBeLessThan(orbitDarkSide[2])
    expect(cloudStarlightFill(1, 3, 1)).toEqual(cloudStarlightFill(1, 2, 1))
    expect(cloudStarlightFill(Number.NaN, 1, 1)).toEqual([0, 0, 0])
  })

  it('keeps outer cloud limb ring and widened altitude defaults unified across channels (#680)', () => {
    expect(postCloudLimbRing.def.default).toBe(1)
    expect(postCloudBaseSpread.def.default).toBeGreaterThanOrEqual(0.8)
    expect(postCloudCirrusHeight.def.default).toBeGreaterThanOrEqual(720)
  })
})

describe('Widened cloud altitude variation (#614)', () => {
  it('separates low moist sheets, elevated dry cumulus, and tall towers inside deckSlab', () => {
    const spread = postCloudBaseSpread.def.default
    const [low, high] = deckSlab(spread)
    const lowSheet = columnSpan(0, 1, spread)
    const dryCumulus = columnSpan(0.5, 0, spread)
    const tallTower = columnSpan(1, 0.8, spread)

    // Wide base separation between moist marine sheets and dry cumulus (> 0.45 deck thicknesses).
    expect(dryCumulus.base - lowSheet.base).toBeGreaterThan(0.45)
    // Tall storm towers punch well above the base deck (> 1.6 deck thicknesses).
    expect(tallTower.top).toBeGreaterThan(1.6)
    expect(BASE_DIP).toBeGreaterThanOrEqual(0.25)
    expect(BASE_LIFT).toBeGreaterThanOrEqual(0.3)
    expect(TOWER_RISE).toBeGreaterThanOrEqual(0.7)

    // Every combination stays cleanly inside deckSlab without flat clipping.
    for (let ki = 0; ki <= 20; ki++) {
      for (let mi = 0; mi <= 10; mi++) {
        const span = columnSpan(ki / 20, mi / 10, spread)
        expect(span.base).toBeGreaterThanOrEqual(low - 1e-12)
        expect(span.top).toBeLessThanOrEqual(high + 1e-12)
        expect(span.top - span.base).toBeGreaterThan(0.25)
      }
    }
  })
})

describe('Terrain-aware windward orographic lift and downwind rain shadow (#614)', () => {
  it('produces zero windward lift and zero rain shadow on flat terrain', () => {
    const n = 32
    const flat = new Float32Array(n * n).fill(10)
    const { windward, shadow } = computeOrographicFields(flat, n, 10)
    for (let i = 0; i < flat.length; i++) {
      expect(windward[i]).toBe(0)
      expect(shadow[i]).toBe(0)
    }
    expect(WEATHER_MIN_RELIEF).toBeGreaterThan(10)
  })

  it('builds windward cloud lift upwind of a mountain barrier and clears a dry rain shadow downwind', () => {
    const n = 64
    // North-south mountain ridge centered at x = n/2 with height 450 m (prevailing wind blows along +x).
    const ridgeHeights = new Float32Array(n * n)
    const cx = n / 2
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const dx = x - cx
        ridgeHeights[z * n + x] = 450 * Math.exp(-(dx * dx) / 18)
      }
    }
    const { windward, shadow } = computeOrographicFields(ridgeHeights, n, 450)
    const row = Math.floor(n / 2) * n

    // Upwind (west slope, x = cx - 4) has strong windward lift and negligible rain shadow.
    const westLift = windward[row + (cx - 4)]
    const westShadow = shadow[row + (cx - 4)]
    // Downwind (east leeward plain, x = cx + 8) has strong rain shadow and negligible windward lift.
    const eastLift = windward[row + (cx + 8)]
    const eastShadow = shadow[row + (cx + 8)]

    expect(westLift).toBeGreaterThan(0.25)
    expect(westShadow).toBeLessThan(0.05)
    expect(eastShadow).toBeGreaterThan(0.35)
    expect(eastLift).toBeLessThan(0.05)

    // Seam-wrapping check: ridge placed on the eastern seam casts a seamless rain shadow onto x = 0..8.
    const seamHeights = new Float32Array(n * n)
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const d = Math.min(Math.abs(x - (n - 1)), Math.abs(x + 1))
        seamHeights[z * n + x] = 450 * Math.exp(-(d * d) / 18)
      }
    }
    const seam = computeOrographicFields(seamHeights, n, 450)
    expect(seam.shadow[row + 6]).toBeGreaterThan(0.3)
  })

  it('reduces downwind cover and moisture behind a mountain ridge in buildWeatherMap across seeds', () => {
    const size = 4000
    const ridge = {
      size,
      heightAt: (x: number, _z: number) => 450 * Math.exp(-(x * x) / (260 * 260)),
    }
    const alpineLook = RECIPE_IDS.indexOf('alpine')
    let windwardCoverSum = 0
    let leewardCoverSum = 0
    let windwardMoistSum = 0
    let leewardMoistSum = 0

    for (const seed of [1, 7, 19, 42]) {
      const map = buildWeatherMap(ridge, seed, alpineLook, 0, 128, undefined, true)
      for (let zi = -1600; zi <= 1600; zi += 400) {
        const w = sampleWeatherMap(map, -260, zi)
        const l = sampleWeatherMap(map, 560, zi)
        windwardCoverSum += w.coverage
        leewardCoverSum += l.coverage
        windwardMoistSum += w.moisture
        leewardMoistSum += l.moisture
      }
    }
    expect(windwardCoverSum).toBeGreaterThan(leewardCoverSum * 1.35)
    expect(windwardMoistSum).toBeGreaterThan(leewardMoistSum * 1.2)
  })
})
