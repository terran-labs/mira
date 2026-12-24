/**
 * Blocking #705 real-cut cavern invariants for Vehicle Switch (`swapPlacement` / `seabedFloor` /
 * `Materialize`), Flip Upright & `heightAboveSurface`, and Reload/Rebuild (`safeResumePosition` /
 * `reseatPosition`).
 *
 * Bugs these catch:
 * 1. Pressing V to switch vehicles while parked (`atRest: true`) inside a #705 cavern catapulting
 *    the vehicle +85 m onto the exterior mountain peak because `seabedFloor` read `heightAt`
 *    instead of `supportBelow`.
 * 2. `Materialize.begin(..., { swap: 'resting' })` lifting a resting vehicle swap onto the
 *    exterior hill above a cavern.
 * 3. `Vehicle.heightAboveSurface()` reporting 0 m while airborne inside a cavern because it
 *    measured clearance against the mountain roof overhead instead of `supportBelow`.
 * 4. Reload resume or same-world rebuild clamping a cavern-interior vehicle onto the hill roof.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { safeResumePosition } from '../../src/core/resume'
import { reseatPosition } from '../../src/core/worldEntry'
import { seabedFloor, swapPlacement, SWAP_CLEARANCE } from '../../src/vehicles/swap'
import { Materialize } from '../../src/vehicles/effects/Materialize'
import { Vehicle } from '../../src/vehicles/Vehicle'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

beforeAll(initPhysics)

function cavernTerrain(floorY = 17, roofY = 105) {
  return {
    size: 512,
    heightAt: () => roofY,
    supportBelow: (_x: number, y: number, _z: number) => (y < 40 ? floorY : roofY),
    liquidHeightAt: () => -Infinity,
    liquidKindAt: () => null,
    normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new THREE.Vector3(0, roofY + 1, 0), heading: 0 }),
    dispose() {},
  } as unknown as Terrain
}

describe('#705 cavern gameplay invariants (swap, materialize, flip, resume, heightAboveSurface)', () => {
  it('keeps seabedFloor and swapPlacement on the cavern floor across every vehicle kind', () => {
    const t = cavernTerrain(17, 105)
    expect(seabedFloor(t, 0, 0, 18)).toBe(17)
    // Exterior above the mountain roof still uses roofY
    expect(seabedFloor(t, 0, 0, 106)).toBe(105)

    const pose = {
      position: { x: 0, y: 17.6, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      linvel: { x: 0, y: 0, z: 0 },
      angvel: { x: 0, y: 0, z: 0 },
    }
    for (const kind of ['buggy', 'omega', 'cyber', 'hovercraft', 'jet'] as const) {
      const place = swapPlacement(pose, kind, t, 0)
      expect(place.position.y, `${kind} swap Y stays inside cavern`).toBeLessThan(22)
      expect(place.position.y, `${kind} swap Y rests above cavern floor`).toBeGreaterThanOrEqual(17 + SWAP_CLEARANCE)
    }

    // Underwater bed behavior remains intact outside caverns (#81)
    const ocean = {
      heightAt: () => -12,
      supportBelow: () => -12,
      liquidHeightAt: () => 0,
      liquidKindAt: () => 'water' as const,
    }
    expect(seabedFloor(ocean, 0, 0, -8)).toBe(-12)
    expect(seabedFloor(ocean, 0, 0, 2)).toBe(0)
  })

  it('keeps Materialize resting swaps on the cavern floor instead of lifting them to the mountain roof', () => {
    const world = createWorld(9.81)
    const terrain = cavernTerrain(17, 105)
    const scene = new THREE.Scene()
    const game = { world, scene, camera: new THREE.PerspectiveCamera(), time: 0, add: <T,>(x: T) => x } as unknown as Game
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 17.8, 0))
    world.createCollider(RAPIER.ColliderDesc.ball(0.8), body)
    const obj = new THREE.Group()
    const vehicle = {
      kind: 'buggy',
      body,
      object: obj,
      colors: { body: '#2288ff', accent: '#00ffff', trim: '#111111' },
      restHeight: () => 0.7,
      energyTint: () => '#00ffff',
      setHidden: () => {},
      snapPose(pos: THREE.Vector3, rot: THREE.Quaternion) {
        body.setTranslation(pos, true)
        body.setRotation(rot, true)
        obj.position.copy(pos)
        obj.quaternion.copy(rot)
      },
      teleport(pos: THREE.Vector3) {
        body.setTranslation(pos, true)
        obj.position.copy(pos)
      },
    } as unknown as Vehicle

    const mat = new Materialize(game, terrain)
    try {
      void mat.begin(vehicle, { swap: 'resting' })
      expect(body.translation().y).toBeLessThan(22)
      expect(body.translation().y).toBeGreaterThanOrEqual(17.5)
    } finally {
      mat.dispose()
      world.free()
    }
  })

  it('reports real cavern floor clearance in Vehicle.heightAboveSurface under a 105 m roof', () => {
    const terrain = cavernTerrain(17, 105)
    const stub = Object.create(Vehicle.prototype) as Record<string, unknown>
    stub.terrain = terrain
    stub.currPos = new THREE.Vector3(0, 22.7, 0)
    stub.currQuat = new THREE.Quaternion()
    stub.kind = 'buggy'
    stub.zorb = { active: false }
    stub.restHeight = () => 0.7
    // 22.7 - 0.7 = 22.0 contact height; 22.0 - 17.0 cavern floor = 5.0 m clearance (was 0 against 105 m roof!)
    expect((stub as unknown as Vehicle).heightAboveSurface()).toBeCloseTo(5.0, 2)
  })

  it('keeps reload safeResumePosition and rebuild reseatPosition inside the cavern', () => {
    const terrain = cavernTerrain(17, 105)
    const snap = {
      p: [0, 17.8, 0] as [number, number, number],
      r: [0, 0, 0, 1] as [number, number, number, number],
      room: 'public-alpine',
      seed: 4,
      kind: 'buggy',
      savedAt: Date.now(),
    } as unknown as Parameters<typeof safeResumePosition>[0]
    expect(safeResumePosition(snap, terrain)).toBe(true)
    const reseated = reseatPosition({ x: 0, y: 17.8, z: 0 }, terrain, 0.7)
    expect(reseated.y).toBeCloseTo(17.7, 2)
  })
})
