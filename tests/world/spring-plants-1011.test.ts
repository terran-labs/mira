/**
 * Three plants give under a bumper and press back: the Tropic's Sunscroll, the Mire's star-bloom and Fire's tree fern
 * (issue 1011). Each has a firm heart; every other tree keeps the solid it had.
 *
 * The bugs this catches: a stem that stops a car dead, throws it, holds it fast or stands inside its bonnet, and a
 * change that quietly gives another tree this wood. Big trees built this way threw cars.
 */
import { afterEach, beforeAll, expect, it } from 'vitest'
import { PerspectiveCamera, Quaternion, Scene, Texture, Vector3 } from 'three/webgpu'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import type { RecipeId } from '../../shared/recipes'
import { initPhysics, RAPIER, TIMBER_GROUPS, WALKER_ONLY_GROUPS } from '../../src/core/physics'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Omega } from '../../src/vehicles/omega/Omega'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { AstraFloraPhysics, cachedAstraChainShape } from '../../src/world/terrain/astraFloraPhysics'
import { BiomeFloraSystem } from '../../src/world/terrain/biomeFlora/BiomeFloraSystem'
import { buildFireFloraPhysics } from '../../src/world/terrain/fireFlora/FireFlora'
import { fireSites } from '../../src/world/terrain/fireFlora/layout'
import { grow as growFire, species as fireSpecies } from '../../src/world/terrain/fireFlora/plants'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { GlacialFlora } from '../../src/world/terrain/glacialFlora/GlacialFlora'
import { createGrove } from '../../src/world/terrain/mireFlora/grove'
import { chainBentPoint, plantChain } from '../../src/world/terrain/plantChain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createStarBlooms } from '../../src/world/terrain/starBloom/StarBlooms'
import { timberOf } from '../../src/world/terrain/timber'
import { treeSolidsOf } from '../../src/world/terrain/trees'
import { TropicFlora } from '../../src/world/terrain/tropicFlora/TropicFlora'
import { grow } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { harness } from '../vehicles2/harness'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)
afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

interface Planting { sites: readonly { x: number; z: number; kind: string }[]; sync(x: number, z: number): void; done(): void }
/** Every planter with trunks of its own, set out as the game sets it out. */
const planters: Record<string, { planet: RecipeId; bows: readonly string[]; plant(world: RAPIER.World, sampler: HeightSampler): Planting }> = {
  Tropic: { planet: 'archipelago', bows: ['sunscroll'], plant: (world, sampler) => {
    const flora = new TropicFlora(new Scene(), sampler, new PerspectiveCamera(), undefined, world)
    return { sites: flora.getLayout().canopy, sync: (x, z) => flora.syncColliders(x, z), done: () => flora.dispose() }
  } },
  'Mire grove': { planet: 'swamp', bows: [], plant: (world, sampler) => {
    const grove = createGrove(new Scene(), sampler, () => 0, [], world)!
    return { sites: grove.sites.filter(p => !p.floating), sync: (x, z) => grove.syncColliders(x, z), done: () => grove.dispose() }
  } },
  'Mire star-blooms': { planet: 'swamp', bows: ['star-bloom'], plant: (world, sampler) => {
    const blooms = createStarBlooms(new Scene(), sampler, () => 0, [], () => new Texture(), world)!
    return { sites: blooms.sites.map(p => ({ ...p, kind: 'star-bloom' })), sync: (x, z) => blooms.physics.syncColliders(x, z), done: () => blooms.dispose() }
  } },
  Desert: { planet: 'desert', bows: [], plant: (world, sampler) => {
    const plants = new BiomeFloraSystem(new Scene(), world, sampler, new PerspectiveCamera())
    plants.update(1 / 60)
    return { sites: plants.layout().sites.map(p => ({ x: p.x, z: p.z, kind: p.species })), sync: (x, z) => plants.syncColliders(x, z), done: () => plants.dispose() }
  } },
  Fire: { planet: 'volcanic', bows: ['fern'], plant: (world, sampler) => {
    const { size } = sampler.data, sites = fireSites(sampler, () => -100, { worldSize: size, discs: [], strips: [] })
    const shapes = fireSpecies.map(kind => growFire(kind, 1, 802)) as Parameters<typeof buildFireFloraPhysics>[1] & ReturnType<typeof growFire>[]
    const physics = buildFireFloraPhysics(sites.map((p, index) => ({ p, index, variant: 0, x: p.x, z: p.z, d: 0, tilt: new Quaternion(), wasTilted: false })), shapes, world, size)
    return { sites, sync: (x, z) => physics.syncColliders(x, z), done: () => { physics.dispose(); for (const g of shapes) g.dispose() } }
  } },
  Glacial: { planet: 'ice', bows: [], plant: (world, sampler) => {
    const flora = new GlacialFlora(new Scene(), sampler, new PerspectiveCamera(), world)
    return { sites: flora.placements, sync: (x, z) => flora.syncColliders(x, z), done: () => flora.dispose() }
  } },
}

it.each(Object.entries(planters))('%s: only the plants that bow are made of this wood', (_, { planet, bows, plant }) => {
  const seed = canonicalSeed(planet)
  applyPlanet(planet, seed)
  snapSeaLevel()
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const planted = plant(world, new HeightSampler(sharedTerrain(seed, currentTerrainSettings())))
  try {
    const met = new Set<string>()
    // Stand beside one of each kind, and ask every piece of this wood round there whose it is.
    for (const kind of new Set(planted.sites.map(p => p.kind))) {
      const at = planted.sites.find(p => p.kind === kind)!
      planted.sync(at.x, at.z)
      world.forEachCollider(c => {
        if (c.collisionGroups() !== TIMBER_GROUPS) return
        const { x, z } = c.translation()
        const near = planted.sites.map(p => ({ kind: p.kind, d: Math.hypot(p.x - x, p.z - z) })).sort((a, b) => a.d - b.d)[0]
        // One beyond the world's edge stands a world's width from where it was planted.
        if (near.d < 1) met.add(near.kind)
      })
    }
    expect([...met].sort()).toEqual([...bows])
  } finally {
    planted.done()
    world.free()
  }
})

it('a forest tree is met as it was: a round post along its lean', () => {
  const kinds = [SPECIES.conifer, SPECIES.alpineFir, SPECIES.broadleaf, SPECIES.palm, SPECIES.snag, SPECIES.redwoodYoung, SPECIES.aspen, SPECIES.willow]
  const trees = new Float32Array(kinds.length * TREE_STRIDE)
  kinds.forEach((species, i) => { trees[i * TREE_STRIDE + 3] = 1; trees[i * TREE_STRIDE + 4] = species })
  for (const i of kinds.keys()) {
    const out = [{}, {}] as unknown as NonNullable<Parameters<typeof treeSolidsOf>[5]>
    expect(treeSolidsOf({ trees, treeOriginalSlots: undefined, seed: 1 }, i, 0, 0, false, out)).toBe(1)
    expect(out[0].shape).toBe('capsule')
  }
})

function sunscroll(world: RAPIER.World) {
  const stand = new AstraFloraPhysics(world, 1024)
  const mesh = grow(0, 1)
  const tilt = new Quaternion()
  const shape = cachedAstraChainShape('tropic:sunscroll', mesh)
  mesh.dispose()
  stand.setSites(1024, [], [{
    x: 0, y: 0, z: 0, yaw: 0, girth: 1, scale: 1, radius: 4.6, tilt,
    shape, wood: timberOf(grow, 0), bow: true,
  }])
  stand.syncColliders(0, 0)
  return { stand, tilt, shape }
}

// The first fern stopped the bumper in a single step. A driver must feel
// resistance before reaching the core. With the pedals up the plant still
// pushes back, but the parking brake may hold the car against the stem.
it.each([false, true])('the Sunscroll cushions the Buggy and releases it, full throttle %s', full => {
  const h = harness()
  const { stand, tilt } = sunscroll(h.world)
  try {
    const car = new MiraBuggy(h.game, h.terrain, new Vector3(0, 1, full ? 30 : 7), 0)
    car.isLocal = false
    h.step(car, 50)
    const rest = car.body.translation().y, dt = h.world.timestep
    let start = 0, closest = Infinity, rise = 0, peak = 0, released = 0, maxSpeed = 0
    let since = 0, eased = 0, rebound = false, returnImpulse = 0
    for (let i = 0; i < 520; i++) {
      const body = car.body, before = -body.linvel().z
      car.input.y = since >= 100 ? 0 : full ? 1 : Math.min(.32, Math.max(0, (1.6 - before) * .6))
      stand.stepSprings(body, dt)
      if (since >= 100) returnImpulse += before + body.linvel().z
      if (since === 0 && before + body.linvel().z > .001) start = body.translation().z
      if (start) {
        since++
        if (before + body.linvel().z > .001 && -body.linvel().z > .1) eased++
        if (since === 100) released = body.translation().z
      }
      h.step(car)
      const p = body.translation()
      rise = Math.max(rise, p.y - rest)
      closest = Math.min(closest, p.z)
      peak = Math.max(peak, -2 * Math.asin(tilt.x))
      rebound ||= since > 100 && tilt.x > .001
      maxSpeed = Math.max(maxSpeed, before)
      if (since >= 260) break
    }
    const rollback = car.body.translation().z - released
    console.log('FERN', JSON.stringify({ full, maxSpeed, start, closest, travel: start - closest,
      rise, peak: peak * 180 / Math.PI, rollback, rebound, eased, returnImpulse, restingDegrees: -2 * Math.asin(tilt.x) * 180 / Math.PI }))
    expect(eased).toBeGreaterThan(1)
    expect(closest).toBeGreaterThan(0)
    expect(start - closest).toBeGreaterThan(.2)
    expect(peak).toBeGreaterThan(0)
    expect(rise).toBeLessThan(.25)
    expect(returnImpulse).toBeGreaterThan(0)
    expect(car.body.translation().z).toBeGreaterThan(closest)
    expect(Math.abs(2 * Math.asin(tilt.x))).toBeLessThan(peak)
    car.input.y = -1
    for (let i = 0; i < 120; i++) { stand.stepSprings(car.body, dt); h.step(car) }
    expect(car.body.translation().z).toBeGreaterThan(7)
  } finally {
    stand.dispose()
    h.world.free()
  }
})

it('a parked visitor holds the same steady bow on both screens, then the fronds settle', () => {
  const h = harness()
  const local = sunscroll(h.world), guest = sunscroll(h.world)
  try {
    const car = h.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 1, 2.7))
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(1, .5, 1.8), car)
    const observer = h.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(110, 1, 110))
    for (let i = 0; i < 180; i++) {
      local.stand.stepSprings(car, .02)
      guest.stand.stepSprings(observer, .02, [car])
      h.world.step()
    }
    const held = local.tilt.clone()
    expect(held.angleTo(guest.tilt)).toBeLessThan(.001)
    expect(held.x).toBeLessThan(0)
    for (let i = 0; i < 30; i++) local.stand.stepSprings(car, .02)
    expect(held.angleTo(local.tilt)).toBeLessThan(.001)
    // Keep the stand in view after the visitor drives off. Outside the
    // wake distance the spring is correctly discarded in a single step.
    observer.setTranslation({ x: 8, y: 1, z: 0 }, true)
    let overshoot = false
    for (let i = 0; i < 100; i++) {
      local.stand.stepSprings(observer, .02)
      overshoot ||= local.tilt.x > 0
    }
    console.log('PARKED', held.angleTo(new Quaternion()) * 180 / Math.PI)
    expect(overshoot).toBe(true)
    expect(Math.abs(local.tilt.x)).toBeLessThan(.001)
  } finally {
    local.stand.dispose()
    guest.stand.dispose()
    h.world.free()
  }
})

// Every chassis gets the restoring force directly from the wood. None
// needs a change to its own idle, tyre or skirt controls.
it.each([Cyber, Omega, Hovercraft].map(make => ({ make, kind: make.name })))('$kind meets a spring before the rigid core', ({ make: VehicleType }) => {
  const h = harness()
  const { stand, tilt } = sunscroll(h.world)
  try {
    const car = new VehicleType(h.game, h.terrain, new Vector3(0, 1, 15), 0)
    car.isLocal = false
    h.step(car, 50)
    let contact = 0, closest = Infinity, pressed = 0, retreat = 0
    for (let i = 0; i < 500; i++) {
      const body = car.body
      car.input.y = contact >= 50 ? 0 : .6
      const before = body.linvel().z
      stand.stepSprings(body, h.world.timestep)
      if (body.linvel().z > before + .001) pressed++
      if (pressed) contact++
      h.step(car)
      const z = body.translation().z
      closest = Math.min(z, closest)
      if (contact >= 50) retreat = Math.max(retreat, z - closest)
      if (contact >= 180) break
    }
    console.log('STEM', VehicleType.name, { pressed, closest, retreat, lean: -2 * Math.asin(tilt.x) * 180 / Math.PI })
    expect(pressed).toBeGreaterThan(1)
    expect(closest).toBeGreaterThan(0)
    expect(retreat).toBeGreaterThan(0)
  } finally {
    stand.dispose()
    h.world.free()
  }
})

it('pressing the brake still holds a Buggy against a lightly loaded stem', () => {
  const h = harness()
  const { stand, tilt } = sunscroll(h.world)
  try {
    const car = new MiraBuggy(h.game, h.terrain, new Vector3(0, 1, 2.95), 0)
    car.isLocal = false
    car.input.brakes = true
    for (let i = 0; i < 100; i++) {
      stand.stepSprings(car.body, h.world.timestep)
      h.step(car)
    }
    expect(car.brakes).toBe(true)
    expect(car.drive).not.toBe('coast')
    expect(tilt.x).toBeLessThan(0)
    expect(Math.abs(car.body.linvel().z)).toBeLessThan(.1)
  } finally {
    stand.dispose()
    h.world.free()
  }
})

// The push once went out where the nose was deepest in the wood, and the stem stood up through the bonnet.
it.each([1, -1])('the Sunscroll never stands up into a car held further in, from side %s', side => {
  let last = 0
  for (const z of [2.6, 2.4, 2.2, 2, 1.8]) {
    const h = harness()
    const { stand, tilt } = sunscroll(h.world)
    try {
      const car = h.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 1, z * side))
      h.world.createCollider(RAPIER.ColliderDesc.cuboid(1, .5, 1.8), car)
      for (let i = 0; i < 80; i++) { stand.stepSprings(car, .02); h.world.step() }
      const bow = tilt.angleTo(new Quaternion())
      expect(bow, `nose ${(z - 1.8).toFixed(1)} m from the middle`).toBeGreaterThanOrEqual(last * .8)
      last = bow
    } finally {
      stand.dispose()
      h.world.free()
    }
  }
  expect(last).toBeGreaterThan(.1)
})

it('the upper stalk follows the bow and leaves its old place clear', () => {
  const h = harness()
  const { stand, tilt, shape } = sunscroll(h.world)
  try {
    const car = h.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 1, 2))
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(1, .5, 1.8), car)
    const chain = plantChain(shape, 1, 1, 0)
    const p = timberOf(grow, 0).struts.find(t => t.role === 'trunk')!.points
    const rest = new Vector3().fromArray(p, p.length - 4)
    const solidAt = (point: Vector3) => {
      let solid = false
      // To a vehicle: the bark that only someone on foot meets is not in its way.
      h.world.forEachCollider(c => { if (!c.isSensor() && c.collisionGroups() !== WALKER_ONLY_GROUPS && c.containsPoint(point)) solid = true })
      return solid
    }
    for (let i = 0; i < 80; i++) {
      stand.stepSprings(car, .02)
      h.world.step()
    }
    const bent = chainBentPoint(chain, 0, 2 * Math.asin(tilt.x), rest, new Vector3())
    expect(solidAt(bent)).toBe(true)
    expect(solidAt(rest)).toBe(false)
  } finally {
    stand.dispose()
    h.world.free()
  }
})

it.each([
  { where: 'flyby', x: 3.5, z: 0, speed: 40 },
  { where: 'upper stalk', x: .5, z: 1.8, speed: 8 },
])('a Sunscroll sways after a $where pass above the bumper', ({ x, z, speed }) => {
  const h = harness()
  const { stand, tilt } = sunscroll(h.world)
  try {
    const plane = h.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, 5, z))
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(.9, .5, .9), plane)
    plane.setLinvel({ x: 0, y: 0, z: -speed }, true)
    stand.stepSprings(plane, .02)
    expect(tilt.angleTo(new Quaternion())).toBeGreaterThan(0)
  } finally {
    stand.dispose()
    h.world.free()
  }
})

it.each([1.6, 8, Infinity])('the leaning Sunscroll stays out of the Omega bonnet at a target of %s m/s', target => {
  const h = harness()
  const { stand, tilt, shape } = sunscroll(h.world)
  try {
    const car = new Omega(h.game, h.terrain, new Vector3(0, 1, target < 2 ? 7 : 30), 0)
    car.isLocal = false
    h.step(car, 50)
    const chain = plantChain(shape, 1, 1, 0)
    const p = timberOf(grow, 0).struts.find(t => t.role === 'trunk')!.points
    const centre = new Vector3(), bent = new Vector3(), q = new Quaternion()
    let worst = 0, parked = 0, closest = Infinity, peak = 0
    for (let i = 0; i < 340; i++) {
      const speed = -car.body.linvel().z
      car.input.y = i < 240 ? Math.min(target < 2 ? .32 : 1, Math.max(0, (target - speed) * .6)) : 0
      stand.stepSprings(car.body, h.world.timestep)
      h.step(car)
      const z = car.body.translation().z
      closest = Math.min(closest, z)
      if (z > 6) continue
      const a = tilt.angleTo(q), k = a ? a / Math.sin(.5 * a) : 0
      peak = Math.max(peak, a)
      // Sample the drawn rings independently of the pressure bands.
      for (let j = 4; j < p.length && p[j - 3] < 2.5; j += 4) {
        for (let n = 0; n < 12; n++) {
          const lerp = (axis: number) => p[j - 4 + axis] + (p[j + axis] - p[j - 4 + axis]) * n / 12
          centre.set(lerp(0), lerp(1), lerp(2))
          if (centre.y < .25 || centre.y > 2.5) continue
          chainBentPoint(chain, -tilt.z * k, tilt.x * k, centre, bent)
          const ring = new RAPIER.Cylinder(.01, lerp(3))
          for (let c = 0; c < car.body.numColliders(); c++) {
            const part = car.body.collider(c)
            if (part.isSensor()) continue
            const overlap = -(part.contactShape(ring, bent, q, 0)?.distance ?? 0)
            worst = Math.max(worst, overlap)
            if (i >= 310) parked = Math.max(parked, overlap)
          }
        }
      }
    }
    console.log('OMEGA', { target, closest, worst, parked, peak })
    expect(peak).toBeGreaterThan(0)
    expect(closest).toBeGreaterThan(0)
    expect(worst).toBeLessThan(.1)
  } finally {
    stand.dispose()
    h.world.free()
  }
})
