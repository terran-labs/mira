import { afterEach, beforeAll, expect, it } from 'vitest'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { centreline, floorAt, groundBefore, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { generateTerrain } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { waterRiverLines } from '../../src/world/water/falls'

beforeAll(initPhysics)
afterEach(() => applyPlanet('volcanic', 1))

it('cuts one covered, wet and passable outlet into the surveyed Alpine face', () => {
  applyPlanet('alpine', 373048)
  const data = generateTerrain(373048, currentTerrainSettings())
  const cave = data.caverns?.find(c => c.outletPilot)
  expect((data.caverns ?? []).length).toBeGreaterThanOrEqual(1)
  expect(data.caverns![0].outletPilot).toBe(true)
  expect((data.caverns ?? []).filter(c => c.outletPilot)).toHaveLength(1)
  expect(cave).toBeDefined()
  if (!cave) return
  const ground = new HeightSampler(data)
  // The former excavation ring lowered this existing road shoulder outside the bore.
  const shoulder = { x: 179.926, z: -188.826 }
  expect(ground.heightAt(shoulder.x, shoulder.z)).toBeCloseTo(
    groundBefore(cave, data.cell, data.size / 2, shoulder.x, shoulder.z), 2)
  const volume = buildCavernVolume(data, cave)
  expect(volume.collider.indices.length).toBeGreaterThan(0)
  const physics = createWorld(9.81)
  try {
    physics.createCollider(RAPIER.ColliderDesc.trimesh(volume.collider.vertices, volume.collider.indices)
      .setTranslation(cave.centreX, 0, cave.centreZ))
    physics.step()
    const roof = physics.castRay(new RAPIER.Ray({ x: 205.5, y: 270, z: -203.6 }, { x: 0, y: -1, z: 0 }), 60, true)
    expect(roof).not.toBeNull()
    expect(270 - roof!.timeOfImpact).toBeCloseTo(groundBefore(cave, data.cell, data.size / 2, 205.5, -203.6), 0)
  } finally {
    physics.free()
  }
  const lines = waterRiverLines(data, ground, 0)
  const point = { x: 0, z: 0 }
  const floor = (x: number, z: number) => ground.heightAt(x, z)
  for (let s = 2; s <= cave.length; s += 2) {
    toWorld(cave, s, centreline(cave, s), point)
    const bed = floor(point.x, point.z)
    expect(bed).toBeCloseTo(floorAt(cave, s), 0)
    expect(lavaSurfaceAt(data.lava, point.x, point.z, 0, lines, bed)).toBeGreaterThan(bed)
    if (s > 8) expect(groundBefore(cave, data.cell, data.size / 2, point.x, point.z) - bed).toBeGreaterThan(cave.tunnelHeight)
  }

  applyPlanet('alpine', 417)
  expect(generateTerrain(417, currentTerrainSettings()).caverns?.some(c => c.outletPilot)).toBe(false)
})
