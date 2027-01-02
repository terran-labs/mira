/**
 * Issue #1371: Fleet-wide airborne roll control invariants for every registered wheeled vehicle
 * and configuration (Buggy, Omega Standard/Behemoth/Leviathan, Cyber Rocketman/Behemoth/Leviathan).
 *
 * Regression caught: Omega previously snapped airborne `rimSpeed` to `airCmd * top` on the first
 * airborne tick, freezing `wheelSpin` to 0 whenever the driver lifted off throttle in midair and
 * leaving Omega Behemoth (and Standard/Leviathan) with zero roll control while W/S pitch still
 * worked. Cyber also decayed airborne wheel momentum ~3x faster than Buggy.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { Input } from '../../src/core/Input'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { AIR_ROLL_CLEARANCE_LO } from '../../src/vehicles/chassis/BrushDrivetrain'
import { ThrusterPack } from '../../src/vehicles/chassis/ThrusterPack'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

const WHEELED_KINDS = new Set<VehicleKind>(['buggy', 'omega', 'cyber'])

/** Every registered live wheeled vehicle + config (excludes labOnly Tracks pods). */
function registeredWheeledFleet(): Array<{ label: string; kind: VehicleKind; config: number; usesThrusterRoll: boolean }> {
  const out: Array<{ label: string; kind: VehicleKind; config: number; usesThrusterRoll: boolean }> = []
  for (const { kind, name } of VEHICLE_KINDS) {
    if (!WHEELED_KINDS.has(kind)) continue
    const cfgs = vehicleConfigs(kind)
    if (!cfgs.length) {
      out.push({ label: name, kind, config: 0, usesThrusterRoll: false })
      continue
    }
    for (const cfg of cfgs) {
      if (cfg.labOnly) continue
      out.push({
        label: `${name} ${cfg.name}`,
        kind,
        config: cfg.id,
        usesThrusterRoll: kind === 'cyber' && cfg.id === 0,
      })
    }
  }
  return out
}

function bodyRollRate(v: Vehicle): number {
  const q = v.body.rotation(), av = v.body.angvel()
  const r02 = 2 * (q.x * q.z + q.w * q.y)
  const r12 = 2 * (q.y * q.z - q.w * q.x)
  const r22 = 1 - 2 * (q.x * q.x + q.y * q.y)
  return av.x * r02 + av.y * r12 + av.z * r22
}

function rollRad(v: Vehicle): number {
  const q = v.body.rotation()
  const r10 = 2 * (q.x * q.y + q.w * q.z)
  const r11 = 1 - 2 * (q.x * q.x + q.z * q.z)
  return Math.atan2(r10, r11)
}

function simulateRampLaunchRoll(
  kind: VehicleKind,
  config: number,
  opts: { dir: -1 | 0 | 1; holdThrottle: boolean; useQE?: boolean; drainThrusters?: boolean },
) {
  const h = harness(9.81, true)
  const input = new Input(new EventTarget() as unknown as Window)
  Object.assign(h.game, { input, time: 0 })
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 2.0, 0), 0, config, false)
  v.isLocal = true
  try {
    // Settle on flat ground and accelerate to realistic jump speed before launching off a ramp lip.
    h.step(v, 50)
    input.state.y = 1
    h.step(v, 90)
    const p = v.body.translation()
    v.body.setTranslation({ x: p.x, y: p.y + 3.0, z: p.z }, true)
    v.body.setLinvel({ x: 0, y: 18, z: -28 }, true)
    v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
    if (opts.drainThrusters) {
      const cyber = v as unknown as { thrusters?: { fuel: number }; thrusterFuel?: number }
      if (cyber.thrusters) cyber.thrusters.fuel = 0
      cyber.thrusterFuel = 0
    }

    let rollDelta = 0
    let peakRollRate = 0
    for (let i = 0; i < 75; i++) {
      if (opts.drainThrusters) {
        const cyber = v as unknown as { thrusters?: { fuel: number }; thrusterFuel?: number }
        if (cyber.thrusters) cyber.thrusters.fuel = 0
        cyber.thrusterFuel = 0
      }
      input.state.y = opts.holdThrottle ? 1 : 0
      input.state.x = opts.useQE ? 0 : opts.dir
      input.state.w = opts.useQE ? opts.dir : 0
      h.step(v, 1)
      const rr = bodyRollRate(v)
      if (Math.abs(rr) > Math.abs(peakRollRate)) peakRollRate = rr
      rollDelta += rr * FIXED_DT
    }
    return {
      rollDeg: (rollDelta * 180) / Math.PI,
      peakRollRate,
    }
  } finally {
    v.dispose()
    h.world.free()
  }
}

describe('fleet-wide wheeled airborne roll control (#1371)', () => {
  const fleet = registeredWheeledFleet()

  it('covers every live wheeled vehicle and configuration (including Omega Behemoth)', () => {
    const labels = fleet.map(f => f.label)
    expect(labels).toContain('Buggy')
    expect(labels).toContain('Omega Standard')
    expect(labels).toContain('Omega Behemoth')
    expect(labels).toContain('Omega Leviathan')
    expect(labels).toContain('Cyber Rocketman')
    expect(labels).toContain('Cyber Behemoth')
    expect(labels).toContain('Cyber Leviathan')
  })

  it.each(fleet)('$label rolls cleanly left and right while airborne after a ramp launch (coasting and under throttle)', entry => {
    // Cyber Rocketman's cold-gas thrusters moved roll from Q/E to A/D in #1406; probe the live axis.
    const thrusterRollsOnSteer = entry.usesThrusterRoll
      && new ThrusterPack().step({ y: 0, x: 1, w: 0, space: false }, false, FIXED_DT, 1, { x: 1, y: 1, z: 1 }).tz !== 0
    const useQE = entry.usesThrusterRoll && !thrusterRollsOnSteer

    // 1. Coasting off-throttle after ramp launch (the exact #1371 Omega Behemoth regression):
    // steering right (+1) rolls right (-Z), steering left (-1) rolls left (+Z), hands-off stays level.
    const coastRight = simulateRampLaunchRoll(entry.kind, entry.config, { dir: 1, holdThrottle: false, useQE })
    const coastLeft = simulateRampLaunchRoll(entry.kind, entry.config, { dir: -1, holdThrottle: false, useQE })
    const handsOff = simulateRampLaunchRoll(entry.kind, entry.config, { dir: 0, holdThrottle: false, useQE })

    expect(coastRight.rollDeg, `${entry.label} coast roll right`).toBeLessThan(-35)
    expect(coastLeft.rollDeg, `${entry.label} coast roll left`).toBeGreaterThan(35)
    expect(Math.abs(handsOff.rollDeg), `${entry.label} hands-off stays level`).toBeLessThan(3)

    // 2. Under held throttle + steering: still rolls cleanly in both directions.
    const driveRight = simulateRampLaunchRoll(entry.kind, entry.config, { dir: 1, holdThrottle: true, useQE })
    const driveLeft = simulateRampLaunchRoll(entry.kind, entry.config, { dir: -1, holdThrottle: true, useQE })
    expect(driveRight.rollDeg, `${entry.label} throttle roll right`).toBeLessThan(-35)
    expect(driveLeft.rollDeg, `${entry.label} throttle roll left`).toBeGreaterThan(35)

    // 3. Cyber Rocketman with an empty thruster tank falls back to wheel-gyro A/D roll cleanly.
    if (entry.usesThrusterRoll) {
      const dryRight = simulateRampLaunchRoll(entry.kind, entry.config, { dir: 1, holdThrottle: false, useQE: false, drainThrusters: true })
      const dryLeft = simulateRampLaunchRoll(entry.kind, entry.config, { dir: -1, holdThrottle: false, useQE: false, drainThrusters: true })
      expect(dryRight.rollDeg, `${entry.label} dry-tank coast roll right`).toBeLessThan(-35)
      expect(dryLeft.rollDeg, `${entry.label} dry-tank coast roll left`).toBeGreaterThan(35)
    }
  })

  it.each(fleet.filter(f => !f.usesThrusterRoll))('$label stays quiet on low ground-bump hops below AIR_ROLL_CLEARANCE_LO', entry => {
    const h = harness(0, false)
    const input = new Input(new EventTarget() as unknown as Window)
    Object.assign(h.game, { input, time: 0 })
    const v = createVehicle(h.game, h.terrain, entry.kind, new THREE.Vector3(0, 2.0, 0), 0, entry.config, false)
    v.isLocal = true
    try {
      v.body.setTranslation({ x: 0, y: v.restHeight() + AIR_ROLL_CLEARANCE_LO - 0.3, z: 0 }, true)
      input.state.x = 0.6
      input.state.y = 1
      h.step(v, 45)
      expect(v.wheelsGrounded).toBe(0)
      expect(Math.abs(rollRad(v)), `${entry.label} low hop roll`).toBeLessThan(0.05)
    } finally {
      v.dispose()
      h.world.free()
    }
  })
})
