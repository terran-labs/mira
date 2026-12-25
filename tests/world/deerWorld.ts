import { onTestFinished } from 'vitest'
import { PerspectiveCamera, Scene } from 'three/webgpu'
import { wrapDelta } from '../../shared/wrap'
import { createWorld, initPhysics } from '../../src/core/physics'
import { LakeFloorScenery } from '../../src/world/terrain/LakeFloorScenery'
import { MarsRocks } from '../../src/world/terrain/MarsRocks'
import { openGround } from '../../src/world/terrain/openGround'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'
import { sierraWorld } from './sierraWorlds'

// A different rock margin or a missing lodge changes which bank the herd can approach.
// Use the same obstacles as ProceduralTerrain, including the full footprint of a cliff.
export async function deerWorld(seed: number, revision: number) {
  await initPhysics()
  const source = sierraWorld(seed, revision)
  const { terrain, sampler, pad } = source
  const physics = createWorld(9.81), scene = new Scene(), camera = new PerspectiveCamera()
  const rocks = new MarsRocks(scene, physics, sampler, camera, true)
  const cliffs = new TerrainOutcroppings(scene, physics, sampler, camera, DEFAULT_OUTCROP_RECIPES, true)
  const floor = new LakeFloorScenery(scene, physics, sampler, camera)
  onTestFinished(() => {
    floor.dispose()
    cliffs.dispose()
    rocks.dispose()
    physics.free()
  })
  const clear = openGround(terrain, [rocks, cliffs, floor])
  source.world.clear = (x, z, r) => Math.hypot(wrapDelta(x, pad.x, terrain.size), wrapDelta(z, pad.z, terrain.size)) > pad.radius + r && clear(x, z, r)
  return source
}
