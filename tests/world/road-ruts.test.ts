/**
 * Road and track ruts run where the vehicles' wheels do (issue 531). The bug this catches: ruts
 * drawn wider apart than any vehicle's wheels (they once ran 2.6 to 3.3 m apart, wider than the
 * Omega), so no vehicle's tyres ever sit in them.
 */
import { describe, expect, it } from 'vitest'
import { RUT_HALF_TRACK } from '../../src/world/terrain/ruts'
import { BUGGY_CHASSIS } from '../../src/vehicles/MiraBuggy'
import { CYBER_CHASSIS, LEVIATHAN_CHASSIS } from '../../src/vehicles/cyber/Cyber'
import { OMEGA } from '../../src/vehicles/omega/omegaBody'

describe('road ruts', () => {
  it('run at the vehicles\' own track: between the narrowest and widest wheels, near their average', () => {
    const halves = [BUGGY_CHASSIS.wheel.x, CYBER_CHASSIS.wheel.x, LEVIATHAN_CHASSIS.wheel.x, OMEGA.track]
    const mean = halves.reduce((a, b) => a + b, 0) / halves.length
    expect(RUT_HALF_TRACK).toBeGreaterThanOrEqual(Math.min(...halves))
    expect(RUT_HALF_TRACK).toBeLessThanOrEqual(Math.max(...halves))
    expect(Math.abs(RUT_HALF_TRACK - mean)).toBeLessThan(0.1)
  })
})
