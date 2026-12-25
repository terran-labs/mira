import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { ChaseCamera, type CameraVehicle } from '../../src/core/ChaseCamera'
import { initPhysics, GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../src/core/physics'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

beforeAll(initPhysics)
afterEach(() => {
  vi.unstubAllGlobals()
  for (const p of params.all().filter(p => p.def.group === 'Camera')) params.set(p.def.id, p.def.default)
})

function setup(aspect = 16 / 9, water = -Infinity) {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const camera = new T.PerspectiveCamera(80, aspect, .5, 2000)
  const game = { camera, world, input: { suspended: false } } as unknown as Game
  const terrain = { heightAt: () => 0, liquidHeightAt: () => water, size: 256 } as unknown as Terrain
  const chase = new ChaseCamera(game, terrain)
  const object = new T.Group()
  object.position.y = .69
  const vehicle = {
    kind: 'buggy', object, isLocal: true, input: { x: 0, y: 0, z: 0, w: 0 }, camOffset: 3,
    zorb: { active: false, radius: 0 }, body: world.createRigidBody(RAPIER.RigidBodyDesc.fixed()),
  } as unknown as CameraVehicle
  const step = () => { chase.update(1 / 60, 1); camera.updateMatrixWorld(true) }
  chase.setVehicle(vehicle)
  for (let i = 0; i < 40; i++) step()
  return { chase, camera, vehicle, world, step }
}

describe('the view beside the Buggy', () => {
  it.each(['water', 'rock', 'reduced motion', 'remote'])('leaves chase alone for %s', condition => {
    const { chase, camera, vehicle, world, step } = setup(16 / 9, condition === 'water' ? 3 : -Infinity)
    try {
      if (condition === 'rock') {
        world.createCollider(RAPIER.ColliderDesc.cuboid(.42, 2, .44)
          .setTranslation(-3, 2, -2.2).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
        world.step()
      }
      if (condition === 'reduced motion') vi.stubGlobal('matchMedia', () => ({ matches: true }))
      if (condition === 'remote') vehicle.isLocal = false
      const start = camera.position.clone(), fov = camera.fov
      const advance = chase.beginEntryView(vehicle)
      for (let i = 0; i < 30; i++) {
        advance?.(i / 60)
        step()
        expect(camera.fov).toBe(fov)
        expect(camera.position.distanceTo(start)).toBeLessThan(.01)
      }
    } finally { world.free() }
  })

  it.each(['look', 'zoom', 'steer', 'throttle'])('shows both hands above portrait controls and gives back the camera on %s', input => {
    const { chase, camera, vehicle, world, step } = setup(390 / 844)
    try {
      const fov = camera.fov, advance = chase.beginEntryView(vehicle)!
      for (let i = 0; i < 23; i++) { advance(.2); step() }
      for (const z of [-.211, .251]) {
        const p = vehicle.object.localToWorld(new T.Vector3(-.396, .76, z)).project(camera)
        expect(Math.abs(p.x)).toBeLessThan(.93)
        expect(p.y).toBeGreaterThan(-.52)
        expect(p.y).toBeLessThan(.93)
      }
      const near = camera.fov
      expect(near).toBeLessThan(fov)
      if (input === 'look') chase.look(4, -3)
      if (input === 'zoom') chase.zoom(-100)
      if (input === 'steer') vehicle.input.x = 1
      if (input === 'throttle') vehicle.input.y = 1
      step()
      expect(camera.fov).toBeGreaterThan(near)
      expect(camera.fov).toBeLessThan(fov)
      vehicle.input.x = vehicle.input.y = 0
      for (let i = 0; i < 45; i++) { advance(.83); step() }
      expect(camera.fov).toBeCloseTo(fov)
    } finally { world.free() }
  })
})
