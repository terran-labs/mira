/**
 * Buggy throttle-based mid-air attitude control invariants (#692):
 *
 * Bugs these catch:
 * 1. Mid-air W/S/Shift after coasting off a ramp stalling behind a 300 ms spool-from-zero ramp
 *    even though ECU already confirmed airborne (`airTime > AIR_GYRO_GRACE + AIR_GYRO_SPOOL`).
 * 2. Pressing reverse (S) in mid-air while travelling forward triggering ground `'regen'` mode
 *    and snapping `motorSpeed` forward to `vf` instead of braking/reversing the free wheels.
 * 3. Neutral throttle drifting pitch due to free-wheel `MOTOR_DRAG` `wheelAccel`.
 * 4. Conflict with `#687` winged flight (`special = true`) or `#570` brief crest unloading grace.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { buggyAirGyroPitch, params } from '../../shared/params'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import type { Game } from '../../src/core/Game'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { AIR_GYRO_GRACE, AIR_GYRO_SPOOL, airborneGyro } from '../../src/vehicles/chassis/BrushDrivetrain'
import type { Terrain } from '../../src/world/Terrain'
import { armAirControl } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function makeAirBuggy(vz = -25, motorSpeed = 25) {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const scene = new THREE.Scene()
  const game = { world, scene, time: 0, camera: new THREE.PerspectiveCamera(), input: { state: emptyInput() } } as unknown as Game
  const terrain = {
    size: 512,
    heightAt: () => -100,
    normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
    liquidHeightAt: () => -Infinity,
    liquidKindAt: () => 'none' as const,
  } as unknown as Terrain
  const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 50, 0), 0)
  buggy.isLocal = false
  buggy.body.setLinvel({ x: 0, y: 0, z: vz }, true)
  buggy.motorSpeed = motorSpeed
  const step = (ticks: number) => {
    for (let i = 0; i < ticks; i++) {
      buggy.fixedUpdate(FIXED_DT)
      world.step()
    }
  }
  const pitchRad = () => {
    const q = buggy.body.rotation()
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w))
    return Math.asin(THREE.MathUtils.clamp(fwd.y, -1, 1))
  }
  return { world, buggy, step, pitchRad, cleanup: () => { buggy.dispose(); world.free() } }
}

describe('Buggy throttle-based mid-air attitude control (#692)', () => {
  it('airborneGyro responds immediately once airborne past grace+spool even from spool=0 and stays 0 when neutral', () => {
    const airTime = AIR_GYRO_GRACE + AIR_GYRO_SPOOL + 0.1
    const fwd = airborneGyro({ throttle: 1, brakes: false, steerRate: 0, wheelSpin: 40, wheelAccel: 100, airTime, spool: 0 }, buggyAirGyroPitch.def.default)
    const rev = airborneGyro({ throttle: -1, brakes: false, steerRate: 0, wheelSpin: 40, wheelAccel: -120, airTime, spool: 0 }, buggyAirGyroPitch.def.default)
    const brk = airborneGyro({ throttle: 0, brakes: true, steerRate: 0, wheelSpin: 40, wheelAccel: -180, airTime, spool: 0 }, buggyAirGyroPitch.def.default)
    const neutral = airborneGyro({ throttle: 0, brakes: false, steerRate: 0, wheelSpin: 40, wheelAccel: -30, airTime, spool: 0 }, buggyAirGyroPitch.def.default)

    expect(fwd.pitch).toBeLessThan(-buggyAirGyroPitch.def.default)
    expect(rev.pitch).toBeGreaterThan(buggyAirGyroPitch.def.default)
    expect(brk.pitch).toBeLessThan(-buggyAirGyroPitch.def.default)
    expect(neutral.pitch).toBe(0)
  })

  it('pitches nose down on forward throttle, nose up on reverse throttle while moving forward, and holds steady when neutral', () => {
    const forward = makeAirBuggy(-25, 20)
    const reverse = makeAirBuggy(-25, 25)
    const neutral = makeAirBuggy(-25, 25)
    try {
      // Establish airborne coast past grace+spool (0.55 s) so all three start steady in free air.
      forward.step(33); reverse.step(33); neutral.step(33)
      expect(Math.abs(neutral.buggy.body.angvel().x)).toBeLessThan(1e-4)

      // Apply 0.30 s (18 ticks) of mid-air throttle correction.
      forward.buggy.input.y = 1
      reverse.buggy.input.y = -1
      forward.step(18); reverse.step(18); neutral.step(18)

      // Forward throttle: crisp nose-down pitch response.
      expect(forward.buggy.body.angvel().x).toBeLessThan(-1.2)
      expect(forward.pitchRad()).toBeLessThan(-0.15)

      // Reverse throttle while flying forward at 25 m/s: free wheels decelerate/reverse (not ground regen!)
      // and the nose pitches up.
      expect(reverse.buggy.motorSpeed).toBeLessThan(12)
      expect(reverse.buggy.body.angvel().x).toBeGreaterThan(1.2)
      expect(reverse.pitchRad()).toBeGreaterThan(0.15)

      // Neutral throttle: holds steady with zero drift.
      expect(Math.abs(neutral.buggy.body.angvel().x)).toBeLessThan(1e-4)
      expect(Math.abs(neutral.pitchRad())).toBeLessThan(1e-3)
    } finally {
      forward.cleanup(); reverse.cleanup(); neutral.cleanup()
    }
  })

  it('reverses pitch cleanly mid-air (W -> S) and stays cleanly separated from winged flight (#687)', () => {
    const env = makeAirBuggy(-25, 20)
    try {
      // W pressed again in the air (#712) for 0.60 s -> nose pitching down.
      armAirControl(env.buggy)
      env.buggy.input.y = 1
      env.step(36)
      const peakDownRate = env.buggy.body.angvel().x
      expect(peakDownRate).toBeLessThan(-1.0)

      // Switch to S for 0.45 s -> arrests the dive and pitches the nose up.
      env.buggy.input.y = -1
      env.step(27)
      expect(env.buggy.body.angvel().x).toBeGreaterThan(0.5)

      // Open wings (Space): airborneGyro disengages cleanly (airGyro resets) so winged flight owns pitch.
      env.buggy.input.y = 0
      env.buggy.input.special = true
      env.step(10)
      const airGyro = (env.buggy as unknown as { airGyro: { airTime: number; spool: number } }).airGyro
      expect(env.buggy.areWingsOpen).toBe(true)
      expect(airGyro.airTime).toBe(0)
      expect(airGyro.spool).toBe(0)
    } finally {
      env.cleanup()
    }
  })

  it('syncs reversed mid-air wheel spin on touchdown so releasing S before landing coasts smoothly without a braking slam (#692)', () => {
    const world = createWorld(9.81)
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(200, 0.5, 200)
        .setTranslation(0, -0.5, 0)
        .setFriction(1)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    const terrain = {
      size: 512,
      heightAt: () => 0,
      normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
      liquidHeightAt: () => -Infinity,
      liquidKindAt: () => 'none' as const,
    } as unknown as Terrain
    const game = { world, scene: new THREE.Scene(), time: 0, camera: new THREE.PerspectiveCamera(), input: { state: emptyInput() } } as unknown as Game
    const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 3.0, 0), 0)
    buggy.isLocal = false
    try {
      // Airborne moving forward at 24 m/s while wheels were spun backward (-18 m/s) by holding S in mid-air,
      // then releasing S right before touchdown (`drive === 'coast'`).
      buggy.teleport(new THREE.Vector3(0, 1.5, 0), 0)
      buggy.body.setLinvel({ x: 0, y: -3.5, z: -24 }, true)
      buggy.motorSpeed = -18
      buggy.input.y = 0

      // Prime one airborne tick so wasAirborne === true before touching down.
      buggy.fixedUpdate(FIXED_DT)
      world.step()
      expect(buggy.wheelsGrounded).toBe(0)

      // Drop onto flat ground and roll for 0.35 s: must roll smoothly (~22+ m/s) with zero reverse brake slam!
      let landed = false
      for (let i = 0; i < 30; i++) {
        buggy.fixedUpdate(FIXED_DT)
        world.step()
        if (buggy.wheelsGrounded > 0) landed = true
      }
      expect(landed).toBe(true)
      const fwdSpeed = -buggy.body.linvel().z
      expect(fwdSpeed).toBeGreaterThan(20)
      expect(buggy.motorSpeed).toBeGreaterThan(18)
    } finally {
      buggy.dispose()
      world.free()
    }
  })
})
