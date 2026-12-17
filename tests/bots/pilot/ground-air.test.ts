import * as THREE from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { createPilot } from '../../../src/bots/pilot'
import { FIXED_DT, initPhysics } from '../../../src/core/physics'
import { MiraBuggy } from '../../../src/vehicles/MiraBuggy'
import { testWorld } from './world'
import { armAirControl } from '../../vehicles2/harness'

beforeAll(initPhysics)

it.each([-1, 1])('uses the Buggy pedal to arrest pitch in either direction (%s)', direction => {
  const w = testWorld(() => 0, 120)
  try {
    const v = new MiraBuggy(w.game, w.terrain, new THREE.Vector3(0, 2.4, 0))
    v.botDriven = true; v.isLocal = false
    const pilot = createPilot(v, w.terrain)!
    v.body.setAngvel({ x: direction * 0.9, y: 0, z: 0 }, true)
    const goal = { x: 0, z: -30, speed: 10, stopWithin: 40 }
    let airborne = true
    let opposedPitch = false
    for (let i = 0; i < 120 && airborne; i++) {
      const status = w.step(v, pilot, goal)
      opposedPitch ||= status.airborne && v.input.y !== 0.3 && v.input.y * direction < 0
      expect(status.flipped).toBe(false)
      airborne = v.wheelsGrounded === 0
    }
    expect(opposedPitch).toBe(true)
    expect(airborne).toBe(false)
    const q = v.body.rotation()
    expect(1 - 2 * (q.x * q.x + q.z * q.z)).toBeGreaterThan(0.8)
  } finally { w.free() }
})

it('keeps the normal driver inputs while a newly placed buggy settles onto its wheels', () => {
  const w = testWorld(() => 0, 80)
  try {
    const v = new MiraBuggy(w.game, w.terrain, new THREE.Vector3(0, 1.5, 0))
    v.botDriven = true; v.isLocal = false
    const pilot = createPilot(v, w.terrain)!
    const goal = { x: 0, z: -30, speed: 10 }
    let touched = false
    for (let i = 0; i < 60 && !touched; i++) {
      w.step(v, pilot, goal)
      expect(v.input.y).toBe(0.3)
      expect(v.input.x).toBe(0)
      touched = v.wheelsGrounded > 0
    }
    expect(touched).toBe(true)
  } finally { w.free() }
})

it('allows normal recovery for a buggy lying on its roof with no wheel contact', () => {
  const w = testWorld(() => 0, 80)
  try {
    const v = new MiraBuggy(w.game, w.terrain, new THREE.Vector3(0, 0.5, 0))
    v.botDriven = true; v.isLocal = false
    v.body.setRotation({ x: 1, y: 0, z: 0, w: 0 }, true)
    const pilot = createPilot(v, w.terrain)!
    const status = pilot.drive({ x: 0, z: -30, speed: 5 }, v.input, FIXED_DT)
    expect(status.flipped).toBe(true)
  } finally { w.free() }
})

it.each([false, true])('keeps countering pitch through rebound after a hard contact (sliding backward: %s)', slidingBack => {
  const w = testWorld(() => 0, 80)
  try {
    const v = new MiraBuggy(w.game, w.terrain, new THREE.Vector3(0, 6, 0))
    v.botDriven = true; v.isLocal = false
    const pilot = createPilot(v, w.terrain)!
    const goal = { x: 0, z: -30, speed: 10 }
    // Feed the pilot the observations from descent, a brief wheel contact and the upward kick.
    // The ordinary takeoff grace must not give the Buggy a positive pedal during that kick.
    v.body.setLinvel({ x: 0, y: -20, z: -10 }, true)
    for (let i = 0; i < 10; i++) pilot.drive(goal, v.input, FIXED_DT)
    v.wheelsGrounded = 4
    v.body.setLinvel({ x: 0, y: 5, z: slidingBack ? 10 : -10 }, true)
    v.body.setAngvel({ x: 2, y: 0, z: 0 }, true)
    pilot.drive(goal, v.input, FIXED_DT)
    if (slidingBack) expect(v.input.y).toBeGreaterThan(0)
    else expect(v.input.y).toBe(0)
    v.wheelsGrounded = 0
    // The pilot obeys the arming rule (#712). A counter that differs from the pedal the vehicle
    // took off with is itself the change that arms it, so it goes straight through.
    pilot.drive(goal, v.input, FIXED_DT)
    expect(v.input.y).toBeLessThan(0)
    // One that matches the takeoff pedal lets go for a step (the release arms), then counters.
    const arm = v.airAttitude!
    arm.heldThrottle = v.input.y
    arm.heldKnown = true
    pilot.drive(goal, v.input, FIXED_DT)
    expect(v.input.y).toBe(0)
    armAirControl(v)
    pilot.drive(goal, v.input, FIXED_DT)
    expect(v.input.y).toBeLessThan(0)
  } finally { w.free() }
})
