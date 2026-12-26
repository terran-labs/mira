import { beforeAll, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { GROVE_FERN } from '../../src/world/terrain/groveFernSites'
import {
  addPartingPlants, clearLandHulls, landPartActiveCount, landPartGap, landPartSlotAt,
  partVertex, publishLandHulls, type PartingPlant,
} from '../../src/world/terrain/landParting'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

const fleet = VEHICLE_KINDS.flatMap(({ kind }) => {
  const configs = vehicleConfigs(kind, { includeLabOnly: true })
  return (configs.length ? configs : [{ id: 0, name: 'standard' }]).map(c => ({ kind, config: c.id, name: c.name }))
})

it.each(fleet)('parts ferns at the actual footprint of $kind $name', ({ kind, config }) => {
  const { game, terrain, world } = harness()
  const yaw = 0.63, fx = -Math.sin(yaw), fz = -Math.cos(yaw)
  const vehicle = createVehicle(game, terrain, kind, new Vector3(0, 1, 0), yaw, config)
  const plants: PartingPlant[] = []
  const stop = addPartingPlants(() => plants)
  try {
    const { nose, tail, beam } = vehicle.standingPlan()
    const reach = GROVE_FERN.reach * GROVE_FERN.scaleGreat
    function fern(along: number, across: number) {
      const id = plants.length
      plants.push({ id, key: id, lean: true, reach, y: 0, x: along * fx + across * fz, z: along * fz - across * fx })
    }
    // Even the largest fern stays upright outside the bumper and tyre line.
    fern(nose + 1.8, 0)
    fern(-tail - 1.5, 0)
    fern(0, beam + 1.5)
    fern(nose, 0)
    fern(0, -beam)
    fern(-tail, 0)
    fern(0, 0)
    const step = () => publishLandHulls([vehicle], 2048, FIXED_DT)
    const fold = (id: number) => {
      for (let i = 0; i < landPartActiveCount(); i++) {
        const { plant, lean } = landPartSlotAt(i)
        if (plant.z === id) return Math.hypot(lean.z, lean.w)
      }
      return 0
    }
    step()
    const first = fold(3)
    expect(first).toBeGreaterThan(0)
    vehicle.body.setLinvel({ x: fx * 20, y: 0, z: fz * 20 }, true)
    for (let i = 0; i < 20; i++) step()
    // An upright plant has no slot at all, even when moving fast toward it.
    expect(Array.from({ length: landPartActiveCount() }, (_, i) => landPartSlotAt(i).plant.z).sort()).toEqual([3, 4, 5, 6])
    expect(fold(3)).toBeGreaterThan(first)
    expect(fold(4)).toBeGreaterThan(0)
    expect(fold(5)).toBeGreaterThan(0)
    expect(fold(6)).toBeGreaterThan(0.8)
    vehicle.teleport(new Vector3(20, 1, 20))
    step()
    expect(fold(6)).toBeGreaterThan(0)
    for (let i = 0; i < 6 / FIXED_DT; i++) step()
    expect(landPartActiveCount()).toBe(0)
  } finally {
    stop()
    clearLandHulls()
    vehicle.dispose()
    world.free()
  }
})

it('leaves a Tropic frond clear of the bumper and presses it under the hull', () => {
  const box = { x: 0, y: 1, z: 0, fx: 0, fz: 1, halfLength: 2, halfWidth: 1, halfHeight: 0.6 }
  const height = (z: number) => partVertex(box, 0, 4, 0, 1, z, landPartGap.value, undefined, 0, 'press').y
  expect(height(box.halfLength + 0.2)).toBe(1)
  expect(height(box.halfLength)).toBeLessThan(1)
  expect(height(box.halfLength - 0.2)).toBeLessThan(box.y - box.halfHeight)
})
