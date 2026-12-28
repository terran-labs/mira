/**
 * Fire lava-level flora visual/collider parity and early-vs-late joiner determinism (#1247).
 *
 * Invariants:
 *  1. Raising or lowering "Sea level (m)" (`world.lavaAltitude`) never changes the planned Fire
 *     forest layout: an early host (at sea = 0) and a late-joining friend (at sea = +2, +6, -4)
 *     generate the exact same trees in the exact same places.
 *  2. When lava rises enough to hide a Fire plant (`p.y < sea + 1.3`), BOTH its solid trunk
 *     colliders (Araucaria capsules, Fern timber cores) AND its SpringFlora bodies (Fern, Cycad,
 *     Rosette) disappear immediately — even if the player has not moved past trunk hysteresis —
 *     and spatial solid queries (`forEachAstraSolidTrunkNear`, `plantedSolidWithin`) exclude it.
 *  3. Higher upland plants (`p.y >= sea + 1.3`) remain solid and deflect vehicles, and lowering
 *     the lava back down restores the submerged trees' colliders.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics, RAPIER, groups, GROUP_ALL, GROUP_VEHICLE } from '../../src/core/physics'
import { params, worldLavaAltitude } from '../../shared/params'
import { scenerySpringPhysics, terrainWaterwaysV2 } from '../../shared/previewParams'
import { wrapDistance } from '../../shared/wrap'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forEachAstraSolidTrunkNear } from '../../src/world/terrain/astraFloraPhysics'
import { plantChainContact } from '../../src/world/terrain/plantChain'
import { plantedSolidWithin } from '../../src/world/terrain/plantedSolids'
import { buildFireFloraPhysics } from '../../src/world/terrain/fireFlora/FireFlora'
import { FIRE_BANK_MARGIN, fireBaseGround, fireSites, type FireSite } from '../../src/world/terrain/fireFlora/layout'
import { grow as growFire, species as fireSpecies } from '../../src/world/terrain/fireFlora/plants'
import { plantGround } from '../../tools/lib/plantGround'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)

afterEach(() => {
  params.set(scenerySpringPhysics.def.id, scenerySpringPhysics.def.default)
  params.set(plantChainContact.def.id, plantChainContact.def.default)
  params.set(terrainWaterwaysV2.def.id, terrainWaterwaysV2.def.default)
  params.set(worldLavaAltitude.def.id, worldLavaAltitude.def.default)
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

function makeDynamicVehicle(world: RAPIER.World, x: number, y: number, z: number, vx: number, vz: number) {
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(x, y, z)
      .setLinvel(vx, 0, vz)
      .setGravityScale(0)
      .setLinearDamping(0),
  )
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(1.1, 0.75, 1.9)
      .setDensity(10)
      .setCollisionGroups(groups(GROUP_VEHICLE, GROUP_ALL)),
    body,
  )
  return body
}

function trunksNear(x: number, z: number, radius: number): number {
  let count = 0
  forEachAstraSolidTrunkNear(x, z, radius, () => {
    count++
  })
  return count
}

function findIsolatedSite(
  sites: readonly FireSite[],
  size: number,
  kind: FireSite['kind'],
  predicate: (p: FireSite) => boolean,
  sortBy: (a: FireSite, b: FireSite) => number,
): FireSite {
  const candidates = sites.filter(s => s.kind === kind && predicate(s)).sort(sortBy)
  const chosen = candidates.find(c =>
    sites.every(other => other === c || wrapDistance(c.x, c.z, other.x, other.z, size) > 7),
  )
  expect(chosen, `expected an isolated ${kind} site`).toBeDefined()
  return chosen!
}

describe('Fire lava-level flora sync and collider parity (#1247)', () => {
  it('plans the exact same Fire forest for early and late joiners across sea/lava level changes', () => {
    for (const seed of [1, 7, 42]) {
      applyPlanet('volcanic', seed)
      snapSeaLevel()
      const data = sharedTerrain(seed, currentTerrainSettings())
      const sampler = new HeightSampler(data)
      const g0 = plantGround(sampler, 0)
      const hostAtZero = fireSites(sampler, g0.liquid, g0.banks, FIRE_BANK_MARGIN)
      expect(hostAtZero.length, `seed ${seed} should have Fire flora`).toBeGreaterThan(200)

      for (const sea of [2, 6, -4]) {
        const gLate = plantGround(sampler, sea)
        const lateJoiner = fireSites(sampler, gLate.liquid, gLate.banks, FIRE_BANK_MARGIN)
        expect(lateJoiner, `seed ${seed} late joiner at sea=${sea} must match host at sea=0`).toEqual(hostAtZero)
      }
    }
  })

  // Bug: the game keeps one sampler and gives it each new world's ground. The lava it had worked out for the first Fire
  // stayed with it, so after a change of world the host's plants kept clear of lava that was no longer there, stood in
  // the lava that was, and a friend who came in afterwards had other plants.
  it('plans the forest of the world it is now on after a change of world', () => {
    const world = (seed: number) => {
      applyPlanet('volcanic', seed); snapSeaLevel()
      // With the older river banks, the lava of a river asks for the ground under it each time.
      params.set(terrainWaterwaysV2.def.id, 0)
      return sharedTerrain(seed, currentTerrainSettings())
    }
    const plan = (sampler: HeightSampler) => { const { liquid, banks } = fireBaseGround(sampler); return fireSites(sampler, liquid, banks, FIRE_BANK_MARGIN) }
    const host = new HeightSampler(world(1)), first = plan(host), { liquid } = fireBaseGround(host)
    const rivers = host.data.lava.rivers.flatMap(r => r.points), lava = () => rivers.map(p => liquid(p.x, p.z)), before = lava()
    const next = world(7)
    host.data = next
    const moved = plan(host)
    expect(moved).not.toEqual(first)
    expect(moved).toEqual(plan(new HeightSampler(next)))
    // Whoever still holds the first world's lava reads the first world, not the ground the sampler has moved on to.
    expect(lava()).toEqual(before)
  })

  it('removes trunk and spring colliders when rising lava hides Fire plants and restores them when lava drops', () => {
    applyPlanet('volcanic', 1)
    snapSeaLevel()
    const data = sharedTerrain(1, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const g0 = plantGround(sampler, 0)
    const sites = fireSites(sampler, g0.liquid, g0.banks, FIRE_BANK_MARGIN)
    const records = sites.map((p, index) => ({
      p,
      index,
      variant: fireSpecies.indexOf(p.kind),
      x: p.x,
      z: p.z,
      d: 0,
      tilt: new THREE.Quaternion(),
      wasTilted: false,
    }))
    const geos = fireSpecies.map(kind => growFire(kind, 1, 802)) as [
      THREE.BufferGeometry,
      THREE.BufferGeometry,
      THREE.BufferGeometry,
      THREE.BufferGeometry,
    ]
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const physics = buildFireFloraPhysics(records, geos, world, data.size)

    try {
      const lowPine = findIsolatedSite(
        sites,
        data.size,
        'araucaria',
        p => p.y < 12,
        (a, b) => a.y - b.y,
      )
      const highPine = findIsolatedSite(
        sites,
        data.size,
        'araucaria',
        p => p.y > lowPine.y + 15,
        (a, b) => b.y - a.y,
      )
      const lowFern = findIsolatedSite(
        sites,
        data.size,
        'fern',
        p => p.y < 12,
        (a, b) => a.y - b.y,
      )
      const lowCycad = findIsolatedSite(
        sites,
        data.size,
        'cycad',
        p => p.y < 12,
        (a, b) => a.y - b.y,
      )

      // 1. At normal lava level (sea = 0), lowPine is visible and physically stops a car.
      params.set(worldLavaAltitude.def.id, 0)
      snapSeaLevel()
      physics.syncColliders(lowPine.x, lowPine.z)
      expect(trunksNear(lowPine.x, lowPine.z, 1.0)).toBeGreaterThan(0)
      const hitAtZero = makeDynamicVehicle(world, lowPine.x - 4.0, lowPine.y + 1.2, lowPine.z + 0.05, 14, 0)
      for (let i = 0; i < 45; i++) {
        physics.stepSprings(hitAtZero, 1 / 60)
        world.step()
      }
      expect(hitAtZero.translation().x, 'visible Araucaria at sea=0 must block vehicle').toBeLessThan(lowPine.x + 1.5)
      world.removeRigidBody(hitAtZero)

      // 2. Raise lava so lowPine is hidden (p.y < sea + 1.3) while still 1.0 m above lava.
      //    Player has NOT moved past trunk hysteresis: colliders must still prune immediately.
      const raisedSea = lowPine.y - 1.0
      params.set(worldLavaAltitude.def.id, raisedSea)
      snapSeaLevel()
      physics.syncColliders(lowPine.x, lowPine.z)
      expect(trunksNear(lowPine.x, lowPine.z, 1.0), 'hidden Araucaria must not appear in solid trunk queries').toBe(0)
      expect(plantedSolidWithin(lowPine.x, lowPine.z, 0.5), 'hidden Araucaria must not report plantedSolidWithin').toBe(false)

      const passHiddenPine = makeDynamicVehicle(world, lowPine.x - 4.0, lowPine.y + 1.2, lowPine.z + 0.05, 14, 0)
      for (let i = 0; i < 45; i++) {
        physics.stepSprings(passHiddenPine, 1 / 60)
        world.step()
      }
      expect(passHiddenPine.translation().x, 'vehicle must drive smoothly through hidden Araucaria spot').toBeGreaterThan(lowPine.x + 4.0)
      expect(passHiddenPine.linvel().x, 'vehicle velocity must be unobstructed').toBeGreaterThan(13.5)
      world.removeRigidBody(passHiddenPine)

      // 3. Upland Araucaria above raisedSea + 1.3 remains solid and still blocks a vehicle.
      physics.syncColliders(highPine.x, highPine.z)
      expect(trunksNear(highPine.x, highPine.z, 1.0)).toBeGreaterThan(0)
      const hitHighPine = makeDynamicVehicle(world, highPine.x - 4.0, highPine.y + 1.2, highPine.z + 0.05, 14, 0)
      for (let i = 0; i < 45; i++) {
        physics.stepSprings(hitHighPine, 1 / 60)
        world.step()
      }
      expect(hitHighPine.translation().x, 'visible upland Araucaria must still block vehicle').toBeLessThan(highPine.x + 1.5)
      world.removeRigidBody(hitHighPine)

      // 4. Bowing Fern (both rigid timber core + SpringFlora stem) vanishes cleanly when lava rises.
      const fernSea = lowFern.y - 1.0
      params.set(worldLavaAltitude.def.id, fernSea)
      snapSeaLevel()
      physics.syncColliders(lowFern.x, lowFern.z)
      expect(trunksNear(lowFern.x, lowFern.z, 1.0), 'hidden Fern timber core must not report solid trunk').toBe(0)
      expect(plantedSolidWithin(lowFern.x, lowFern.z, 0.5), 'hidden Fern must not report plantedSolidWithin').toBe(false)
      const passHiddenFern = makeDynamicVehicle(world, lowFern.x - 4.0, lowFern.y + 1.0, lowFern.z, 12, 0)
      for (let i = 0; i < 45; i++) {
        physics.stepSprings(passHiddenFern, 1 / 60)
        world.step()
      }
      expect(passHiddenFern.translation().x, 'vehicle must drive smoothly through hidden Fern spot').toBeGreaterThan(lowFern.x + 3.0)
      expect(passHiddenFern.linvel().x, 'hidden Fern must not slow vehicle').toBeGreaterThan(11.5)
      world.removeRigidBody(passHiddenFern)

      // 5. Firm Cycad (SpringFlora chain) vanishes cleanly when lava rises.
      const cycadSea = lowCycad.y - 1.0
      params.set(worldLavaAltitude.def.id, cycadSea)
      snapSeaLevel()
      physics.syncColliders(lowCycad.x, lowCycad.z)
      expect(plantedSolidWithin(lowCycad.x, lowCycad.z, 0.5), 'hidden Cycad must not report plantedSolidWithin').toBe(false)
      const passHiddenCycad = makeDynamicVehicle(world, lowCycad.x - 4.0, lowCycad.y + 1.0, lowCycad.z, 12, 0)
      for (let i = 0; i < 45; i++) {
        physics.stepSprings(passHiddenCycad, 1 / 60)
        world.step()
      }
      expect(passHiddenCycad.translation().x, 'vehicle must drive smoothly through hidden Cycad spot').toBeGreaterThan(lowCycad.x + 3.0)
      expect(passHiddenCycad.linvel().x, 'hidden Cycad must not slow vehicle').toBeGreaterThan(11.5)
      world.removeRigidBody(passHiddenCycad)

      // 6. Lowering lava back to 0 restores lowPine's solid trunk collider (even while stationary).
      params.set(worldLavaAltitude.def.id, raisedSea)
      snapSeaLevel()
      physics.syncColliders(lowPine.x, lowPine.z)
      expect(trunksNear(lowPine.x, lowPine.z, 1.0)).toBe(0)

      params.set(worldLavaAltitude.def.id, 0)
      snapSeaLevel()
      physics.syncColliders(lowPine.x, lowPine.z)
      expect(trunksNear(lowPine.x, lowPine.z, 1.0), 're-emerged Araucaria must return to solid trunk queries').toBeGreaterThan(0)
      const hitRestored = makeDynamicVehicle(world, lowPine.x - 4.0, lowPine.y + 1.2, lowPine.z + 0.05, 14, 0)
      for (let i = 0; i < 45; i++) {
        physics.stepSprings(hitRestored, 1 / 60)
        world.step()
      }
      expect(hitRestored.translation().x, 're-emerged Araucaria must block vehicle again').toBeLessThan(lowPine.x + 1.5)
      world.removeRigidBody(hitRestored)
    } finally {
      physics.dispose()
      for (const g of geos) g.dispose()
    }
    expect(world.colliders.len()).toBe(0)
    expect(world.bodies.len()).toBe(0)
    world.free()
  })
})
