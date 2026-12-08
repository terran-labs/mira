import { Group, Quaternion, Vector3 } from 'three/webgpu'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { defaultForChannel, params } from '../../shared/params'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { groundColour } from '../../src/vehicles/effects/groundTone'
import { VehicleSurfaceResponse, vehicleWetBounce, type VehicleWetBounceState } from '../../src/vehicles/wetBounce'
import { harness } from './harness'

beforeAll(initPhysics)
const previous = vehicleWetBounce.value
afterEach(() => params.set('vehicle.wetBounce', previous))

it('keeps the highest wetted plane attached to the hull and dries independently of frame rate', () => {
  const { world, terrain } = harness()
  try {
    let level = 4
    const owner = new Group()
    owner.position.y = 4
    owner.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), .5)
    terrain.liquidKindAt = () => 'water'
    terrain.liquidHeightAt = () => level
    const state = new VehicleSurfaceResponse(terrain, owner)
    state.sample(0, -1, 0); state.finish(.02)
    const localUp = new Vector3(0, 1, 0).applyQuaternion(new Quaternion().copy(owner.quaternion).invert())
    expect(state.wetNormal.distanceTo(localUp)).toBeLessThan(1e-6)
    expect(state.wetHeight).toBe(0)
    level -= .2
    owner.quaternion.identity()
    state.sample(0, -1, 0); state.finish(.02)
    expect(state.wetHeight).toBe(0)
    expect(state.wetNormal.distanceTo(localUp)).toBeLessThan(1e-6)
    state.finish(7.5)
    const halfway = state.wetness
    for (let i = 0; i < 75; i++) state.finish(.1)
    expect(halfway).toBeGreaterThan(0)
    expect(state.wetness).toBeCloseTo(halfway * halfway, 8)
    expect(state.wetness).toBeLessThan(.05)
    state.finish(60)
    expect(state.wetness).toBe(0)
  } finally { world.free() }
})

it.each(['buggy', 'jet', 'hovercraft'] as const)('%s tracks shore contact on local and kinematic remote owners', kind => {
  const { terrain, game, world } = harness()
  const v = createVehicle(game, terrain, kind, new Vector3(0, 3, 0), 0)
  const state = v.object.userData.vehicleWetBounce as VehicleWetBounceState
  terrain.surfaceAt = () => 'sand'
  terrain.lookIndex = () => 1
  let liquid: 'water' | 'lava' | null = 'water'
  // The centre is ashore. Only the wheels, pads or wing beyond the bank can wet this owner.
  terrain.liquidKindAt = x => x > .3 ? liquid : null
  terrain.liquidHeightAt = () => 5
  try {
    expect(defaultForChannel(vehicleWetBounce.def, 'production')).toBe(0)
    expect(defaultForChannel(vehicleWetBounce.def, 'beta')).toBe(1)
    params.set('vehicle.wetBounce', 1)
    for (const local of [true, false]) {
      v.isLocal = local
      v.body.setBodyType(local ? RAPIER.RigidBodyType.Dynamic : RAPIER.RigidBodyType.KinematicPositionBased, true)
      v.resetForWorld()
      liquid = 'lava'
      v.update(.02, 1)
      expect(state.wetness).toBe(0)
      liquid = null // frozen surfaces return no liquid kind in ProceduralTerrain
      v.update(.02, 1)
      expect(state.wetness).toBe(0)
      liquid = 'water'
      v.update(.02, 1)
      expect(state.wetness).toBe(1)
      expect(state.groundColor.toArray()).toEqual(groundColour(1, 'sand'))
      expect(state.groundGain).toBeGreaterThan(0)
      const line = state.wetHeight
      v.teleport(new Vector3(0, 18, 0))
      v.update(.1, 1)
      expect(state.wetness).toBeLessThan(1)
      expect(state.wetHeight).toBe(line)
      expect(state.groundGain).toBe(0)
      v.teleport(new Vector3(0, 3, 0))
    }
    params.set('vehicle.wetBounce', 0)
    v.update(.02, 1)
    expect(state.wetness).toBe(0)
    expect(state.groundGain).toBe(0)
    expect(Object.keys(v.object.userData)).not.toContain('vehicleWetBounce')
  } finally { v.dispose(); world.free() }
})

it('wets shallow buggy tyres with the origin ashore and skips response sampling when disabled', () => {
  const { terrain, game, world } = harness()
  const v = createVehicle(game, terrain, 'buggy', new Vector3(0, 3, 0), 0)
  const state = v.object.userData.vehicleWetBounce as VehicleWetBounceState
  const shore = vi.fn((x: number) => x > .5 ? 'water' as const : null)
  terrain.liquidKindAt = shore
  let level = 5
  terrain.liquidHeightAt = () => level
  try {
    params.set('vehicle.wetBounce', 1)
    v.update(.02, 1)
    expect(state.wetHeight).toBeCloseTo(2)
    v.teleport(new Vector3(0, 18, 0))
    v.update(15, 1)
    expect(state.wetness).toBeGreaterThan(.001)
    expect(state.wetness).toBeLessThan(.05)
    v.teleport(new Vector3(0, 3, 0))
    level = 2.8
    v.update(.02, 1)
    expect(state.wetness).toBe(1)
    expect(state.wetHeight).toBeCloseTo(-.2)
    level = 5
    v.update(.02, 1)
    expect(state.wetHeight).toBeCloseTo(2)
    params.set('vehicle.wetBounce', 0)
    shore.mockClear()
    v.update(.02, 1)
    expect(shore).not.toHaveBeenCalled()
    expect(state.wetness).toBe(0)
    level = 2.8
    params.set('vehicle.wetBounce', 1)
    v.update(.02, 1)
    expect(state.wetHeight).toBeCloseTo(-.2)
    level = 5
    v.update(.02, 1)
    v.resetForWorld()
    expect(state.wetness).toBe(0)
    level = 2.8
    v.update(.02, 1)
    expect(state.wetHeight).toBeCloseTo(-.2)
  } finally { v.dispose(); world.free() }
})
