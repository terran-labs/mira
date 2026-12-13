/**
 * Fleet-wide wheel steering rotation smoothing invariants (#674).
 *
 * Owner feedback (13 December 2026):
 *  "All vehicle wheel rotations should be smoothed, sometimes rapidly, but always smooth.
 *   Right now, when I am toggling the brake on and off at slow speeds in the Omega, the
 *   increased diameter available if I leave the steering locked out seems to snap the wheels
 *   between medium turn and tight turn, with no easing."
 *
 * What must stay true across Buggy, Omega, and Cyber (local and remote):
 *  - Every wheel's steering yaw (front and rear, including 6x6 tandems and track pods) eases
 *    monotonically and continuously toward its target within the steering-rack slew ceiling.
 *  - Toggling brake on and off while holding full steering lock at slow speed eases smoothly
 *    over multiple steps (never snapping in one tick) while still reaching tight lock rapidly.
 *  - Mode transitions (airborne-to-ground touchdown, Q/E crab-walk toggle) stay rate-bounded.
 *  - Rendered wheel hub yaw interpolates smoothly across physics steps (alpha in [0, 1]).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, RAPIER, initPhysics } from '../../src/core/physics'
import { applyChannelDefaults, params } from '../../shared/params'
import { DEFAULT_WHEEL_STEER_SMOOTH, smoothWheelSteer } from '../../src/vehicles/chassis/SteeringRig'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Omega } from '../../src/vehicles/omega/Omega'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  applyChannelDefaults('production')
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

const MAX_STEP = DEFAULT_WHEEL_STEER_SMOOTH.maxRateRad * FIXED_DT

type Wheeled = MiraBuggy | Omega | Cyber

describe('shared wheel steering-rack actuator (#674)', () => {
  it('approaches targets monotonically with bounded slew rate and rapid convergence', () => {
    const start = -28 * Math.PI / 180
    const target = -48 * Math.PI / 180
    let cur = start
    let maxDelta = 0
    for (let i = 0; i < 20; i++) {
      const next = smoothWheelSteer(cur, target, FIXED_DT)
      const delta = Math.abs(next - cur)
      expect(delta).toBeLessThanOrEqual(MAX_STEP + 1e-9)
      // Strictly monotonic toward target with zero overshoot.
      expect(next).toBeLessThanOrEqual(cur + 1e-12)
      expect(next).toBeGreaterThanOrEqual(target - 1e-12)
      maxDelta = Math.max(maxDelta, delta)
      cur = next
    }
    expect(maxDelta).toBeGreaterThan(0)
    // First step never snaps across the whole 20 deg jump.
    const first = smoothWheelSteer(start, target, FIXED_DT)
    expect(Math.abs(first - start)).toBeLessThan(Math.abs(target - start) * 0.5)
    // Reaches >95% of a 20 deg tight-lock shift within 0.24 s (12 steps at 50 Hz).
    let fast = start
    for (let i = 0; i < 12; i++) fast = smoothWheelSteer(fast, target, FIXED_DT)
    expect(Math.abs(fast - start) / Math.abs(target - start)).toBeGreaterThan(0.95)

    // Safe on non-finite inputs and non-positive dt.
    expect(Number.isFinite(smoothWheelSteer(Number.NaN, 0.5, FIXED_DT))).toBe(true)
    expect(Number.isFinite(smoothWheelSteer(0.3, Number.NaN, FIXED_DT))).toBe(true)
    expect(smoothWheelSteer(0.3, 0.8, 0)).toBe(0.3)
  })
})

describe('fleet-wide smooth wheel steering on slow-speed brake toggle (#674)', () => {
  const FLEET: ReadonlyArray<readonly [string, (h: ReturnType<typeof harness>) => Wheeled]> = [
    ['Omega Standard', h => new Omega(h.game, h.terrain, new THREE.Vector3(0, 1.8, 0), 0, 0)],
    ['Omega Leviathan 6x6', h => new Omega(h.game, h.terrain, new THREE.Vector3(0, 1.8, 0), 0, 3)],
    ['Buggy', h => new MiraBuggy(h.game, h.terrain, new THREE.Vector3(0, 1.5, 0), 0)],
    ['Cyber Standard', h => new Cyber(h.game, h.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, CYBER_CONFIG.standard)],
    ['Cyber Leviathan 6x6', h => new Cyber(h.game, h.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, CYBER_CONFIG.leviathan)],
  ]

  it.each(FLEET)('%s eases front and rear wheels smoothly when toggling brake on/off at full steering lock', (_name, make) => {
    const h = harness()
    const v = make(h)
    v.isLocal = false
    try {
      // Settle on flat ground and hold full right steering lock at rest/slow speed.
      h.step(v, 100)
      v.input.x = 1
      v.input.y = 0
      v.input.brakes = false
      h.step(v, 50)

      const unbrakedFront = Math.abs(v.steer[0])
      const wheelCount = v.steer.length
      let prev = v.steer.slice()

      // Toggle brake ON while keeping steering held at full lock.
      v.input.brakes = true
      let maxStepOn = 0
      let firstStepFrontDelta = 0
      for (let s = 0; s < 25; s++) {
        h.step(v)
        for (let i = 0; i < wheelCount; i++) {
          const d = Math.abs(v.steer[i] - prev[i])
          expect(Number.isFinite(v.steer[i])).toBe(true)
          expect(d).toBeLessThanOrEqual(MAX_STEP + 1e-6)
          maxStepOn = Math.max(maxStepOn, d)
        }
        if (s === 0) firstStepFrontDelta = Math.abs(v.steer[0] - prev[0])
        prev = v.steer.slice()
      }
      const brakedFront = Math.abs(v.steer[0])
      const totalShift = brakedFront - unbrakedFront
      // Tight-turn lock still engages decisively and rapidly (within 0.5 s).
      expect(totalShift).toBeGreaterThan(2.5 * Math.PI / 180)
      // Tick 1 of brake toggle eases smoothly instead of snapping across the full delta.
      expect(firstStepFrontDelta).toBeLessThan(totalShift * 0.5)
      expect(maxStepOn).toBeGreaterThan(0)

      // Toggle brake OFF while keeping steering held at full lock.
      v.input.brakes = false
      let firstReleaseDelta = 0
      for (let s = 0; s < 25; s++) {
        h.step(v)
        for (let i = 0; i < wheelCount; i++) {
          const d = Math.abs(v.steer[i] - prev[i])
          expect(d).toBeLessThanOrEqual(MAX_STEP + 1e-6)
        }
        if (s === 0) firstReleaseDelta = Math.abs(v.steer[0] - prev[0])
        prev = v.steer.slice()
      }
      const releasedFront = Math.abs(v.steer[0])
      expect(firstReleaseDelta).toBeLessThan(totalShift * 0.5)
      expect(Math.abs(releasedFront - unbrakedFront)).toBeLessThan(1.5 * Math.PI / 180)
    } finally {
      v.dispose()
      h.world.free()
    }
  })

  it('smooths airborne-to-ground touchdown steering on Omega and Buggy and crab-walk switching on Cyber Tracks', () => {
    // 1. High-speed landing from airborne 4WS full lock: zero 1-tick snap on touchdown.
    for (const make of [
      (h: ReturnType<typeof harness>) => new Omega(h.game, h.terrain, new THREE.Vector3(0, 8, 0), 0, 0),
      (h: ReturnType<typeof harness>) => new MiraBuggy(h.game, h.terrain, new THREE.Vector3(0, 8, 0), 0),
    ]) {
      const h = harness()
      const v = make(h)
      v.isLocal = false
      try {
        v.body.setLinvel({ x: 0, y: 0, z: -30 }, true)
        v.input.x = 1
        let prev = v.steer.slice()
        let sawAir = false
        let sawLanded = false
        for (let s = 0; s < 140; s++) {
          h.step(v)
          if (v.wheelsGrounded === 0) sawAir = true
          if (sawAir && v.wheelsGrounded > 0) sawLanded = true
          for (let i = 0; i < v.steer.length; i++) {
            expect(Math.abs(v.steer[i] - prev[i])).toBeLessThanOrEqual(MAX_STEP + 1e-6)
          }
          prev = v.steer.slice()
        }
        expect(sawAir).toBe(true)
        expect(sawLanded).toBe(true)
      } finally {
        v.dispose()
        h.world.free()
      }
    }

    // 2. Cyber Tracks Q/E crab-walk toggle reverses rear pods smoothly rather than snapping in 1 tick.
    const h = harness()
    const cyber = new Cyber(h.game, h.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, CYBER_CONFIG.tracks)
    cyber.isLocal = false
    try {
      h.step(cyber, 60)
      cyber.input.x = 1
      cyber.input.y = 0.2
      h.step(cyber, 40)
      expect(cyber.steer[2]).toBeGreaterThan(0.15)
      let prev = cyber.steer.slice()
      cyber.input.w = 1
      for (let s = 0; s < 40; s++) {
        h.step(cyber)
        for (let i = 0; i < cyber.steer.length; i++) {
          expect(Math.abs(cyber.steer[i] - prev[i])).toBeLessThanOrEqual(MAX_STEP + 1e-6)
        }
        prev = cyber.steer.slice()
      }
      expect(cyber.steer[2]).toBeLessThan(-0.15)
    } finally {
      cyber.dispose()
      h.world.free()
    }
  })

  it('smooths remote kinematic Buggy steering and interpolates rendered wheel hubs across alpha', () => {
    const h = harness()
    const b = new MiraBuggy(h.game, h.terrain, new THREE.Vector3(0, 1.5, 0), 0)
    b.isLocal = false
    try {
      h.step(b, 80)
      b.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true)
      b.input.x = 1
      h.step(b, 40)
      const beforeBrake = b.steer[0]
      b.input.brakes = true
      h.step(b, 1)
      const afterStep = b.steer[0]
      expect(Math.abs(afterStep - beforeBrake)).toBeGreaterThan(1e-4)
      expect(Math.abs(afterStep - beforeBrake)).toBeLessThanOrEqual(MAX_STEP + 1e-6)

      // Visual fallback wheels interpolate smoothly across alpha in [0, 1].
      const fbWheels = (b as unknown as { fbWheels: THREE.Object3D[] }).fbWheels
      b.update(FIXED_DT, 0)
      const yaw0 = fbWheels[0].rotation.y
      b.update(FIXED_DT, 0.5)
      const yawMid = fbWheels[0].rotation.y
      b.update(FIXED_DT, 1)
      const yaw1 = fbWheels[0].rotation.y
      expect(yaw0).toBeCloseTo(beforeBrake, 5)
      expect(yawMid).toBeCloseTo((beforeBrake + afterStep) * 0.5, 5)
      expect(yaw1).toBeCloseTo(afterStep, 5)
    } finally {
      b.dispose()
      h.world.free()
    }
  })
})
