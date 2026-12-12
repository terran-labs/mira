/**
 * One fog for land, sea and sky (issue 389), what must stay true:
 *
 *  - Standing in a fog bank, the sky at the horizon takes as much mist as far land does. The bug
 *    was the land grey with mist and the sky beside it clear: a line round every hill.
 *  - The sky above a bank is clear: a sight line that climbs takes only what it crosses, and a
 *    camera above the banks sees none on the sky.
 *  - With no banks out it is the picture as shipped, and nothing it returns is ever not finite
 *    or more than the banks' own ceiling.
 */
import { describe, expect, it } from 'vitest'
import { applyChannelDefaults } from '../../shared/params'
import { weatherUnifiedFog } from '../../shared/previewParams'
import { FOG_BANK_DENSITY, FOG_BANK_TAU_MAX } from '../../src/world/weather/fogMap'
import { OPEN_BANK_REACH, bankDepthCpu, bankProfile, openBankRay, type BankPlace } from '../../src/world/weather/unifiedFog'

const sea = 2, bankHeight = 25, soft = 12
const coast = (d: number): BankPlace => ({ coast: d, valley: 0, top: 0 })
const lake = (d: number, top: number): BankPlace => ({ coast: 0, valley: d, top })
const none: BankPlace = { coast: 0, valley: 0, top: 0 }
const everywhere = (p: BankPlace) => ({ cam: p, mid: p, end: p })

/** The sky's bank depth looking along a direction whose vertical part is `dy`, from `camY`. */
function sky(camY: number, dy: number, at: { cam: BankPlace; mid: BankPlace; end: BankPlace }): number {
  const flat = Math.sqrt(Math.max(0, 1 - dy * dy))
  const end = openBankRay(0, camY, 0, flat, dy, 0)
  return bankDepthCpu(camY, end.y, end.length, sea, bankHeight, soft, at)
}
/** The land's, for a surface `distance` metres off at height `y`. */
const land = (camY: number, y: number, distance: number, at: { cam: BankPlace; mid: BankPlace; end: BankPlace }) =>
  bankDepthCpu(camY, y, distance, sea, bankHeight, soft, at, 3 * Math.max(bankHeight, soft))

describe('the sky takes the fog banks the land does', () => {
  it('at the horizon, standing in a bank, the sky is as misty as far land', () => {
    for (const d of [FOG_BANK_DENSITY, FOG_BANK_DENSITY * 0.3, FOG_BANK_DENSITY * 2]) for (const at of [everywhere(coast(d)), everywhere(lake(d, 30))]) {
      const camY = sea + 3
      const farLand = land(camY, camY, 3000, at)
      expect(farLand).toBeCloseTo(FOG_BANK_TAU_MAX, 9)
      expect(sky(camY, 0, at)).toBeCloseTo(farLand, 9)
      // And just over a ridge half a kilometre off, the sky is at least as misty as the ridge.
      expect(sky(camY, 0.02, at)).toBeGreaterThanOrEqual(land(camY, camY + 10, 500, at) - 1e-9)
    }
  })

  it('a peak above the bank and the sky beside it cross the same mist', () => {
    // From 3 m up in a coastal bank, a peak 400 m off and 180 m high, and the sky in the same direction.
    const at = everywhere(coast(0.0004)), camY = sea + 3, distance = 400, peak = sea + 180
    const dy = (peak - camY) / distance
    const withoutSummit = bankDepthCpu(camY, peak, distance, sea, bankHeight, soft, at)
    expect(withoutSummit).toBeGreaterThan(0.01)
    // The line to the peak leaves the bank long before the peak; the sky's line leaves it at the same place.
    expect(sky(camY, dy, at)).toBeCloseTo(withoutSummit, 3)
    // The land's old rule took all of it off the peak: that was the dark peak against a misty sky.
    expect(land(camY, peak, distance, at)).toBe(0)
  })

  it('below the level of the eye the sky is as at the level: the horizon dips on a small planet', () => {
    const at = everywhere(coast(FOG_BANK_DENSITY))
    for (const dy of [-0.01, -0.08, -0.2]) expect(sky(sea + 6, dy, at)).toBe(sky(sea + 6, 0, at))
  })

  it('a sight line that climbs takes what it crosses: thinner the steeper, never more than level', () => {
    const d = 0.0006, at = everywhere(coast(d)), camY = sea + 5
    let previous = sky(camY, 0, at)
    for (const dy of [0.02, 0.05, 0.1, 0.2, 0.4, 0.7, 1]) {
      const now = sky(camY, dy, at)
      expect(now, `dy ${dy}`).toBeLessThanOrEqual(previous + 1e-12)
      previous = now
    }
    // Steep and thin enough not to reach the ceiling: the path inside the bank, plus its soft top.
    const dy = 0.7, inside = (sea - camY) / dy
    expect(inside).toBeLessThan(0)
    // The coastal bank is whole below the sea level it lies on and thins over its height above.
    const expected = d * bankHeight / dy * Math.exp(-(camY - sea) / bankHeight)
    expect(sky(camY, dy, at)).toBeGreaterThan(expected * 0.9)
    expect(sky(camY, dy, at)).toBeLessThan(expected * 1.1)
  })

  it('the sky above the banks is clear', () => {
    const at = everywhere(lake(FOG_BANK_DENSITY * 2, 30))
    // A camera well above the lake's top, looking level and up.
    for (const dy of [0, 0.1, 0.5]) expect(sky(sea + 30 + 12 * soft, dy, at), `dy ${dy}`).toBeLessThan(0.001)
    // From inside, straight up through 5 m of it and its soft top: the density times that path.
    expect(sky(sea + 25, 1, at)).toBeCloseTo(FOG_BANK_DENSITY * 2 * (5 + soft), 2)
  })

  it('with no banks out there is nothing, whatever the view', () => {
    for (const camY of [sea - 3, sea + 2, 400]) for (const dy of [-0.3, 0, 0.3, 1]) expect(sky(camY, dy, everywhere(none))).toBe(0)
  })

  it('keeps the integrated tail of a thinning bank continuous on long rays', () => {
    // A density cutoff at 1e-5 dropped optical depth from about 0.012 to zero on the sky.
    for (const reach of [400, OPEN_BANK_REACH]) {
      for (const d of [0, 1e-8, 9.99e-6, 1.001e-5]) {
        const at = everywhere(coast(d))
        expect(bankDepthCpu(sea, sea, reach, sea, bankHeight, soft, at)).toBeCloseTo(d * reach, 12)
      }
    }
  })

  it('is finite and under the banks\' ceiling for any input', () => {
    const places = [none, coast(FOG_BANK_DENSITY * 2), lake(FOG_BANK_DENSITY * 2, 60), { coast: 1e6, valley: 1e6, top: 1e6 }]
    for (const cam of places) for (const end of places) for (const camY of [-50, 0, 3, 80, 5000]) for (const dy of [-1, -0.001, 0, 1e-6, 0.3, 1]) {
      const tau = sky(camY, dy, { cam, mid: end, end })
      expect(Number.isFinite(tau)).toBe(true)
      expect(tau).toBeGreaterThanOrEqual(0)
      expect(tau).toBeLessThanOrEqual(FOG_BANK_TAU_MAX)
    }
  })

  it('the bank profile is whole below the top and thins above it', () => {
    expect(bankProfile(0, 10, 20, 5)).toBe(1)
    expect(bankProfile(30, 30, 20, 5)).toBeCloseTo(Math.exp(-2), 9)
    expect(bankProfile(10, 30, 20, 5)).toBeGreaterThan(0.5)
    expect(bankProfile(10, 30, 20, 5)).toBeLessThan(1)
    expect(bankProfile(30, 10, 20, 5)).toBe(bankProfile(10, 30, 20, 5))
  })

  it('an open sight line reaches the same distance whatever its direction', () => {
    const end = openBankRay(10, 5, -20, 0.6, 0.8, 0)
    expect(end.length).toBe(OPEN_BANK_REACH)
    expect(end.x).toBeCloseTo(10 + 0.6 * OPEN_BANK_REACH, 9)
    expect(end.y).toBeCloseTo(5 + 0.8 * OPEN_BANK_REACH, 9)
    expect(openBankRay(0, 5, 0, 1, -0.5, 0).y).toBe(5)
  })
})

describe('the switch', () => {
  it('is on in production and beta', () => {
    expect(weatherUnifiedFog.def.default).toBe(1)
    expect(weatherUnifiedFog.def.betaDefault).toBeUndefined()
    expect(weatherUnifiedFog.def.scope).toBe('client')
    expect(typeof applyChannelDefaults).toBe('function')
  })
})
