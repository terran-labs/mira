import { HemisphereLight, PerspectiveCamera, Scene } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet } from '../../src/world/planets'
import { atmoShade, getAtmoShadeMaps } from '../../src/world/sky/atmoNodes'
import { horizonSky } from '../../src/world/sky/horizonSky'
import { sunOpticsLive } from '../../src/world/sky/sunOptics'
import { skyAccessLight } from '../../src/world/terrain/caves/skyAccessNodes'
import { airVolumeOf, airVolumeStats } from '../../src/world/weather/airVolume'
import { cloudShade, cloudShadowUniforms, cloudShadowWeatherTexture } from '../../src/world/weather/cloudShadow'
import { sharedWeather, systemSpeed } from '../../src/world/weather/params'
import { neutralWeatherTexture, WEATHER_MAP_CELLS, WEATHER_MAP_COARSE_CELLS } from '../../src/world/weather/weatherMap'
import { sharedTurnKey } from '../../src/world/weather/weatherStateNodes'

describe('Environment disposal and live texture lifecycle', () => {
  it('disposes AirVolume and HemisphereLight and clears shared shader textures and live state on dispose', () => {
    const saved = params.snapshot('all')
    cloudShade()
    const game = {
      scene: new Scene(),
      camera: new PerspectiveCamera(),
      renderer: { toneMappingExposure: 1 },
      worldDrawDue: () => false,
    }
    const terrain = { size: 2048, heightAt: () => 0 } as unknown as Terrain
    const env = createEnvironment(game as unknown as Game, terrain)
    try {
      applyPlanet('alpine', 4, { timeOfDay: 12 })
      params.applySnapshot({
        'sun.dayLength': 0,
        'sun.spatialScale': 0,
        'sky.lobbyCelestial': 0,
        'sky.planetaryAtmo': 1,
        'sky.limbShafts': 1,
        'sky.sunLook': 4,
        'post.clouds': 1,
        'weather.cloudShadows': 1,
        'weather.cloudCoverage': 0.5,
      })
      env.update!(1 / 60, 0)
      // The sky's shafts come in a frame after they are asked for, once it is known whether the clouds fade (#954).
      env.update!(1 / 60, 1 / 60)

      // Activate the fogLayers air volume as any air-volume material does during shader build.
      const volume = airVolumeOf(env.fogLayers)
      expect(volume).not.toBeNull()
      expect(airVolumeStats.volume).toBe(volume)
      const targetDispose = vi.spyOn(volume!.target, 'dispose')

      const hemi = game.scene.children.find((c): c is HemisphereLight => c instanceof HemisphereLight)!
      expect(hemi).toBeDefined()
      const hemiDispose = vi.spyOn(hemi, 'dispose')

      const liveWeatherTex = env.clouds.weatherMap!.texture
      expect(getAtmoShadeMaps().weather).toBe(liveWeatherTex)
      expect(cloudShadowWeatherTexture()).toBe(liveWeatherTex)
      expect(sunOpticsLive.on).toBe(1)
      expect(horizonSky.valid).toBe(true)

      env.dispose!()

      expect(targetDispose).toHaveBeenCalledTimes(1)
      expect(airVolumeStats.volume).toBeNull()
      expect(hemiDispose).toHaveBeenCalledTimes(1)
      expect(getAtmoShadeMaps().weather).not.toBe(liveWeatherTex)
      expect(atmoShade.strength).toBe(0)
      expect(atmoShade.crisp).toBe(0)
      expect(cloudShadowWeatherTexture()).toBe(neutralWeatherTexture())
      expect(cloudShadowUniforms.strength.value).toBe(0)
      expect(sunOpticsLive.on).toBe(0)
      expect(horizonSky.valid).toBe(false)
    } finally {
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })

  it('rebinds cloudShadow immediately when weatherMap upgrades from 128 to 256 while shadows are off', () => {
    const saved = params.snapshot('all')
    cloudShade()
    const game = {
      scene: new Scene(),
      camera: new PerspectiveCamera(),
      renderer: { toneMappingExposure: 1 },
      worldDrawDue: () => false,
    }
    const terrain = { size: 2048, heightAt: () => 0 } as unknown as Terrain
    params.applySnapshot({
      'post.clouds': 0,
      'weather.cloudShadows': 0,
      'sky.limbShafts': 0,
    })
    const env = createEnvironment(game as unknown as Game, terrain)
    try {
      expect(env.clouds.weatherMap!.map.cells).toBe(WEATHER_MAP_COARSE_CELLS)
      const coarseTex = env.clouds.weatherMap!.texture
      env.update!(1 / 60, 0)
      expect(cloudShadowWeatherTexture()).toBe(coarseTex)

      // Enabling volumetric clouds upgrades the weather map 128 -> 256 and defers disposal of coarseTex.
      params.set('post.clouds', 1)
      expect(env.clouds.weatherMap!.map.cells).toBe(WEATHER_MAP_CELLS)
      const fineTex = env.clouds.weatherMap!.texture
      expect(fineTex).not.toBe(coarseTex)
      // Must rebind immediately (before the next update tick) so coarseTex is never submitted after disposal.
      expect(cloudShadowWeatherTexture()).toBe(fineTex)
      expect(getAtmoShadeMaps().weather).not.toBe(coarseTex)
    } finally {
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })

  // The dome's clouds turn on that clock at every level (#871), so with no march and no painted deck it is a build too.
  it('switches to one weather for every player behind the veil where only the dome draws clouds', () => {
    const saved = params.snapshot('all'), behindVeil: (() => void)[] = []
    const game = {
      scene: new Scene(),
      camera: new PerspectiveCamera(),
      renderer: { toneMappingExposure: 1 },
      worldDrawDue: () => false,
      quality: { preparePostChange: (_label: string, apply: () => void) => { behindVeil.push(apply) } },
    }
    params.set('weather.shared', 0); params.set('post.clouds', 0); params.set('sky.paintedDeck', 0)
    const env = createEnvironment(game as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
    try {
      for (const on of [1, 0]) {
        params.set('weather.shared', on, 'remote')
        expect([Number(sharedWeather()), behindVeil.length]).toEqual([1 - on, 1])
        behindVeil.pop()!()
        expect([Number(sharedWeather()), behindVeil.length]).toEqual([on, 0])
      }
    } finally {
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })

  // Left on, it would be a brighter night than the owner chose for everybody who had ever built something (#542).
  it('eases the light to build by in and out, and leaves none of it behind', () => {
    const game = { scene: new Scene(), camera: new PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false }
    const env = createEnvironment(game as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
    const after = (seconds: number) => { for (let t = 0; t < seconds; t += 0.05) env.update!(0.05, 0); return skyAccessLight.workLight }
    expect(after(1)).toBe(1)
    env.workLight = 2
    expect(after(0.1)).toBeLessThan(1.6)
    expect(after(5)).toBeCloseTo(2, 3)
    env.workLight = 1
    expect(after(5)).toBeCloseTo(1, 3)
    env.workLight = 2
    after(5)
    env.dispose!()
    expect(skyAccessLight.workLight).toBe(1)
  })

  // The sky and the clouds would otherwise be compiled in play: a freeze, and for a guest at the host's touch.
  it.each([
    { does: 'switches to one weather for every player', id: 'weather.shared', on: 1, inPlay: () => Number(sharedWeather()), key: sharedTurnKey },
    { does: 'starts and stops weather that travels', id: 'weather.systemSpeed', on: 4, inPlay: systemSpeed, key: systemSpeed },
  ])('$does only behind the settings veil, whoever asked', ({ id, on, inPlay, key }) => {
    const saved = params.snapshot('all'), behindVeil: (() => void)[] = []
    const game = {
      scene: new Scene(),
      camera: new PerspectiveCamera(),
      renderer: { toneMappingExposure: 1 },
      worldDrawDue: () => false,
      quality: { preparePostChange: (_label: string, apply: () => void) => { behindVeil.push(apply) } },
    }
    const make = () => createEnvironment(game as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
    // Clouds are marched here, and their noise turns on the clock weather.shared picks.
    params.set('post.clouds', 1); params.set('post.cloudLook', 2)
    params.set(id, 0)
    let env = make()
    try {
      for (const source of ['remote', 'preset', 'local'] as const) {
        const was = inPlay(), built = key()
        params.set(id, was ? 0 : on, source)
        env.update!(1 / 60, 0)
        expect(behindVeil, source).toHaveLength(1)
        expect([inPlay(), key()], source).toEqual([was, built])
        behindVeil.pop()!()
        expect(inPlay(), source).toBe(was ? 0 : on)
        expect(key(), source).not.toBe(built)
      }
      // Someone who joins a room has its setting before the first thing of the world is made, and sees no veil.
      for (const set of [0, on]) {
        env.dispose!()
        params.set(id, set, 'remote')
        const asMade: number[] = []
        game.scene = new Scene()
        game.scene.addEventListener('childadded', () => { asMade.push(inPlay()) })
        env = make()
        expect(asMade.length).toBeGreaterThan(0)
        expect(asMade.every(v => v === set)).toBe(true)
        expect(behindVeil).toHaveLength(0)
      }
      // From one speed to another there is nothing to build, and no veil goes up.
      if (id === 'weather.systemSpeed') {
        params.set(id, 5)
        expect([inPlay(), behindVeil.length]).toEqual([5, 0])
      }
    } finally {
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })
})
