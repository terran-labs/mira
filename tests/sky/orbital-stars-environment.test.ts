import { type Material, PerspectiveCamera, Scene } from 'three/webgpu'
import { expect, it } from 'vitest'
import { defaultForChannel, params } from '../../shared/params'
import { skyMilkyWay, skyOrbitalStarBoost, skyOrbitalStars } from '../../shared/previewParams'
import type { Game } from '../../src/core/Game'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet } from '../../src/world/planets'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { atmoLive } from '../../src/world/sky/planetaryAtmo'
import { skyAtmoHeight } from '../../src/world/sky/skyParams'

it('defaults orbital stars and Milky Way on in both production and beta', () => {
  for (const setting of [skyOrbitalStars, skyMilkyWay, skyOrbitalStarBoost]) {
    const expected = setting === skyOrbitalStarBoost ? 2.2 : 1
    expect(defaultForChannel(setting.def, 'production')).toBe(expected)
    expect(defaultForChannel(setting.def, 'beta')).toBe(expected)
  }
})

it('follows the camera out of the air, respects darkness and restores the original field in place', () => {
  const saved = params.snapshot('all')
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false }
  const terrain = { size: 2048, heightAt: () => 0 } as unknown as Terrain
  const env = createEnvironment(game as unknown as Game, terrain)
  const sky = game.scene.children.find((o): o is AlienSkyMesh => o instanceof AlienSkyMesh)!
  const material = sky.material as Material, version = material.version
  const sample = (height: number) => {
    game.camera.position.y = height
    env.update!(1, 0)
    expect(sky.starExposure.value).toBe(game.renderer.toneMappingExposure)
    return { clarity: sky.spaceClarity.value, radius: sky.starCellRadius.value, twinkle: sky.starTwinkle.value }
  }
  try {
    applyPlanet('desert', 4, { timeOfDay: 12 })
    params.applySnapshot({ 'sun.dayLength': 0, 'sky.lobbyCelestial': 0, 'sky.planetaryAtmo': 1,
      'world.atmosphere': 1, 'sky.orbitalStars': 1, 'sky.milkyWay': 1, 'sky.orbitalStarBoost': 2.2 })
    let previous = sample(2)
    expect(sky.starBrightness.value).toBe(0)
    expect(sky.daylightStarGain.value).toBe(0)
    const top = skyAtmoHeight.value
    const starGains = (height: number) => {
      sample(height)
      return [sky.daylightStarGain.value, atmoLive.starGain]
    }
    const deck = 0.58 * top
    expect(starGains(deck)).toEqual([0, 0])
    const rising = [0.75, 0.9, 1].map(height => starGains(height * top))
    for (const [i, gain] of rising[0].entries()) {
      expect(gain).toBeGreaterThan(0)
      expect(gain).toBeLessThan(rising[1][i])
      expect(rising[1][i]).toBeLessThan(rising[2][i])
    }
    params.set('sun.timeOfDay', 6.25)
    const twilight = starGains(deck)
    params.set('sun.timeOfDay', 6)
    for (const [i, gain] of starGains(deck).entries()) {
      expect(twilight[i]).toBeGreaterThan(0)
      expect(twilight[i]).toBeLessThan(gain)
    }
    params.set('sun.timeOfDay', 0)
    sample(deck)
    expect(sky.starBrightness.value).toBeGreaterThan(0)
    params.set('sun.timeOfDay', 12)
    previous = sample(2)
    for (const height of [250, 500, 800]) {
      const next = sample(height)
      expect(next.clarity).toBeGreaterThan(previous.clarity)
      expect(next.radius).toBeGreaterThan(previous.radius)
      expect(next.twinkle).toBeLessThan(previous.twinkle)
      previous = next
    }
    expect(sky.daylightStarGain.value).toBeGreaterThan(0)
    expect(sky.orbitalStarBoost.value).toBe(2.2)
    params.set('sun.timeOfDay', 0)
    sample(2)
    expect(sky.starBrightness.value).toBeGreaterThan(0)
    expect(sky.daylightStarGain.value).toBe(0)
    params.set('sky.orbitalStars', 0)
    const original = sample(2)
    expect(sample(800).radius).toBe(original.radius)
    expect(sky.starTwinkle.value).toBe(original.twinkle)
    expect(skyMilkyWay.value).toBe(1)
    expect(sky.milkyWay.value).toBe(0)
    expect(sky.orbitalStars.value).toBe(0)
    params.set('sky.orbitalStars', 1)
    sample(800)
    expect(sky.milkyWay.value).toBe(1)
    params.set('sky.milkyWay', 0)
    sample(800)
    expect(sky.milkyWay.value).toBe(0)
    expect(sky.orbitalStars.value).toBe(1)

    applyPlanet('moon', 4, { timeOfDay: 12 })
    params.set('sky.orbitalStars', 1)
    for (const shell of [1, 0]) {
      params.set('sky.planetaryAtmo', shell)
      expect(sample(2).clarity).toBe(1)
      expect(sky.starTwinkle.value).toBe(0)
      expect(sky.daylightStarGain.value).toBeGreaterThan(0)
    }
    params.set('sky.planetaryAtmo', 1)
    expect(starGains(2).every(gain => gain > 0)).toBe(true)
    params.set('sky.stars', 0)
    sample(800)
    expect(sky.starBrightness.value).toBe(0)
    expect(sky.daylightStarGain.value).toBe(0)
    expect(sky.material).toBe(material)
    expect(material.version).toBe(version)
  } finally {
    env.dispose?.()
    params.applySnapshot(saved)
  }
})
