/**
 * Every Alpine rock batch is drawn once under the cover, an empty one too (#1045).
 *
 * The bug this catches: the production shader probe saw the farthest outcrop distance batch build
 * its picture and both sun cascade depth shaders in view, at a vehicle switch. The cliff shell has
 * more vertex buffers than three lets instanced meshes share a shader graph over (eight, with the
 * instance matrix), so each distance batch builds its own, and a mesh with no instance is not
 * drawn at all (RenderObject.getDrawParameters returns null at instanceCount 0). So a batch that
 * is empty during the covered preparation is first drawn, and built, when the player first sees
 * that far. The boulder and talus levels do share a graph, but only a level that holds a stone
 * is drawn, and the ones that cast a shadow are empty unless a boulder is close.
 *
 * What must stay true, with no renderer and no timing: after prepareCoveredDraw(), every instanced
 * mesh the system can ever draw is on the list the game exposes under the cover and holds at least
 * one instance, at entry and on a quality change; and the next update() puts back what is really in
 * view, so no stray rock is left where the cover lifts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { createWorld, initPhysics } from '../../src/core/physics'
import { qualityProfile } from '../../src/core/quality'
import { updateCurve } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { MarsRocks } from '../../src/world/terrain/MarsRocks'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'

const SEED = 4 // the production probe's world
let data: TerrainData
let sampler: HeightSampler
const previous = qualityProfile.value

beforeAll(async () => {
  await initPhysics()
  applyPlanet('alpine', SEED, { nameSeed: 1, fresh: true })
  data = generateTerrain(SEED, currentTerrainSettings())
  sampler = new HeightSampler(data)
}, 60_000) // one Alpine world, generated once for both profiles
afterAll(() => {
  params.set(qualityProfile.def.id, previous)
  applyPlanet('volcanic', 1, { nameSeed: 0 })
})

/** The instanced meshes under a group that have room for an instance: the ones that can ever be drawn. */
function drawable(root: THREE.Object3D): THREE.InstancedMesh[] {
  const found: THREE.InstancedMesh[] = []
  root.traverse(object => {
    if (object instanceof THREE.InstancedMesh && object.instanceMatrix.count > 0) found.push(object)
  })
  return found
}

/** As the game sees a system (Game.ts): the preparation is optional there, so it is here. */
interface Covered {
  prepareCoveredDraw?(): void
  precompileMeshes(): Iterable<THREE.Mesh>
  precompileQualityMeshes(): Iterable<THREE.Mesh>
  update(): void
}

function expectAllDrawnUnderCover(system: Covered, meshes: THREE.InstancedMesh[]): void {
  expect(meshes.length).toBeGreaterThan(0)
  // The case the probe caught needs a batch with nothing in view. The camera below looks at the sky.
  const empty = meshes.filter(mesh => mesh.count === 0)
  expect(empty.length, 'a batch with nothing in view').toBeGreaterThan(0)
  const lists = { entry: () => system.precompileMeshes(), quality: () => system.precompileQualityMeshes() }
  for (const [view, list] of Object.entries(lists)) {
    system.prepareCoveredDraw?.()
    const exposed = new Set(list())
    for (const mesh of meshes) {
      expect(exposed.has(mesh), `${mesh.name} is on the ${view} list`).toBe(true)
      expect(mesh.count, `${mesh.name} has a piece to draw on ${view}`).toBeGreaterThan(0)
    }
    system.update()
    for (const mesh of empty) expect(mesh.count, `${mesh.name} is empty again after ${view}`).toBe(0)
  }
}

describe.each([['desktop', 2], ['phone', 1]] as const)('Alpine rock under the cover, %s (#1045)', (_name, profile) => {
  it('draws every outcrop batch, talus level and boulder level once, an empty one too', () => {
    params.set(qualityProfile.def.id, profile)
    const world = createWorld(9.81)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 4000)
    const rocks = new MarsRocks(scene, world, sampler, camera, true)
    const cliffs = new TerrainOutcroppings(scene, world, sampler, camera, DEFAULT_OUTCROP_RECIPES, true)
    try {
      // Stand on the ground and look straight up: no distant wall is in view, as at most entries.
      const x = 585, z = -430
      camera.position.set(x, sampler.heightAt(x, z) + 2, z)
      camera.lookAt(x, camera.position.y + 100, z + 0.001)
      camera.updateMatrixWorld()
      updateCurve(camera.position, data.size)
      rocks.update()
      cliffs.refreshVisibility()

      const talus = scene.getObjectByName('granite-talus')
      expect(talus, 'the cliffs drew talus').toBeTruthy()
      // The meadow knobs' own four batches are in the cliffs' group; their scree has a drawer of its own (#1033).
      const scree = scene.getObjectByName('granite-knob-scree')
      expect(scree, 'the knobs drew scree').toBeTruthy()
      expect(drawable(cliffs.group).some(mesh => mesh.name.includes('-variant-')), 'the knob shell has batches').toBe(true)
      expectAllDrawnUnderCover(cliffs, [...drawable(cliffs.group), ...drawable(talus!), ...drawable(scree!)])
      expect(rocks.shoreBoulders, 'the world has shore boulders or erratics').toBeTruthy()
      expectAllDrawnUnderCover(rocks, drawable(rocks.shoreBoulders!.group))
    } finally {
      rocks.dispose()
      cliffs.dispose()
      world.free()
    }
  }, 60_000) // builds the world's cliffs, talus and boulders
})
