import { expect, it } from 'vitest'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { SPAWN_FLAT_RADIUS } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { LONG_SWEEPS, sweepName } from '../longSweeps'
import type { RoadPoint } from '../../src/world/terrain/roads'

// On the smallest Archipelago tile a descending stream crosses the foot road.
const archipelago = PLANETS.find(recipe => recipe.id === 'archipelago')!
const alpine = PLANETS.find(recipe => recipe.id === 'alpine')!
const cases = [
  ...PLANETS.map(recipe => ({ recipe, seed: 417, size: undefined })),
  { recipe: archipelago, seed: 19, size: 1024 },
  { recipe: alpine, seed: 19, size: 1024 },
  { recipe: alpine, seed: 373048, size: undefined },
]
// The three named worlds block a beta; every recipe at seed 417 runs with the long sweeps (#1103).
const named = cases.slice(PLANETS.length), everyRecipe = cases.slice(0, PLANETS.length)

for (const [run, list] of [[true, named], [LONG_SWEEPS, everyRecipe]] as [boolean, typeof cases][]) it.runIf(run).each(list)(sweepName(list === everyRecipe, '$recipe.id.$seed has a continuous climb from the deck to an open summit overlook'), async ({ recipe, seed, size }) => {
  const settings = { ...settingsForRecipe(recipe), massifStyle: 1, caves: 1, riverSeating: 1, macroShapes: 1, alpineGranite: recipe === alpine ? 1 : 0 }
  const terrain = sharedTerrain(seed, settings, { size })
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
  const caverns = terrain.caverns ?? []
  await initPhysics()
  const world = createWorld(9.81)
  try {
    for (const cavern of caverns) {
      expect(Number.isFinite(cavern.y)).toBe(true)
      expect(cavern.ground.heights.every(Number.isFinite)).toBe(true)
      expect(cavern.portal).toBeGreaterThan(0)
      createTerrainCollider(world, terrain, cavern.centreX, cavern.centreZ)
      const { collider } = buildCavernVolume(terrain, cavern)
      world.createCollider(RAPIER.ColliderDesc.trimesh(collider.vertices, collider.indices)
        .setTranslation(cavern.centreX, 0, cavern.centreZ))
    }
    world.step()

    function roadHeight(point: RoadPoint): number {
      const { x, z } = point
      const bed = sampler.heightAt(x, z)
      const ix = (x + terrain.size * 0.5) / terrain.cell
      const iz = (z + terrain.size * 0.5) / terrain.cell
      const overCavern = caverns.some(({ ground }) =>
        ix >= ground.ix0 - 1 && ix <= ground.ix0 + ground.nx && iz >= ground.iz0 - 1 && iz <= ground.iz0 + ground.nz)
      if (!overCavern) return bed

      // At the road over an enclosed outlet, the heightfield contains the lower bore.
      // The highest hit across the heightfield and the separate cavern mesh supports the vehicle.
      const from = Math.max(point.y, bed) + 40
      const hit = world.castRay(new RAPIER.Ray({ x, y: from, z }, { x: 0, y: -1, z: 0 }), 150, true)
      expect(hit, `road surface at ${x}, ${z}`).not.toBeNull()
      return from - hit!.timeOfImpact
    }

    const cap = Math.tan(15 * Math.PI / 180)
    for (const road of terrain.roads) {
      const heights = road.points.map(roadHeight)
      let worst = 0
      for (let i = 2; i < road.points.length; i++) {
        const a = road.points[i - 2], b = road.points[i]
        const distance = Math.hypot(b.x - a.x, b.z - a.z)
        if (distance < 0.01) continue
        worst = Math.max(worst, Math.abs(heights[i] - heights[i - 2]) / distance)
      }
      expect(worst, road.kind + ' road grade').toBeLessThan(cap)
    }
  } finally {
    world.free()
  }
})
