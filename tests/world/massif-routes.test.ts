import { expect, it } from 'vitest'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain, SPAWN_FLAT_RADIUS } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'

// On the smallest Archipelago tile a descending stream crosses the foot road.
const archipelago = PLANETS.find(recipe => recipe.id === 'archipelago')!
const alpine = PLANETS.find(recipe => recipe.id === 'alpine')!
const cases = [
  ...PLANETS.map(recipe => ({ recipe, seed: 417, size: undefined })),
  { recipe: archipelago, seed: 19, size: 1024 },
  { recipe: alpine, seed: 19, size: 1024 },
  { recipe: alpine, seed: 373048, size: undefined },
]

it.each(cases)('$recipe.id.$seed has a continuous climb from the deck to an open summit overlook', ({ recipe, seed, size }) => {
  const settings = { ...settingsForRecipe(recipe), massifStyle: 1, caves: 1, riverSeating: 1, macroShapes: 1, alpineGranite: recipe === alpine ? 1 : 0 }
  const terrain = generateTerrain(seed, settings, { size })
  console.log(recipe.id, 'generation ms', Math.round(Object.values(terrain.timings).reduce((a, b) => a + b, 0)))
  const sampler = new HeightSampler(terrain)
  expect(terrain.heights.every(Number.isFinite)).toBe(true)
  const pad = terrain.layout.spawns[0]
  expect(sampler.normalAt(pad.x, pad.z, { x: 0, y: 0, z: 0 }).y).toBeGreaterThan(0.99)
  const climb = terrain.roads.find(road => road.kind === 'volcano')!
  const overlook = terrain.roads.find(road => road.kind === 'rim')!
  expect(overlook.closed).toBe(false)
  const start = climb.points[0]
  const end = climb.points[climb.points.length - 1]
  expect(Math.hypot(start.x - pad.x, start.z - pad.z)).toBeLessThan(SPAWN_FLAT_RADIUS)
  expect(overlook.points.some(p => Math.hypot(end.x - p.x, end.y - p.y, end.z - p.z) < 1)).toBe(true)
  expect(end.y).toBeGreaterThan(start.y)
  // Check the ground the wheels hit, including where rivers or caves have modified it.
  const cap = Math.tan(15 * Math.PI / 180)
  for (const road of terrain.roads) {
    let worst = 0
    for (let i = 2; i < road.points.length; i++) {
      const a = road.points[i - 2], b = road.points[i]
      const distance = Math.hypot(b.x - a.x, b.z - a.z)
      if (distance < 0.01) continue
      worst = Math.max(worst, Math.abs(sampler.heightAt(b.x, b.z) - sampler.heightAt(a.x, a.z)) / distance)
    }
    expect(worst, road.kind + ' road grade').toBeLessThan(cap)
  }
  for (const cavern of terrain.caverns ?? []) {
    expect(Number.isFinite(cavern.y)).toBe(true)
    expect(cavern.ground.heights.every(Number.isFinite)).toBe(true)
    expect(cavern.portal).toBeGreaterThan(0)
  }
})
