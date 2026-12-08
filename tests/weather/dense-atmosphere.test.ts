import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { WIND_LOUD, windVoice } from '../../src/audio/weatherWind'
import { lobbyLook } from '../../src/world/lobbyLook'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { EARTH_RAYLEIGH, betaM, betaR, type SkyParams } from '../../src/world/sky/skyMath'
import { worldAtmosphere } from '../../src/world/terrain/settings'
import { aerialDensityNow, hazeNow } from '../../src/world/weather/fog'
import { MAX_ATMOSPHERE } from '../../src/world/weather/params'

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

  it('gives dense atmospheres to Mire and Obsidian and thin air to Ares IV, while keeping baseline planets at 1 and Moon at 0', () => {
    const denseIds = new Set(['swamp', 'obsidian'])
    for (const p of PLANETS) {
      applyPlanet(p.id, 1, { source: 'preset' })
      const air = params.get('world.atmosphere')?.value
      if (p.id === 'moon') expect(air, p.id).toBe(0)
      else if (denseIds.has(p.id)) expect(air, p.id).toBeGreaterThan(1)
      // Thin, not airless: sound, haze and a sky, at about a third of the usual.
      else if (p.id === 'ares') { expect(air, p.id).toBeGreaterThan(0.2); expect(air, p.id).toBeLessThan(0.45) }
      else expect(air, p.id).toBe(1)
    }
    expect(lobbyLook('swamp').airDepth).toBeGreaterThan(lobbyLook('alpine').airDepth)
  })

  it('deepens wind rumble without clipping loudness in dense atmospheres', () => {
    const earth = windVoice(WIND_LOUD, 1)
    const dense = windVoice(WIND_LOUD, 1.8)
    expect(dense.body).toBeLessThan(earth.body)
    expect(dense.level).toBeLessThanOrEqual(1)
  })
})
