/**
 * Sun Dog special-occurrence system (#671):
 *
 *  - Per-world atmospheric ice-crystal rarity: only the Ice moon and Alpine have them of their own
 *    accord, and every other world stays 0 at natural frequency (#1467).
 *  - Across many days, Sun Dogs appear on only a fraction of days rather than 100% of the time,
 *    and are deterministic for every player sharing `(worldSeed, look, days)`.
 *  - Smooth fade-in and fade-out with zero step popping across day boundaries, intra-day weather
 *    windows, solar elevation, and live `weather.sunDogFrequency` sweeps.
 *  - Live `weather.sunDogFrequency` (and `?sundogs=...` query override) turns them strictly off at
 *    0 and summons them cleanly at 1 on any world with air, while airless Moon stays 0 and the
 *    sky material never recompiles.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { type Material, PerspectiveCamera, Scene } from 'three/webgpu'
import { params } from '../../shared/params'
import { RECIPE_IDS } from '../../shared/recipes'
import type { Game } from '../../src/core/Game'
import { DESCRIPTIONS } from '../../src/ui/inspector/descriptions'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet } from '../../src/world/planets'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import {
  SUNDOG_DEFAULT_FREQUENCY,
  SUNDOG_WORLD_AFFINITY,
  sunDogDayChance,
  sunDogElevationWeight,
  sunDogForceFloor,
  sunDogOccurrence,
  sunDogWorldAffinity,
} from '../../src/world/sky/sunDogOccurrence'
import { applyWeatherQuery, sunDogFrequency } from '../../src/world/weather'

describe('Sun Dog per-world rarity and occurrence gate (#671)', () => {
  afterEach(() => {
    params.set(sunDogFrequency.def.id, sunDogFrequency.def.default)
  })

  it('registers weather.sunDogFrequency as a world-scoped Weather param with description and URL query override', () => {
    expect(sunDogFrequency.def).toMatchObject({
      id: 'weather.sunDogFrequency',
      group: 'Weather',
      scope: 'world',
      default: SUNDOG_DEFAULT_FREQUENCY,
      min: 0,
      max: 1,
    })
    expect(DESCRIPTIONS[sunDogFrequency.def.id]).toBeTruthy()
    expect(SUNDOG_WORLD_AFFINITY.length).toBe(RECIPE_IDS.length)

    applyWeatherQuery('?sundogs=1')
    expect(sunDogFrequency.value).toBe(1)
    applyWeatherQuery('?sundogs=0')
    expect(sunDogFrequency.value).toBe(0)
    applyWeatherQuery('?sundogs')
    expect(sunDogFrequency.value).toBe(1)
  })

  it('shows them only on the Ice moon and Alpine at every natural setting (#1467)', () => {
    const cold = new Set([2, 4])
    expect(SUNDOG_WORLD_AFFINITY.map((a, look) => (a > 0 ? look : -1)).filter(look => look >= 0)).toEqual([...cold])
    for (let look = 0; look < RECIPE_IDS.length; look++) {
      if (cold.has(look)) continue
      for (const frequency of [0.25, SUNDOG_DEFAULT_FREQUENCY, 0.9]) {
        for (let day = 0; day < 80; day++) {
          for (let u = 0.05; u < 1; u += 0.1) {
            expect(sunDogOccurrence(look, 42, day + u, 0.22, frequency)).toBe(0)
          }
        }
      }
    }
    // The owner's Mire: seed 159921, its first day, the sun just above the horizon.
    for (const sunY of [0.002, 0.05, 0.1]) expect(sunDogOccurrence(8, 159921, 0.68609, sunY, SUNDOG_DEFAULT_FREQUENCY)).toBe(0)

    // The cold worlds keep them on only a realistic fraction of days (never always, never absent).
    const activeDays = (look: number, totalDays = 200) => {
      let hits = 0
      for (let day = 0; day < totalDays; day++) {
        let peak = 0
        for (let step = 0; step < 24; step++) {
          const v = sunDogOccurrence(look, 1337, day + (step + 0.5) / 24, 0.22, SUNDOG_DEFAULT_FREQUENCY)
          if (v > peak) peak = v
        }
        if (peak > 0.5) hits++
      }
      return hits / totalDays
    }
    const iceRate = activeDays(4), alpineRate = activeDays(2)
    expect(sunDogWorldAffinity(4)).toBeGreaterThan(sunDogWorldAffinity(2))
    expect(iceRate).toBeGreaterThan(0.30)
    expect(iceRate).toBeLessThan(0.70)
    expect(alpineRate).toBeGreaterThan(0.20)
    expect(alpineRate).toBeLessThan(0.55)
  })

  it('favours low-to-mid sun elevation and vanishes below the horizon or at high noon', () => {
    expect(sunDogElevationWeight(-0.2)).toBe(0)
    expect(sunDogElevationWeight(-0.02)).toBe(0)
    expect(sunDogElevationWeight(0.15)).toBe(1)
    expect(sunDogElevationWeight(0.25)).toBe(1)
    expect(sunDogElevationWeight(0.40)).toBe(1)
    expect(sunDogElevationWeight(0.57)).toBeGreaterThan(0.2)
    expect(sunDogElevationWeight(0.57)).toBeLessThan(0.8)
    expect(sunDogElevationWeight(0.75)).toBe(0)
    expect(sunDogElevationWeight(0.95)).toBe(0)
  })

  it('fades in and out smoothly with zero step popping across day boundaries and slider sweeps', () => {
    // Sweep continuously across 15 consecutive days at fine step (0.005 days) at fixed prime sunY.
    let prev = sunDogOccurrence(4, 99, 0, 0.22, SUNDOG_DEFAULT_FREQUENCY)
    let sawActive = false
    for (let i = 1; i <= 15 * 200; i++) {
      const t = i / 200
      const now = sunDogOccurrence(4, 99, t, 0.22, SUNDOG_DEFAULT_FREQUENCY)
      expect(Number.isFinite(now)).toBe(true)
      expect(now).toBeGreaterThanOrEqual(0)
      expect(now).toBeLessThanOrEqual(1)
      expect(Math.abs(now - prev), `step at day ${t.toFixed(3)}`).toBeLessThan(0.12)
      if (now > 0.7) sawActive = true
      // Strictly 0 right across every integer day boundary so midnight never pops.
      if (Math.abs(t - Math.round(t)) < 0.02) expect(now, `day boundary ${t.toFixed(3)}`).toBe(0)
      prev = now
    }
    expect(sawActive).toBe(true)

    // Sweep frequency smoothly from 0 to 1 at a fixed day/hour: continuous and monotonic.
    let prevF = 0
    for (let i = 0; i <= 500; i++) {
      const f = i / 500
      const v = sunDogOccurrence(2, 7, 3.45, 0.22, f)
      expect(v).toBeGreaterThanOrEqual(prevF - 1e-9)
      expect(v - prevF).toBeLessThan(0.15)
      prevF = v
    }
  })

  it('turns completely off at frequency 0, forces active at frequency 1, and stays finite for bad inputs', () => {
    for (let look = 0; look < RECIPE_IDS.length; look++) {
      expect(sunDogOccurrence(look, 123, 4.5, 0.22, 0)).toBe(0)
      expect(sunDogOccurrence(look, 123, 4.5, 0.22, 1)).toBe(1)
      expect(sunDogOccurrence(look, 123, 4.5, -0.2, 1)).toBe(0)
    }
    expect(sunDogForceFloor(0)).toBe(0)
    expect(sunDogForceFloor(SUNDOG_DEFAULT_FREQUENCY)).toBe(0)
    expect(sunDogForceFloor(1)).toBeGreaterThan(0.5)

    for (const bad of [Number.NaN, Infinity, -Infinity, -5, 99]) {
      const v = sunDogOccurrence(bad, bad, bad, bad, bad)
      expect(Number.isFinite(v)).toBe(true)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
  })

  it('wires live sunDogFrequency cleanly into Environment without recompiling AlienSkyMesh', () => {
    const saved = params.snapshot('all')
    const game = { scene: new Scene(), camera: new PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false }
    const terrain = { size: 2048, heightAt: () => 0 } as unknown as Terrain
    const env = createEnvironment(game as unknown as Game, terrain)
    const sky = game.scene.children.find((o): o is AlienSkyMesh => o instanceof AlienSkyMesh)!
    const material = sky.material as Material

    const updateAt = (hour: number) => {
      params.set('sun.timeOfDay', hour)
      env.update!(1, 0)
    }

    try {
      // Volcanic at natural default (0.5): zero Sun Dogs even with cirrus clouds active.
      applyPlanet('volcanic', 7, { timeOfDay: 7.0 })
      const volcanicVersion = material.version
      params.applySnapshot({
        'sky.sunLook': 4, 'sky.sunDisc': true, 'sun.dayLength': 0, 'sun.spatialScale': 0,
        'post.cloudLook': 2, 'post.clouds': 1, 'post.cloudCirrus': 1, 'weather.cloudCoverage': 0.5, 'weather.cloudDensity': 0.5,
        'weather.sunDogFrequency': SUNDOG_DEFAULT_FREQUENCY,
      })
      env.setVolumetricCloudsActive(true)
      updateAt(7.0)
      expect(sky.sunPhysC.value.x).toBe(0)
      expect(sky.sunPhysA.value.w).toBe(0)

      // Live override to 1 summons Sun Dogs on Volcanic cleanly on demand.
      params.set('weather.sunDogFrequency', 1)
      updateAt(7.0)
      expect(sky.sunPhysC.value.x).toBeGreaterThan(0.3)
      expect(sky.sunPhysA.value.w).toBeGreaterThan(0.3)
      expect(material.version).toBe(volcanicVersion)

      // Live override to 0 turns Sun Dogs completely off on Ice moon.
      applyPlanet('ice', 7, { timeOfDay: 7.0 })
      // Leaving Fire selects the ordinary shader. The frequency slider must
      // leave each world's shader alone, including after travel to the Moon.
      const ordinaryVersion = material.version
      params.set('weather.sunDogFrequency', 0)
      updateAt(7.0)
      expect(sky.sunPhysC.value.x).toBe(0)
      expect(sky.sunPhysA.value.w).toBe(0)

      // Airless Moon stays strictly 0 even when weather.sunDogFrequency = 1.
      applyPlanet('moon', 7, { timeOfDay: 7.0 })
      params.set('weather.sunDogFrequency', 1)
      updateAt(7.0)
      expect(sky.sunPhysC.value.x).toBe(0)
      expect(sky.sunPhysA.value.w).toBe(0)

      expect(sky.material).toBe(material)
      expect(material.version).toBe(ordinaryVersion)
    } finally {
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })

  it('draws no halo, band or sundog on a warm or airless world, by either sun, under full cirrus (#1467)', () => {
    const saved = params.snapshot('all')
    const game = { scene: new Scene(), camera: new PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false }
    const terrain = { size: 2048, heightAt: () => 0 } as unknown as Terrain
    const env = createEnvironment(game as unknown as Game, terrain)
    const sky = game.scene.children.find((o): o is AlienSkyMesh => o instanceof AlienSkyMesh)!
    const drawn = new Map<string, number>()
    try {
      for (const id of RECIPE_IDS) {
        let most = 0
        // Seed 159921 is the owner's Mire; 16 seeds of first days give the cold worlds several with a window.
        for (let n = 0; n < 16; n++) {
          applyPlanet(id, 159921 + n, { timeOfDay: 7 })
          params.applySnapshot({
            'sky.sunDisc': true, 'sun.dayLength': 0, 'sun.spatialScale': 0, 'sky.lobbyCelestial': 0,
            'post.cloudLook': 2, 'post.clouds': 1, 'post.cloudCirrus': 1, 'weather.cloudCoverage': 0.5, 'weather.cloudDensity': 0.5,
            'weather.sunDogFrequency': SUNDOG_DEFAULT_FREQUENCY,
          })
          env.setVolumetricCloudsActive(true)
          for (const look of [4, 0]) {
            params.set('sky.sunLook', look)
            for (const hour of [7, 9, 15, 17]) {
              params.set('sun.timeOfDay', hour)
              env.update!(1, 0)
              most = Math.max(most, sky.optics.value.z, sky.sunPhysC.value.x, sky.sunPhysA.value.w, sky.sunPhysB.value.w)
            }
          }
        }
        drawn.set(id, most)
      }
    } finally {
      env.dispose?.()
      params.applySnapshot(saved)
    }
    expect([...drawn].filter(([, most]) => most > 0).map(([id]) => id).sort()).toEqual(['alpine', 'ice'])
  })
})
