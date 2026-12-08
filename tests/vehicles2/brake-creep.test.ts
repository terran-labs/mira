/**
 * Slow-speed precision creep & brake-drift invariants (issue 463).
 *
 * What must stay true:
 *  - Stopped or slow + brake + throttle (forward or reverse) creeps smoothly near
 *    `buggy.creepSpeed` instead of locking all four wheels into a dead stop.
 *  - Turn radius during brake + throttle precision creep is strictly tighter than normal
 *    low-speed turning at full lock, while staying upright and finite.
 *  - Holding brake WITHOUT throttle still stops and parks cleanly.
 *  - Holding brake + throttle above `buggy.handbrakeStop` still engages rear handbrake drift.
 *  - Setting `buggy.creepSpeed = 0` restores the full four-wheel brake below `buggy.handbrakeStop`.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { buggyCreepSpeed, buggyCreepSteerScale, buggyHandbrakeStop } from '../../src/vehicles/buggyParams'
import { axis, cruise, pos, resetParams, spawn, speed } from '../vehicles/miraScenarios'

afterEach(() => {
  resetParams()
})

/** Measure steady-state circular turn radius (m) from speed and yaw rate. */
function measureTurnRadius(
  bed: { run: (seconds: number, each?: () => void) => void },
  b: { body: { linvel: () => { x: number; y: number; z: number }; angvel: () => { x: number; y: number; z: number } } },
  seconds = 1.5,
): { radius: number; avgSpeed: number; avgYaw: number } {
  let sumV = 0
  let sumW = 0
  let n = 0
  bed.run(seconds, () => {
    const v = b.body.linvel()
    const w = b.body.angvel()
    sumV += Math.hypot(v.x, v.z)
    sumW += Math.abs(w.y)
    n++
  })
  const avgSpeed = sumV / Math.max(1, n)
  const avgYaw = sumW / Math.max(1, n)
  return { radius: avgYaw > 1e-4 ? avgSpeed / avgYaw : Infinity, avgSpeed, avgYaw }
}

describe('MiraBuggy precision brake + throttle creep (#463)', () => {
  it('creeps smoothly forward and in reverse from standstill when brake and throttle are held together', async () => {
    const target = buggyCreepSpeed.value
    const { bed, b } = await spawn()
    bed.run(0.8) // settle on flat ground
    const startZ = pos(b).z

    // Forward creep from standstill (local forward is -Z)
    b.input.brakes = true
    b.input.y = 1
    bed.run(1.5)
    expect(b.creeping).toBe(true)
    expect(b.brakes).toBe(false)
    expect(b.handbraking).toBe(false)
    const fwdSpeed = speed(b)
    expect(fwdSpeed).toBeGreaterThan(target * 0.65)
    expect(fwdSpeed).toBeLessThan(target * 1.25)
    expect(pos(b).z).toBeLessThan(startZ - 2)
    expect(axis(b, 0, 1, 0).y).toBeGreaterThan(0.98)

    // Come to a stop with brake alone, then reverse creep from standstill
    b.input.y = 0
    bed.run(1.0)
    expect(b.brakes).toBe(true)
    expect(b.creeping).toBe(false)
    expect(speed(b)).toBeLessThan(0.25)

    const midZ = pos(b).z
    b.input.y = -1
    bed.run(1.5)
    expect(b.creeping).toBe(true)
    expect(b.brakes).toBe(false)
    const revSpeed = speed(b)
    expect(revSpeed).toBeGreaterThan(target * 0.65)
    expect(revSpeed).toBeLessThan(target * 1.25)
    expect(pos(b).z).toBeGreaterThan(midZ + 2)
    expect(axis(b, 0, 1, 0).y).toBeGreaterThan(0.98)
    expect(Number.isFinite(pos(b).x) && Number.isFinite(pos(b).y) && Number.isFinite(pos(b).z)).toBe(true)
  })

  it('tightens turn radius strictly below normal low-speed turning during precision creep', async () => {
    // Baseline: normal low-speed full-lock circle (creep steer scale effectively inactive)
    const normal = await spawn()
    normal.bed.run(0.8)
    normal.b.input.x = 1
    normal.b.input.y = 0.25
    normal.bed.run(1.0)
    const baseCircle = measureTurnRadius(normal.bed, normal.b, 1.5)

    // Precision creep: brake + throttle + full lock
    const creep = await spawn()
    creep.bed.run(0.8)
    creep.b.input.brakes = true
    creep.b.input.x = 1
    creep.b.input.y = 1
    creep.bed.run(1.0)
    expect(creep.b.creeping).toBe(true)
    const creepCircle = measureTurnRadius(creep.bed, creep.b, 1.5)

    expect(buggyCreepSteerScale.value).toBeGreaterThan(1)
    expect(creepCircle.avgSpeed).toBeGreaterThan(1)
    expect(creepCircle.radius).toBeLessThan(baseCircle.radius * 0.8)
    expect(axis(creep.b, 0, 1, 0).y).toBeGreaterThan(0.97)
  })

  it('still stops and holds when brake is held without throttle, and when creepSpeed is set to 0', async () => {
    const { bed, b } = await spawn()
    bed.run(0.8)
    // Roll forward slightly under walking pace, then brake alone
    b.input.y = 0.4
    bed.run(0.6)
    b.input.y = 0
    b.input.brakes = true
    bed.run(1.2)
    expect(b.brakes).toBe(true)
    expect(b.creeping).toBe(false)
    expect(speed(b)).toBeLessThan(0.15)

    // With buggy.creepSpeed = 0, brake + throttle below handbrakeStop also holds
    buggyCreepSpeed.value = 0
    const heldZ = pos(b).z
    b.input.y = 1
    bed.run(0.8)
    expect(b.creeping).toBe(false)
    expect(b.brakes).toBe(true)
    expect(Math.abs(pos(b).z - heldZ)).toBeLessThan(0.2)
  })

  it('keeps high-speed brake + throttle as rear handbrake drift above buggy.handbrakeStop', async () => {
    const cruiseSpeed = Math.max(18, buggyHandbrakeStop.value + 14)
    const { bed, b } = await cruise(cruiseSpeed)
    b.input.x = 1
    b.input.y = 1
    b.input.brakes = true
    bed.run(0.4)
    expect(b.handbraking).toBe(true)
    expect(b.creeping).toBe(false)
    expect(b.brakes).toBe(false)
    expect(axis(b, 0, 1, 0).y).toBeGreaterThan(0.92)
    expect(speed(b)).toBeGreaterThan(buggyHandbrakeStop.value)
  })
})
