import { afterEach, beforeAll, expect, it } from 'vitest'
import { Scene } from 'three/webgpu'
import { params } from '../../shared/params'
import { scenerySpringPhysics } from '../../shared/previewParams'
import { FIXED_DT, RAPIER, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { Grottos, SOLID_SCALE, worldGrottos } from '../../src/world/terrain/Grottos'
import { GROTTO_SPECIES, grottoSpeciesFor } from '../../src/world/terrain/grottoSpecies'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { mushroomTripFor } from '../../src/world/terrain/sanctuaryVisit'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)

afterEach(() => {
  applyPlanet('volcanic', 1)
  for (const p of [scenerySpringPhysics, worldGrottos]) params.set(p.def.id, p.def.default)
})

it('keeps woodland pigments out of every Glacial stand without repainting Alpine', () => {
  for (const [i, species] of GROTTO_SPECIES.entries()) {
    const ice = grottoSpeciesFor(i, 4)
    for (const [red, green, blue] of [ice.stem, ice.cap, ice.rim, ice.gill, ice.mark]) {
      expect(green, species.name).toBeGreaterThan(red)
      expect(blue, species.name).toBeGreaterThan(red)
    }
    expect(ice.glow[2], species.name).toBeGreaterThan(ice.glow[0])
    expect(ice.girth).toBe(species.girth)
    expect(ice.tall).toBe(species.tall)
    const alpine = grottoSpeciesFor(i, 2)
    expect(alpine.glow).toEqual(species.glow)
    expect(alpine.marking).toEqual(species.marking)
    // A warm woodland cap must still read warm under Alpine's slight blue tint.
    if (species.cap[0] > species.cap[2]) expect(alpine.cap[0]).toBeGreaterThan(alpine.cap[2])
  }
})

it.each([1, 0])('keeps trips on solid Glacial stems with spring physics set to %i', spring => {
  applyPlanet('ice', 526290)
  params.set(worldGrottos.def.id, 1)
  params.set(scenerySpringPhysics.def.id, spring)
  const sampler = new HeightSampler(sharedTerrain(526290, currentTerrainSettings()))
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const garden = new Grottos(new Scene(), world, sampler, undefined, () => 0, (x, z) => sampler.heightAt(x, z) <= 0, true)
  try {
    const stems = garden.layout().flatMap(site => site.plants).filter(p => p.scale >= SOLID_SCALE)
    const distance = (p: { x: number; z: number }) => Math.hypot(p.x + 231.8, p.z + 674.8)
    const stem = stems.sort((a, b) => distance(a) - distance(b))[0]
    expect(stem).toBeDefined()
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(stem.x, stem.y + 1.2, stem.z))
    world.createCollider(RAPIER.ColliderDesc.cuboid(1, 0.5, 1.8).setMass(30), body)
    garden.syncColliders(stem.x, stem.z)
    expect(mushroomTripFor(body.handle)).toBeUndefined()
    body.setLinvel({ x: 5, y: 0, z: 0 }, true)
    world.step()
    garden.interact(body, FIXED_DT)
    expect(mushroomTripFor(body.handle)?.active).toBe(true)
  } finally {
    garden.dispose()
    world.free()
  }
})
