/**
 * Air attitude arming (#712), for every registered vehicle whose wheels turn it in the air.
 *
 * The owner's rule (17 December 2026): throttle, reverse or brake held unchanged since the wheels
 * left the ground gives no gyroscopic pitch; a change while they are off the ground (press,
 * release, reversal, a deliberate analog move) is detected and the gyro acts on that step, with no
 * wait; landing disarms it; a bump hop with held throttle never pitches the car.
 *
 * Bugs these catch: a car that goes over backwards off a ramp with the throttle held, a buggy
 * that wheelies across small bumps, a flight that starts already armed from the last one, a press
 * in the air that waits before it turns the car, and a release and retap that no longer flips it.
 *
 * Subjects come from the registry (VEHICLE_KINDS and every configuration), chosen by whether the
 * vehicle exposes the shared wheel gyro (`Vehicle.airAttitude`), never by name. Numbers here are
 * timings of the test's own inputs, not tuning: thresholds come from the parameter registry.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, vehicleAirArmChange, vehicleAirArmLanding } from '../../shared/params'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { armedAirInput, createAirGyroState, stepAirArming } from '../../src/vehicles/chassis/BrushDrivetrain'
import { harness } from './harness'

// Subjects are read from built vehicles while the suite is collected.
await initPhysics()
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const BUILDS = VEHICLE_KINDS.flatMap(({ kind }) => {
  const configs = vehicleConfigs(kind, { includeLabOnly: true })
  return (configs.length ? configs : [{ id: 0, name: 'standard' }]).map(c => ({ kind: kind as VehicleKind, config: c.id, name: `${kind} ${c.name}` }))
})

const ticks = (seconds: number) => Math.ceil(seconds / FIXED_DT)

function build(kind: VehicleKind, config: number, height: number) {
  const h = harness()
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, height, 0), 0, config, false)
  v.isLocal = false
  return { h, v, dispose: () => { v.dispose(); h.world.free() } }
}

/** Steps `seconds` with the given pedals and returns the largest |pitch| the gyro produced. */
function run(h: ReturnType<typeof harness>, v: Vehicle, seconds: number, y: number, brakes = false) {
  let most = 0
  for (let i = 0; i < ticks(seconds); i++) {
    v.input.y = y
    v.input.brakes = brakes
    h.step(v)
    most = Math.max(most, Math.abs(v.airAttitude!.pitch))
  }
  return most
}

const SUBJECTS = BUILDS.filter(b => {
  const { v, dispose } = build(b.kind, b.config, 40)
  const has = v.airAttitude !== null
  dispose()
  return has
})

describe('air attitude arming (#712)', () => {
  it('finds the wheeled vehicles with throttle attitude control from the registry', () => {
    expect(SUBJECTS.length).toBeGreaterThan(0)
  })

  it.each(SUBJECTS)('$name: throttle, reverse or brake held from takeoff never pitches it', ({ kind, config }) => {
    for (const [y, brakes] of [[1, false], [-1, false], [0, true]] as const) {
      const { h, v, dispose } = build(kind, config, 60)
      try {
        expect(run(h, v, 2, y, brakes), `y=${y} brakes=${brakes}`).toBe(0)
      } finally { dispose() }
    }
  })

  it.each(SUBJECTS)('$name: a press, a reversal or a release and retap in the air pitches it on that step', ({ kind, config }) => {
    // Each case: the pedal held from the first step, then the change. The gyro acts on the
    // change's own step, the first physics step it can, with no confirm wait (#712).
    for (const [from, to] of [[0, 1], [0, -1], [1, -1], [-1, 1]] as const) {
      const { h, v, dispose } = build(kind, config, 60)
      try {
        run(h, v, FIXED_DT, from)
        // A build whose air attitude belongs to another system (a thruster pack with fuel) keeps
        // the wheel gyro shut in flight; there is nothing to arm, and it must stay silent.
        const gyroFlies = v.airAttitude!.airTime > 0
        v.input.y = to
        v.input.brakes = false
        h.step(v)
        const pitch = v.airAttitude!.pitch
        if (gyroFlies) expect(Math.sign(pitch), `${from} -> ${to}`).toBe(Math.sign(to))
        else expect(pitch).toBe(0)
      } finally { dispose() }
    }
    // Release and retap: the release is a change, so the retap acts at once too.
    const { h, v, dispose } = build(kind, config, 60)
    try {
      run(h, v, 0.1, 1)
      const gyroFlies = v.airAttitude!.airTime > 0
      run(h, v, FIXED_DT, 0)
      v.input.y = 1
      h.step(v)
      if (gyroFlies) expect(v.airAttitude!.pitch).toBeGreaterThan(0)
      else expect(v.airAttitude!.pitch).toBe(0)
    } finally { dispose() }
  })

  it.each(SUBJECTS)('$name: landing disarms, so the next flight with held throttle does not pitch', ({ kind, config }) => {
    const { h, v, dispose } = build(kind, config, 12)
    try {
      // Press in the fall, which arms, let go, and land. The press's turn is taken back so the
      // landing is on the wheels; this case is about disarming, not attitude.
      run(h, v, 0.1, 0)
      run(h, v, 0.1, 1)
      expect(v.airAttitude!.forwardArmed).toBe(v.airAttitude!.airTime > 0)
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      const q = v.body.rotation()
      const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x))
      v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true)
      run(h, v, 2.5 + vehicleAirArmLanding.value, 0)
      expect(v.wheelsGrounded).toBeGreaterThan(0)
      expect(v.airAttitude!.forwardArmed).toBe(false)
      // Hold throttle, then throw it into a new flight still holding it.
      run(h, v, 0.3, 1)
      const p = v.body.translation()
      v.body.setTranslation({ x: p.x, y: p.y + 30, z: p.z }, true)
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      expect(run(h, v, 1.5, 1)).toBe(0)
    } finally { dispose() }
  })

  it.each(SUBJECTS)('$name: a bump hop with throttle held never pitches it', ({ kind, config }) => {
    const { h, v, dispose } = build(kind, config, 2)
    try {
      run(h, v, 2, 0)
      run(h, v, 1.5, 1)
      // A crest throws the car up: a short hop, throttle held the whole way.
      const lv = v.body.linvel()
      v.body.setLinvel({ x: lv.x, y: 3, z: lv.z }, true)
      expect(run(h, v, 1.2, 1)).toBe(0)
    } finally { dispose() }
  })

  it('arms on the first airborne step a pedal changes, ignores analog drift, and keeps arming through a scrape', () => {
    const dt = FIXED_DT
    const change = vehicleAirArmChange.value
    const off = { throttle: 0, brakes: false }
    // On the ground the latch follows the pedal; the takeoff value is what was held last.
    const s = createAirGyroState()
    stepAirArming(s, false, dt, { throttle: 0, brakes: false })
    stepAirArming(s, false, dt, { throttle: 0.9, brakes: false })
    // A held analog stick wanders under the change threshold: still quiet.
    for (let i = 0; i < 30; i++) stepAirArming(s, true, dt, { throttle: 0.9 + (i % 2 ? 0.5 : -0.5) * change * 0.9, brakes: false })
    expect(armedAirInput(s, { throttle: 0.9, brakes: false }, off).throttle).toBe(0)
    // A deliberate move past it arms on that very step.
    stepAirArming(s, true, dt, { throttle: 0.9 - change * 1.5, brakes: false })
    expect(armedAirInput(s, { throttle: 0.9 - change * 1.5, brakes: false }, off).throttle).toBeCloseTo(0.9 - change * 1.5)
    // The brake held from takeoff is not armed by a throttle change; pressing it arms it.
    const b = createAirGyroState()
    stepAirArming(b, false, dt, { throttle: 0, brakes: true })
    stepAirArming(b, true, dt, { throttle: 1, brakes: true })
    expect(armedAirInput(b, { throttle: 1, brakes: true }, off)).toEqual({ throttle: 1, brakes: false })
    const c = createAirGyroState()
    stepAirArming(c, false, dt, off)
    stepAirArming(c, true, dt, { throttle: 0, brakes: true })
    expect(armedAirInput(c, { throttle: 0, brakes: true }, off).brakes).toBe(true)
    // At the threshold's largest, a press from neutral to full still arms on its step.
    const big = createAirGyroState()
    stepAirArming(big, false, dt, off, vehicleAirArmChange.def.max)
    stepAirArming(big, true, dt, { throttle: 1, brakes: false }, vehicleAirArmChange.def.max)
    expect(armedAirInput(big, { throttle: 1, brakes: false }, off).throttle).toBe(1)
    // A wheel scrape shorter than the landing hold does not end the flight or move the takeoff value.
    stepAirArming(s, false, Math.min(dt, vehicleAirArmLanding.value / 2), off)
    expect(s.forwardArmed).toBe(vehicleAirArmLanding.value > 0)
    if (vehicleAirArmLanding.value > 0) expect(s.heldThrottle).toBe(0.9)
  })
})
