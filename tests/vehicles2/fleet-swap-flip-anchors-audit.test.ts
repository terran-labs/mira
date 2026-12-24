import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { createVehicleSwapper, SWAP_CLEARANCE, swapPlacement } from '../../src/vehicles/swap'
import { cyberBuildFor } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { Omega } from '../../src/vehicles/omega/Omega'
import { Vehicle } from '../../src/vehicles/Vehicle'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { createVehicle } from '../../src/vehicles'
import { harness } from './harness'

beforeAll(initPhysics)

const level = { x: 0, y: 0, z: 0, w: 1 }
const still = { x: 0, y: 0, z: 0 }

describe('fleet swap, flip cooldown, and Omega anchor interpolation invariants', () => {
  it('lifts Cyber Behemoth and Tracks swaps to their true raised resting heights', () => {
    const ground = { heightAt: () => 0 }
    for (const cfg of [CYBER_CONFIG.standard, CYBER_CONFIG.knobby, CYBER_CONFIG.tracks, CYBER_CONFIG.leviathan]) {
      const expectedRest = cyberBuildFor(cfg).baseRest
      const placed = swapPlacement(
        { position: { x: 0, y: 0.2, z: 0 }, rotation: level, linvel: still, angvel: still },
        'cyber',
        ground,
        cfg,
      )
      expect(placed.position.y, `cyber config ${cfg}`).toBeCloseTo(expectedRest + SWAP_CLEARANCE, 6)
    }
  })

  it('preserves player trim color (#529) across vehicle swaps', () => {
    const { game, terrain } = harness()
    Object.assign(game, { add: () => {}, remove: () => {}, time: 0 })
    const start = new THREE.Vector3(0, 1.2, 0)
    const buggy = createVehicle(game, terrain, 'buggy', start, 0)
    buggy.isLocal = true
    buggy.setColors('#2255aa', '#00ffff', '#f5e6c8')
    const slot = new PlayerSlot(buggy)
    const swapper = createVehicleSwapper(game, terrain, slot, () => () => {})
    try {
      const swapped = swapper.swap('cyber', CYBER_CONFIG.knobby)
      expect(swapped.colors.body).toBe('#2255aa')
      expect(swapped.colors.accent).toBe('#00ffff')
      expect(swapped.colors.trim).toBe('#f5e6c8')
      const back = swapper.swap('omega', 0)
      expect(back.colors.trim).toBe('#f5e6c8')
    } finally {
      swapper.dispose()
      slot.current.dispose()
    }
  })

  it('never offers canFlip during FLIP_COOLDOWN when flipPossible() would ignore the press', () => {
    const { game, terrain } = harness()
    const g = game as unknown as { time: number }
    g.time = 10
    const buggy = createVehicle(game, terrain, 'buggy', new THREE.Vector3(0, 1.0, 0), 0)
    buggy.isLocal = true
    try {
      const upsideDown = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, Math.PI))
      buggy.body.setRotation(upsideDown, true)
      buggy.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      buggy.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      expect(buggy.flipUpright()).toBe(true)

      const startTime = g.time
      const dt = 1 / 60
      for (let step = 0; step < 36; step++) {
        g.time += dt
        buggy.body.setTranslation({ x: 0, y: 1.0, z: 0 }, true)
        buggy.body.setRotation(upsideDown, true)
        buggy.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        buggy.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
        buggy.fixedUpdate(dt)
        if (g.time - startTime < Vehicle.FLIP_COOLDOWN - 1e-4) {
          expect(buggy.flipPossible()).toBe(false)
          expect(buggy.canFlip).toBe(false)
        }
      }
    } finally {
      buggy.dispose()
    }
  })

  it('interpolates Omega drawnNose and drawnTowHitch with alpha-slerped quaternion rather than stale object.quaternion', () => {
    const { game, terrain } = harness()
    const omega = new Omega(game, terrain, new THREE.Vector3(0, 2, 0), 0, 0)
    try {
      const q0 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0)
      const q1 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
      omega.snapPose(new THREE.Vector3(0, 2, 0), q0)
      omega.body.setRotation(q1, true)
      omega.postPhysics(1 / 60)

      const qMid = new THREE.Quaternion().slerpQuaternions(q0, q1, 0.5)
      const expectedNose = omega.noseLocal(new THREE.Vector3()).applyQuaternion(qMid).add(new THREE.Vector3(0, 2, 0))
      const expectedHitch = omega.towHitchLocal(new THREE.Vector3()).applyQuaternion(qMid).add(new THREE.Vector3(0, 2, 0))

      const gotNose = omega.drawnNose(0.5, new THREE.Vector3())
      const gotHitch = omega.drawnTowHitch(0.5, new THREE.Vector3())
      expect(gotNose.distanceTo(expectedNose)).toBeLessThan(1e-4)
      expect(gotHitch.distanceTo(expectedHitch)).toBeLessThan(1e-4)
    } finally {
      omega.dispose()
    }
  })
})
