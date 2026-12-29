import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import * as T from 'three/webgpu'
import type { System } from '../../src/core/Game'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, markTerrainFloor, RAPIER } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import type { Rey } from '../../src/vehicles/rey/Rey'
import { capturePlayerSwap, createVehicleSwapper } from '../../src/vehicles/swap'
import { harness } from './harness'

beforeAll(initPhysics)

async function park(incline = 0, downhill = false) {
  const { game, world, terrain, step } = harness(9.81, false)
  const axis = downhill ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 0, 1)
  const q = new T.Quaternion().setFromAxisAngle(axis, incline)
  const up = new T.Vector3(0, 1, 0).applyQuaternion(q)
  terrain.heightAt = (x, z) => -((x - 11) * up.x + (z - 5) * up.z) / up.y
  terrain.normalAt = (_x, _z, out) => out.copy(up)
  markTerrainFloor(world.createCollider(RAPIER.ColliderDesc.cuboid(100, .5, 100).setRotation(q)
    .setTranslation(11 - up.x / 2, -up.y / 2, 5 - up.z / 2).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))))
  world.step()
  const systems = new Set<System>()
  Object.assign(game, {
    add(system: System) { systems.add(system); return system },
    remove(system: System) { systems.delete(system) },
  })
  const car = new MiraBuggy(game, terrain, new T.Vector3(11, .69, 5), .8, 'buggy', () => new MiraBuggySkin())
  car.isLocal = true
  const slot = new PlayerSlot(car)
  const swapper = createVehicleSwapper(game, terrain, slot, () => () => {})
  onTestFinished(() => { swapper.dispose(); slot.current.dispose(); world.free() })
  expect(await car.waitForCoveredBody()).toBe(true)
  // Larger tyres raise the body during construction, before the first render.
  car.object.position.copy(car.body.translation())
  if (incline) {
    car.snapPose(car.object.position, q)
    car.object.quaternion.copy(q)
  }
  car.wheelsGrounded = 4
  const begin = vi.fn()
  const presentation = { wasHeld: false, isHeld: () => false, permitted: () => true,
    materialize: { begin, depart: vi.fn(), cancel: vi.fn() } }
  const frame = (dt = 1 / 60) => {
    for (const system of systems) if (system !== slot.current) system.update?.(dt, 1)
  }
  const swap = () => {
    const pose = capturePlayerSwap(slot.current, world)
    begin.mockClear()
    swapper.swap(slot.current === car ? 'rey' : 'buggy', 0, pose, presentation)
    return begin.mock.calls.length === 0
  }
  const sample = () => {
    for (const system of systems) if (system !== slot.current) system.postPhysics?.(FIXED_DT)
  }
  return { game, car, terrain, slot, presentation, frame, swap, world, sample, step }
}

it('uses the standard switch in both directions even beside a fully settled Buggy', async () => {
  const { car, slot, frame, swap, sample, step } = await park()
  for (let i = 0; i < 100; i++) {
    step(car)
    sample()
  }
  expect(swap()).toBe(false)
  const rey = slot.current as Rey
  frame()
  expect(rey.kind).toBe('rey')
  expect(rey.rig.object.parent).toBe(rey.object)
  expect(car.body.isEnabled()).toBe(false)
  rey.wheelsGrounded = 2
  expect(swap()).toBe(false)
  frame()
  expect(slot.current).toBe(car)
  expect(car.object.getObjectByName('rey-rig')).toBeUndefined()
  expect(rey.rig.object.parent).toBe(rey.object)
})
