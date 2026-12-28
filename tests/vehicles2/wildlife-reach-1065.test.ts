import { beforeAll, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { buggyTyreSize } from '../../src/vehicles/buggyParams'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { createCreatureShieldState, createShieldBounce, SHIELD_DEFAULT_VEHICLE_RADIUS, stepCreatureShield } from '../../src/world/creatures/shield'
import { harness } from './harness'

beforeAll(initPhysics)

const fleet = VEHICLE_KINDS.flatMap(({ kind }) => {
  const configs = vehicleConfigs(kind, { includeLabOnly: true })
  return (configs.length ? configs : [{ id: 0, name: 'standard' }]).map(c => ({ kind, config: c.id, name: c.name }))
})

it.each(fleet)("every vehicle stops at an animal's shield: $kind $name", ({ kind, config }) => {
  const { game, terrain, world } = harness()
  const vehicle = createVehicle(game, terrain, kind, new Vector3(0, 2, 0), 0, config)
  try {
    expect([vehicle.kind, vehicle.config]).toEqual([kind, config])
    const plan = vehicle.standingPlan()
    expect(Math.min(plan.beam, plan.nose, plan.tail)).toBeGreaterThan(0)
    // A thin shield extends 65 cm beyond the animal. Approach straight on,
    // including two physics steps between pictures on a slower screen.
    const skin = .6
    const animal = { x: 0, y: 0, z: 0, radius: skin + .65, naturalEscape: false }
    for (const [speed, frames] of [[5, 60], [25, 30]]) {
      const state = createCreatureShieldState(), bounce = createShieldBounce()
      const car = { id: 1, x: 0, y: 0, z: 0, heading: 0, vx: 0, vz: -speed, ...plan }
      for (let frame = 0; frame < frames * 2; frame++) {
        const t = frame / frames
        car.z = plan.nose + skin + 5 - speed * FIXED_DT * Math.floor(t / FIXED_DT)
        if (stepCreatureShield(state, animal, [car], t, 1, bounce)) break
      }
      expect(bounce.vz).toBeGreaterThan(0)
      expect(car.z - plan.nose).toBeGreaterThanOrEqual(skin)
    }
  } finally {
    vehicle.dispose()
    world.free()
  }
})

it('preserves Buggy contact in every direction and catches the extra length of a Leviathan', () => {
  const { game, terrain, world } = harness()
  const at = new Vector3(0, 2, 0)
  const buggy = createVehicle(game, terrain, 'buggy', at, 0)
  const truck = createVehicle(game, terrain, 'cyber', at, 0, CYBER_CONFIG.leviathan)
  const animal = { x: 0, y: 0, z: 0, radius: 1, naturalEscape: false }
  const old = SHIELD_DEFAULT_VEHICLE_RADIUS + animal.radius
  function hits(vehicle: typeof buggy, heading: number, z: number) {
    const car = { id: 1, x: 0, y: 0, z, heading, vx: 0, vz: -5, ...vehicle.standingPlan() }
    return stepCreatureShield(createCreatureShieldState(), animal, [car], 1, 1, createShieldBounce())
  }
  const size = buggyTyreSize.value
  try {
    for (let i = 0; i < 16; i++) {
      expect(hits(buggy, i * Math.PI / 8, old + .01)).toBe(false)
      expect(hits(buggy, i * Math.PI / 8, old - .01)).toBe(true)
    }
    const extra = truck.standingPlan().nose - buggy.standingPlan().nose
    expect(hits(truck, 0, old + extra / 2)).toBe(true)
    expect(hits(truck, Math.PI / 2, old + extra / 2)).toBe(false)

    // A live tyre resize must invalidate the cached width even with the same hull.
    const standard = buggy.standingPlan().beam
    params.set(buggyTyreSize.def.id, buggyTyreSize.def.max!)
    buggy.teleport(at)
    expect(buggy.standingPlan().beam).toBeGreaterThan(standard)
  } finally {
    params.set(buggyTyreSize.def.id, size)
    truck.dispose()
    buggy.dispose()
    world.free()
  }
})
