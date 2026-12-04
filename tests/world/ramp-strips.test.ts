import { MeshBasicMaterial } from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { wrapCoord } from '../../shared/wrap'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planets'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { createTerrainMeshes } from '../../src/world/terrain/mesh'
import { sealSeam } from '../../src/world/terrain/sampler'

beforeAll(initPhysics)

// Players opening an existing seed without opting in must land on the same terrain.
it.each([
  ['alpine', 1690564581],
  ['archipelago', 3727767990],
  ['desert', 2455348267],
  ['badlands', 2346566031],
] as const)('keeps the existing %s seed 1 world with ramp strips off', (planet, checksum) => {
  const settings = settingsForRecipe(planetById(planet)!)
  expect(settings.rampStrips).toBe(0)
  const data = generateTerrain(1, settings)
  sealSeam(data)
  expect(terrainChecksum(data)).toBe(checksum)
})

it('gives a driver solid ground at the visible height across the prototype ramp roads', () => {
  const settings = settingsForRecipe(planetById('desert')!)
  const data = generateTerrain(1, { ...settings, rampStrips: 1 })
  sealSeam(data)
  expect(data.heights.every(Number.isFinite)).toBe(true)
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const material = new MeshBasicMaterial()
  const meshes = createTerrainMeshes(data, material)
  try {
    createTerrainCollider(world, data)
    world.step()
    const roads = data.roads.filter(road => road.kind === 'ramp')
    expect(roads.length).toBeGreaterThan(0)
    for (const road of roads) {
      for (let i = 1; i < road.points.length; i++) {
        const p = road.points[i - 1], q = road.points[i]
        const dx = q.x - p.x, dz = q.z - p.z
        const length = Math.hypot(dx, dz)
        if (!length) continue
        for (const side of [-road.width / 3, 0, road.width / 3]) {
          const x = wrapCoord(p.x + dx * 0.5 + dz * side / length, data.size)
          const z = wrapCoord(p.z + dz * 0.5 - dx * side / length, data.size)
          const y = meshes.heightAt(x, z)
          const ray = new RAPIER.Ray({ x, y: y + 8, z }, { x: 0, y: -1, z: 0 })
          const hit = world.castRay(ray, 16, true)
          expect(hit?.timeOfImpact).toBeCloseTo(8, 2)
        }
      }
    }
  } finally {
    meshes.dispose()
    material.dispose()
    world.free()
  }
})
