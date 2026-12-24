/**
 * #507 Part 2: Cockpit / Ride camera (`camMode === 1`) and first-person scope stay locked to the
 * driver's seat at the waterline instead of being pushed vertically by WaterEffects.applyLens()
 * or ChaseCamera's constrainCamera(). Chase (`camMode === 0`) keeps normal waterline & ground rules.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { ChaseCamera, camMode } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { WaterEffects } from '../../src/world/water/WaterEffects'
import { newLensState } from '../../src/world/water/underwaterCamera'
import { waterUnderwater } from '../../src/world/water/underwater'

afterEach(() => {
  params.set(camMode.def.id, camMode.def.default)
  params.set(waterUnderwater.def.id, waterUnderwater.def.default)
})

describe('#507 Part 2 cockpit waterline lock', () => {
  it('locks ChaseCamera directly to ridePosition in Cockpit (mode 1) and first-person scope without clearance or waterline push-off', () => {
    const camera = new THREE.PerspectiveCamera(60)
    const game = { camera, input: { suspended: false } } as unknown as Game
    // Seat sits 0.9 m above the lakebed (below camClearance = 1.2 m) and right at the waterline (1.0 m),
    // where constrainCamera used to lift it up to surface + 1.2 = 2.2 m.
    const terrain = { heightAt: () => 0, liquidHeightAt: () => 1.0, liquidKindAt: () => 'water' as const } as unknown as Terrain
    const chase = new ChaseCamera(game, terrain)

    const root = new THREE.Object3D()
    root.position.set(10, 0.0, -20)
    const seat = new THREE.Object3D()
    seat.position.set(0, 0.9, -0.25)
    root.add(seat)
    root.updateMatrixWorld(true)

    chase.setVehicle({
      object: root,
      ridePosition: seat,
      camOffset: 1.8,
      body: { linvel: () => ({ x: 0, y: 0, z: 0 }) },
    } as never)

    try {
      // Cockpit / Ride mode (camMode = 1): pinned directly to seat world position, firstPerson = true.
      params.set(camMode.def.id, 1)
      chase.update(1 / 60)
      const expected = seat.getWorldPosition(new THREE.Vector3())
      expect(camera.userData.firstPerson).toBe(true)
      expect(camera.userData.seat).toBe(root)
      expect(camera.position.distanceTo(expected)).toBeLessThan(1e-5)

      // Scope-held in Chase mode (camMode = 0, scopeHeld = true): also firstPerson = true and pinned to seat.
      params.set(camMode.def.id, 0)
      ;(chase as unknown as { scopeHeld: boolean }).scopeHeld = true
      chase.update(1 / 60)
      expect(camera.userData.firstPerson).toBe(true)
      expect(camera.userData.seat).toBe(root)
      expect(camera.position.distanceTo(expected)).toBeLessThan(1e-5)

      // Normal Chase mode (camMode = 0, scopeHeld = false): firstPerson = false and clearance stays active.
      ;(chase as unknown as { scopeHeld: boolean }).scopeHeld = false
      chase.update(1 / 60)
      expect(camera.userData.firstPerson).toBe(false)
      expect(camera.userData.seat).toBeNull()
      expect(camera.position.y).toBeGreaterThanOrEqual(1.2)
    } finally {
      chase.dispose()
    }
  })

  it('exempts Cockpit (mode 1) and first-person scope from WaterEffects.applyLens waterline push while keeping Chase active', () => {
    params.set(waterUnderwater.def.id, true)
    const camera = new THREE.PerspectiveCamera(60)
    const surfaceY = 2.0
    const terrain = {
      liquidKindAt: () => 'water' as const,
      liquidHeightAt: () => surfaceY,
    } as unknown as Terrain
    const fx = Object.create(WaterEffects.prototype) as unknown as {
      game: { camera: THREE.PerspectiveCamera }
      terrain: Terrain
      lens: ReturnType<typeof newLensState>
      applyLens: (dt: number, knownWaterSurface?: number) => void
    }
    fx.game = { camera }
    fx.terrain = terrain
    fx.lens = newLensState()

    // Cockpit mode right at the waterline (surfaceY + 0.03 m, inside stepLens's clearance band):
    // must remain at exact seat Y with zero vertical detachment across wave crests.
    params.set(camMode.def.id, 1)
    camera.userData.firstPerson = true
    for (let i = 0; i < 60; i++) {
      const waveSurface = surfaceY + 0.25 * Math.sin(i * 0.2)
      const seatY = surfaceY + 0.03
      camera.position.set(0, seatY, 0)
      fx.applyLens(1 / 60, waveSurface)
      expect(camera.position.y).toBeCloseTo(seatY, 6)
    }

    // First-person scope while camMode = 0: also stays locked at seat Y.
    params.set(camMode.def.id, 0)
    camera.userData.firstPerson = true
    camera.position.set(0, surfaceY + 0.02, 0)
    fx.applyLens(1 / 60, surfaceY)
    expect(camera.position.y).toBeCloseTo(surfaceY + 0.02, 6)

    // Normal Chase (camMode = 0, firstPerson = false): waterline lens rule still pushes out of the wave band.
    camera.userData.firstPerson = false
    fx.lens = newLensState()
    camera.position.set(0, surfaceY + 0.5, 0)
    fx.applyLens(1 / 60, surfaceY)
    camera.position.set(0, surfaceY + 0.02, 0)
    fx.applyLens(1 / 60, surfaceY)
    expect(camera.position.y).toBeGreaterThan(surfaceY + 0.1)
  })
})
