/** Regressions for dead pedals with all tires clear, and a motor that missed the start of a pitch correction. */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { vehicleAirArmLanding } from '../../shared/params'
import { GameAudio } from '../../src/audio'
import type { MotionAudio } from '../../src/audio/Engine'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { skipAngle } from '../../src/vehicles/skip'
import { harness } from './harness'
import { skipLaunch } from './waterSkipScenarios'

beforeAll(initPhysics)

function sound(v: Vehicle) {
  const audio = Object.create(GameAudio.prototype) as GameAudio
  const motion: MotionAudio = { speed: 0, throttle: 0, airborne: false }
  return audio['readVehicle'](v, motion, true)
}

const vehicles = [
  ['buggy', 0], ['omega', 0], ['cyber', 1], // Cyber Behemoth uses the wheel gyro.
] as const

describe.each(vehicles)('%s airborne contact and drive', (kind, config) => {
  it('keeps held throttle quiet, then starts pitch and motor together on a deliberate reversal', () => {
    const h = harness()
    const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 30, 0), 0, config, false)
    v.isLocal = false
    try {
      v.input.y = 1
      h.step(v)
      expect(sound(v)).toMatchObject({ grounded: false, airborne: true, airSpool: 0, rollingContact: 0 })
      expect(v.airAttitude!.pitch).toBe(0)
      const before = v.unloadedWheelSpeed
      v.input.y = -1
      h.step(v)
      const m = sound(v)
      expect(v.airAttitude!.pitch).toBeLessThan(0)
      // Omega reports the absolute peak across its rims, the other two report signed speed.
      if (kind !== 'omega') expect(v.unloadedWheelSpeed).toBeLessThan(before)
      expect(m.airSpool).toBeGreaterThan(0)
      expect(m.airSpool).toBe(v.airAttitude!.spool)
      if (kind === 'buggy') expect(m.airDrive).toBe(1)
      v.input.y = 0
      v.input.brakes = true
      h.step(v)
      expect(sound(v).airSpool).toBe(0)
      v.input.brakes = false
      h.step(v)
      expect(v.airAttitude!.pitch).toBe(0)
    } finally { v.dispose(); h.world.free() }
  })

  it('stops on a single tire, remembers a release on that scrape and disarms after landing', () => {
    const h = harness(9.81, false)
    const floor = h.world.createCollider(RAPIER.ColliderDesc.cuboid(20, .5, 20)
      .setTranslation(0, -.5, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.world.step()
    const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 2, 0), 0, config, false)
    v.isLocal = false
    try {
      h.step(v, Math.ceil(2 / FIXED_DT))
      const down = v.body.translation()
      const tire = v.getWheelEffects!().find(w => w.grounded)!.point
      h.world.removeCollider(floor, true)
      h.world.createCollider(RAPIER.ColliderDesc.cuboid(.15, .5, .15)
        .setTranslation(tire.x, -.5, tire.z).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
      h.world.step()
      const up = { ...down, y: down.y + 20 }
      const step = (at: typeof up, throttle: number) => {
        v.body.setTranslation(at, true)
        v.input.y = throttle
        h.step(v)
        expect(v.wheelsGrounded).toBe(v.getWheelEffects!().filter(w => w.grounded).length)
      }
      step(down, 1)
      expect(v.wheelsGrounded).toBe(1)
      step(up, 1)
      expect(v.wheelsGrounded).toBe(0)
      expect(v.airAttitude!.pitch).toBe(0)
      step(down, 0)
      expect(v.wheelsGrounded).toBe(1)
      expect(sound(v)).toMatchObject({ grounded: true, airborne: false, airSpool: 0 })
      expect(v.airAttitude!.pitch).toBe(0)
      step(up, 1)
      expect(v.airAttitude!.pitch).toBeGreaterThan(0)
      expect(sound(v).airSpool).toBeGreaterThan(0)
      step(down, 1)
      expect(v.airAttitude!.pitch).toBe(0)
      expect(sound(v).airSpool).toBe(0)
      for (let i = 0; i < Math.ceil(vehicleAirArmLanding.value / FIXED_DT); i++) step(down, 1)
      step(up, 1)
      expect(v.airAttitude!.forwardArmed).toBe(false)
      expect(sound(v).airSpool).toBe(0)
    } finally { v.dispose(); h.world.free() }
  })

  it('can pitch while banked and steering far above the ground', () => {
    const h = harness()
    const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 30, 0), 0, config, false)
    v.isLocal = false
    try {
      v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2), true)
      v.input.x = 1
      h.step(v, Math.ceil(.35 / FIXED_DT))
      v.input.y = 1
      h.step(v)
      expect(v.wheelsGrounded).toBe(0)
      expect(v.airAttitude!.pitch).toBeGreaterThan(0)
      expect(sound(v).airSpool).toBeGreaterThan(0)
    } finally { v.dispose(); h.world.free() }
  })

  it('keeps the motor quiet under braking and accepts the first dry input after immersion', () => {
    const h = harness()
    h.terrain.liquidKindAt = () => 'water'
    h.terrain.liquidHeightAt = () => 10
    const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 30, 0), 0, config, false)
    v.isLocal = false
    try {
      h.step(v)
      v.input.brakes = true
      h.step(v, Math.ceil(.5 / FIXED_DT))
      v.input.brakes = false
      h.step(v)
      expect(sound(v).airSpool).toBe(0)
      v.body.setTranslation({ x: 0, y: 6, z: 0 }, true)
      v.input.y = -1
      h.step(v, Math.ceil(vehicleAirArmLanding.value / FIXED_DT) + 1)
      expect(v.wheelsGrounded).toBe(0)
      expect(v.airAttitude!.pitch).toBe(0)
      expect(sound(v).airSpool).toBe(0)
      v.body.setTranslation({ x: 0, y: 30, z: 0 }, true)
      v.input.y = 1
      h.step(v)
      expect(v.airAttitude!.pitch).toBeGreaterThan(0)
      expect(sound(v).airSpool).toBeGreaterThan(0)
    } finally { v.dispose(); h.world.free() }
  })
})

it.each(['dry shore', 'high over water'])('ends the water skip hold on exit to %s', exit => {
  const run = skipLaunch('buggy', speed => 3 * speed, skipAngle.value / 3, { throttle: 1 })
  const { v } = run
  try {
    for (let i = 0; i < Math.ceil(2 / FIXED_DT) && !v.liquidState.skipping; i++) run.step()
    expect(v.liquidState.skipping).toBeGreaterThan(0)
    expect(v.liquidState.skimT).toBeGreaterThan(0)
    // Move the body without teleport(), which deliberately resets the liquid state.
    v.body.setTranslation({ x: 0, y: 15, z: exit === 'dry shore' ? 60 : -60 }, true)
    run.throttle = 0
    v.input.y = -1
    run.step()
    expect(v.liquidState.skimT).toBe(0)
    expect(v.airAttitude!.pitch).toBeLessThan(0)
    expect(sound(v).airSpool).toBeGreaterThan(0)
    v.input.y = 1
    run.step()
    expect(v.wheelsGrounded).toBe(0)
    expect(v.airAttitude!.pitch).toBeGreaterThan(0)
    expect(sound(v).airDrive).toBe(1)
    expect(sound(v).airSpool).toBeGreaterThan(0)
  } finally { run.dispose() }
})

it('clears the spinning Buggy gyro when the Zorb takes over', () => {
  const h = harness()
  const v = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 30, 0), 0, 0, false)
  v.isLocal = false
  try {
    h.step(v)
    v.input.y = 1
    h.step(v, 20)
    expect(v.airAttitude!.spool).toBeGreaterThan(0)
    v.input.zorb = true
    h.step(v)
    expect(v.zorbed).toBe(true)
    expect(v.airAttitude).toMatchObject({ spool: 0, pitch: 0, forwardArmed: false })
    expect(sound(v).airSpool).toBe(0)
  } finally { v.dispose(); h.world.free() }
})
