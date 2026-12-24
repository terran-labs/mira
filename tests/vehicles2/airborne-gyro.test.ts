import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { emptyInput } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { AIR_GYRO_GRACE } from '../../src/vehicles/chassis/BrushDrivetrain'
import type { Terrain } from '../../src/world/Terrain'
import { armAirControl } from './harness'

beforeAll(initPhysics)
beforeEach(() => {
  for (const p of params.all().filter(p => p.def.group === 'Buggy')) params.set(p.def.id, p.def.default)
})

function makeAirborneBuggy(vx = 0, vy = 0, vz = 0, motorSpeed = 20, heldThrottle = 0) {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 }) // zero-g keeps the buggy cleanly airborne for controlled gyro tests
  const scene = new THREE.Scene()
  const game = { world, scene, time: 0, camera: new THREE.PerspectiveCamera(), input: { state: emptyInput() } } as unknown as Game
  const terrain = {
    size: 512,
    heightAt: () => -100,
    normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
  } as unknown as Terrain
  const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 40, 0), 0)
  buggy.isLocal = false
  buggy.body.setLinvel({ x: vx, y: vy, z: vz }, true)
  ;(buggy as unknown as { motorSpeed: number }).motorSpeed = motorSpeed
  // Prime one step so wheelsGrounded === 0 is established cleanly, with the throttle the test
  // holds from takeoff (#712: held unchanged, it stays quiet).
  buggy.input.y = heldThrottle
  buggy.fixedUpdate(FIXED_DT)
  world.step()
  return { world, buggy }
}

describe('mid-air wheeled vehicle gyroscopic pitch/roll & max-reach 4WS (#513, #570)', () => {
  it('stays silent through brief crest unloading (< AIR_GYRO_GRACE) with throttle held, so bumps never pop wheelies (#570, #712)', () => {
    const { world, buggy } = makeAirborneBuggy(0, 0, -25, 25, 1)
    buggy.input.y = 1
    // makeAirborneBuggy primes 1 step; stay strictly within AIR_GYRO_GRACE (< 0.20 s total).
    const graceSteps = Math.max(1, Math.floor(AIR_GYRO_GRACE / FIXED_DT) - 2)
    for (let i = 0; i < graceSteps; i++) {
      buggy.fixedUpdate(FIXED_DT)
      world.step()
    }
    expect(buggy.wheelsGrounded).toBe(0)
    expect(Math.abs(buggy.body.angvel().x)).toBeLessThan(1e-4)
  })

  it('pitches nose UP on forward throttle and nose DOWN on braking/reverse progressively on real jumps', () => {
    const { world: wUp, buggy: bUp } = makeAirborneBuggy(0, 0, -20, 15)
    armAirControl(bUp)
    bUp.input.y = 1
    // Armed, it acts from the first step (#712); the full jump (42 steps = 0.70 s) builds strongly.
    for (let i = 0; i < 14; i++) {
      bUp.fixedUpdate(FIXED_DT)
      wUp.step()
    }
    const earlyWx = bUp.body.angvel().x
    for (let i = 0; i < 28; i++) {
      bUp.fixedUpdate(FIXED_DT)
      wUp.step()
    }
    const qUp = bUp.body.rotation()
    const noseUp = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(qUp.x, qUp.y, qUp.z, qUp.w))
    expect(bUp.wheelsGrounded).toBe(0)
    expect(earlyWx).toBeGreaterThan(0)
    expect(bUp.body.angvel().x).toBeGreaterThan(0.5)
    expect(noseUp.y).toBeGreaterThan(0.08)

    const { world: wBrake, buggy: bBrake } = makeAirborneBuggy(0, 0, -20, 22)
    armAirControl(bBrake)
    bBrake.input.brakes = true
    for (let i = 0; i < 42; i++) {
      bBrake.fixedUpdate(FIXED_DT)
      wBrake.step()
    }
    const qBrake = bBrake.body.rotation()
    const noseBrake = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(qBrake.x, qBrake.y, qBrake.z, qBrake.w))
    expect(bBrake.body.angvel().x).toBeLessThan(-0.5)
    expect(noseBrake.y).toBeLessThan(-0.08)

    const { world: wRev, buggy: bRev } = makeAirborneBuggy(0, 0, -20, 10)
    armAirControl(bRev)
    bRev.input.y = -1
    for (let i = 0; i < 42; i++) {
      bRev.fixedUpdate(FIXED_DT)
      wRev.step()
    }
    expect(bRev.body.angvel().x).toBeLessThan(-0.4)
  })

  it('unlocks max-reach 4WS at high speed while airborne and rolls left/right smoothly', () => {
    const { world: wRight, buggy: bRight } = makeAirborneBuggy(0, 0, -35, 30)
    bRight.input.x = 1
    for (let i = 0; i < 42; i++) {
      bRight.fixedUpdate(FIXED_DT)
      wRight.step()
    }
    const steerFront = (bRight as unknown as { steerFront: number }).steerFront
    const steerRear = (bRight as unknown as { steerRear: number }).steerRear
    const maxRad = (45 * Math.PI) / 180
    // At 35 m/s on the ground steer would be clamped to ~3 deg; airborne 4WS unlocks near full 45 deg reach.
    expect(Math.abs(steerFront)).toBeGreaterThan(maxRad * 0.85)
    expect(Math.abs(steerRear)).toBeGreaterThan(maxRad * 0.85)
    expect(Math.sign(steerFront)).toBe(-Math.sign(steerRear))
    // Steering right rolls right (negative angular velocity around +Z back axis).
    expect(bRight.body.angvel().z).toBeLessThan(-0.5)

    const { world: wLeft, buggy: bLeft } = makeAirborneBuggy(0, 0, -35, 30)
    bLeft.input.x = -1
    for (let i = 0; i < 42; i++) {
      bLeft.fixedUpdate(FIXED_DT)
      wLeft.step()
    }
    // Steering left rolls left symmetrically (positive angular velocity around +Z).
    expect(bLeft.body.angvel().z).toBeGreaterThan(0.5)
    expect(Math.abs(bLeft.body.angvel().z + bRight.body.angvel().z)).toBeLessThan(0.15)
  })
})
