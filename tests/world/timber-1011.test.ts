import { beforeAll, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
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
