/**
 * Buggy high-speed roadway precision & Baja preservation invariants (#2091).
 *
 * Owner selected Option A (Precision 4WS & Steering Cap Everywhere + Shift Drift):
 * 1. Sweeping 25-30 m/s roadway turns stay planted with sharply reduced rear sideslip
 *    compared to the legacy loose steering profile (steerLimit 4, rearSteerFast 0, stability 0),
 *    holding clean lane tracking with zero spinouts.
 * 2. 4WS keeps tight counter-phase rear steering at low speed, transitions cleanly into
 *    subtle in-phase high-speed 4WS above 18 m/s, and releases in-phase stabilization during
 *    Shift handbrake so deliberate drifts remain effortless.
 * 3. Shift handbrake still initiates a controlled tail-out drift at highway speed and recovers
 *    cleanly after release.
 * 4. Baja off-road suspension defaults, channel parity (zero betaDefault), Assisted preset
 *    parity, and rough-ground glide remain intact.
 *
 * Thresholds compare against baseline behavior or read from shared/params.ts rather than
 * pinning feel-tuned constants (AGENTS.md section 2).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { buggyBumpDamp, buggyRoughGroundAssist, buggySpringRate, buggyTravel, params } from '../../shared/params'
import { matchPreset } from '../../shared/presets'
import { initPhysics } from '../../src/core/physics'
import {
  BUGGY_PRESETS,
  buggyBumpStop,
  buggyHandbrakeGrip,
  buggyRearSteerFast,
  buggyRebound,
  buggyRideHeight,
  buggyShocks,
  buggyStability,
  buggySteerLimit,
} from '../../src/vehicles/buggyParams'
import { axis, bump, cruise, fullLock, handbrakeTurn, resetParams, slip, spawn, steerStep } from '../vehicles/miraScenarios'
import { onGround } from '../vehicles/groundScenarios'

beforeAll(initPhysics)
afterEach(resetParams)

/** Apply the pre-#2091 loose high-speed baseline settings for relative comparison. */
function applyLegacyBaseline(): void {
  params.set(buggySteerLimit.def.id, 4)
  params.set(buggyRearSteerFast.def.id, 0)
  params.set(buggyStability.def.id, 0)
}

/** Measure steady sweeping roadway turn (partial or full lock) at speed v (m/s). */
async function sweepingTurn(v: number, lock: number, seconds = 1.8) {
  const { bed, b } = await cruise(v)
  const course = () => Math.atan2(b.body.linvel().x, -b.body.linvel().z)
  const c0 = course()
  b.input.y = 1
  b.input.x = lock
  let worstSlip = 0
  let minUpright = 1
  let allFinite = true
  bed.run(seconds, () => {
    const l = b.body.linvel(), w = b.body.angvel(), p = b.body.translation()
    if (![p.x, p.y, p.z, l.x, l.y, l.z, w.x, w.y, w.z].every(Number.isFinite)) allFinite = false
    worstSlip = Math.max(worstSlip, Math.abs(slip(b)))
    minUpright = Math.min(minUpright, axis(b, 0, 1, 0).y)
  })
  const dCourse = Math.atan2(Math.sin(course() - c0), Math.cos(course() - c0))
  return {
    allFinite,
    worstSlip,
    minUpright,
    courseDeg: Math.abs(dCourse) * THREE.MathUtils.RAD2DEG,
  }
}

describe('Buggy high-speed roadway precision (#2091)', () => {
  it('reduces rear sideslip in sweeping 25-30 m/s roadway turns while keeping crisp cornering authority', async () => {
    // Compare 30 m/s flat-control roadway turns (half-lock and full-lock) + steady cruise turns against legacy params.
    resetParams()
    applyLegacyBaseline()
    const legacyFlatHalf = await onGround(0, 30, false, 0.5)
    const legacyFlatFull = await onGround(0, 30, false, 1.0)
    const legacyCruise30 = await fullLock(30, 2)
    const legacyNoShift30 = await handbrakeTurn(30, 0.5, 1, false)

    resetParams()
    const tunedFlatHalf = await onGround(0, 30, false, 0.5)
    const tunedFlatFull = await onGround(0, 30, false, 1.0)
    const tunedCruise30 = await fullLock(30, 2)
    const tunedNoShift30 = await handbrakeTurn(30, 0.5, 1, false)

    expect(tunedFlatHalf.upright).toBeGreaterThan(0.95)
    expect(tunedFlatFull.upright).toBeGreaterThan(0.95)
    expect(tunedCruise30.upright).toBeGreaterThan(0.9)

    // Materially lower rear sideslip across highway roadway turns vs legacy loose profile.
    expect(tunedFlatHalf.worstSlip, '30 m/s half-lock flat control slip < legacy').toBeLessThan(legacyFlatHalf.worstSlip * 0.8)
    expect(tunedFlatFull.worstSlip, '30 m/s full-lock flat control slip < legacy').toBeLessThan(legacyFlatFull.worstSlip * 0.8)
    expect(tunedCruise30.worstSlip, '30 m/s steady full-lock slip < legacy').toBeLessThan(legacyCruise30.worstSlip)
    expect(tunedNoShift30.worstSlip, '30 m/s no-Shift half-lock slip < legacy').toBeLessThan(legacyNoShift30.worstSlip)

    // Sweeping 25 and 30 m/s turns stay planted without washout and carve crisply.
    for (const v of [25, 30]) {
      resetParams()
      const full = await fullLock(v, 2)
      const half = await sweepingTurn(v, 0.5, 1.5)
      expect(half.allFinite, `${v} m/s finite`).toBe(true)
      expect(full.upright, `${v} m/s full-lock upright`).toBeGreaterThan(0.9)
      expect(half.minUpright, `${v} m/s half-lock upright`).toBeGreaterThan(0.95)
      expect(full.worstSlip, `${v} m/s full-lock avoids washout`).toBeLessThan(15)
      expect(half.worstSlip, `${v} m/s half-lock tracks cleanly`).toBeLessThan(10)
      expect(full.after1, `${v} m/s 1 s full-lock course change`).toBeGreaterThan(40)
      expect(half.courseDeg, `${v} m/s sweeping half-lock course change`).toBeGreaterThan(35)
    }

    // Steering release after a 1 s high-speed lane step settles cleanly without fishtailing.
    resetParams()
    const step30 = await steerStep(30, 1)
    expect(Number.isFinite(step30.settled)).toBe(true)
    expect(step30.settled).toBeLessThan(1.5)
  })

  it('keeps tight counter-phase 4WS at low speed, transitions to subtle in-phase 4WS at highway speed, and releases in-phase lock on Shift handbrake', async () => {
    // Low-speed maneuver (< 8 m/s): rear wheels turn opposite to front wheels for a tight turning radius.
    const low = await spawn()
    low.bed.run(1)
    low.b.input.y = 0.25
    low.b.input.x = 1
    low.bed.run(0.5)
    const lowSpeed = Math.hypot(low.b.body.linvel().x, low.b.body.linvel().z)
    expect(lowSpeed).toBeLessThan(8)
    expect(low.b.steer[0]).toBeLessThan(0)
    expect(low.b.steer[2]).toBeGreaterThan(0)
    expect(Math.abs(low.b.steer[2])).toBeGreaterThan(Math.abs(low.b.steer[0]) * 0.5)

    // Highway speed (28 m/s): rear wheels align slightly in-phase with fronts when rearSteerFast < 0.
    expect(buggyRearSteerFast.def.default).toBeLessThan(0)
    const fast = await cruise(28)
    fast.b.input.x = 1
    fast.bed.run(0.4)
    expect(fast.b.steer[0]).toBeLessThan(0)
    expect(fast.b.steer[2]).toBeLessThan(0)
    expect(Math.abs(fast.b.steer[2])).toBeLessThan(Math.abs(fast.b.steer[0]) * 0.25)

    // Engaging Shift handbrake with throttle releases in-phase rear stabilization so the tail steps out cleanly.
    fast.b.input.y = 1
    fast.b.input.brakes = true
    fast.bed.run(0.25)
    expect(fast.b.handbraking).toBe(true)
    expect(fast.b.steer[2]).toBeGreaterThanOrEqual(-1e-3)
  })

  it('preserves Shift handbrake drifting and clean recovery at highway speed', async () => {
    for (const v of [25, 30]) {
      resetParams()
      const plain = await handbrakeTurn(v, 0.5, 1, false)
      resetParams()
      const drift = await handbrakeTurn(v, 0.5, 1, true)

      expect(drift.upright, `${v} m/s drift upright`).toBeGreaterThan(0.85)
      // Shift handbrake still breaks the tail loose far more than plain steering.
      expect(drift.worstSlip, `${v} m/s Shift kicks tail out`).toBeGreaterThan(plain.worstSlip * 1.5)
      expect(drift.worstSlip, `${v} m/s Shift initiates real drift`).toBeGreaterThan(15)
      // Recovers cleanly once steering and Shift are released.
      expect(drift.endSlip, `${v} m/s drift settles after release`).toBeLessThan(5)
    }
  })

  it('preserves Baja suspension defaults, Assisted preset parity, channel parity, and rough-ground glide', async () => {
    // Zero betaDefault split on all modified or Baja parameters (#680).
    for (const p of [
      buggySteerLimit,
      buggyRearSteerFast,
      buggyStability,
      buggyTravel,
      buggySpringRate,
      buggyShocks,
      buggyRebound,
      buggyBumpStop,
      buggyBumpDamp,
      buggyRideHeight,
      buggyRoughGroundAssist,
      buggyHandbrakeGrip,
    ]) {
      expect('betaDefault' in p.def, `${p.def.id} must not declare betaDefault`).toBe(false)
    }

    // Assisted preset matches live defaults identically.
    const current = (id: string) => params.get(id)?.value
    expect(matchPreset(BUGGY_PRESETS, current)?.name).toBe('Assisted')
    expect(buggySteerLimit.def.default).toBeGreaterThanOrEqual(1.2)
    expect(buggySteerLimit.def.default).toBeLessThanOrEqual(2.0)
    expect(buggyStability.def.default).toBeGreaterThan(0)

    // Baja rough-ground bump glide remains upright and composed.
    const r = await bump(false, 0.4, 6)
    expect(r.upright).toBeGreaterThan(0.9)
    expect(r.wheels).toBe(4)
  })
})
