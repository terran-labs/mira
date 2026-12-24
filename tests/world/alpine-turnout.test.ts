import { expect, it } from 'vitest'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { alpineTurnout, alpineTurnoutPass } from '../../src/world/terrain/alpineTurnout'
import { ALPINE_VALLEY_SEED, alpineValleyRoute } from '../../src/world/terrain/alpineValley'
import { defaultPasses, generateTerrain } from '../../src/world/terrain/generate'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { createTerrainCollider } from '../../src/world/terrain/collider'

it('adds turnout ground with matching collider heights without shifting the climb or outlet terrain', async () => {
  const alpine = PLANETS.find(planet => planet.id === 'alpine')!
  const settings = { ...settingsForRecipe(alpine), alpineGranite: 1, alpineIceLine: 1, alpineValleyPilot: 1 }
  const original = generateTerrain(ALPINE_VALLEY_SEED, settings, {
    passes: defaultPasses().filter(pass => pass !== alpineTurnoutPass),
  })
  const turnout = generateTerrain(ALPINE_VALLEY_SEED, settings)
  const before = new HeightSampler(original)
  const after = new HeightSampler(turnout)
  expect(after.heightAt(alpineTurnout.x, alpineTurnout.z)).toBeGreaterThan(before.heightAt(alpineTurnout.x, alpineTurnout.z))
  expect(turnout.lava).toEqual(original.lava)
  expect(turnout.caverns).toEqual(original.caverns)

  const cave = turnout.caverns?.find(placement => placement.outletPilot)!
  expect(cave).toBeDefined()
  const { cell, resolution, size } = turnout
  for (let i = 0; i < turnout.heights.length; i++) {
    if (turnout.heights[i] === original.heights[i]) continue
    const x = (i % resolution) * cell - size * 0.5
    const z = Math.floor(i / resolution) * cell - size * 0.5
    // A bilinear sample in the protected ground can use its neighbouring vertices.
    expect(Math.hypot(x - cave.centreX, z - cave.centreZ)).toBeGreaterThan(alpineTurnout.outletGuard + cell * Math.SQRT2)
  }

  const route = alpineValleyRoute(turnout)
  expect(route).toEqual(alpineValleyRoute(original))
  for (const { x, z } of route) expect(after.heightAt(x, z)).toBe(before.heightAt(x, z))
  const width = turnout.roads.find(road => road.kind === 'volcano')!.width
  // Every point of the route, not a numbered stretch of it: the route's numbering follows where
  // it starts, which #1009 moved onto the foot ring for the pilot alone, and the turnout may
  // not lift a shoulder anywhere along it.
  for (let i = 1; i < route.length - 1; i++) {
    const { x, z } = route[i]
    const dx = route[i + 1].x - route[i - 1].x
    const dz = route[i + 1].z - route[i - 1].z
    const length = Math.hypot(dx, dz)
    for (const side of [-0.5, 0.5]) {
      const shoulderX = x + dz / length * width * side
      const shoulderZ = z - dx / length * width * side
      expect(after.heightAt(shoulderX, shoulderZ)).toBe(before.heightAt(shoulderX, shoulderZ))
    }
  }

  await initPhysics()
  const world = createWorld(9.81)
  try {
    const { x, z } = alpineTurnout
    createTerrainCollider(world, turnout, x, z)
    world.step()
    for (const dx of [-cell, 0, cell]) {
      for (const dz of [-cell, 0, cell]) {
        const wx = x + dx
        const wz = z + dz
        const y = after.heightAt(wx, wz)
        const hit = world.castRay(new RAPIER.Ray({ x: wx, y: y + 12, z: wz }, { x: 0, y: -1, z: 0 }), 24, true)
        expect(hit).not.toBeNull()
        expect(hit!.timeOfImpact).toBeCloseTo(12, 3)
      }
    }
  } finally {
    world.free()
  }
})
