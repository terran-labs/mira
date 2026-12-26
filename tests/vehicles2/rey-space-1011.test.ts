import { Vector3 } from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { Rey } from '../../src/vehicles/rey/Rey'
import { capturePlayerSwap, createVehicleSwapper } from '../../src/vehicles/swap'
import { hullOf } from '../../src/world/terrain/seaShaft'
import { harness } from './harness'

beforeAll(initPhysics)

function setup() {
  const { game, world, terrain } = harness()
  Object.assign(game, { add: (item: unknown) => item, remove() {} })
  const rey = new Rey(game, terrain, new Vector3(0, 1, 0), 0)
  rey.isLocal = true
  rey.wheelsGrounded = 2
  const slot = new PlayerSlot(rey)
  const swapper = createVehicleSwapper(game, terrain, slot, () => () => {})
  return {
    rey, terrain, world,
    change: (kind: VehicleKind) => swapper.swap(kind, 0, capturePlayerSwap(rey, world), {
      wasHeld: false, isHeld: () => false, permitted: () => false,
    }),
    dispose() { swapper.dispose(); slot.current.dispose(); world.free() },
  }
}

it.each(VEHICLE_KINDS.map(v => v.kind).filter(k => k !== 'rey'))('leaves room for the whole %s beside a wall, even while walking', kind => {
  const { rey, world, change, dispose } = setup()
  try {
    // Long enough that no vehicle can get round either end in one switch.
    world.createCollider(RAPIER.ColliderDesc.cuboid(.1, 5, 25).setTranslation(.8, 5, 0))
    world.step()
    rey.body.setLinvel({ x: 0, y: 0, z: -1.9 }, true)
    const vehicle = change(kind)
    expect(vehicle).not.toBe(rey)
    const p = vehicle.body.translation()
    expect(Math.hypot(p.x, p.z)).toBeLessThanOrEqual(7.5)
    expect(p.x + hullOf(vehicle.body).halfWidth).toBeLessThan(.7)
    expect(vehicle.body.linvel().z).toBeCloseTo(-1.9)
  } finally { dispose() }
})

it('keeps an open spot and refuses a place on a different floor', () => {
  for (const blocked of [false, true]) {
    const { rey, terrain, change, dispose } = setup()
    try {
      terrain.meetClear = (x, z) => !blocked || x > 1
      terrain.heightAt = x => x > 1 ? -3 : 0
      const vehicle = change('buggy')
      expect(vehicle === rey).toBe(blocked)
      expect(vehicle.body.translation()).toMatchObject({ x: 0, z: 0 })
    } finally { dispose() }
  }
})
