import { describe, expect, it } from 'vitest'
import { encounterAtTime } from '../../src/world/ufo/encounter/machine'
import { beamCover, makeBody, stepBody, type Beam } from '../../src/world/ufo/encounter/tractor'
import { bendPoint, bendTilt, defaultPlanetRadius } from '../../src/world/ufo/motion/planet'
import { planVisitFlight, sampleVisitFlight, visitFollowTarget, visitPresence } from '../../src/world/ufo/motion/visitFlight'

const WRAP = 2048

describe('UFO wrap-seam and non-finite edge resilience', () => {
  it('beamCover and stepBody operate seamlessly across the +-1024 m toroidal wrap seam', () => {
    const beam: Beam = { x: 1023, z: -1023, radius: 6, lift: 2.5, strength: 1.5, start: 0, seconds: 5 }
    const direct = beamCover(beam, 1024, -1024)
    const wrapped = beamCover(beam, -1024, 1024, WRAP)
    expect(wrapped).toBeCloseTo(direct, 6)
    expect(wrapped).toBeGreaterThan(0.8)

    const body = makeBody(-1023.5, 1023.5, 1200)
    for (let t = 0.2; t < 1.5; t += 1 / 60) {
      stepBody(body, beam, 'force', { throttle: 0, steer: 0 }, t, 1 / 60, () => 0, WRAP)
    }
    expect(body.y).toBeGreaterThan(body.ride + 0.5)
    expect(body.vx).toBeLessThan(0)
    expect(body.vz).toBeGreaterThan(0)
  })

  it('beamCover returns 0 instead of NaN on non-finite coordinates or radius', () => {
    const beam: Beam = { x: 0, z: 0, radius: 5, lift: 2, strength: 1.3, start: 0, seconds: 4 }
    expect(beamCover(beam, Number.NaN, 0)).toBe(0)
    expect(beamCover(beam, Number.NaN, 0, WRAP)).toBe(0)
    expect(beamCover(beam, 0, Number.POSITIVE_INFINITY, WRAP)).toBe(0)
    expect(beamCover({ ...beam, radius: Number.NaN }, 0, 0, WRAP)).toBe(0)
  })

  it('visitFlight helpers remain finite on NaN and Infinity inputs', () => {
    const plan = planVisitFlight(
      { heightAt: () => 0, wrapSize: WRAP },
      { x: 0, z: -80, y: 35, yaw: 0 },
      6,
      1,
    )
    const sNan = sampleVisitFlight(plan, Number.NaN, { x: Number.NaN, z: Number.POSITIVE_INFINITY, speed: Number.NaN })
    const sInf = sampleVisitFlight(plan, Number.POSITIVE_INFINITY, { x: 0, z: 0, speed: 0 })
    const sMid = sampleVisitFlight(plan, plan.approach + plan.pause * 0.5, { x: Number.NaN, z: Number.NaN, speed: Number.NaN })
    for (const sample of [sNan, sInf, sMid]) {
      for (const value of [sample.x, sample.y, sample.z, sample.yaw, sample.pitch, sample.roll, sample.presence, sample.glow, sample.reach]) {
        expect(Number.isFinite(value)).toBe(true)
      }
    }
    expect(visitPresence(Number.NaN, 10, 100, WRAP)).toBe(0)
    expect(visitPresence(1, Number.NaN, 100, WRAP)).toBe(0)
    expect(visitPresence(1, 10, Number.NaN, WRAP)).toBe(0)
    expect(visitFollowTarget(Number.NaN)).toBe(0)
    expect(visitFollowTarget(Number.POSITIVE_INFINITY)).toBe(0)
  })

  it('planet bendPoint and bendTilt stay finite on non-finite coordinates', () => {
    const R = defaultPlanetRadius()
    const out = bendPoint(R, Number.NaN, Number.NaN, 10, { x: 1, y: 2, z: 3 })
    expect(out).toEqual({ x: 0, y: 0, z: 0 })
    const tilt = bendTilt(R, Number.NaN, 5)
    expect(tilt).toEqual({ angle: 0, ax: 1, az: 0 })
  })

  it('encounterAtTime returns null cleanly on non-finite time or non-positive slotSeconds', () => {
    const R = defaultPlanetRadius()
    expect(encounterAtTime(42, Number.NaN, { slotSeconds: 60, chance: 1, R, eye: 2 })).toBeNull()
    expect(encounterAtTime(42, Number.POSITIVE_INFINITY, { slotSeconds: 60, chance: 1, R, eye: 2 })).toBeNull()
    expect(encounterAtTime(42, 10, { slotSeconds: 0, chance: 1, R, eye: 2 })).toBeNull()
    expect(encounterAtTime(42, 10, { slotSeconds: Number.NaN, chance: 1, R, eye: 2 })).toBeNull()
  })
})
