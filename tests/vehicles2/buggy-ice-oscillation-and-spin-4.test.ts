// Buggy counter-steer unwind and upright 180-degree spin invariants (#4).
// Bugs caught:
// 1. Symmetric 0.18 s follow smoothing holding counter-steer across straight (0 deg slip),
//    driving multi-swing limit-cycle oscillation on icy lakes and opposite-whip snaps on dry ground.
// 2. Per-wheel broadside grip drop (SIDE_ANGLE_GRIP = 40 deg) cutting rear friction in half
//    (or to sideGrip = 0.6 after a hop) while counter-steered front tyres keep full grip,
//    creating a front-over-rear yaw torque inversion that spins the Buggy into an upright 180.
// 3. Hard counter-steer shutoff at vl.z = 5 m/s abandoning deep slides while still moving forward.
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { FIXED_DT } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { unwindFollow, type FollowUnwindInput } from '../../src/vehicles/buggyCounterSteer'
import { makeBed } from '../vehicles/harness'
import { axis, handbrakeTurn, pos, resetParams, rot, slip, speed } from '../vehicles/miraScenarios'
import type { SurfaceKind } from '../../src/world/terrain/surface'

const base: FollowUnwindInput = {
  target: 10,
  travel: 13,
  lastTravel: 12,
  prevRate: 0,
  dt: FIXED_DT,
  tau: 0.18,
  held: 6,
  follow: 1,
  dead: 3,
  max: 22,
  handbrake: false,
}

function headingDeg(b: MiraBuggy): number {
  const f = axis(b, 0, 0, -1)
  return (Math.atan2(f.x, -f.z) * 180) / Math.PI
}

function wrapDeg(a: number): number {
  return (((a + 180) % 360) + 360) % 360 - 180
}

async function runSlideCase(opts: {
  surface: SurfaceKind | ((x: number, z: number) => SurfaceKind)
  v0: number
  yawDeg: number
  yawRate0: number
  dropY: number
  throttle: number
  seconds?: number
}) {
  resetParams()
  const bed = await makeBed()
  const surf = opts.surface
  bed.terrain.surfaceAt = typeof surf === 'function' ? surf : () => surf
  const b = bed.add(new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 0), 0))
  b.isLocal = false
  bed.run(1.5)
  b.input.y = 1
  b.motorSpeed = opts.v0
  bed.run(1.0, () => {
    const l = b.body.linvel()
    b.body.setLinvel({ x: 0, y: l.y, z: -opts.v0 }, true)
  })
  const p = pos(b)
  if (opts.dropY > 0) b.body.setTranslation({ x: p.x, y: p.y + opts.dropY, z: p.z }, true)
  b.body.setRotation(
    new THREE.Quaternion()
      .setFromAxisAngle(new THREE.Vector3(0, 1, 0), (opts.yawDeg * Math.PI) / 180)
      .multiply(rot(b)),
    true,
  )
  b.body.setAngvel({ x: 0, y: opts.yawRate0, z: 0 }, true)

  let maxAbsSlip = 0
  let maxOppositeSwing = 0
  let signFlips = 0
  let lastSign = 0
  let minUp = 1
  let allFinite = true
  const initialSign = -Math.sign(opts.yawDeg || 1)
  const steps = Math.round((opts.seconds ?? 4.5) / FIXED_DT)
  for (let i = 0; i < steps; i++) {
    b.input.x = 0
    b.input.y = opts.throttle
    bed.run(FIXED_DT)
    const pNow = b.body.translation()
    const vNow = b.body.linvel()
    if (
      !Number.isFinite(pNow.x + pNow.y + pNow.z) ||
      !Number.isFinite(vNow.x + vNow.y + vNow.z)
    ) {
      allFinite = false
    }
    const s = slip(b)
    const up = axis(b, 0, 1, 0).y
    minUp = Math.min(minUp, up)
    maxAbsSlip = Math.max(maxAbsSlip, Math.abs(s))
    if (Math.abs(s) > 6 && speed(b) > 5) {
      const sg = Math.sign(s)
      if (lastSign !== 0 && sg !== lastSign) signFlips++
      lastSign = sg
      if (sg === -initialSign) maxOppositeSwing = Math.max(maxOppositeSwing, Math.abs(s))
    }
  }
  return {
    allFinite,
    minUp,
    maxAbsSlip,
    maxOppositeSwing,
    signFlips,
    endSlip: Math.abs(slip(b)),
    endHeading: Math.abs(wrapDeg(headingDeg(b))),
  }
}

describe('Buggy counter-steer unwind & 180-spin prevention (#4)', () => {
  afterEach(() => resetParams())

  it('unwindFollow leaves growing/holding slides and handbrake drifts untouched', () => {
    const growing = unwindFollow(base)
    expect(growing.target).toBe(10)
    expect(growing.tau).toBe(base.tau)
    const holding = unwindFollow({ ...base, lastTravel: 13 })
    expect(holding.target).toBe(10)
    expect(holding.tau).toBe(base.tau)
    // Brief crest-hop groundShare dip while a slide is still growing must NOT fast-dump held steer.
    const hopDip = unwindFollow({ ...base, target: 5, held: 9 })
    expect(hopDip.target).toBe(5)
    expect(hopDip.tau).toBe(base.tau)
    const hb = unwindFollow({ ...base, travel: 10, lastTravel: 10.2, prevRate: -10, target: 7, held: 9, handbrake: true })
    expect(hb.target).toBe(7)
    expect(hb.tau).toBe(base.tau)
  })

  it('unwindFollow leads closing slides without passing zero and unwinds faster on release or crossing', () => {
    const closing = unwindFollow({ ...base, travel: 10, lastTravel: 10.2, prevRate: -10, target: 7, held: 9 })
    expect(closing.target).toBeGreaterThan(0)
    expect(closing.target).toBeLessThan(7)
    expect(closing.tau).toBeLessThan(base.tau)

    // Fast closing slide never aims past straight (0 deg).
    const nearZero = unwindFollow({ ...base, travel: 4, lastTravel: 6, prevRate: -100, target: 1, held: 8 })
    expect(nearZero.target).toBe(0)
    expect(nearZero.tau).toBeLessThan(base.tau)

    // Inside deadband (target 0 while held != 0) or crossed zero: still unwinds fast.
    const deadband = unwindFollow({ ...base, travel: 2, lastTravel: 2, target: 0, held: 8 })
    expect(deadband.target).toBe(0)
    expect(deadband.tau).toBeLessThan(base.tau)

    const crossed = unwindFollow({ ...base, travel: -5, lastTravel: 1, target: -2, held: 9 })
    expect(crossed.tau).toBeLessThan(base.tau)
  })

  it('unwindFollow sanitizes non-finite inputs cleanly', () => {
    const out = unwindFollow({
      ...base,
      target: Number.NaN,
      travel: Number.POSITIVE_INFINITY,
      lastTravel: Number.NaN,
      tau: Number.NaN,
      held: Number.NaN,
    })
    expect(Number.isFinite(out.target)).toBe(true)
    expect(Number.isFinite(out.tau)).toBe(true)
  })

  it('ice landings and slides settle without multi-swing counter-steer limit cycles', async () => {
    const iceLanding = await runSlideCase({
      surface: 'ice',
      v0: 35,
      yawDeg: 30,
      yawRate0: 1.2,
      dropY: 0.8,
      throttle: 1,
      seconds: 5,
    })
    expect(iceLanding.allFinite).toBe(true)
    expect(iceLanding.minUp).toBeGreaterThan(0.85)
    expect(iceLanding.signFlips).toBeLessThanOrEqual(1)
    expect(iceLanding.maxOppositeSwing).toBeLessThan(20)
    expect(iceLanding.endSlip).toBeLessThan(5)

    const fastIce = await runSlideCase({
      surface: 'ice',
      v0: 45,
      yawDeg: 35,
      yawRate0: 1.5,
      dropY: 0.8,
      throttle: 1,
      seconds: 5,
    })
    expect(fastIce.allFinite).toBe(true)
    expect(fastIce.minUp).toBeGreaterThan(0.85)
    expect(fastIce.signFlips).toBeLessThanOrEqual(1)
    expect(fastIce.endSlip).toBeLessThan(5)
  })

  it('deep slides and yawed landings on dry ground and ice-to-dry transitions recover without upright 180-degree spins', async () => {
    const cases = [
      { surface: 'rock' as const, v0: 35, yawDeg: 35, yawRate0: 1.5, dropY: 0.8, throttle: 0 },
      { surface: 'rock' as const, v0: 30, yawDeg: 35, yawRate0: 3.0, dropY: 0, throttle: 1 },
      { surface: 'rock' as const, v0: 30, yawDeg: 45, yawRate0: 2.0, dropY: 0.6, throttle: 1 },
      { surface: 'rock' as const, v0: 40, yawDeg: 45, yawRate0: 3.0, dropY: 0, throttle: 1 },
      { surface: (_x: number, z: number): SurfaceKind => (z > -40 ? 'ice' : 'rock'), v0: 40, yawDeg: 35, yawRate0: 1.2, dropY: 0, throttle: 1 },
    ]
    for (const c of cases) {
      const r = await runSlideCase(c)
      expect(r.allFinite).toBe(true)
      expect(r.minUp).toBeGreaterThan(0.5)
      expect(r.maxAbsSlip).toBeLessThan(100)
      expect(r.endHeading).toBeLessThan(100)
      expect(r.endSlip).toBeLessThan(5)
    }
  })

  it('Shift handbrake drift still steps the tail out cleanly at speed', async () => {
    resetParams()
    const withShift = await handbrakeTurn(30, 0.5, 1, true)
    const noShift = await handbrakeTurn(30, 0.5, 1, false)
    expect(withShift.worstSlip).toBeGreaterThan(noShift.worstSlip)
    expect(withShift.course).toBeGreaterThan(20)
  })
})
