import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import {
  ChaseCamera,
  clipCameraAgainstWorld,
  vehicleAimClearance,
  type CameraVehicle,
} from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { GROUP_ALL, GROUP_TERRAIN, initPhysics, RAPIER, groups } from '../../src/core/physics'
import type { Terrain } from '../../src/world/Terrain'

beforeAll(initPhysics)
beforeEach(() => {
  for (const p of params.all().filter(p => p.def.group === 'Camera')) params.set(p.def.id, p.def.default)
})

function mockVehicle(kind: string, camOffset: number, zorbRadius = 0): CameraVehicle {
  const object = new THREE.Object3D()
  object.position.set(0, 20, 0)
  const ridePosition = new THREE.Object3D()
  ridePosition.position.set(0, kind === 'cyber' ? 1.35 : 0.94, 0)
  object.add(ridePosition)
  object.updateMatrixWorld(true)
  return {
    kind,
    camOffset,
    object,
    ridePosition,
    zorb: { active: zorbRadius > 0, radius: zorbRadius },
    body: { isValid: () => true, linvel: () => ({ x: 0, y: 0, z: 0 }) },
  } as unknown as CameraVehicle
}

describe('orbit camera reticle clearance & 3D cavern anti-clipping (#516)', () => {
  it('keeps the center aim reticle strictly above every vehicle silhouette from every horizontal and vertical angle', () => {
    const cases: [string, number, number, number][] = [
      ['buggy', 3, 0, 1.5],
      ['omega', 3.5, 0, 1.55],
      ['cyber', 3.5, 0, 1.95],
      ['buggy', 3, 5.25, 2.7], // Zorbed
    ]
    const pitches = [-55, -25, 0, 25, 55]
    const yaws = [0, 90, 180, 270]
    params.set('camera.mode', 2) // Orbit mode

    for (const [kind, offset, zorbR, minClear] of cases) {
      const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.1, 1000)
      const game = { camera, input: { suspended: false } } as unknown as Game
      const terrain = { heightAt: () => -50 } as unknown as Terrain
      const chase = new ChaseCamera(game, terrain)
      const veh = mockVehicle(kind, offset, zorbR)
      chase.setVehicle(veh)
      expect(vehicleAimClearance(veh)).toBeGreaterThanOrEqual(minClear)

      // Test every horizontal & vertical orbit angle.
      for (const yawDeg of yaws) {
        for (const pitchDeg of pitches) {
          ;(chase as unknown as { yaw: number; pitch: number; shownYaw: number; shownPitch: number }).yaw = (yawDeg * Math.PI) / 180
          ;(chase as unknown as { yaw: number; pitch: number; shownYaw: number; shownPitch: number }).shownYaw = (yawDeg * Math.PI) / 180
          ;(chase as unknown as { yaw: number; pitch: number; shownYaw: number; shownPitch: number }).pitch = (pitchDeg * Math.PI) / 180
          ;(chase as unknown as { yaw: number; pitch: number; shownYaw: number; shownPitch: number }).shownPitch = (pitchDeg * Math.PI) / 180
          chase.update(1 / 60)
          // Project vehicle origin into camera space: with a true world-up orbit pivot (#2104),
          // the vertical clearance projects by cos(pitch) and keeps the vehicle strictly below
          // the center aim reticle from every horizontal and vertical orbit angle.
          const pitchRad = (pitchDeg * Math.PI) / 180
          const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion)
          const toVehicle = veh.object.position.clone().sub(camera.position)
          const screenUpOffset = toVehicle.dot(camUp)
          expect(screenUpOffset, `${kind} zorb=${zorbR} yaw=${yawDeg} pitch=${pitchDeg}`).toBeLessThan((-minClear + 0.05) * Math.cos(pitchRad))
        }
      }
      // First-person cockpit view remains locked to ridePosition (#507p2).
      params.set('camera.mode', 1)
      chase.update(1 / 60)
      const rideWorld = veh.ridePosition!.getWorldPosition(new THREE.Vector3())
      expect(camera.position.distanceTo(rideWorld)).toBeLessThan(1e-4)
      params.set('camera.mode', 2)
      chase.dispose()
    }
  })

  it('pulls the orbit camera inside cavern walls and ceilings using 3D Rapier GROUP_TERRAIN collision', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    // Build a cavern wall at z = +4 (behind the vehicle) and a cavern ceiling at y = +5.
    const wall = RAPIER.ColliderDesc.cuboid(20, 10, 0.5)
      .setTranslation(0, 2, 4.5)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
    const ceiling = RAPIER.ColliderDesc.cuboid(20, 0.5, 20)
      .setTranslation(0, 5.5, 0)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
    world.createCollider(wall)
    world.createCollider(ceiling)
    world.step()

    // Direct clipCameraAgainstWorld test against the wall and ceiling.
    const out = new THREE.Vector3()
    const hitWall = clipCameraAgainstWorld(world, new THREE.Vector3(0, 2, 0), new THREE.Vector3(0, 2, 10), 0.35, out)
    expect(hitWall).toBe(true)
    expect(out.z).toBeLessThan(4.0)
    expect(out.z).toBeGreaterThan(2.5)

    const hitCeiling = clipCameraAgainstWorld(world, new THREE.Vector3(0, 2, 0), new THREE.Vector3(0, 9, 0), 0.35, out)
    expect(hitCeiling).toBe(true)
    expect(out.y).toBeLessThan(5.0)
    expect(out.y).toBeGreaterThan(3.5)

    // Integrated ChaseCamera inside the cavern: desired arm at z=+9.25 pulls inside z<4.0 immediately.
    const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.1, 1000)
    const game = { camera, world, input: { suspended: false } } as unknown as Game
    const terrain = { heightAt: () => 0 } as unknown as Terrain
    const chase = new ChaseCamera(game, terrain)
    const veh = mockVehicle('buggy', 3, 0)
    veh.object.position.set(0, 1, 0)
    chase.setVehicle(veh)
    params.set('camera.mode', 2)
    chase.update(1 / 60)
    expect(camera.position.z).toBeLessThan(4.0)
    expect(camera.position.y).toBeLessThan(5.0)
    chase.dispose()
    world.free()
  })
})
