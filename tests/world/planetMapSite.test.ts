import { Quaternion, Vector3 } from 'three'
import { expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { Galaxy, siteMapRotation, siteObserver } from '../../src/ui/galaxy/Galaxy'
import { paintPlanetMap, settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS, type PlanetRecipe } from '../../src/world/planetRecipes'
import { solarCoordinates } from '../../src/world/sky/skyMath'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { materializationPointOf } from '../../src/world/terrain/spawn'

function checkLanding(recipe: PlanetRecipe, seed: number, overrides: PlanetRecipe['values'] = {}) {
  const settings = settingsForRecipe({ ...recipe, values: { ...recipe.values, ...overrides } })
  const terrain = generateTerrain(seed, settings)
  const { x, z } = materializationPointOf(new HeightSampler(terrain))
  const { site } = paintPlanetMap(recipe.id, seed, 64, 32, overrides)
  const metres = terrain.size / Math.PI
  expect(Math.atan2(site[0], site[2]) * metres).toBeCloseTo(x, 6)
  expect(-Math.asin(site[1]) * metres).toBeCloseTo(z, 6)

  // The camera flies to the landed sky coordinates. The shader must rotate
  // that exact normal onto the glowing pixel in the painted map.
  const observer = { longitude: 0, latitude: 0 }
  solarCoordinates(x, z, terrain.size, 1, 30, observer)
  const { longitude, latitude } = siteObserver(site, 1, 30)
  expect(longitude).toBeCloseTo(observer.longitude, 10)
  expect(latitude).toBeCloseTo(observer.latitude, 10)
  const normal = new Vector3().setFromSphericalCoords(1, Math.PI / 2 - latitude, longitude)
  normal.applyQuaternion(new Quaternion().fromArray(siteMapRotation(site, 1, 30)))
  expect(normal.distanceTo(new Vector3(...site))).toBeLessThan(1e-10)
  return terrain
}

it.each(PLANETS)('$label marks the full-resolution landing on its globe', recipe => {
  checkLanding(recipe, canonicalSeed(recipe.id))
})

it('keeps the ordinary pad when the same planet has no base', () => {
  const fire = PLANETS.find(p => p.id === 'volcanic')!
  const terrain = checkLanding(fire, canonicalSeed(fire.id), { 'world.spaceBases': 0 })
  expect(terrain.spaceBases).toHaveLength(0)
})

it('uses the new landing when a player rolls another seed', () => {
  checkLanding(PLANETS.find(p => p.id === 'volcanic')!, 1)
})

it('respects the terrain revision of a fresh Sierra world', () => {
  checkLanding(PLANETS.find(p => p.id === 'alpine')!, canonicalSeed('alpine'), ALPINE_SIERRA_SETTINGS)
})

it('does not snap to a custom landing when the worker replies during a dive', () => {
  const world = { id: 'custom', recipe: 'volcanic', seed: 1, overrides: { 'sun.spatialScale': 1, 'sun.tilt': 30 } }
  const g = Object.assign(Object.create(Galaxy.prototype), {
    flight: { start: 0, duration: 2400 }, present: { now: 900 }, maps: new Map(),
  })
  const before = g.landingObserver(world)
  const site = [0.6, 0, 0.8]
  g.maps.set(g.mapKey(world, [512, 256]), { site })
  expect(g.landingObserver(world)).toEqual(before)
  g.present.now = 2400
  expect(g.landingObserver(world)).toEqual(siteObserver(site, 1, 30))
})
