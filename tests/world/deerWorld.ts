import { onTestFinished } from 'vitest'
import { PerspectiveCamera, Scene } from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { wrapDelta } from '../../shared/wrap'
import { createWorld, initPhysics } from '../../src/core/physics'
import { LakeFloorScenery } from '../../src/world/terrain/LakeFloorScenery'
import { MarsRocks } from '../../src/world/terrain/MarsRocks'
import { SceneryOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { usesGlacialBasinPasses } from '../../src/world/terrain/worldTraits'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { type FaunaFrame, multiLakeFaunaFrame, padKeepOut } from '../../src/world/creatures/worldFauna/species'
import { sharedTerrain } from './sharedTerrain'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'

// The forest alone leaves clear banks where the game draws rocks or a beaver lodge.
export async function deerWorld(seed: number) {
  await initPhysics()
  const alpine = planetById('alpine')!
  const settings = settingsForRecipe({ ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS } })
  const terrain = sharedTerrain(seed, settings)
  const sampler = new HeightSampler(terrain)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const frame: FaunaFrame = usesGlacialBasinPasses(terrain) ? sierraBasinFrame(terrain) : multiLakeFaunaFrame(terrain, sampler)
  const pad = padKeepOut(frame)
  const trees = forestOccupancy(terrain)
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
  const solid = new SceneryOccupancy(terrain.size)
  for (const set of [rocks, cliffs, floor]) for (const { x, z, radius } of set.obstacles()) {
    solid.register({ x, z, radius, clearance: 0, category: 'rock' })
  }
  const open = (x: number, z: number, r: number) => !trees.overlaps(x, z, r) && !solid.overlaps(x, z, r)
  const clear = (x: number, z: number, r: number) =>
    Math.hypot(wrapDelta(x, pad.x, terrain.size), wrapDelta(z, pad.z, terrain.size)) > pad.radius + r && open(x, z, r)
  const lake = floor.habitat()
  const water = lake?.waterY ?? frame.waterY ?? 0
  return { frame, ground, water, lake, open, size: terrain.size, world: { seed, ground, water, clear } }
}

/** The deer and the small animals of that valley as the game makes them, on a lake with a small wave on it. */
export function valleyAnimals(game: Game, { ground, water, world, frame, lake, size }: Awaited<ReturnType<typeof deerWorld>>) {
  return createAlpineFauna(game, ground, () => water + .04, true, world.clear, frame, undefined, lake, size)
}
