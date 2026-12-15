/**
 * Air attitude arming (#712), for every registered vehicle whose wheels turn it in the air.
 *
 * The owner's rule: throttle, reverse or brake already held when the wheels leave the ground
 * gives no gyroscopic pitch; the driver arms it only by releasing the input in the air and
 * pressing it again; landing disarms it; a bump hop with held throttle never pitches the car.
 *
 * Bugs these catch: a car that goes over backwards off a ramp with the throttle held, a buggy
 * that wheelies across small bumps, a flight that starts already armed from the last one, and a
 * release and retap that no longer flips the car at all.
 *
 * Subjects come from the registry (VEHICLE_KINDS and every configuration), chosen by whether the
 * vehicle exposes the shared wheel gyro (`Vehicle.airAttitude`), never by name. Numbers here are
 * timings of the test's own inputs, not tuning: thresholds come from the parameter registry.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, vehicleAirArmFlight, vehicleAirArmLanding } from '../../shared/params'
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

  it.each(SUBJECTS)('$name: release then press again in the air pitches it', ({ kind, config }) => {
    const { h, v, dispose } = build(kind, config, 60)
    try {
      run(h, v, vehicleAirArmFlight.value + 0.1, 1)
      // A build whose air attitude belongs to another system (a thruster pack with fuel) keeps
      // the wheel gyro shut in flight; there is nothing to arm, and it must stay silent.
      const gyroFlies = v.airAttitude!.airTime > 0
      run(h, v, 0.1, 0)
      const most = run(h, v, 0.8, 1)
      if (gyroFlies) expect(most).toBeGreaterThan(0)
      else expect(most).toBe(0)
    } finally { dispose() }
  })

  it.each(SUBJECTS)('$name: landing disarms, so the next flight with held throttle does not pitch', ({ kind, config }) => {
    const { h, v, dispose } = build(kind, config, 12)
    try {
      // Coast through a fall, which arms forward, and land.
      run(h, v, 0.6, 0)
      expect(v.airAttitude!.forwardArmed).toBe(v.airAttitude!.airTime > 0)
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

  it('a release and press inside a hop shorter than the flight confirm never arms', () => {
    const s = createAirGyroState()
    const dt = FIXED_DT
    const hop = vehicleAirArmFlight.value * 0.9
    for (let t = 0; t < hop; t += dt) stepAirArming(s, true, dt, { throttle: t < hop / 2 ? 0 : 1, brakes: false })
    expect(armedAirInput(s, { throttle: 1, brakes: false }, { throttle: 0, brakes: false }).throttle).toBe(0)
    // A wheel scrape shorter than the landing hold does not end a confirmed flight.
    for (let t = 0; t < vehicleAirArmFlight.value; t += dt) stepAirArming(s, true, dt, { throttle: 0, brakes: false })
    expect(s.forwardArmed).toBe(true)
    stepAirArming(s, false, Math.min(dt, vehicleAirArmLanding.value / 2), { throttle: 0, brakes: false })
    expect(s.forwardArmed).toBe(vehicleAirArmLanding.value > 0)
  })
})
