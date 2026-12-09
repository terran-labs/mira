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
import * as THREE from 'three/webgpu'
import { buggyCreepSpeed, buggyCreepSteerScale, buggyHandbrakeStop } from '../../src/vehicles/buggyParams'
import { Hovercraft, hoverCreepSpeed } from '../../src/vehicles/Hovercraft'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { Omega } from '../../src/vehicles/omega/Omega'
import { omegaCreepSpeed, omegaCreepSteerScale, omegaHandbrakeStop } from '../../shared/omegaParams'
import { makeBed } from '../vehicles/harness'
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

describe('Hovercraft precision brake + throttle creep (#463)', () => {
  it('creeps smoothly forward and reverse from standstill with tightened yaw authority, while brake-only holds and high-speed brake-drift stays intact', async () => {
    const target = hoverCreepSpeed.value
    const bed = await makeBed()
    const h = bed.add(new Hovercraft(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 0), 0))
    h.isLocal = false
    bed.run(1.2) // settle on repulsor cushion

    // 1. Forward creep from standstill with brake + throttle
    const startZ = h.body.translation().z
    h.input.brakes = true
    h.input.y = 1
    bed.run(1.5)
    expect(h.creeping).toBe(true)
    const vFwd = h.body.linvel()
    const fwdSpeed = Math.hypot(vFwd.x, vFwd.z)
    expect(fwdSpeed).toBeGreaterThan(target * 0.6)
    expect(fwdSpeed).toBeLessThan(target * 1.35)
    expect(h.body.translation().z).toBeLessThan(startZ - 2)

    // 2. Tightened yaw turn authority while creeping (boosted turn rate > plain turn rate)
    h.input.x = 1
    bed.run(0.8)
    const creepYaw = Math.abs(h.body.angvel().y)
    h.input.brakes = false
    bed.run(0.8)
    const normalYaw = Math.abs(h.body.angvel().y)
    expect(creepYaw).toBeGreaterThan(normalYaw * 1.25)

    // 3. Brake alone stops cleanly without reversing or creeping
    h.input.x = 0
    h.input.y = 0
    h.input.brakes = true
    bed.run(1.5)
    expect(h.creeping).toBe(false)
    const vStop = h.body.linvel()
    expect(Math.hypot(vStop.x, vStop.z)).toBeLessThan(0.5)

    // 4. Reverse creep from standstill
    const beforeRevZ = h.body.translation().z
    h.input.y = -1
    h.input.brakes = true
    bed.run(1.5)
    expect(h.creeping).toBe(true)
    const vRev = h.body.linvel()
    const revSpeed = Math.hypot(vRev.x, vRev.z)
    expect(revSpeed).toBeGreaterThan(target * 0.6)
    expect(revSpeed).toBeLessThan(target * 1.35)
    expect(Math.hypot(h.body.translation().x, h.body.translation().z - beforeRevZ)).toBeGreaterThan(1.5)

    // 5. High-speed brake-drift does NOT enter creep mode
    h.input.brakes = false
    h.input.y = 1
    bed.run(3.5)
    h.input.brakes = true
    h.input.x = 1
    bed.run(0.25)
    expect(h.creeping).toBe(false)
    const vFast = h.body.linvel()
    expect(Math.hypot(vFast.x, vFast.z)).toBeGreaterThan(6)
  })
})

describe('Omega brake-drift and slow-speed precision creep (#463)', () => {
  it('creeps smoothly forward and reverse from standstill with tighter turn radius, holds on brake-only, and drifts on high-speed brake + throttle', async () => {
    const target = omegaCreepSpeed.value
    const bed = await makeBed()
    const o = bed.add(new Omega(bed.game, bed.terrain, new THREE.Vector3(0, 1.8, 0), 0, 0))
    o.isLocal = false
    bed.run(0.8)

    // 1. Forward creep from standstill
    const startZ = o.body.translation().z
    o.input.brakes = true
    o.input.y = 1
    bed.run(1.5)
    expect(o.creeping).toBe(true)
    expect(o.handbraking).toBe(false)
    const vFwd = o.body.linvel()
    const fwdSpeed = Math.hypot(vFwd.x, vFwd.z)
    expect(fwdSpeed).toBeGreaterThan(target * 0.6)
    expect(fwdSpeed).toBeLessThan(target * 1.3)
    expect(o.body.translation().z).toBeLessThan(startZ - 2)

    // 2. Brake alone stops and holds
    o.input.y = 0
    bed.run(1.2)
    expect(o.creeping).toBe(false)
    expect(o.handbraking).toBe(false)
    const vStop = o.body.linvel()
    expect(Math.hypot(vStop.x, vStop.z)).toBeLessThan(0.25)

    // 3. Reverse creep from standstill
    const midZ = o.body.translation().z
    o.input.y = -1
    bed.run(1.5)
    expect(o.creeping).toBe(true)
    const vRev = o.body.linvel()
    const revSpeed = Math.hypot(vRev.x, vRev.z)
    expect(revSpeed).toBeGreaterThan(target * 0.6)
    expect(revSpeed).toBeLessThan(target * 1.3)
    expect(o.body.translation().z).toBeGreaterThan(midZ + 2)

    // 4. Turn radius during creep is strictly tighter than normal low-speed turning
    const normalBed = await makeBed()
    const oNormal = normalBed.add(new Omega(normalBed.game, normalBed.terrain, new THREE.Vector3(0, 1.8, 0), 0, 0))
    oNormal.isLocal = false
    normalBed.run(0.8)
    oNormal.input.x = 1
    oNormal.input.y = 0.25
    normalBed.run(1.0)
    const baseCircle = measureTurnRadius(normalBed, oNormal, 1.5)

    const creepBed = await makeBed()
    const oCreep = creepBed.add(new Omega(creepBed.game, creepBed.terrain, new THREE.Vector3(0, 1.8, 0), 0, 0))
    oCreep.isLocal = false
    creepBed.run(0.8)
    oCreep.input.brakes = true
    oCreep.input.x = 1
    oCreep.input.y = 1
    creepBed.run(1.0)
    expect(oCreep.creeping).toBe(true)
    const creepCircle = measureTurnRadius(creepBed, oCreep, 1.5)
    expect(omegaCreepSteerScale.value).toBeGreaterThan(1)
    expect(creepCircle.radius).toBeLessThan(baseCircle.radius * 0.8)

    // 5. High-speed Shift + throttle engages rear handbrake drift cleanly
    const driftBed = await makeBed()
    const oDrift = driftBed.add(new Omega(driftBed.game, driftBed.terrain, new THREE.Vector3(0, 1.8, 0), 0, 0))
    oDrift.isLocal = false
    driftBed.run(0.8)
    oDrift.input.y = 1
    driftBed.run(2.5)
    oDrift.input.brakes = true
    oDrift.input.x = 1
    driftBed.run(0.4)
    expect(oDrift.handbraking).toBe(true)
    expect(oDrift.creeping).toBe(false)
    const vDrift = oDrift.body.linvel()
    expect(Math.hypot(vDrift.x, vDrift.z)).toBeGreaterThan(omegaHandbrakeStop.value)
  })

  it('dropping onto ground while holding brake + throttle never lets vertical fall speed trip handbrake over creep (#463)', async () => {
    const bed = await makeBed()
    const cyber = bed.add(new Cyber(bed.game, bed.terrain, new THREE.Vector3(0, 2.8, 0), 0))
    const omega = bed.add(new Omega(bed.game, bed.terrain, new THREE.Vector3(8, 2.8, 0), 0, 0))
    cyber.isLocal = false
    omega.isLocal = false
    cyber.input.brakes = true
    cyber.input.y = 1
    omega.input.brakes = true
    omega.input.y = 1
    let cyberTrippedHandbrake = false
    let omegaTrippedHandbrake = false
    bed.run(2.0, () => {
      if (cyber.handbraking) cyberTrippedHandbrake = true
      if (omega.handbraking) omegaTrippedHandbrake = true
    })
    expect(cyberTrippedHandbrake).toBe(false)
    expect(omegaTrippedHandbrake).toBe(false)
    expect(cyber.creeping).toBe(true)
    expect(omega.creeping).toBe(true)
    const cv = cyber.body.linvel()
    const ov = omega.body.linvel()
    expect(Math.hypot(cv.x, cv.z)).toBeGreaterThan(buggyCreepSpeed.value * 0.6)
    expect(Math.hypot(cv.x, cv.z)).toBeLessThan(buggyCreepSpeed.value * 1.35)
    expect(Math.hypot(ov.x, ov.z)).toBeGreaterThan(omegaCreepSpeed.value * 0.6)
    expect(Math.hypot(ov.x, ov.z)).toBeLessThan(omegaCreepSpeed.value * 1.35)
  })
})
