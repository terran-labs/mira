import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { WIND_LOUD, windVoice } from '../../src/audio/weatherWind'
import { lobbyLook } from '../../src/world/lobbyLook'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { starRadiance } from '../../src/world/sky/airlessLighting'
import { currentSkyParams, skyExposure, skyStars } from '../../src/world/sky/skyParams'
import { EARTH_RAYLEIGH, betaM, betaR, type SkyParams } from '../../src/world/sky/skyMath'
import { worldAtmosphere } from '../../src/world/terrain/settings'
import { aerialDensityNow, hazeNow } from '../../src/world/weather/fog'
import { atmosphereValue, MAX_ATMOSPHERE } from '../../src/world/weather/params'

afterEach(() => {
  applyPlanet('volcanic', 1, { source: 'preset' })
})

describe('dense atmosphere', () => {
  it('allows world.atmosphere up to MAX_ATMOSPHERE (3)', () => {
    expect(worldAtmosphere.def.max).toBe(MAX_ATMOSPHERE)
    expect(MAX_ATMOSPHERE).toBe(3)
  })

  it('scales Rayleigh/Mie scattering, haze, and aerial extinction monotonically from vacuum to dense air', () => {
    const base: SkyParams = {
      rayleighColor: [...EARTH_RAYLEIGH],
      rayleigh: 1,
      turbidity: 4,
      mieCoefficient: 0.008,
      mieDirectionalG: 0.8,
      nightBrightness: 1,
    }
    applyPlanet('alpine', 1, { source: 'preset' })
    const densities: number[] = []
    const aerials: number[] = []
    const rayleighBlue: number[] = []
    const mieBlue: number[] = []

    for (const air of [0, 1, 1.65, 3]) {
      params.set('world.atmosphere', air)
      const h = hazeNow().density
      const a = aerialDensityNow()
      const br = betaR({ ...base, atmosphere: air })[2]
      const bm = betaM({ ...base, atmosphere: air })[2]
      expect([h, a, br, bm].every(Number.isFinite)).toBe(true)
      densities.push(h)
      aerials.push(a)
      rayleighBlue.push(br)
      mieBlue.push(bm)
    }

    expect(densities[0]).toBe(0)
    expect(aerials[0]).toBe(0)
    expect(rayleighBlue[0]).toBe(0)
    expect(mieBlue[0]).toBe(0)
    for (let i = 1; i < densities.length; i++) {
      expect(densities[i]).toBeGreaterThan(densities[i - 1])
      expect(aerials[i]).toBeGreaterThan(aerials[i - 1])
      expect(rayleighBlue[i]).toBeGreaterThan(rayleighBlue[i - 1])
      expect(mieBlue[i]).toBeGreaterThan(mieBlue[i - 1])
    }
  })

  it('keeps the Moon sky clear and the other skies visible at Earth flight density', () => {
    for (const p of PLANETS) {
      applyPlanet(p.id, 1, { source: 'preset' })
      expect(worldAtmosphere.value, p.id).toBe(worldAtmosphere.def.default)
      if (p.id === 'moon') expect(atmosphereValue()).toBe(0)
      else expect(atmosphereValue(), p.id).toBeGreaterThan(0)
    }
    expect(lobbyLook('moon').airDepth).toBe(0)
  })

  it('keeps daytime stars and a haze-free lunar horizon as flight density changes', () => {
    applyPlanet('moon', 1, { source: 'preset' })
    for (const density of [worldAtmosphere.def.default, 0, 0.32, MAX_ATMOSPHERE]) {
      params.set('world.atmosphere', density)
      const sky = currentSkyParams()
      expect(sky.atmosphere).toBe(0)
      expect(starRadiance(skyStars.value, 0, sky.atmosphere!, skyExposure.value)).toBeGreaterThan(0)
      expect(betaR(sky)).toEqual([0, 0, 0])
      expect(betaM(sky)).toEqual([0, 0, 0])
      expect(hazeNow().density).toBe(0)
      expect(aerialDensityNow()).toBe(0)
    }
  })

  it('deepens wind rumble without clipping loudness in dense atmospheres', () => {
    const earth = windVoice(WIND_LOUD, 1)
    const dense = windVoice(WIND_LOUD, 1.8)
    expect(dense.body).toBeLessThan(earth.body)
    expect(dense.level).toBeLessThanOrEqual(1)
  })
})
