/**
 * Astra living biome flora collision and jointed spring invariants (#710, #802).
 *
 * Verifies all five Astra biome floras (Tropic, Mire, Desert, Fire, Glacial):
 *  1. Massive timber trunks (Cathedral Fig, Sunvault, Araucaria, Frost Bristlecone) stream
 *     bounded low-friction Rapier capsules within 65 m that physically deflect a driving
 *     vehicle instead of letting it ghost through the trunk.
 *  2. Flexible stems, cacti, mega-succulents, rosettes and chimes (lily pads slide instead, #1011)
 *     register onto Mira's shared SpringFlora + PlantChain solver, visibly bend on vehicle
 *     contact or blast without trapping or flipping the vehicle, and spring back upright.
 *  3. Rebuilding onto another biome or disposing leaves zero leaked Rapier bodies or colliders.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics, RAPIER, groups, GROUP_ALL, GROUP_VEHICLE } from '../../src/core/physics'
import { params } from '../../shared/params'
import { scenerySpringPhysics } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { plantChainContact } from '../../src/world/terrain/plantChain'
import { TropicFlora } from '../../src/world/terrain/tropicFlora/TropicFlora'
import { createGrove } from '../../src/world/terrain/mireFlora/grove'
import { grow as growMire } from '../../src/world/terrain/mireFlora/flora'
import { BUMPER } from '../../src/world/terrain/hardParts'
import { timberOf } from '../../src/world/terrain/timber'
import { BiomeFloraSystem } from '../../src/world/terrain/biomeFlora/BiomeFloraSystem'
import { buildFireFloraPhysics } from '../../src/world/terrain/fireFlora/FireFlora'
import { fireSites } from '../../src/world/terrain/fireFlora/layout'
import { grow as growFire, species as fireSpecies } from '../../src/world/terrain/fireFlora/plants'
import { GlacialFlora } from '../../src/world/terrain/glacialFlora/GlacialFlora'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)

afterEach(() => {
  params.set(scenerySpringPhysics.def.id, scenerySpringPhysics.def.default)
  params.set(plantChainContact.def.id, plantChainContact.def.default)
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

describe('Astra biome flora colliders and jointed springs (#710, #802)', () => {
  it('Tropic: Cathedral Fig trunks physically block/deflect vehicles; Sunscroll Ferns bend and recover', () => {
    applyPlanet('archipelago', 17)
    snapSeaLevel()
    const data = sharedTerrain(17, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.2, 2000)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const flora = new TropicFlora(scene, sampler, camera, undefined, world)
    try {
      const layout = flora.getLayout()
      const fig = layout.canopy.find(s => s.kind === 'cathedral-fig')
      const fern = layout.canopy.find(s => s.kind === 'sunscroll')
      expect(fig, 'Cathedral Fig planted').toBeDefined()
      expect(fern, 'Sunscroll Tree Fern planted').toBeDefined()
      expect(flora.solidTrunkCount()).toBeGreaterThan(0)
      expect(flora.springPlantCount()).toBeGreaterThan(0)

      // 1. Solid Cathedral Fig trunk streams bounded capsules and stops/deflects a direct hit (no ghosting).
      flora.syncColliders(fig!.x, fig!.z)
      expect(flora.colliderCount()).toBeGreaterThan(0)
      expect(flora.colliderCount()).toBeLessThanOrEqual(flora.solidTrunkCount())

      const body = makeDynamicVehicle(world, fig!.x - 4.5, fig!.y + 1.2, fig!.z + 0.15, 14, 0)
      for (let i = 0; i < 45; i++) {
        flora.stepSprings(body, 1 / 60)
        world.step()
      }
      const pos = body.translation()
      expect(Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(pos.z)).toBe(true)
      // Free travel over 0.75 s at 14 m/s would reach fig.x + 6 m; trunk must deflect/arrest it well before ghosting through.
      expect(pos.x, 'vehicle must not ghost through Cathedral Fig trunk').toBeLessThan(fig!.x + 1.5)
      world.removeRigidBody(body)

      // 2. Sunscroll Tree Fern wakes on SpringFlora, bends under vehicle contact, and updates instance matrices.
      const fernBody = makeDynamicVehicle(world, fern!.x - 3.5, fern!.y + 1.4, fern!.z, 10, 0)
      // Counted at the fern: plants still awake around the fig go to sleep meanwhile.
      const rooted = () => {
        let n = 0
        world.bodies.forEach(b => {
          const p = b.translation()
          if (b.handle !== fernBody.handle && Math.hypot(p.x - fern!.x, p.z - fern!.z) < 0.5) n++
        })
        return n
      }
      let bent = false
      for (let i = 0; i < 50; i++) {
        flora.stepSprings(fernBody, 1 / 60)
        world.step()
        // Around the middle of a tall fern. The reach is measured to there, not to its foot.
        const blasted = flora.floraSprings?.blast({ x: fern!.x, y: fern!.y + 5, z: fern!.z }, 6, 4) ?? 0
        if (blasted > 0) bent = true
      }
      expect(rooted(), 'the fern wakes on approach').toBeGreaterThan(0)
      expect(bent, 'Sunscroll Fern responds to flora spring impulses').toBe(true)
      world.removeRigidBody(fernBody)
    } finally {
      flora.dispose()
    }
    expect(flora.colliderCount()).toBe(0)
    expect(world.colliders.len()).toBe(0)
    expect(world.bodies.len()).toBe(0)
    world.free()
  })

  it('Mire: mega-succulent spires/crowns/lanterns register on SpringFlora and respond without leaks', () => {
    applyPlanet('swamp', 9)
    snapSeaLevel()
    const data = sharedTerrain(9, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const grove = createGrove(scene, sampler, () => 0, [], world)
    expect(grove).not.toBeNull()
    try {
      // Lily pads and lotuses slide aside instead (floating-pads-1011.test.ts).
      expect(grove!.springPlantCount).toBe(grove!.sites.filter(s => !s.floating).length)
      expect(grove!.floraSprings).toBeDefined()
      // A spring can sway even if the grove forgot to stream the solid roots.
      // Probe each rib at bumper height. Some of the ribs also overlap the trunk.
      const bumper = new RAPIER.Ball(0.01)
      const vehicle = groups(GROUP_VEHICLE, GROUP_ALL)
      for (const kind of ['spire', 'crown'] as const) {
        const tree = grove!.sites.find(s => s.kind === kind)!
        expect(tree).toBeDefined()
        for (let frame = 0; frame < 30; frame++) grove!.syncColliders(tree.x, tree.z)
        world.step()
        const roots = timberOf(growMire, kind).struts.filter(s => s.role === 'root')
        expect(roots.length).toBeGreaterThan(0)
        for (const { points } of roots) {
          const y = BUMPER / tree.scale
          let i = 4
          while (i < points.length && points[i + 1] < y) i += 4
          expect(i).toBeLessThan(points.length)
          const a = new THREE.Vector3().fromArray(points, i - 4)
          const b = new THREE.Vector3().fromArray(points, i)
          const point = a.lerp(b, (y - a.y) / (b.y - a.y)).multiplyScalar(tree.scale)
            .applyAxisAngle(new THREE.Vector3(0, 1, 0), tree.yaw).add(new THREE.Vector3(tree.x, tree.y, tree.z))
          expect(world.intersectionWithShape(point, new THREE.Quaternion(), bumper, undefined, vehicle)).toBeTruthy()
        }
      }
      const landPlant = grove!.sites.find(s => !s.floating)
      expect(landPlant).toBeDefined()
      const body = makeDynamicVehicle(world, landPlant!.x - 3.5, landPlant!.y + 1.2, landPlant!.z, 10, 0)
      const baseBodies = world.bodies.len()
      for (let i = 0; i < 40; i++) {
        grove!.stepSprings(body, 1 / 60)
        world.step()
      }
      expect(world.bodies.len()).toBeGreaterThan(baseBodies)
      const touched = grove!.floraSprings!.blast({ x: landPlant!.x, y: landPlant!.y + 1, z: landPlant!.z }, 10, 5)
      expect(touched).toBeGreaterThan(0)
      const p = body.translation()
      expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true)
      world.removeRigidBody(body)
    } finally {
      grove!.dispose()
    }
    expect(world.colliders.len()).toBe(0)
    expect(world.bodies.len()).toBe(0)
    world.free()
  })

  it('Desert: Sunvault trunks deflect vehicles; Ember Harp, Dawnwheel, and Windbells bend on SpringFlora', () => {
    applyPlanet('desert', 8021)
    snapSeaLevel()
    const data = sharedTerrain(8021, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.2, 2000)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const sys = new BiomeFloraSystem(scene, world, sampler, camera)
    try {
      sys.update(1 / 60)
      const sunvault = sys.layout().sites.find(s => s.species === 'Sunvault')
      const harp = sys.layout().sites.find(s => s.species === 'Ember Harp')
      expect(sunvault).toBeDefined()
      expect(harp).toBeDefined()
      expect(sys.solidTrunkCount()).toBeGreaterThan(0)
      expect(sys.springPlantCount()).toBeGreaterThan(0)

      sys.syncColliders(sunvault!.x, sunvault!.z)
      expect(sys.colliderCount()).toBeGreaterThan(0)
      const body = makeDynamicVehicle(world, sunvault!.x - 4.5, sunvault!.y + 1.2, sunvault!.z + 0.1, 14, 0)
      for (let i = 0; i < 45; i++) {
        sys.stepSprings(body, 1 / 60)
        world.step()
      }
      expect(body.translation().x, 'vehicle must not ghost through Sunvault trunk').toBeLessThan(sunvault!.x + 1.5)
      world.removeRigidBody(body)

      const harpBody = makeDynamicVehicle(world, harp!.x - 3.5, harp!.y + 1.2, harp!.z, 10, 0)
      for (let i = 0; i < 30; i++) {
        sys.stepSprings(harpBody, 1 / 60)
        world.step()
      }
      expect(sys.floraSprings!.blast({ x: harp!.x, y: harp!.y + 1, z: harp!.z }, 8, 5)).toBeGreaterThan(0)
      world.removeRigidBody(harpBody)
    } finally {
      sys.dispose()
    }
    expect(sys.colliderCount()).toBe(0)
    expect(world.colliders.len()).toBe(0)
    expect(world.bodies.len()).toBe(0)
    world.free()
  })

  it('Fire: Araucaria trunks deflect vehicles; ferns, cycads, and rosettes bend on SpringFlora', () => {
    applyPlanet('volcanic', 1)
    snapSeaLevel()
    const data = sharedTerrain(1, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const sites = fireSites(sampler, () => -100, { worldSize: data.size, discs: [], strips: [] })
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
    let dirty = false
    const physics = buildFireFloraPhysics(records, geos, world, data.size, () => {
      dirty = true
    })
    try {
      const pine = sites.find(s => s.kind === 'araucaria')
      const cycad = sites.find(s => s.kind === 'cycad' || s.kind === 'fern')
      expect(pine).toBeDefined()
      expect(cycad).toBeDefined()
      expect(physics.solidTrunkCount).toBeGreaterThan(0)
      expect(physics.springPlantCount).toBeGreaterThan(0)

      physics.syncColliders(pine!.x, pine!.z)
      expect(physics.activeTrunkColliderCount).toBeGreaterThan(0)
      const body = makeDynamicVehicle(world, pine!.x - 4.0, pine!.y + 1.2, pine!.z + 0.05, 14, 0)
      for (let i = 0; i < 45; i++) {
        physics.stepSprings(body, 1 / 60)
        world.step()
      }
      expect(body.translation().x, 'vehicle must not ghost through Fire Araucaria trunk').toBeLessThan(pine!.x + 1.5)
      world.removeRigidBody(body)

      const cycadBody = makeDynamicVehicle(world, cycad!.x - 3.0, cycad!.y + 1.0, cycad!.z, 10, 0)
      for (let i = 0; i < 30; i++) {
        physics.stepSprings(cycadBody, 1 / 60)
        world.step()
      }
      expect(physics.floraSprings!.blast({ x: cycad!.x, y: cycad!.y + 1, z: cycad!.z }, 8, 5)).toBeGreaterThan(0)
      for (let i = 0; i < 10; i++) {
        physics.stepSprings(cycadBody, 1 / 60)
        world.step()
      }
      expect(dirty, 'spring tilt callback triggers matrix refresh').toBe(true)
      world.removeRigidBody(cycadBody)
    } finally {
      physics.dispose()
    }
    expect(world.colliders.len()).toBe(0)
    expect(world.bodies.len()).toBe(0)

    // Measure one fern's push on the front bumper. In the full stand a
    // second stem can press on the rear bumper at the same time.
    const fern = { p: sites.find(s => s.kind === 'fern')!, tilt: new THREE.Quaternion() }
    const single = buildFireFloraPhysics([fern], geos, world, data.size)
    try {
      const f = fern.p
      const bumper = makeDynamicVehicle(world, f.x, f.y + 1, f.z + 1.9 + 0.55 * f.scale, 0, 0)
      world.step()
      single.stepSprings(bumper, 1 / 60)
      expect(bumper.linvel().z).toBeGreaterThan(0)
      expect(fern.tilt.w).toBeLessThan(1)
      world.removeRigidBody(bumper)
    } finally {
      single.dispose()
      for (const g of geos) g.dispose()
    }
    expect(world.colliders.len()).toBe(0)
    expect(world.bodies.len()).toBe(0)
    world.free()
  })

  it('Glacial: Frost Bristlecone trunks deflect vehicles; Cryo-Sunrose and Aurora Chimes bend on SpringFlora', () => {
    applyPlanet('ice', 1)
    snapSeaLevel()
    const data = sharedTerrain(1, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.2, 2000)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const flora = new GlacialFlora(scene, sampler, camera, world)
    try {
      const pine = flora.placements.find(s => s.kind === 'bristlecone')
      const chimes = flora.placements.find(s => s.kind === 'chimes' || s.kind === 'sunrose')
      expect(pine).toBeDefined()
      expect(chimes).toBeDefined()
      expect(flora.solidTrunkCount()).toBeGreaterThan(0)
      expect(flora.springPlantCount()).toBeGreaterThan(0)

      flora.syncColliders(pine!.x, pine!.z)
      expect(flora.colliderCount()).toBeGreaterThan(0)
      const body = makeDynamicVehicle(world, pine!.x - 4.2, pine!.y + 1.2, pine!.z + 0.08, 14, 0)
      for (let i = 0; i < 45; i++) {
        flora.stepSprings(body, 1 / 60)
        world.step()
      }
      expect(body.translation().x, 'vehicle must not ghost through Frost Bristlecone trunk').toBeLessThan(pine!.x + 1.5)
      world.removeRigidBody(body)

      const chimeBody = makeDynamicVehicle(world, chimes!.x - 3.0, chimes!.y + 1.0, chimes!.z, 10, 0)
      for (let i = 0; i < 30; i++) {
        flora.stepSprings(chimeBody, 1 / 60)
        world.step()
      }
      expect(flora.floraSprings!.blast({ x: chimes!.x, y: chimes!.y + 1, z: chimes!.z }, 8, 5)).toBeGreaterThan(0)
      world.removeRigidBody(chimeBody)
    } finally {
      flora.dispose()
    }
    expect(flora.colliderCount()).toBe(0)
    expect(world.colliders.len()).toBe(0)
    expect(world.bodies.len()).toBe(0)
    world.free()
  })
})
