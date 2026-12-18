import { expect, it } from 'vitest'
import { Box3, Triangle, Vector3 } from 'three/webgpu'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { featured } from '../../src/world/architecture/featuredBase'
import { groundFeatures } from '../../src/world/architecture/siteGrading'
import { gardenDesign } from '../../src/world/architecture/spaceBaseGardens'
import { buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { settingsForRecipe } from '../../src/world/planetMap'
import { lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { cleanRecipeId } from '../../shared/recipes'

it.each(lobbyOrbitPlanets())('faces a reachable base ramp when dropping into $label', recipe => {
  const biome = cleanRecipeId(recipe.id)!
  const data = generateTerrain(canonicalSeed(biome), { ...settingsForRecipe(recipe), spaceBases: 2 })
  const sampler = new HeightSampler(data)
  const pad = materializationPointOf(sampler)
  const site = data.spaceBases?.[0]
  expect(site?.featured?.design).toBe(featured[biome])
  if (!site?.plan) throw Error('Missing fitted district')
  const { plan, detail, name } = gardenDesign(biome, site.plan)
  expect(name).toBeTruthy()
  const c = Math.cos(site.yaw), s = Math.sin(site.yaw)
  const ground = (x: number, z: number) =>
    sampler.heightAt(site.x + x * c + z * s, site.z - x * s + z * c) - site.y
  const { collider } = buildSpaceBaseGeometry(plan, 1, true, ground, detail)
  expect(collider.guards?.indices.length).toBeGreaterThan(0)

  // Check the actual rotated ramp mouth, including which way the driver faces.
  const dx = Math.sin(pad.heading), dz = Math.cos(pad.heading)
  const entrances = groundFeatures(plan).ramps.map(({ toe: [u, v], dir, halfWidth }) => {
    const x = pad.x - (site.x + u * c + v * s)
    const z = pad.z - (site.z - u * s + v * c)
    return { ahead: x * dx + z * dz, lateral: Math.abs(x * dz - z * dx), halfWidth,
      aligned: (dir[0] * c + dir[1] * s) * dx + (dir[1] * c - dir[0] * s) * dz }
  })
  const mouth = entrances.find(p => p.ahead > 0 && p.lateral < p.halfWidth && p.aligned > 0.99)
  if (!mouth) throw Error('Arrival does not face a ramp')
  // A clear centreline alone misses a guard or support that clips one side.
  const lane = new Box3(new Vector3(-1, 0.35, -2), new Vector3(1, 2.5, mouth.ahead))
  const face = new Triangle()
  for (const mesh of [collider, collider.guards!]) {
    const vertex = (v: Vector3, i: number) => {
      v.fromArray(mesh.vertices, 3 * mesh.indices[i])
      const x = site.x + v.x * c + v.z * s, z = site.z - v.x * s + v.z * c
      v.set((x - pad.x) * dz - (z - pad.z) * dx, site.y + v.y - sampler.heightAt(x, z),
        (pad.x - x) * dx + (pad.z - z) * dz)
    }
    for (let i = 0; i < mesh.indices.length; i += 3) {
      vertex(face.a, i)
      vertex(face.b, i + 1)
      vertex(face.c, i + 2)
      if (lane.intersectsTriangle(face)) throw Error('Base collider crosses the arrival lane')
    }
  }
  for (const side of [-1, 0, 1]) {
    for (let d = -2; d <= mouth.ahead; d++) {
      const height = sampler.heightAt(pad.x - d * dx + side * dz, pad.z - d * dz - side * dx)
      expect(height).toBeGreaterThan(Number(recipe.values['world.lavaAltitude'] ?? 0))
    }
  }
}, 15000)
