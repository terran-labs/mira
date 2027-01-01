/**
 * High-speed sideways water catch and rollover invariants (#1316).
 *
 * Owner feedback on v26.12.2516 (de9bce0af):
 * "Your behavior with the buggy skipping across water when it enters at high speed with its
 * forward direction of travel is really good now. But if I slide sideways into the water at a
 * high speed, I would expect to start rolling over sideways rather than smoothly skipping across
 * the water sideways."
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { defaultForChannel, params } from '../../shared/params'
import { skipAngle, waterSideCatch } from '../../src/vehicles/skip'
import { createVehicle } from '../../src/vehicles'
import { Input } from '../../src/core/Input'
import { harness } from './harness'
import { pitchRoll } from '../vehicles/liquidScenarios'
import { airborneEnergies, coastFor, skipCount, skipLaunch } from './waterSkipScenarios'

beforeAll(initPhysics)

afterEach(() => {
  params.set(waterSideCatch.def.id, waterSideCatch.def.default)
})

const qTmp = new THREE.Quaternion()
const upTmp = new THREE.Vector3()
const sideTmp = new THREE.Vector3()
const fwdTmp = new THREE.Vector3()

/** Measure roll angle from vertical (degrees, 0 upright, 90 on side, 180 inverted) and signed roll direction. */
function rollMetrics(body: { rotation(): { x: number; y: number; z: number; w: number } }) {
  const r = body.rotation()
  qTmp.set(r.x, r.y, r.z, r.w)
  upTmp.set(0, 1, 0).applyQuaternion(qTmp)
  sideTmp.set(1, 0, 0).applyQuaternion(qTmp)
  fwdTmp.set(0, 0, -1).applyQuaternion(qTmp)
  const up = THREE.MathUtils.clamp(upTmp.y, -1, 1)
  const tiltDeg = Math.acos(up) * (180 / Math.PI)
  return { up, tiltDeg, upVec: upTmp.clone(), sideVec: sideTmp.clone(), fwdVec: fwdTmp.clone() }
}

/** Launch a vehicle with an initial yaw angle relative to its -Z velocity vector. */
function launchYawed(kind: 'buggy' | 'hovercraft' | 'jet' | 'tank', speed: number, yawDeg: number, opts: { angle?: number; throttle?: number; clearance?: number } = {}) {
  const run = skipLaunch(kind, speed, opts.angle ?? skipAngle.value / 3, {
    throttle: opts.throttle ?? 0,
    clearance: opts.clearance ?? 0.3,
  })
  const rad = (yawDeg * Math.PI) / 180
  run.v.body.setRotation({ x: 0, y: Math.sin(rad / 2), z: 0, w: Math.cos(rad / 2) }, true)
  return run
}

describe('sideways water catch and rollover (#1316)', () => {
  it('registers water.skip.sideCatch with identical beta and production defaults (#680)', () => {
    expect(waterSideCatch.def.scope).toBe('world')
    expect(defaultForChannel(waterSideCatch.def, 'production')).toBe(1)
    expect(defaultForChannel(waterSideCatch.def, 'beta')).toBe(1)
  })

  it('preserves forward high-speed Buggy water skipping verbatim vs sideCatch=0', () => {
    const runWith = (catchVal: number) => {
      params.set(waterSideCatch.def.id, catchVal)
      const r = skipLaunch('buggy', 45, skipAngle.value / 3, { throttle: 0 })
      try {
        let minUp = 1
        for (let i = 0; i < 6 * 60; i++) {
          r.step()
          minUp = Math.min(minUp, pitchRoll(r.v).up)
        }
        const last = r.trace.at(-1)!
        return {
          skips: skipCount(r.trace),
          minUp,
          endZ: last.z,
          endY: last.y,
          endSpeed: last.speed,
          maxSkipping: Math.max(...r.trace.map(s => s.skipping)),
          finite: r.trace.every(s => s.finite),
        }
      } finally {
        r.dispose()
      }
    }
    const baseline = runWith(0)
    const after = runWith(1)
    expect(after.finite).toBe(true)
    expect(after.skips).toBeGreaterThanOrEqual(1)
    expect(after.minUp).toBeGreaterThan(0.7)
    expect(after.skips).toBe(baseline.skips)
    expect(after.endZ).toBeCloseTo(baseline.endZ, 3)
    expect(after.endSpeed).toBeCloseTo(baseline.endSpeed, 3)
    expect(after.maxSkipping).toBeCloseTo(baseline.maxSkipping, 3)
  })

  it('catches and rolls a high-speed sideways Buggy over past 90 deg, sheds lateral speed, and floats back upright', () => {
    // Baseline (sideCatch=0) smoothly skips sideways upright; After (sideCatch=1) digs in and rolls over.
    const probe = (catchVal: number, yawDeg: number, speed: number) => {
      params.set(waterSideCatch.def.id, catchVal)
      const r = launchYawed('buggy', speed, yawDeg)
      try {
        let minUp = 1
        let peakTiltDeg = 0
        let maxSkipping = 0
        let rollIntoTravel = false
        for (let i = 0; i < 12 * 60; i++) {
          r.step()
          const m = rollMetrics(r.v.body)
          if (m.up < minUp) minUp = m.up
          if (m.tiltDeg > peakTiltDeg) peakTiltDeg = m.tiltDeg
          if (r.v.liquidState.skipping > maxSkipping) maxSkipping = r.v.liquidState.skipping
          // Travel is toward -Z; rolling OVER the leading tyres tips the roof (+up) toward -Z!
          if (!rollIntoTravel && m.tiltDeg > 45 && m.upVec.z < -0.3) rollIntoTravel = true
        }
        const speedAt1s = r.trace[Math.min(r.trace.length - 1, 60)].speed
        const endUp = rollMetrics(r.v.body).up
        const energies = airborneEnergies(r.trace)
        return { minUp, peakTiltDeg, maxSkipping, speedAt1s, endUp, rollIntoTravel, energies, finite: r.trace.every(s => s.finite) }
      } finally {
        r.dispose()
      }
    }

    const beforeRight = probe(0, 90, 40)
    const afterRight = probe(1, 90, 40)
    const afterLeft = probe(1, -90, 40)

    expect(beforeRight.finite).toBe(true)
    expect(afterRight.finite).toBe(true)
    expect(afterLeft.finite).toBe(true)

    // Before: smoothly skims sideways upright with large planing lift.
    expect(beforeRight.maxSkipping).toBeGreaterThan(1.5)
    expect(beforeRight.minUp).toBeGreaterThan(0.7)

    // After (both +90 and -90 deg): suppresses lateral hydroplane lift, catches and rolls over past 90 deg
    // in the direction of travel, loses lateral speed much faster, and floats back upright under buoyancy.
    for (const after of [afterRight, afterLeft]) {
      expect(after.maxSkipping).toBeLessThan(0.5)
      expect(after.minUp).toBeLessThan(0)
      expect(after.peakTiltDeg).toBeGreaterThan(95)
      expect(after.rollIntoTravel).toBe(true)
      expect(after.speedAt1s).toBeLessThan(beforeRight.speedAt1s * 0.8)
      expect(after.endUp).toBeGreaterThan(0.75)
      for (let i = 1; i < after.energies.length; i++) {
        expect(after.energies[i]).toBeLessThanOrEqual(after.energies[i - 1] * 1.001 + 1e-3)
      }
    }
    // Mirror symmetry between +90 and -90 deg broadside entries.
    expect(Math.abs(afterRight.peakTiltDeg - afterLeft.peakTiltDeg)).toBeLessThan(10)
  })

  it('a capsized sideways-rolled Buggy floats upright and drives out of a water pool under its own power', () => {
    const RADIUS = 35
    const DEPTH = 6
    const h = harness()
    h.terrain.liquidHeightAt = (x, z) => (Math.hypot(x, z) < RADIUS ? DEPTH : -Infinity)
    h.terrain.liquidKindAt = (x, z) => (Math.hypot(x, z) < RADIUS ? 'water' : null)
    const input = new Input(new EventTarget() as unknown as Window)
    ;(h.game as unknown as { input: Input }).input = input
    const v = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, DEPTH + 0.65, 0))
    v.isLocal = true
    // Pure broadside slide at 38 m/s toward -Z (nose pointing -X).
    const rad = Math.PI / 2
    v.body.setRotation({ x: 0, y: Math.sin(rad / 2), z: 0, w: Math.cos(rad / 2) }, true)
    v.body.setLinvel({ x: 0, y: -3, z: -38 }, true)
    let minUp = 1
    // First 6 seconds coasting through the catch, rollover, and buoyancy righting.
    for (let i = 0; i < 6 * 50; i++) {
      h.step(v)
      minUp = Math.min(minUp, rollMetrics(v.body).up)
    }
    expect(minUp).toBeLessThan(0)
    expect(rollMetrics(v.body).up).toBeGreaterThan(0.7)
    // Now drive out of the pool under full throttle.
    let exited = false
    for (let i = 0; i < 30 * 50 && !exited; i++) {
      Object.assign(input.state, { y: 1, x: 0 })
      h.step(v)
      const p = v.body.translation()
      expect(Number.isFinite(p.x + p.y + p.z)).toBe(true)
      if (Math.hypot(p.x, p.z) > RADIUS + 2) exited = true
    }
    expect(exited).toBe(true)
    v.dispose()
    h.world.free()
  })

  it('does not flip a Buggy during gentle slow sideways wading', () => {
    const r = launchYawed('buggy', 4, 90, { angle: 5, clearance: 0.1 })
    try {
      let minUp = 1
      for (let i = 0; i < 6 * 60; i++) {
        r.step()
        minUp = Math.min(minUp, rollMetrics(r.v.body).up)
      }
      expect(minUp).toBeGreaterThan(0.85)
      expect(r.trace.every(s => s.finite)).toBe(true)
    } finally {
      r.dispose()
    }
  })

  it('keeps Hovercraft gliding smoothly sideways on its air cushion over water', () => {
    const r = launchYawed('hovercraft', 35, 90, { angle: 5, clearance: 0.3 })
    try {
      let minUp = 1
      for (let i = 0; i < 6 * 60; i++) {
        r.step()
        minUp = Math.min(minUp, rollMetrics(r.v.body).up)
      }
      expect(minUp).toBeGreaterThan(0.7)
      expect(r.trace.every(s => s.finite)).toBe(true)
    } finally {
      r.dispose()
    }
  })

  it('stays finite and safe on Cyber, Omega, Jet, and Tank broadside entries', () => {
    // Jet & Tank via skipLaunch
    for (const kind of ['jet', 'tank'] as const) {
      const r = launchYawed(kind, 35, 90, { angle: 8 })
      try {
        coastFor(r, 4)
        expect(r.trace.every(s => s.finite)).toBe(true)
      } finally {
        r.dispose()
      }
    }
    // Cyber & Omega via flat pool harness
    for (const kind of ['cyber', 'omega'] as const) {
      const h = harness()
      h.terrain.liquidHeightAt = () => 12
      h.terrain.liquidKindAt = () => 'water'
      const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 12.6, 0))
      const rad = Math.PI / 2
      v.body.setRotation({ x: 0, y: Math.sin(rad / 2), z: 0, w: Math.cos(rad / 2) }, true)
      v.body.setLinvel({ x: 0, y: -3, z: -40 }, true)
      let peakTilt = 0
      for (let i = 0; i < 6 * 50; i++) {
        h.step(v)
        const p = v.body.translation()
        expect(Number.isFinite(p.x + p.y + p.z)).toBe(true)
        peakTilt = Math.max(peakTilt, rollMetrics(v.body).tiltDeg)
      }
      // Cyber (wheeled planing hull) catches sideways water too; Omega sinks safely without blowing up.
      if (kind === 'cyber') expect(peakTilt).toBeGreaterThan(35)
      v.dispose()
      h.world.free()
    }
  })
})
