import { describe, expect, it } from 'vitest'
import { planktonWake, underwaterOptics, voronoiCaustics } from '../../shared/previewParams'
import { submergedOptics } from '../../src/world/water/opticsMath'

describe('underwater preview settings', () => {
  it.each([planktonWake, voronoiCaustics, underwaterOptics])('keeps the shipped view until beta preview', param => {
    expect(param.def.scope).toBe('client')
    expect(param.def.default).toBe(0)
    expect(param.def.betaDefault).toBe(1)
  })

  it('keeps dispersion and vignette out of lava, air and the waterline', () => {
    for (const depth of [-Infinity, -12, 0, .2, 5, Infinity, NaN]) {
      expect(submergedOptics('lava', depth)).toBe(0)
      expect(submergedOptics(null, depth)).toBe(0)
      const strength = submergedOptics('water', depth)
      expect(strength).toBeGreaterThanOrEqual(0)
      expect(strength).toBeLessThanOrEqual(1)
      if (!(depth > 0 && Number.isFinite(depth))) expect(strength).toBe(0)
      else expect(strength).toBeGreaterThan(0)
    }
  })
})
