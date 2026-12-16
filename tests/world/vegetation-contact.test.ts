/**
 * Every plant the world grows that stands taller than grass or a small flower meets a vehicle:
 * a solid collider on a rigid trunk or stony coral, or a stalk that bends and pushes back
 * (issue 533; the owner's rule: "grass and small flowers may pass through; every taller
 * vegetation everywhere must interact physically").
 *
 * The bug this catches: a new or changed species (a tree, a bush, a reef kind, a sea plant) that a
 * vehicle drives straight through, its stalk standing up inside the cabin, as the sea fronds and
 * the glowing anemone crowns did under an Omega at -60 m on Archipelago.
 *
 * The species come from the code's own tables (the forest's SPECIES, every reef kind a sea grows,
 * the seabed's layout and the ground cover's looks), and the contact from the predicates the
 * runtime plants colliders and springs by, so a species added to any of them is checked here.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { createWorld, initPhysics } from '../../src/core/physics'
import { PlaceholderVehicle } from '../../src/vehicles/Vehicle'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet } from '../../src/world/planets'
import { SPECIES } from '../../src/world/terrain/forest'
import { FLORA } from '../../src/world/terrain/flora'
import { MAX_PLANT_HEIGHT } from '../../src/world/terrain/groundcover'
import { collectGroundCoverVehicles } from '../../src/world/terrain/ProceduralTerrain'
import { TREE_MINERALS, treeContact, treeShape } from '../../src/world/terrain/trees'
import { benthicSoft, benthicSolid, reefKindsGrown } from '../../src/world/terrain/benthic'
import { REEF_KIND, REEF_KIND_HEIGHT, reefKindFamily } from '../../src/world/terrain/reefShapes'
import { SceneryCatalog } from '../../src/world/terrain/sceneryCatalog'
import { SeabedLife } from '../../src/world/terrain/SeabedLife'
import { SHAFT_KINDS } from '../../src/world/terrain/seaShaft'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { scenerySpringPhysics, waterPlantWake, waterShaftContact } from '../../shared/previewParams'
import { sharedTerrain } from './sharedTerrain'

/** Metres: grass and small flowers stand under this and may be passed through. */
const PASS_THROUGH_TALLEST = 1
/** The most any reef formation is scaled up in a layout (buildBenthicLayout's widest size roll). */
const REEF_MOST_SCALE = 2.4

afterAll(() => applyPlanet('volcanic', 1))

it('keeps a drawn but detached guest out of groundcover contacts', async () => {
  await initPhysics()
  const world = createWorld(9.81)
  const scene = new THREE.Scene()
  const otherScene = new THREE.Scene()
  const terrain: Terrain = {
    size: 200,
    heightAt: () => 0,
    normalAt: (_x, _z, out) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new THREE.Vector3(), heading: 0 }),
    dispose() {},
  }
  const game = { world, scene } as Game
  const live = new PlaceholderVehicle(game, terrain, new THREE.Vector3())
  const guest = new PlaceholderVehicle(game, terrain, new THREE.Vector3(5, 0, 0))
  const elsewhere = new PlaceholderVehicle({ world, scene: otherScene } as Game, terrain, new THREE.Vector3())
  const contacts: THREE.Object3D[] = []
  guest.isLocal = false
  try {
    expect(collectGroundCoverVehicles(scene, contacts).map(object => object.id)).toEqual([live.object.id, guest.object.id])
    const heat = guest.object.userData.vehicleHeat
    guest.detach()

    expect(guest.object.parent).toBe(scene)
    expect(guest.object.userData.vehicleHeat).toBe(heat)
    expect(collectGroundCoverVehicles(scene, contacts).map(object => object.id)).toEqual([live.object.id])
  } finally {
    elsewhere.dispose()
    guest.dispose()
    live.dispose()
    world.free()
  }
})

describe('every plant taller than grass meets a vehicle (issue 533)', () => {
  it('keeps the ground cover of every planet down to grass and flower height', () => {
    // The ground cover's plants are laid over by wheels (swish.ts) and need nothing more.
    expect(MAX_PLANT_HEIGHT).toBeLessThanOrEqual(PASS_THROUGH_TALLEST)
    expect(Object.keys(FLORA).length).toBeGreaterThan(0)
  })

  it('gives every tree, cactus and bush a solid stem or a spring, at every size', () => {
    const springs = scenerySpringPhysics.value > 0
    const names = Object.fromEntries(Object.entries(SPECIES).map(([name, id]) => [id, name]))
    for (const species of Object.values(SPECIES)) {
      if (TREE_MINERALS.includes(species)) continue
      const box = new THREE.Box3().setFromBufferAttribute(treeShape(species).getAttribute('position') as THREE.BufferAttribute)
      if (box.max.y <= PASS_THROUGH_TALLEST) continue
      for (const scale of [0.5, 0.99, 1, 1.6]) {
        expect(treeContact(species, scale, springs), `${names[species]} at scale ${scale}`).not.toBe('none')
      }
    }
  })

  it('springs every grotto mushroom', () => {
    expect(SceneryCatalog.mushroom.parts.stem.tier).toBe('springy')
  })

  it('makes every reef plant a sea grows solid or a bending, pushing stalk', () => {
    waterPlantWake.value = 1
    const names = Object.fromEntries(Object.entries(REEF_KIND).map(([name, id]) => [id, name]))
    for (const kind of reefKindsGrown()) {
      const family = reefKindFamily(kind)
      if (family === 'rock' || family === 'mineral') continue
      if (REEF_KIND_HEIGHT[kind] * REEF_MOST_SCALE <= PASS_THROUGH_TALLEST) continue
      // Solid at its smallest size, or soft: flexed in the shader, bowed under a keel and pushing back.
      expect(benthicSolid(kind, 0.5) || benthicSoft(kind), names[kind]).toBe(true)
    }
  })

  it('gives every tall seabed plant a flexible shaft', () => {
    expect(waterShaftContact.value).toBeGreaterThan(0)
    applyPlanet('archipelago', 3)
    const life = new SeabedLife(new THREE.Scene(), new HeightSampler(sharedTerrain(3, currentTerrainSettings())))
    try {
      const counts = life as unknown as { kelpCount: number; seaweedCount: number; lanternCount: number; shafts: { count: number } }
      expect(counts.kelpCount + counts.seaweedCount + counts.lanternCount).toBeGreaterThan(0)
      expect(counts.shafts.count).toBe(counts.kelpCount + counts.seaweedCount + counts.lanternCount)
      for (const kind of ['kelp', 'seaweed', 'lantern']) expect(SHAFT_KINDS).toHaveProperty(kind)
    } finally { life.dispose() }
  })
})
