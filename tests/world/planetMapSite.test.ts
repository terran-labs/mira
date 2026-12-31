import { Quaternion, Vector3 } from 'three'
import { expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { Galaxy, siteMapRotation, siteObserver } from '../../src/ui/galaxy/Galaxy'
import { paintPlanetMap, settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS, type PlanetRecipe } from '../../src/world/planetRecipes'
import { solarCoordinates } from '../../src/world/sky/skyMath'
import { generateTerrain, landingPasses, passesForWorld, type TerrainData, type TerrainPass } from '../../src/world/terrain/generate'
import { ALPINE_VALLEY_SEED } from '../../src/world/terrain/alpineValley'
import { publicRift } from '../../src/world/planetMapSite'
import { finishRift } from '../../src/world/riftTraffic/plan'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { materializationPointOf } from '../../src/world/terrain/spawn'

// The painter stops making a world once its base stands (#1477, landingPasses). From there on nothing may
// move what the arrival is read from: a pass that writes to it throws here, and the stack names the pass.
const settled: TerrainPass = {
  name: 'settled',
  run(data: TerrainData) {
    const fix = (object: object, ...keys: string[]) => {
      for (const key of keys) Object.defineProperty(object, key, { writable: false, configurable: false })
    }
    const bases = data.spaceBases!
    for (const base of bases) {
      fix(base, 'x', 'z', 'featured')
      if (base.featured) fix(base.featured, 'x', 'z', 'joined')
    }
    Object.freeze(bases)
    fix(data, 'spaceBases', 'layout')
    fix(data.layout, 'spawns')
    Object.freeze(data.layout.spawns)
    fix(data.layout.spawns[0], 'x', 'z')
  },
}

/** The whole world, made with the arrival held fast from the pass where the painter stops. */
function wholeWorld(seed: number, settings: ReturnType<typeof settingsForRecipe>): TerrainData {
  const world = { seed, settings }
  const all = passesForWorld(world), first = landingPasses(world)
  expect(all.slice(0, first.length).map(p => p.name)).toEqual(first.map(p => p.name))
  return generateTerrain(seed, settings, { passes: first.length < all.length ? [...first, settled, ...all.slice(first.length)] : all })
}

function checkLanding(recipe: PlanetRecipe, seed: number, overrides: PlanetRecipe['values'] = {}) {
  const settings = settingsForRecipe({ ...recipe, values: { ...recipe.values, ...overrides } })
  const terrain = recipe.id === 'ares' && seed === canonicalSeed(recipe.id)
    ? generateTerrain(seed, settings) : wholeWorld(seed, settings)
  // The public Rift marker is precomputed. Its reference is the worker's
  // completed road plan, not the older base that occupied the same world.
  if (recipe.id === 'ares' && seed === canonicalSeed(recipe.id)) {
    sealSeam(terrain)
    applyRealHoleOpenings(terrain)
    finishRift(terrain, Number(recipe.values['world.lavaAltitude']))
    const landing = terrain.riftStart!, town = terrain.riftTraffic!.town
    expect([landing.x, landing.z]).toEqual(publicRift.landing)
    expect([town.x, town.z]).toEqual(publicRift.town)
  }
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

it.each(PLANETS)('$label has the same landing when a player rolls another seed', recipe => {
  checkLanding(recipe, 1)
})

it('stops early for every world but the old Alpine, whose route is laid last', () => {
  for (const recipe of PLANETS) {
    const world = { seed: 1, settings: settingsForRecipe(recipe) }
    expect(landingPasses(world).at(-1)?.name, recipe.id).toBe('spaceBases')
  }
  const old = settingsForRecipe(PLANETS.find(p => p.id === 'alpine')!)
  const world = { seed: ALPINE_VALLEY_SEED, settings: { ...old, alpineAscent: 1, alpineRelief: 0 } }
  expect(landingPasses(world)).toHaveLength(passesForWorld(world).length)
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
