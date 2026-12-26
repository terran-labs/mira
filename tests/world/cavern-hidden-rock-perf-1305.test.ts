import { beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { createWorld, initPhysics } from '../../src/core/physics'
import { qualityProfile } from '../../src/core/quality'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { Caverns, nearVoxel } from '../../src/world/terrain/caves/Caverns'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { generateTerrain } from '../../src/world/terrain/generate'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'

beforeAll(initPhysics)

it('skips offscreen cave draws on a phone and restores both portals on a stationary turn', () => {
  const data = generateTerrain(526290, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  const c = data.caverns!.find(c => c.through)!
  data.caverns = [c]
  const camera = new THREE.PerspectiveCamera(60, 390 / 844)
  const world = createWorld(9.81)
  const previous = qualityProfile.value
  params.set(qualityProfile.def.id, 1)
  const look = createTerrainMaterial()
  const rock = createCaveRock(look)
  const clip = new THREE.MeshStandardNodeMaterial()
  const caves = new Caverns(new THREE.Scene(), world, new HeightSampler(data), camera, look, rock, false, false, () => clip)
  try {
    const meshes = [...caves.precompileMeshes()]
    const near = meshes.find(m => m.name === `cavern-rock-${nearVoxel(c)}m`)!
    const ground = meshes.find(m => m.name === `cavern-ground-${nearVoxel(c)}m`)!
    for (const m of meshes.filter(m => m.name.startsWith('cavern-rock-'))) expect(m.castShadow).toBe(false)
    const collider = world.colliders.getAll()[0]
    expect(collider).toBeDefined()

    // Approach either end one tile over. A turn alone must restore detail, even with no translation.
    for (const sign of [1, -1]) {
      const s = sign === 1 ? 0 : c.length
      const x = c.x + data.size + s * c.dirX, z = c.z + s * c.dirZ
      const y = (sign === 1 ? c.y : c.exitY!) + 2
      camera.position.set(x - sign * c.dirX * 80, y, z - sign * c.dirZ * 80)
      camera.lookAt(x - sign * c.dirX * 100, y, z - sign * c.dirZ * 100)
      caves.afterCamera()
      expect(caves.interiorVisible(c)).toBe(false)
      expect(ground.visible).toBe(false)
      camera.lookAt(x, y, z)
      caves.afterCamera()
      expect(caves.interiorVisible(c)).toBe(true)
      expect(near.visible && ground.visible).toBe(true)
      expect(near.position.x).toBeCloseTo(c.centreX + data.size)
      camera.position.set(x, y, z)
      camera.lookAt(x - sign * c.dirX, y, z - sign * c.dirZ)
      caves.afterCamera()
      expect(near.visible).toBe(true)
    }
    expect(world.colliders.getAll()[0]).toBe(collider)
  } finally {
    caves.dispose()
    clip.dispose()
    rock.dispose()
    look.dispose()
    world.free()
    params.set(qualityProfile.def.id, previous)
  }
})
