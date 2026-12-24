/**
 * Cloud shadows on the ground (issue #386, src/world/weather/cloudShadow.ts). Each case names
 * what a player would see if it failed: shadows thrown from beyond the horizon or flickering as
 * the sun sets, ground gone black under a cloud, shadows on a world with no air or cloud, a
 * shadow that does not lie under its cloud or jumps at the world's seam, and the cost landing
 * on a level that cannot afford it.
 */
import { DataTexture, RGBAFormat, UnsignedByteType } from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { applyChannelDefaults, params } from '../../shared/params'
import { weatherCloudShadows } from '../../shared/previewParams'
import { LEVELS, presetCell, presetFor, type QualityLevel } from '../../src/core/quality'
import { RECIPE_IDS } from '../../shared/recipes'
import { coverNeed, localCover } from '../../src/fx/post/cloudLook'
import {
  CLOUD_SHADOW_DARKEST, SHADOW_FADE_FROM, SHADOW_SUN_FLOOR, cloudShadowFade, cloudShadowLight, cloudShadowPlace,
  cloudShade, cloudShadowReach, cloudShadowStrength, cloudShadowUniforms, cloudShadowWeatherTexture, resetCloudShadow,
  updateCloudShadow, type CloudShadowFrame, type CloudShadowState,
} from '../../src/world/weather/cloudShadow'
import { buildWeatherMap, neutralWeatherTexture, sampleWeatherMap } from '../../src/world/weather/weatherMap'

const day: CloudShadowState = { setting: 1, lightY: 0.8, cover: 0.5, atmosphere: 1, matchesClouds: true }
const sunAt = (y: number) => ({ x: Math.sqrt(1 - y * y), y, z: 0 })

describe('cloud shadow strength', () => {
  it('is nothing at night, at the horizon, without air, without cloud, switched off, or under other clouds', () => {
    expect(cloudShadowStrength(day)).toBeGreaterThan(0.5)
    for (const off of [{ lightY: 0 }, { lightY: -0.4 }, { lightY: SHADOW_FADE_FROM }, { atmosphere: 0 }, { cover: 0 }, { setting: 0 }, { matchesClouds: false }]) {
      expect(cloudShadowStrength({ ...day, ...off }), JSON.stringify(off)).toBe(0)
    }
    expect(cloudShadowStrength({ ...day, lightY: Number.NaN })).toBe(0)
  })

  it('fades in with the sun with no jump from one height to the next', () => {
    let previous = 0
    for (let y = -1; y <= 1; y += 0.001) {
      const fade = cloudShadowFade(y)
      expect(fade).toBeGreaterThanOrEqual(previous)
      expect(fade - previous).toBeLessThan(0.02)
      previous = fade
    }
    expect(cloudShadowFade(1)).toBe(1)
  })

  it('never takes all the sunlight: shaded ground is dimmed, not black', () => {
    for (const setting of [0.5, 1, 9]) for (const atmosphere of [1, 2.2]) {
      const strength = cloudShadowStrength({ ...day, setting, atmosphere, lightY: 1 })
      expect(strength).toBeLessThanOrEqual(CLOUD_SHADOW_DARKEST)
      // Under the thickest cloud, and in the open.
      expect(cloudShadowLight(1, 0.2, strength)).toBeGreaterThanOrEqual(1 - CLOUD_SHADOW_DARKEST - 1e-9)
      expect(cloudShadowLight(0, 0.9, strength)).toBe(1)
    }
    expect(cloudShadowLight(1, 0, 99)).toBeGreaterThan(0.3)
  })
})

describe('cloud shadow projection', () => {
  const world = { size: 2000, heightAt: () => 10 }
  const map = buildWeatherMap(world, 7, RECIPE_IDS.indexOf('alpine'))

  it('reaches no further than the floor allows however low the sun, and stays finite', () => {
    for (let y = -1; y <= 1; y += 0.01) {
      const reach = cloudShadowReach(sunAt(y))
      expect(Math.hypot(reach.x, reach.z)).toBeLessThanOrEqual(1 / SHADOW_SUN_FLOOR + 1e-9)
    }
    const broken = cloudShadowReach({ x: Number.NaN, y: Number.NaN, z: Number.POSITIVE_INFINITY })
    expect(Number.isFinite(broken.x) && Number.isFinite(broken.z)).toBe(true)
  })

  it('lies straight under its cloud at noon and toward the sun from it otherwise', () => {
    const noon = cloudShadowPlace(map, 100, 20, -300, { x: 0, y: 1, z: 0 }, 420, 0.5, 0.5)
    expect(noon.x).toBeCloseTo(100, 9)
    expect(noon.z).toBeCloseTo(-300, 9)
    // Sun 45 degrees up in +x: the cloud that shades this ground stands 400 m toward the sun.
    const s = Math.SQRT1_2
    const slant = cloudShadowPlace(map, 100, 20, -300, { x: s, y: s, z: 0 }, 420, 0.5, 0.5)
    expect(slant.x).toBeCloseTo(500, 6)
    expect(slant.z).toBeCloseTo(-300, 9)
    // Ground at or above the deck is not shaded from anywhere else.
    const above = cloudShadowPlace(map, 100, 600, -300, { x: s, y: s, z: 0 }, 420, 0.5, 0.5)
    expect(above.x).toBeCloseTo(100, 9)
  })

  it('reads the deck\'s own cover there, so the shadow is the cloud\'s', () => {
    const light = { x: 0.5, y: 0.7, z: 0.5 }
    for (const [x, z] of [[0, 0], [640, -220], [-900, 870]]) {
      const place = cloudShadowPlace(map, x, 15, z, light, 380, 0.6, 0.6)
      const weather = sampleWeatherMap(map, place.x, place.z)
      expect(place.need).toBeCloseTo(coverNeed(localCover(0.6, 0.6, weather.coverage, weather.lift)), 12)
    }
  })

  it('is the same one world over, so no shadow jumps at the seam', () => {
    const light = { x: 0.3, y: 0.6, z: -0.74 }
    for (const [x, z] of [[-999, 400], [120, 980], [730, -660]]) {
      const here = cloudShadowPlace(map, x, 15, z, light, 380, 0.6, 0.6).need
      expect(cloudShadowPlace(map, x + world.size, 15, z, light, 380, 0.6, 0.6).need).toBeCloseTo(here, 9)
      expect(cloudShadowPlace(map, x, 15, z - world.size, light, 380, 0.6, 0.6).need).toBeCloseTo(here, 9)
    }
  })
})

describe('cloud shade in a shader', () => {
  it('is its own call at each place it is read, so the sea cannot read it where it was never worked out', () => {
    // The water reads it inside two separate branches (its colour and its sun glint); a single
    // shared node would be declared in the first and out of reach in the second.
    expect(cloudShade()).not.toBe(cloudShade())
  })

  it('rebinds weather texture even when shadow strength drops to zero so disposed maps cannot dangle', () => {
    cloudShade()
    const oldTex = new DataTexture(new Uint8Array([64, 64, 64, 0]), 1, 1, RGBAFormat, UnsignedByteType)
    const nextTex = new DataTexture(new Uint8Array([192, 192, 192, 0]), 1, 1, RGBAFormat, UnsignedByteType)
    const frame: CloudShadowFrame = {
      ...day,
      light: { x: 0, y: 1, z: 0 },
      base: 300,
      thickness: 200,
      worldSize: 2048,
      cells: 24,
      driftX: 0,
      driftZ: 0,
      speed: 1,
      planetCover: 0.5,
      weatherAmount: 1,
      weatherTexture: oldTex,
    }
    try {
      updateCloudShadow(frame)
      expect(cloudShadowWeatherTexture()).toBe(oldTex)

      // Switching to night / airless world / disabled shadows with a swapped texture must still rebind.
      updateCloudShadow({ ...frame, setting: 0, lightY: -0.2, weatherTexture: nextTex })
      expect(cloudShadowUniforms.strength.value).toBe(0)
      expect(cloudShadowWeatherTexture()).toBe(nextTex)

      // Teardown resets strength and releases the world texture back to the neutral stand-in.
      resetCloudShadow()
      expect(cloudShadowUniforms.strength.value).toBe(0)
      expect(cloudShadowWeatherTexture()).toBe(neutralWeatherTexture())
    } finally {
      resetCloudShadow()
      oldTex.dispose()
      nextTex.dispose()
    }
  })
})

describe('cloud shadows by quality level', () => {
  it('ships on in production and beta', () => {
    expect(weatherCloudShadows.def.default).toBe(1)
    expect(weatherCloudShadows.def.scope).toBe('client')
  })

  it('is off below High and follows the setting from High up, as the volumetric clouds do', () => {
    for (let level = 0; level < LEVELS.length; level++) {
      const shadows = presetCell('weather.cloudShadows', level as QualityLevel), clouds = presetCell('post.clouds', level as QualityLevel)
      expect(shadows, LEVELS[level].name).toBe(level < 3 ? 0 : undefined)
      // Never on at a level that does not draw the clouds they are cut from.
      if (clouds === 0) expect(shadows).toBe(0)
    }
    try {
      applyChannelDefaults('beta')
      expect(LEVELS.map((_, i) => presetFor(i as QualityLevel)['weather.cloudShadows'])).toEqual([0, 0, 0, 1, 1, 1])
    } finally {
      applyChannelDefaults('production')
      params.set('weather.cloudShadows', weatherCloudShadows.def.default)
    }
  })
})
