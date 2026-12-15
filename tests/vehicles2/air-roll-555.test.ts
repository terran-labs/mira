/**
 * Cooperative held midair air-roll invariants (#555), built on shared ECU `AirGyroState` (#570).
 *
 * Bugs these catch:
 * 1. Hands-off auto-leveling sneaking into ballistic midair flight (any non-zero roll torque with
 *    no steering input).
 * 2. Frame-1 torque snap on brief bump unloads (bypassing the 0.18 s ECU grace / 0.30 s spool).
 * 3. Held steer + throttle (or reverse) failing to sustain continuous roll torque (relying only
 *    on transient steerRate precession).
 * 4. Recovery steering toward horizon-up lacking asymmetric leverage or cooperative damping, or
 *    damping trapping a player who deliberately holds steer past upright for a barrel roll.
 * 5. Production defaults changing before beta sign-off (`omega.airRoll`, `buggy.airRoll`,
 *    `cyber.airRoll` must default to 0 on production and activate on beta).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { buggyAirGyroPitch, buggyAirGyroRoll, buggyAirRoll, params } from '../../shared/params'
import { buggySelfRightSpeed } from '../../src/vehicles/buggyParams'
import { omegaAirGyro, omegaAirRoll } from '../../shared/omegaParams'
import { cyberAirRoll } from '../../src/vehicles/cyber/params'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { emptyInput } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { Omega } from '../../src/vehicles/omega/Omega'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { armAirControl } from './harness'
import {
  AIR_GYRO_GRACE, AIR_GYRO_SPOOL, AIR_ROLL_CLEARANCE_HI, AIR_ROLL_CLEARANCE_LO, AIR_ROLL_RECOVERY_BOOST, airborneGyro, createAirGyroState, stepAirGyroState,
} from '../../src/vehicles/chassis/BrushDrivetrain'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function makeAirWorld() {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const scene = new THREE.Scene()
  const input = { state: emptyInput() }
  const game = { world, scene, time: 0, camera: new THREE.PerspectiveCamera(), input } as unknown as Game

  const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1, 0))
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(200, 1, 200).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    floorBody,
  )

  const terrain = {
    size: 512,
    heightAt: () => 0,
    normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
    liquidHeightAt: () => -Infinity,
    liquidKindAt: () => 'none' as const,
  } as unknown as Terrain

  const step = (v: Vehicle, n: number) => {
    for (let i = 0; i < n; i++) {
      v.fixedUpdate(FIXED_DT)
      world.step()
      v.postPhysics(FIXED_DT)
    }
  }
  return { world, game, terrain, input, step }
}

/** Roll angle in radians about body +Z (positive = rolled left, right side lifted). */
function rollRad(v: Vehicle): number {
  const q = v.body.rotation()
  const r10 = 2 * (q.x * q.y + q.w * q.z)
  const r11 = 1 - 2 * (q.x * q.x + q.z * q.z)
  return Math.atan2(r10, r11)
}

/** Body roll angular rate about local +Z (rad/s; positive = rolling left). */
function bodyRollRate(v: Vehicle): number {
  const q = v.body.rotation(), av = v.body.angvel()
  const r02 = 2 * (q.x * q.z + q.w * q.y)
  const r12 = 2 * (q.y * q.z - q.w * q.x)
  const r22 = 1 - 2 * (q.x * q.x + q.y * q.y)
  return av.x * r02 + av.y * r12 + av.z * r22
}

describe('cooperative held midair air-roll primitive (BrushDrivetrain.airborneGyro #555)', () => {
  it('stays strictly silent on frame 1 inside the ECU grace window and ramps smoothly with spool', () => {
    const state = createAirGyroState()
    stepAirGyroState(state, true, 0.05, true)
    const grace = airborneGyro({
      throttle: 1, brakes: false, steerRate: 0, wheelSpin: 40,
      airTime: state.airTime, spool: state.spool,
      steer: 1, rightY: 0, upY: 1, rollRate: 0, airRollStrength: 3.0,
    }, 1.6, undefined, undefined, 4.5)
    expect(grace.roll).toBe(0)
    expect(grace.pitch).toBe(0)

    const early = airborneGyro({
      throttle: 1, brakes: false, steerRate: 0, wheelSpin: 40,
      airTime: AIR_GYRO_GRACE + 0.05, spool: 0.18,
      steer: 1, rightY: 0, upY: 1, rollRate: 0, airRollStrength: 3.0,
    }, 1.6, undefined, undefined, 4.5)
    const full = airborneGyro({
      throttle: 1, brakes: false, steerRate: 0, wheelSpin: 40,
      airTime: AIR_GYRO_GRACE + AIR_GYRO_SPOOL + 0.1, spool: 1,
      steer: 1, rightY: 0, upY: 1, rollRate: 0, airRollStrength: 3.0,
    }, 1.6, undefined, undefined, 4.5)
    expect(early.roll).toBeLessThan(0)
    expect(Math.abs(early.roll)).toBeLessThan(Math.abs(full.roll) * 0.25)
    expect(full.roll).toBeCloseTo(-3.0, 5)
  })

  it('never auto-levels hands-off regardless of bank, inversion, roll rate, or throttle', () => {
    const poses = [
      { rightY: 0.7, upY: 0.7, rollRate: 0 },
      { rightY: -0.9, upY: 0.4, rollRate: -2.2 },
      { rightY: 0.2, upY: -0.98, rollRate: 1.8 },
    ]
    for (const pose of poses) {
      for (const throttle of [0, 1, -1]) {
        const g = airborneGyro({
          throttle, brakes: false, steerRate: 0, wheelSpin: 50,
          airTime: 1.0, spool: 1,
          steer: 0, rightY: pose.rightY, upY: pose.upY, rollRate: pose.rollRate,
          airRollStrength: 3.2,
        }, 1.6, undefined, undefined, 4.5)
        expect(g.roll).toBe(0)
      }
    }
  })

  it('produces continuous held roll with throttle or reverse even at zero steerRate, and stops when braked or undriven', () => {
    const fwdRight = airborneGyro({
      throttle: 1, brakes: false, steerRate: 0, wheelSpin: 0,
      airTime: 1, spool: 1, steer: 1, rightY: 0, upY: 1, rollRate: 0, airRollStrength: 3.0,
    }, 1.6, undefined, undefined, 4.5)
    const revLeft = airborneGyro({
      throttle: -1, brakes: false, steerRate: 0, wheelSpin: 0,
      airTime: 1, spool: 1, steer: -1, rightY: 0, upY: 1, rollRate: 0, airRollStrength: 3.0,
    }, 1.6, undefined, undefined, 4.5)
    expect(fwdRight.roll).toBeLessThan(-2.5)
    expect(revLeft.roll).toBeGreaterThan(2.5)

    const braked = airborneGyro({
      throttle: 1, brakes: true, steerRate: 0, wheelSpin: 40,
      airTime: 1, spool: 1, steer: 1, rightY: 0.6, upY: 0.8, rollRate: 0, airRollStrength: 3.0,
    }, 1.6, undefined, undefined, 4.5)
    expect(braked.roll).toBe(0)

    const undriven = airborneGyro({
      throttle: 0, brakes: false, steerRate: 0, wheelSpin: 0,
      airTime: 1, spool: 1, steer: 1, rightY: 0.6, upY: 0.8, rollRate: 0, airRollStrength: 3.0,
    }, 1.6, undefined, undefined, 4.5)
    expect(undriven.roll).toBe(0)

    // Off-throttle coasting with wheels still spinning from launch keeps roll authority after AIR_GYRO_GRACE.
    const coastingSpin = airborneGyro({
      throttle: 0, brakes: false, steerRate: 0, wheelSpin: 40,
      airTime: 1, spool: 0, steer: 1, rightY: 0, upY: 1, rollRate: 0, airRollStrength: 3.0,
    }, 1.6, undefined, undefined, 4.5)
    expect(coastingSpin.roll).toBeLessThan(-2.5)
    expect(coastingSpin.pitch).toBe(0)
  })

  it('gives asymmetric recovery leverage and cooperative damping ONLY when steering back toward horizon-up', () => {
    // Rolled 60 deg left (rightY = +0.866, upY = +0.5):
    // Steering right (+1) recovers toward horizon; steering left (-1) rolls further away.
    const recover = airborneGyro({
      throttle: 1, brakes: false, steerRate: 0, wheelSpin: 30,
      airTime: 1, spool: 1, steer: 1, rightY: 0.866, upY: 0.5, rollRate: 0, airRollStrength: 3.0,
    }, 1.6, undefined, undefined, 4.5)
    const away = airborneGyro({
      throttle: 1, brakes: false, steerRate: 0, wheelSpin: 30,
      airTime: 1, spool: 1, steer: -1, rightY: 0.866, upY: 0.5, rollRate: 0, airRollStrength: 3.0,
    }, 1.6, undefined, undefined, 4.5)
    expect(recover.roll).toBeLessThan(0)
    expect(away.roll).toBeGreaterThan(0)
    expect(Math.abs(recover.roll) / Math.abs(away.roll)).toBeGreaterThan(1.4)
    expect(Math.abs(recover.roll) / Math.abs(away.roll)).toBeLessThanOrEqual(AIR_ROLL_RECOVERY_BOOST + 1e-6)

    // Tumbling further left (rollRate = +2 rad/s) while steering right (+1) to recover gets stronger opposing torque than calm rollRate = 0.
    const arrest = airborneGyro({
      throttle: 1, brakes: false, steerRate: 0, wheelSpin: 30,
      airTime: 1, spool: 1, steer: 1, rightY: 0.866, upY: 0.5, rollRate: 2.0, airRollStrength: 3.0,
    }, 1.6, undefined, undefined, 4.5)
    expect(arrest.roll).toBeLessThan(recover.roll - 1.0)

    // Near upright while recovering (rightY = +0.3, upY = 0.95, rollRate = -2.0 right): gentle damping cushions arrival vs zero-damping and away-from-horizon.
    const settle = airborneGyro({
      throttle: 1, brakes: false, steerRate: 0, wheelSpin: 30,
      airTime: 1, spool: 1, steer: 1, rightY: 0.3, upY: 0.95, rollRate: -2.0, airRollStrength: 3.0,
    }, 1.6, undefined, undefined, 4.5)
    const noDamp = airborneGyro({
      throttle: 1, brakes: false, steerRate: 0, wheelSpin: 30,
      airTime: 1, spool: 1, steer: 1, rightY: 0.3, upY: 0.95, rollRate: -2.0, airRollStrength: 3.0, recoveryDamping: 0,
    }, 1.6, undefined, undefined, 4.5)
    const awaySameRate = airborneGyro({
      throttle: 1, brakes: false, steerRate: 0, wheelSpin: 30,
      airTime: 1, spool: 1, steer: -1, rightY: 0.3, upY: 0.95, rollRate: 2.0, airRollStrength: 3.0,
    }, 1.6, undefined, undefined, 4.5)
    expect(Math.abs(settle.roll)).toBeLessThan(Math.abs(noDamp.roll) * 0.8)
    expect(Math.abs(settle.roll)).toBeLessThan(Math.abs(awaySameRate.roll))
  })

  it('stays bit-for-bit invariant when airRollStrength is 0 or omitted', () => {
    const legacy = airborneGyro({
      throttle: 1, brakes: false, steerRate: 1.5, wheelSpin: 30,
      airTime: 1, spool: 1,
    }, 1.6)
    const zeroOff = airborneGyro({
      throttle: 1, brakes: false, steerRate: 1.5, wheelSpin: 30,
      airTime: 1, spool: 1, steer: 1, rightY: 0.8, upY: 0.6, rollRate: 1.0, airRollStrength: 0,
    }, 1.6)
    expect(zeroOff).toEqual(legacy)
  })

  it('suppresses continuous held airRoll on low bump hops (<= AIR_ROLL_CLEARANCE_LO) and ramps cleanly to 100% by AIR_ROLL_CLEARANCE_HI (#4, #555)', () => {
    const lowHop = airborneGyro({
      throttle: 1, brakes: false, steerRate: 0, wheelSpin: 40,
      airTime: 1, spool: 1, steer: 0.5, rightY: 0, upY: 1, rollRate: 0,
      airRollStrength: 3.2, groundClearance: AIR_ROLL_CLEARANCE_LO,
    }, 4.8, undefined, 5.2, 4.5)
    expect(lowHop.roll).toBe(0)

    const midHop = airborneGyro({
      throttle: 1, brakes: false, steerRate: 0, wheelSpin: 40,
      airTime: 1, spool: 1, steer: 0.5, rightY: 0, upY: 1, rollRate: 0,
      airRollStrength: 3.2, groundClearance: (AIR_ROLL_CLEARANCE_LO + AIR_ROLL_CLEARANCE_HI) / 2,
    }, 4.8, undefined, 5.2, 4.5)
    const highJump = airborneGyro({
      throttle: 1, brakes: false, steerRate: 0, wheelSpin: 40,
      airTime: 1, spool: 1, steer: 0.5, rightY: 0, upY: 1, rollRate: 0,
      airRollStrength: 3.2, groundClearance: AIR_ROLL_CLEARANCE_HI + 0.5,
    }, 4.8, undefined, 5.2, 4.5)
    expect(midHop.roll).toBeLessThan(0)
    expect(Math.abs(midHop.roll)).toBeCloseTo(Math.abs(highJump.roll) * 0.5, 4)
    expect(highJump.roll).toBeCloseTo(-1.6, 5)
  })

  it('exposes active unified air-roll defaults on Omega, Buggy, and Cyber (#680)', () => {
    expect(omegaAirRoll.def.default).toBeGreaterThan(0)
    expect(buggyAirRoll.def.default).toBeGreaterThan(0)
    expect(cyberAirRoll.def.default).toBeGreaterThan(0)
  })
})

describe('live vehicles cooperative air-roll (#555)', () => {
  it('Omega: zero hands-off auto-leveling, continuous held air-roll, faster recovery, and deliberate barrel roll completion', () => {
    const { game, terrain, step } = makeAirWorld()
    omegaAirGyro.value = omegaAirGyro.def.default
    omegaAirRoll.value = omegaAirRoll.def.default

    // 1. Hands-off at 40 deg left bank: stays banked (pure ballistic physics, no auto-leveling).
    const idleTruck = new Omega(game, terrain, new THREE.Vector3(0, 80, 0), 0, 0)
    idleTruck.isLocal = false
    const bankQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 40 * Math.PI / 180)
    idleTruck.body.setRotation(bankQ, true)
    idleTruck.body.setLinvel({ x: 0, y: 12, z: -15 }, true)
    idleTruck.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
    step(idleTruck, 60)
    expect(Math.abs(rollRad(idleTruck) - 40 * Math.PI / 180)).toBeLessThan(0.05)

    // 2. Held steer right + throttle from level: zero torque during grace, then completes a deliberate 360+ barrel roll.
    const barrelTruck = new Omega(game, terrain, new THREE.Vector3(20, 180, 0), 0, 0)
    barrelTruck.isLocal = false
    barrelTruck.body.setLinvel({ x: 0, y: 20, z: -15 }, true)
    barrelTruck.input.x = 1
    barrelTruck.input.y = 1
    // Inside grace window (8 ticks = 0.133 s < 0.18 s): body roll rate stays ~0.
    step(barrelTruck, 8)
    expect(Math.abs(bodyRollRate(barrelTruck))).toBeLessThan(0.05)
    // Continue holding steer + throttle for 4.0 s: integrates a full 360+ degree barrel roll (> 2*pi rad).
    let accumRoll = 0
    for (let i = 0; i < 240; i++) {
      step(barrelTruck, 1)
      accumRoll += bodyRollRate(barrelTruck) * FIXED_DT
    }
    expect(accumRoll).toBeLessThan(-Math.PI * 2)

    // 3. Asymmetric recovery: recovering from 50 deg left bank by steering right travels farther in 0.9 s than rolling 50 deg away from level.
    const recTruck = new Omega(game, terrain, new THREE.Vector3(-20, 140, 0), 0, 0)
    recTruck.isLocal = false
    const bank50 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 50 * Math.PI / 180)
    recTruck.body.setRotation(bank50, true)
    recTruck.body.setLinvel({ x: 0, y: 15, z: -15 }, true)
    recTruck.input.x = 1; recTruck.input.y = 1
    const startRec = rollRad(recTruck)
    step(recTruck, 54)
    const recDelta = Math.abs(rollRad(recTruck) - startRec)

    const awayTruck = new Omega(game, terrain, new THREE.Vector3(-40, 140, 0), 0, 0)
    awayTruck.isLocal = false
    awayTruck.body.setLinvel({ x: 0, y: 15, z: -15 }, true)
    awayTruck.input.x = 1; awayTruck.input.y = 1
    const startAway = rollRad(awayTruck)
    step(awayTruck, 54)
    const awayDelta = Math.abs(rollRad(awayTruck) - startAway)
    expect(recDelta).toBeGreaterThan(awayDelta * 1.15)
  })

  it('Omega stays strictly invariant when turned off (omegaAirGyro = 0, omegaAirRoll = 0)', () => {
    const { game, terrain, step } = makeAirWorld()
    omegaAirGyro.value = 0
    omegaAirRoll.value = 0
    expect(omegaAirGyro.value).toBe(0)
    expect(omegaAirRoll.value).toBe(0)
    const truck = new Omega(game, terrain, new THREE.Vector3(0, 120, 0), 0, 0)
    truck.isLocal = false
    truck.body.setLinvel({ x: 0, y: 15, z: -10 }, true)
    truck.input.x = 1
    truck.input.y = 1
    step(truck, 60)
    expect(Math.abs(bodyRollRate(truck))).toBeLessThan(0.05)
  })

  it('MiraBuggy and standalone Cyber (Behemoth) respond smoothly to cooperative held air-roll and never auto-level hands-off', () => {
    const { game, terrain, step } = makeAirWorld()
    buggyAirGyroPitch.value = 4.8
    buggyAirGyroRoll.value = 5.2
    buggyAirRoll.value = buggyAirRoll.def.default
    cyberAirRoll.value = cyberAirRoll.def.default

    const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 140, 0), 0)
    buggy.isLocal = false
    const bank35 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 35 * Math.PI / 180)
    buggy.body.setRotation(bank35, true)
    buggy.body.setLinvel({ x: 0, y: 15, z: -15 }, true)
    step(buggy, 45)
    expect(Math.abs(rollRad(buggy) - 35 * Math.PI / 180)).toBeLessThan(0.05)

    buggy.input.x = 1; buggy.input.y = 1
    step(buggy, 60)
    expect(bodyRollRate(buggy)).toBeLessThan(-1.0)

    // Cyber Behemoth (config 1, non-thruster) hands-off at 35 deg bank stays banked, then rolls right under held steer + throttle.
    const cyber = new Cyber(game, terrain, new THREE.Vector3(25, 140, 0), 0, undefined, 1)
    cyber.isLocal = false
    cyber.body.setRotation(bank35, true)
    cyber.body.setLinvel({ x: 0, y: 15, z: -15 }, true)
    step(cyber, 45)
    expect(Math.abs(rollRad(cyber) - 35 * Math.PI / 180)).toBeLessThan(0.05)

    cyber.input.x = 1; cyber.input.y = 1
    step(cyber, 60)
    expect(bodyRollRate(cyber)).toBeLessThan(-0.8)
  })

  it('resting upside down on the roof does not trigger air-roll or airborne spool, while inverted midair high above ground still rolls cleanly', () => {
    const { game, terrain, step } = makeAirWorld()
    omegaAirGyro.value = omegaAirGyro.def.default
    omegaAirRoll.value = omegaAirRoll.def.default
    buggyAirRoll.value = buggyAirRoll.def.default
    cyberAirRoll.value = cyberAirRoll.def.default
    const upsideDown = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI)

    // Inverted Omega resting on roof on flat floor: gyro stays gated off (zero airSpool, stays inverted).
    const roofOmega = new Omega(game, terrain, new THREE.Vector3(0, 1.05, 0), 0, 0)
    roofOmega.isLocal = false
    roofOmega.body.setRotation(upsideDown, true)
    roofOmega.input.x = 1; roofOmega.input.y = 1
    step(roofOmega, 60)
    expect(roofOmega.wheelsGrounded).toBe(0)
    expect(roofOmega.airSpool).toBe(0)
    expect(Math.abs(bodyRollRate(roofOmega))).toBeLessThan(0.25)

    // Inverted MiraBuggy and Cyber resting on roof on flat floor: no air-roll torque (disable dry self-right to isolate airborneGyro).
    params.set(buggySelfRightSpeed.def.id, 0)
    const roofBuggy = new MiraBuggy(game, terrain, new THREE.Vector3(20, 0.95, 0), 0)
    roofBuggy.isLocal = false
    roofBuggy.body.setRotation(upsideDown, true)
    roofBuggy.input.x = 1; roofBuggy.input.y = 1
    step(roofBuggy, 60)
    expect(roofBuggy.wheelsGrounded).toBe(0)
    expect(Math.abs(bodyRollRate(roofBuggy))).toBeLessThan(0.25)

    const roofCyber = new Cyber(game, terrain, new THREE.Vector3(-20, 1.05, 0), 0, undefined, 1)
    roofCyber.isLocal = false
    roofCyber.body.setRotation(upsideDown, true)
    roofCyber.input.x = 1; roofCyber.input.y = 1
    step(roofCyber, 60)
    expect(roofCyber.wheelsGrounded).toBe(0)
    expect(Math.abs(bodyRollRate(roofCyber))).toBeLessThan(0.25)

    // Inverted Omega high in midair: rolls cleanly under held steer + throttle.
    const midairInv = new Omega(game, terrain, new THREE.Vector3(40, 120, 0), 0, 0)
    midairInv.isLocal = false
    midairInv.body.setRotation(upsideDown, true)
    midairInv.body.setLinvel({ x: 0, y: 15, z: -10 }, true)
    armAirControl(midairInv)
    midairInv.input.x = 1; midairInv.input.y = 1
    step(midairInv, 60)
    expect(midairInv.airSpool).toBeGreaterThan(0.8)
    expect(bodyRollRate(midairInv)).toBeLessThan(-1.0)
  })

  it('low bump hop (< 0.8 m clearance) never rolls Buggy, Omega, or Cyber onto its side while cornering (#4, #555)', () => {
    // Zero-gravity world holds each vehicle strictly at low bump-hop clearance (restHeight + 0.55 m < 0.85 m)
    // while holding half-lock steer + full throttle well past AIR_GYRO_GRACE.
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const scene = new THREE.Scene()
    const input = { state: emptyInput() }
    const game = { world, scene, time: 0, camera: new THREE.PerspectiveCamera(), input } as unknown as Game
    const terrain = {
      size: 512,
      heightAt: () => 0,
      normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
      liquidHeightAt: () => -Infinity,
      liquidKindAt: () => 'none' as const,
    } as unknown as Terrain
    const step = (v: Vehicle, n: number) => {
      for (let i = 0; i < n; i++) {
        v.fixedUpdate(FIXED_DT)
        world.step()
        v.postPhysics(FIXED_DT)
      }
    }

    omegaAirGyro.value = omegaAirGyro.def.default
    omegaAirRoll.value = omegaAirRoll.def.default
    buggyAirRoll.value = buggyAirRoll.def.default
    cyberAirRoll.value = cyberAirRoll.def.default

    const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 1.0, 0), 0)
    buggy.isLocal = false
    buggy.body.setTranslation({ x: 0, y: buggy.restHeight() + 0.55, z: 0 }, true)
    buggy.input.x = 0.5; buggy.input.y = 1
    step(buggy, 40)
    expect(buggy.wheelsGrounded).toBe(0)
    expect(Math.abs(rollRad(buggy))).toBeLessThan(0.05)

    const omega = new Omega(game, terrain, new THREE.Vector3(20, 1.6, 0), 0, 0)
    omega.isLocal = false
    omega.body.setTranslation({ x: 20, y: omega.restHeight() + 0.55, z: 0 }, true)
    omega.input.x = 0.5; omega.input.y = 1
    step(omega, 40)
    expect(omega.wheelsGrounded).toBe(0)
    expect(Math.abs(rollRad(omega))).toBeLessThan(0.05)

    const cyber = new Cyber(game, terrain, new THREE.Vector3(-20, 1.6, 0), 0, undefined, 1)
    cyber.isLocal = false
    cyber.body.setTranslation({ x: -20, y: cyber.restHeight() + 0.55, z: 0 }, true)
    cyber.input.x = 0.5; cyber.input.y = 1
    step(cyber, 40)
    expect(cyber.wheelsGrounded).toBe(0)
    expect(Math.abs(rollRad(cyber))).toBeLessThan(0.05)

    buggy.dispose(); omega.dispose(); cyber.dispose(); world.free()
  })
})
