/**
 * Scenery that a rebuild throws away is freed through retire() and never directly (#1058).
 *
 * The bug this catches: a kind of scenery that disposes its old meshes itself. The covered preparation plants
 * stand-ins to build the shaders early, then the world's own are planted. Disposed in that swap, the stand-ins
 * took the shaders with them, and the player watched the first stones build them again.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type RAPIER from '@dimforge/rapier3d-compat'
import { params } from '../../shared/params'
import { createWorld, initPhysics } from '../../src/core/physics'
import { RETIRE_FRAMES, clearRetired, freeRetired } from '../../src/core/retire'
import { applyPlanet } from '../../src/world/planets'
import { BenthicReef } from '../../src/world/terrain/BenthicReef'
import { Grottos } from '../../src/world/terrain/Grottos'
import { LakeFloorScenery } from '../../src/world/terrain/LakeFloorScenery'
import { MarsRocks } from '../../src/world/terrain/MarsRocks'
import { SeabedLife } from '../../src/world/terrain/SeabedLife'
import { SucculentGroves } from '../../src/world/terrain/SucculentGroves'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'
import { GlacialFlora } from '../../src/world/terrain/glacialFlora/GlacialFlora'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Trees } from '../../src/world/terrain/trees'
import { sharedTerrain } from './sharedTerrain'

/** The part of a kind this reads. Some keep their group private. */
interface Scenery { readonly group: THREE.Group; rebuild(): void; dispose(): void }
interface Place { scene: THREE.Scene; world: RAPIER.World; ground: HeightSampler; camera: THREE.PerspectiveCamera }

/** Each kind of scenery on a world that plants it. A kind added here must plant something, or its row fails. */
const KINDS: [string, string, number, (p: Place) => unknown][] = [
  ['reefs', 'archipelago', 17, p => new BenthicReef(p.scene, p.world, p.ground)],
  ['seabed life', 'archipelago', 17, p => new SeabedLife(p.scene, p.ground, p.camera)],
  ['grottos', 'swamp', 562949, p => new Grottos(p.scene, p.world, p.ground, undefined, () => 0, (x, z) => p.ground.heightAt(x, z) < 0)],
  ['succulent groves', 'swamp', 562949, p => new SucculentGroves(p.scene, undefined, p.ground, p.camera, () => 0, (x, z) => p.ground.heightAt(x, z) <= 0)],
  ['Mars rocks', 'ares', 4, p => new MarsRocks(p.scene, p.world, p.ground, p.camera)],
  ['trees', 'alpine', 4, p => new Trees(p.scene, p.ground, p.camera, p.world)],
  ['rock outcrops', 'alpine', 4, p => new TerrainOutcroppings(p.scene, p.world, p.ground, p.camera, DEFAULT_OUTCROP_RECIPES)],
  ['sunken logs', 'alpine', 4, p => new LakeFloorScenery(p.scene, p.world, p.ground, p.camera)],
  ['glacial plants', 'ice', 1, p => new GlacialFlora(p.scene, p.ground, p.camera)],
]

const grottosBefore = params.get('world.grottos')?.value
beforeAll(initPhysics)
afterAll(() => {
  if (grottosBefore !== undefined) params.set('world.grottos', grottosBefore)
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  clearRetired()
})

describe('scenery planted again', () => {
  it.each(KINDS)('%s wait for their replacements before they are freed', (_name, planet, seed, plant) => {
    applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
    params.set('world.grottos', 1)
    clearRetired()
    const world = createWorld(9.81)
    const place: Place = {
      scene: new THREE.Scene(), world, ground: new HeightSampler(sharedTerrain(seed, currentTerrainSettings())), camera: new THREE.PerspectiveCamera(),
    }
    const scenery = plant(place) as Scenery
    try {
      const old: THREE.InstancedMesh[] = []
      const collect = (o: THREE.Object3D): void => {
        if (o.name === 'Alpine conifers') return // a forest of its own, freed whole (coniferForest.ts)
        if (o instanceof THREE.InstancedMesh) old.push(o)
        o.children.forEach(collect)
      }
      collect(scenery.group)
      const freed = new Set<THREE.InstancedMesh>()
      for (const mesh of old) mesh.addEventListener('dispose', () => { freed.add(mesh) })
      scenery.rebuild()
      const inScene = (o: THREE.Object3D | null): boolean => o !== null && (o === place.scene || inScene(o.parent))
      const dropped = old.filter(mesh => !inScene(mesh))
      expect(dropped.length, 'the world plants some, and a rebuild replaces them').toBeGreaterThan(0)
      expect(dropped.filter(mesh => freed.has(mesh)).map(mesh => mesh.name), 'freed before a replacement could draw').toEqual([])
      // Nothing else holds them: a few drawn frames later they are gone, so a long visit does not fill memory.
      for (let i = 0; i < RETIRE_FRAMES; i++) freeRetired({})
      expect(dropped.filter(mesh => !freed.has(mesh)).map(mesh => mesh.name), 'never freed').toEqual([])
    } finally {
      scenery.dispose()
      world.free()
    }
  }, 60_000) // builds the world the kind lives on
})
