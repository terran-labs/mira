import { beforeAll, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { initPhysics, loopSurfaces, RAPIER } from '../../src/core/physics'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry, removeSpaceBaseCollider } from '../../src/world/architecture/meshBuilder'
import { lunarCircuit, offset } from '../../src/world/architecture/lunarCircuit'
import { periluneDetail, periluneSite } from '../../src/world/architecture/perilune'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS, planetById } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'

beforeAll(initPhysics)

it('keeps the aerodrome exclusive to the Moon, including when old planet links are opened', () => {
  for (const planet of PLANETS) {
    if (planet.id === 'moon') continue
    expect(periluneSite({ data: { settings: settingsForRecipe(planet) } } as HeightSampler)).toBeUndefined()
  }
})

it('keeps the same road under the wheels through both banks, the inversion and the jump lips', () => {
  const sampler = new HeightSampler(generateTerrain(canonicalSeed('moon'), settingsForRecipe(planetById('moon')!)))
  const site = periluneSite(sampler)!
  expect(site).toBeDefined()
  const ground = (x: number, z: number) => sampler.heightAt(site.x+x, site.z+z)-site.y
  const detail = periluneDetail(ground)
  const world = new RAPIER.World({ x: 0, y: -1.62, z: 0 })
  try {
    const built = buildSpaceBaseGeometry(site.plan!, 1, true, ground, detail)
    const deck = attachSpaceBaseCollider(world, built)
    world.step()
    const origin = { x: 0, y: 0, z: 0 }, dir = { x: 0, y: 0, z: 0 }
    const ray = new RAPIER.Ray(origin, dir)
    for (const { rows, id } of lunarCircuit(ground)) {
      for (let i = 1; i < rows.length-1; i++) {
        const row = rows[i]
        const [x, y, z] = offset(row, 0, 0.7)
        ray.origin.x = x; ray.origin.y = y; ray.origin.z = z
        ray.dir.x = -row.up[0]; ray.dir.y = -row.up[1]; ray.dir.z = -row.up[2]
        const hit = world.castRayAndGetNormal(ray, 1, true)
        if (!hit || Math.abs(hit.timeOfImpact-0.7) > 0.03) throw Error('Broken road on ' + id + ' at ' + i)
        if (id === 'loop') {
          expect(loopSurfaces.has(hit.collider)).toBe(true)
          const n = hit.normal
          expect(n.x*row.up[0] + n.y*row.up[1] + n.z*row.up[2]).toBeGreaterThan(0.99)
        }
      }
    }
    removeSpaceBaseCollider(world, deck)
    expect(world.colliders.len()).toBe(0)
  } finally {
    world.free()
  }
})
