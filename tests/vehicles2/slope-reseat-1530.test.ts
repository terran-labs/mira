import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { worldSeed } from '../../shared/params'
import { initPhysics } from '../../src/core/physics'
import { ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { headingOf, seatAfterRebuild } from '../../src/core/worldEntry'
import { createVehicle } from '../../src/vehicles'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => vi.unstubAllGlobals())

it.each([0, 0.68])('keeps heading %j when the nose points straight down', yaw => {
  const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw)
  const noseDown = new Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2)
  expect(headingOf(turn.multiply(noseDown))).toBeCloseTo(yaw, 6)
})

it.each([
  ['cyber', CYBER_CONFIG.standard],
  ['cyber', CYBER_CONFIG.leviathan],
  ['buggy', 0],
] as const)('%s build %i clears the uphill tyres without moving across the slope', (kind, config) => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { performance }))
  vi.stubGlobal('document', new EventTarget())
  const { game, terrain, world } = harness()
  const player = createVehicle(game, terrain, kind, new Vector3(), 0, config, false)
  const x = 12, z = -8, yaw = 0.68
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw)
  const saved: ResumeSnapshot = {
    version: 1, savedAt: Date.now(), room: 'lobby', seed: worldSeed.value, wasHost: true, world: {}, kind,
    colors: player.colors, p: [x, 2, z], q: q.toArray(), v: [0, 0, 0], w: [0, 0, 0],
    wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 12,
  }
  const hill = (a: number, b: number) => 12 + (a - x) * 0.7 + (b - z) * 1.1
  terrain.heightAt = hill
  const session = new ResumeSession({ game, terrain, player, room: saved.room, saved, canSave: () => false, toast: () => {} })
  const check = (rotation: Quaternion) => {
    const { x: a, y, z: b } = player.body.translation()
    expect([a, b]).toEqual([x, z])
    expect(Math.abs(rotation.dot(new Quaternion().copy(player.body.rotation())))).toBeCloseTo(1, 5)
    const gaps = player.getWaterWheels().map(w => {
      const p = new Vector3(w.x, -player.restHeight(), w.z).applyQuaternion(rotation)
      return y + p.y - hill(a + p.x, b + p.z)
    })
    // At least one contact rests on the hill and none starts inside it.
    expect(Math.min(...gaps)).toBeCloseTo(0, 4)
  }
  try {
    expect(session.restoreOnEntry(true)).toBe(true)
    check(q)
    // A rebuild retains roll and velocity and must sample the tunnel floor below a roof.
    q.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.21))
    player.snapPose(new Vector3(x, 2, z), q)
    player.body.setLinvel({ x: 3, y: 0, z: 1 }, true)
    terrain.heightAt = () => 90
    terrain.supportBelow = (a, y, b) => y < 30 ? hill(a, b) : 90
    seatAfterRebuild(player, terrain, false, 0)
    check(q)
    expect(player.body.linvel()).toMatchObject({ x: 3, y: 0, z: 1 })

    // Liquid alone does not move a submerged drive. A new hill that buries
    // the vehicle does require a seat, on the higher surface.
    terrain.liquidHeightAt = () => 25
    player.teleport(new Vector3(x, 20, z), yaw)
    seatAfterRebuild(player, terrain, false, 0)
    expect(player.body.translation().y).toBe(20)
    player.teleport(new Vector3(x, 2, z), yaw)
    seatAfterRebuild(player, terrain, false, 0)
    expect(player.body.translation().y).toBeCloseTo(25 + player.restHeight(), 4)
  } finally {
    session.dispose()
    player.dispose()
    world.free()
  }
})
