import { type Material, PerspectiveCamera, Scene } from 'three/webgpu'
import { expect, it } from 'vitest'
import { defaultForChannel, params } from '../../shared/params'
import { skyAtmoOptics } from '../../shared/previewParams'
import type { Game } from '../../src/core/Game'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet } from '../../src/world/planets'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { currentDeclination } from '../../src/world/sky/dayCycle'
import { daylightWindow } from '../../src/world/sky/skyMath'
import { sunTilt } from '../../src/world/sky/skyParams'

it('selects optics from live sunlight, air, cloud layers and celestial phase in place', () => {
  expect(defaultForChannel(skyAtmoOptics.def, 'production')).toBe(1)
  expect(defaultForChannel(skyAtmoOptics.def, 'beta')).toBe(1)
  const saved = params.snapshot('all')
  params.set('sky.sunLook', 0)
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false }
  const terrain = { size: 2048, heightAt: () => 0 } as unknown as Terrain
  const env = createEnvironment(game as unknown as Game, terrain)
  const sky = game.scene.children.find((o): o is AlienSkyMesh => o instanceof AlienSkyMesh)!
  const material = sky.material as Material, version = material.version
  const sample = (hour: number) => {
    params.set('sun.timeOfDay', hour)
    env.update!(1, 0)
    return sky.optics.value
  }
  try {
    applyPlanet('alpine', 4, { timeOfDay: 6.5 })
    params.applySnapshot({ 'sun.dayLength': 0, 'sun.spatialScale': 0, 'sky.lobbyCelestial': 0,
      'sky.planetaryAtmo': 1, 'sky.atmoOptics': 1, 'weather.sunDogFrequency': 1 })
    const { sunset } = daylightWindow(sunTilt.value, currentDeclination())
    expect(sample(6.5).z).toBeGreaterThan(0)
    expect(sample(sunset + 0.2).y).toBeGreaterThan(0)
    expect(sample(0).w).toBeGreaterThan(0)
    expect(sample(12).toArray().slice(1)).toEqual([0, 0, 0])
    params.set('sky.atmoOptics', 0)
    expect(sample(6.5).toArray()).toEqual([0, 0, 0, 0])

    applyPlanet('desert', 4, { timeOfDay: 6.5 })
    params.applySnapshot({ 'sky.atmoOptics': 1, 'sky.lobbyCelestial': 0, 'sun.dayLength': 0, 'sun.spatialScale': 0,
      'post.cloudLook': 2, 'post.clouds': 1, 'post.cloudCirrus': 1, 'weather.cloudCoverage': 0.4, 'weather.cloudDensity': 0.4,
      'weather.sunDogFrequency': 1 })
    env.setVolumetricCloudsActive(false)
    expect(sample(6.5).z).toBe(0)
    env.setVolumetricCloudsActive(true)
    expect(sample(6.5).z).toBeGreaterThan(0)
    params.set('post.cloudCirrus', 0)
    expect(sample(6.5).z).toBe(0)

    applyPlanet('moon', 4, { timeOfDay: 0 })
    params.applySnapshot({ 'sky.atmoOptics': 1, 'sky.lobbyCelestial': 1 })
    for (const shell of [0, 1]) {
      params.set('sky.planetaryAtmo', shell)
      expect(sample(0).toArray()).toEqual([0, 0, 0, 0])
      const bodies = sky.bodies.filter(slot => slot.disk.value.w > 0)
      expect(bodies.length).toBeGreaterThan(0)
      for (const slot of bodies) {
        const { x, y, z } = slot.disk.value, light = slot.light.value
        expect(slot.phase.value).toBeCloseTo((1 - x * light.x - y * light.y - z * light.z) / 2)
      }
    }
    expect(sky.material).toBe(material)
    expect(material.version).toBe(version)
  } finally {
    env.dispose?.()
    params.applySnapshot(saved)
  }
})
