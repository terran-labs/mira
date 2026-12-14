/**
 * Rear-first service braking with front ABS steering control invariants (#550).
 *
 * Owner playtest direction (10 December 2026):
 *  - Holding brakes + steering WITHOUT throttle must slow the vehicle down AND turn it cleanly
 *    (rear axle brakes first, front axle keeps steering control and visibly turns/rolls, and
 *    `handbraking` stays false across Omega, Buggy, and standalone Cyber).
 *  - Holding brakes + steering WITH throttle must engage rear handbrake (`handbraking === true`)
 *    and whip the tail around harder than braking + steering without throttle.
 *  - Straight-line braking must still decelerate strongly and hold cleanly at standstill.
 *  - Stopped + brakes + steering (without throttle) must reach full steering lock.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { frictionCircle, lateralPriorityBrake } from '../../src/vehicles/chassis/BrushDrivetrain'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { Omega } from '../../src/vehicles/omega/Omega'
import { makeBed } from '../vehicles/harness'
import { resetParams } from '../vehicles/miraScenarios'

beforeAll(initPhysics)
afterEach(() => {
  resetParams()
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function yawOf(q: { x: number; y: number; z: number; w: number }): number {
  return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x))
}

function upOf(q: { x: number; y: number; z: number; w: number }): number {
  return 1 - 2 * (q.x * q.x + q.z * q.z)
}

function applyBetaDefaults(): void {
  for (const p of params.all()) {
    params.set(p.def.id, p.def.default)
  }
}

describe('lateralPriorityBrake ABS friction circle (#550)', () => {
  it('preserves front lateral steering force under heavy braking demand and never exceeds tyre cap', () => {
    const cap = 150
    const sideAsked = -120
    const alongAsked = -4000 // Locked-wheel longitudinal demand that crushes isotropic steering

    // Baseline isotropic friction circle collapses lateral steering to a tiny fraction.
    const isoKeep = frictionCircle(sideAsked, alongAsked, cap)
    expect(Math.abs(sideAsked * isoKeep)).toBeLessThan(5)

    // Lateral-priority ABS preserves steering authority up to maxSideShare * cap and never exceeds cap.
    const front = lateralPriorityBrake(sideAsked, alongAsked, cap, 0.7, 0.72)
    expect(Math.abs(front.side)).toBeCloseTo(cap * 0.72, 6)
    expect(Math.sign(front.side)).toBe(-1)
    expect(Math.abs(front.along)).toBeGreaterThan(cap * 0.4)
    expect(Math.hypot(front.side, front.along)).toBeLessThanOrEqual(cap + 1e-6)
    expect(front.sideKeep).toBeGreaterThan(0)
    expect(front.sideKeep).toBeLessThanOrEqual(1)
    expect(front.alongKeep).toBeGreaterThan(0)
    expect(front.alongKeep).toBeLessThan(1)

    // Straight-ahead braking: rear (brakeShare=1) carries more braking load than front (brakeShare=0.7).
    const straightRear = lateralPriorityBrake(0, alongAsked, cap, 1, 0.58)
    const straightFront = lateralPriorityBrake(0, alongAsked, cap, 0.7, 0.72)
    expect(Math.abs(straightRear.along)).toBeCloseTo(cap, 6)
    expect(Math.abs(straightFront.along)).toBeCloseTo(cap * 0.7, 6)
    expect(Math.abs(straightRear.along)).toBeGreaterThan(Math.abs(straightFront.along))

    // Zero or negative cap yields finite zeros.
    const zero = lateralPriorityBrake(sideAsked, alongAsked, 0, 0.7, 0.72)
    expect(zero).toEqual({ side: 0, along: 0, sideKeep: 0, alongKeep: 0 })
  })
})

type Bed = Awaited<ReturnType<typeof makeBed>>
type WheeledVehicle = MiraBuggy | Omega | Cyber

const FLEET: ReadonlyArray<readonly [string, (bed: Bed) => WheeledVehicle, boolean, number, number]> = [
  // [name, factory, beta, minStopSteerDeg, minOffThrottleSteerDeg]
  ['Omega Standard (prod)', b => new Omega(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, 0), false, 45, 15],
  ['Omega Standard (beta)', b => new Omega(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, 0), true, 45, 15],
  ['Omega Behemoth (beta)', b => new Omega(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, 1), true, 45, 15],
  ['Omega Leviathan (beta)', b => new Omega(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, 3), true, 26, 15],
  ['Buggy', b => new MiraBuggy(b.game, b.terrain, new THREE.Vector3(0, 1.5, 0), 0), false, 38, 15],
  ['Cyber Standard', b => new Cyber(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, 0), false, 38, 15],
  ['Cyber Behemoth', b => new Cyber(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, 1), false, 38, 15],
  ['Cyber Tracks', b => new Cyber(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, 2), false, 14, 13],
  ['Cyber Leviathan', b => new Cyber(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, 3), false, 25, 15],
]

async function accelerateTo(
  factory: (bed: Bed) => WheeledVehicle,
  cruiseSpeed: number,
  beta: boolean,
): Promise<{ bed: Bed; v: WheeledVehicle }> {
  if (beta) applyBetaDefaults()
  const bed = await makeBed()
  const v = bed.add(factory(bed))
  v.isLocal = false
  bed.run(0.8)
  v.input.y = 1
  for (let i = 0; i < 600; i++) {
    bed.run(1 / 60)
    const lv = v.body.linvel()
    if (Math.hypot(lv.x, lv.z) >= cruiseSpeed) break
  }
  return { bed, v }
}

function measureBrakeTurn(
  bed: Bed,
  v: WheeledVehicle,
  steerDir: 1 | -1,
  throttle: 0 | 1,
  seconds = 1.0,
) {
  let prevH = yawOf(v.body.rotation())
  let totalYaw = 0
  let maxFrontSteerDeg = 0
  let minUp = 1
  let sawHandbraking = false
  const startSpeed = Math.hypot(v.body.linvel().x, v.body.linvel().z)
  const startSpin = v instanceof Omega ? v.spin[0] : v.motorSpeed

  v.input.brakes = true
  v.input.x = steerDir
  v.input.y = throttle
  const steps = Math.round(seconds * 60)
  for (let s = 0; s < steps; s++) {
    bed.run(1 / 60)
    if (s >= 2 && s < 20 && v.handbraking) sawHandbraking = true
    const q = v.body.rotation()
    const h = yawOf(q)
    let dh = h - prevH
    while (dh > Math.PI) dh -= 2 * Math.PI
    while (dh < -Math.PI) dh += 2 * Math.PI
    totalYaw += dh
    prevH = h
    minUp = Math.min(minUp, upOf(q))
    if (s >= 6) {
      maxFrontSteerDeg = Math.max(maxFrontSteerDeg, Math.abs(v.steer[0]) * 180 / Math.PI)
    }
  }
  const endSpeed = Math.hypot(v.body.linvel().x, v.body.linvel().z)
  const endSpin = v instanceof Omega ? v.spin[0] : v.motorSpeed
  return {
    startSpeed,
    endSpeed,
    yawDeg: totalYaw * 180 / Math.PI,
    maxFrontSteerDeg,
    minUp,
    sawHandbraking,
    frontSpinDelta: Math.abs(endSpin - startSpin),
  }
}

describe('fleet-wide braking while steering without throttle (#550)', () => {
  it.each(FLEET)(
    '%s slows down and turns cleanly on off-throttle brake + steer (handbraking stays false), while brake + throttle + steer whips yaw harder',
    async (_name, factory, beta, _minStopSteerDeg, minSteerDeg) => {
      // 1. Brake + steer RIGHT without throttle from 20 m/s
      const offThrottle = await accelerateTo(factory, 20, beta)
      const bs = measureBrakeTurn(offThrottle.bed, offThrottle.v, 1, 0, 1.0)
      expect(bs.sawHandbraking).toBe(false)
      expect(bs.endSpeed).toBeLessThan(bs.startSpeed - 12)
      expect(bs.yawDeg).toBeLessThan(-18) // Right steer turns clockwise (-yaw)
      expect(bs.maxFrontSteerDeg).toBeGreaterThan(minSteerDeg)
      expect(bs.frontSpinDelta).toBeGreaterThan(2) // Front wheels visibly roll under ABS instead of freezing
      expect(bs.minUp).toBeGreaterThan(0.92)
      const p = offThrottle.v.body.translation()
      expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true)

      // 2. Brake + steer WITH throttle engages rear handbrake and whips the tail around harder
      const withThrottle = await accelerateTo(factory, 20, beta)
      const bst = measureBrakeTurn(withThrottle.bed, withThrottle.v, 1, 1, 1.0)
      expect(bst.sawHandbraking).toBe(true)
      expect(Math.abs(bst.yawDeg)).toBeGreaterThan(Math.abs(bs.yawDeg) * 1.25)
      expect(Math.abs(bst.yawDeg)).toBeGreaterThan(Math.abs(bs.yawDeg) + 20)
      expect(bst.minUp).toBeGreaterThan(0.9)
    },
  )

  it.each(FLEET)(
    '%s stops straight and holds parked under straight-line braking, and reaches full steering lock stopped on the brake',
    async (_name, factory, beta, minStopSteerDeg) => {
      // 1. Straight-line brake from 20 m/s stops cleanly and stays straight
      const straight = await accelerateTo(factory, 20, beta)
      const startH = yawOf(straight.v.body.rotation())
      straight.v.input.y = 0
      straight.v.input.x = 0
      straight.v.input.brakes = true
      straight.bed.run(2.5)
      const lv = straight.v.body.linvel()
      expect(Math.hypot(lv.x, lv.z)).toBeLessThan(0.4)
      const endH = yawOf(straight.v.body.rotation())
      expect(Math.abs(endH - startH) * 180 / Math.PI).toBeLessThan(3)
      const holdPos = { ...straight.v.body.translation() }
      straight.bed.run(0.8)
      const afterHold = straight.v.body.translation()
      expect(Math.hypot(afterHold.x - holdPos.x, afterHold.z - holdPos.z)).toBeLessThan(0.08)

      // 2. Stopped + brake + steer without throttle reaches full steering lock
      straight.v.input.x = 1
      straight.v.input.y = 0
      straight.v.input.brakes = true
      straight.bed.run(0.5)
      expect(Math.abs(straight.v.steer[0]) * 180 / Math.PI).toBeGreaterThan(minStopSteerDeg)
    },
  )

  it('mirrors left and right steering cleanly while braking without throttle on Omega and Cyber', async () => {
    for (const [beta, make] of [
      [true, (b: Bed) => new Omega(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, 0)] as const,
      [false, (b: Bed) => new Cyber(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, 0)] as const,
    ]) {
      const rightRun = await accelerateTo(make, 20, beta)
      const r = measureBrakeTurn(rightRun.bed, rightRun.v, 1, 0, 1.0)
      const leftRun = await accelerateTo(make, 20, beta)
      const l = measureBrakeTurn(leftRun.bed, leftRun.v, -1, 0, 1.0)

      expect(r.sawHandbraking).toBe(false)
      expect(l.sawHandbraking).toBe(false)
      expect(r.yawDeg).toBeLessThan(-18)
      expect(l.yawDeg).toBeGreaterThan(18)
      expect(Math.abs(Math.abs(r.yawDeg) - Math.abs(l.yawDeg))).toBeLessThan(3)
    }
  })

  it('Buggy stays turned into the commanded direction even under high-speed 28 m/s off-throttle brake-steer on a split-grip road edge', async () => {
    const bed = await makeBed()
    // Simulate a split-mu road edge (left wheels on 1.15 road, right wheels on 0.75 grass).
    ;(bed.terrain as unknown as { surfaceAt?: (x: number, z: number) => string }).surfaceAt = (x: number) => (x < 0 ? 'road' : 'grass')
    const v = bed.add(new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 0), 0))
    v.isLocal = false
    bed.run(0.8)
    v.body.setLinvel({ x: 0, y: 0, z: -28 }, true)
    v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
    const bs = measureBrakeTurn(bed, v, 1, 0, 1.5)
    expect(bs.sawHandbraking).toBe(false)
    expect(bs.endSpeed).toBeLessThan(4)
    expect(bs.yawDeg).toBeLessThan(-25) // Must clearly turn right, never kick left
    expect(bs.minUp).toBeGreaterThan(0.92)
  })
})
