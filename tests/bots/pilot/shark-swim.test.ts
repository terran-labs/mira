import { afterEach, beforeAll, expect, it } from 'vitest'
import { params } from '../../../shared/params'
import { hoverSubMode } from '../../../shared/previewParams'
import { createHovercraftPilot } from '../../../src/bots/pilot/hovercraft'
import type { DriveGoal } from '../../../src/bots/pilot/types'
import { emptyInput } from '../../../src/core/Input'
import { createWorld, FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../../src/core/physics'
import type { Vehicle } from '../../../src/vehicles/Vehicle'
import type { Terrain } from '../../../src/world/Terrain'

beforeAll(initPhysics)
afterEach(() => params.set(hoverSubMode.def.id, hoverSubMode.def.default))

const goal = { x: 0, z: -25, speed: 5, subDepth: 5, swim: { animalX: 10, animalZ: -20, clearance: 7 } }

function fixture(mode: boolean, world?: RAPIER.World, heightAt: Terrain['heightAt'] = () => 0) {
  const vehicle = {
    botDriven: true, isLocal: false, wheelsGrounded: 0, canEnterSub: true, wingsOpen: mode,
    input: { ...emptyInput(), special: mode },
    body: world?.createRigidBody(RAPIER.RigidBodyDesc.dynamic()),
  } as unknown as Vehicle
  const terrain = { liquidKindAt: (_x: number, z: number) => z < -100 ? null : 'water',
    liquidHeightAt: () => 20, heightAt } as unknown as Terrain
  const pilot = createHovercraftPilot(vehicle, terrain, world)
  function drive(next: DriveGoal, y: number, vz = 0, z = 0) {
    const input = emptyInput()
    pilot.drive({ ...next, pose: { pos: { x: 0, y, z }, linvel: { x: 0, y: 0, z: vz },
      rot: { x: 0, y: 0, z: 0, w: 1 } } }, input, FIXED_DT)
    vehicle.input.special = input.special
    return input
  }
  return { vehicle, pilot, drive }
}

it('uses one toggle edge for deep water even when the starting input latch is true', () => {
  params.set(hoverSubMode.def.id, 1)
  const { vehicle, drive } = fixture(false)
  vehicle.input.special = true
  expect(drive(goal, 20.5).special).toBe(false)
  expect(drive(goal, 20.5).special).toBe(false)
  vehicle.wingsOpen = true
  expect(drive(goal, 17).z).toBeLessThan(0)
})

it('brakes a run across the shark clearance and coasts neutral while tethered', () => {
  params.set(hoverSubMode.def.id, 1)
  const { drive } = fixture(true)
  const across = { ...goal, swim: { animalX: 0, animalZ: -8, clearance: 7 } }
  const closing = drive(across, 15, -4)
  expect(closing.brakes).toBe(true)
  expect(closing.y).toBe(0)
  const tow = drive({ ...across, swim: { ...across.swim, tethered: true } }, 16, -7)
  expect(tow).toEqual({ ...emptyInput(), special: true })
})

it('climbs before a shallow bed and keeps the surface handoff through a directive reset', () => {
  params.set(hoverSubMode.def.id, 1)
  const { pilot, drive } = fixture(true, undefined, (_x, z) => z < -2 ? 17 : 0)
  const reef = drive(goal, 15, -3)
  expect(reef.y).toBe(0)
  expect(reef.brakes).toBe(true)
  expect(reef.z).toBeGreaterThan(0)
  pilot.reset()
  const ordinary = { x: 0, z: -110, speed: 8 }
  expect(drive(ordinary, 16).z).toBeGreaterThan(0)
  expect(drive(ordinary, 19.8).special).toBe(false)
})

it('waits to switch to hover until the ascent clears a solid roof', () => {
  params.set(hoverSubMode.def.id, 1)
  const world = createWorld(9.81)
  try {
    const { drive } = fixture(true, world)
    const roof = world.createCollider(RAPIER.ColliderDesc.cuboid(5, .2, 5)
      .setTranslation(0, 20.4, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    world.step()
    drive(goal, 18)
    const ordinary = { x: 0, z: -30, speed: 4 }
    const below = drive(ordinary, 19.8)
    expect(below.special).toBe(true)
    expect(below.z).toBe(0)
    world.removeCollider(roof, true)
    world.step()
    expect(drive(ordinary, 19.8).special).toBe(false)
  } finally { world.free() }
})
