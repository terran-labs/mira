import { beforeAll, expect, it } from 'vitest'
import { AstraFloraPhysics, cachedAstraChainShape } from '../../src/world/terrain/astraFloraPhysics'
import { Quaternion, Vector3 } from 'three/webgpu'
import { initPhysics, RAPIER, WHEEL_GROUND_GROUPS } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { plantTimber, timberOf, timberSite } from '../../src/world/terrain/timber'
import { grow } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

it('the hull meets every fig root, while suspension still finds the ground', () => {
  const { world } = harness()
  try {
    const shape = timberOf(grow, 1, 803)
    const site = timberSite({ x: 0, y: 0, z: 0, yaw: Math.PI / 2 }, shape, 1)
    const wood = plantTimber(world, site, 0, 0)
    world.step()
    const roots = shape.struts.filter(s => s.role === 'root')
    expect(roots.length).toBeGreaterThan(0)
    for (const { points: p } of roots) {
      for (let i = 0; i < p.length; i += 4) {
        if (p[i + 1] < 0.5 || p[i + 1] > 3) continue
        const x = p[i + 2], z = -p[i]
        expect(wood.some(c => c.containsPoint({ x, y: 1, z }))).toBe(true)
        const ray = new RAPIER.Ray({ x, y: 2, z }, { x: 0, y: -1, z: 0 })
        expect(world.castRay(ray, 3, true, undefined, WHEEL_GROUND_GROUPS)?.timeOfImpact).toBeCloseTo(2)
      }
    }
  } finally {
    world.free()
  }
})

// Drive outside the central trunk, into the hanging roots, then back out without rescue.
it.each([0, 1, 2, 3])('a Buggy can reverse out of the fig at quarter turn %i', turn => {
  const h = harness()
  try {
    const fig = timberSite({ x: 0, y: 0, z: 0, yaw: turn * Math.PI / 2 }, timberOf(grow, 1, 803), 1)
    plantTimber(h.world, fig, 0, 0)
    const car = new MiraBuggy(h.game, h.terrain, new Vector3(3.4, 1, 12), 0)
    car.isLocal = false
    h.step(car, 40)
    let closest = Infinity, upright = 1
    for (let i = 0; i < 250; i++) {
      car.input.y = i < 80 ? .35 : 1
      h.step(car)
      const q = car.body.rotation()
      closest = Math.min(closest, car.body.translation().z)
      upright = Math.min(upright, 1 - 2 * (q.x ** 2 + q.z ** 2))
    }
    const stopped = car.body.translation().z
    car.input.y = -1
    h.step(car, 200)
    console.log('fig', { turn, closest, stopped, upright, reversed: car.body.translation().z })
    expect(closest).toBeGreaterThan(0)
    expect(closest).toBeLessThan(10)
    expect(upright).toBeGreaterThan(0.5)
    expect(car.body.translation().z).toBeGreaterThan(12)
  } finally {
    h.world.free()
  }
})

// Sample the force before Rapier steps, so a collision with the upright
// core cannot masquerade as spring resistance.
it('a Sunscroll resists a nose coming in, releases it in reverse and recovers', () => {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const stand = new AstraFloraPhysics(world, 1024)
  const mesh = grow(0, 1)
  const tilt = new Quaternion()
  try {
    stand.setSites(1024, [], [{
      x: 0, y: 0, z: 0, yaw: 0, girth: 1, scale: 1, radius: 4.6, tilt,
      shape: cachedAstraChainShape('tropic:sunscroll', mesh), wood: timberOf(grow, 0), bow: true,
    }])
    stand.syncColliders(0, 0)
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1, 5))
    world.createCollider(RAPIER.ColliderDesc.cuboid(1, 0.5, 1.8), body)
    body.setLinvel({ x: 0, y: 0, z: -2 }, true)
    world.timestep = 0.02
    let peak = 0, resisted = false
    const rest = new Quaternion()
    for (let i = 0; i < 120; i++) {
      const before = body.linvel()
      stand.stepSprings(body, world.timestep)
      const after = body.linvel()
      expect(after.y).toBeCloseTo(before.y)
      expect(Math.hypot(after.x, after.z)).toBeLessThanOrEqual(Math.hypot(before.x, before.z) + 1e-5)
      if (after.z > before.z + 0.001) resisted = true
      peak = Math.max(peak, tilt.angleTo(rest))
      if (resisted && i > 85) break
      world.step()
    }
    expect(resisted).toBe(true)
    expect(body.translation().z).toBeGreaterThan(1.8)
    expect(peak).toBeGreaterThan(0)
    expect(peak).toBeLessThan(0.25)
    body.setLinvel({ x: 0, y: 0, z: 2 }, true)
    stand.stepSprings(body, world.timestep)
    expect(body.linvel().z).toBeCloseTo(2)
    for (let i = 0; i < 300; i++) { world.step(); stand.stepSprings(body, world.timestep) }
    expect(body.translation().z).toBeGreaterThan(5)
    expect(tilt.angleTo(rest)).toBeLessThan(peak * 0.1)
  } finally {
    mesh.dispose()
    stand.dispose()
    world.free()
  }
})
