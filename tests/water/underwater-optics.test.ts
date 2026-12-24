import { describe, expect, it } from 'vitest'
import { submergedOptics } from '../../src/world/water/opticsMath'

describe('underwater optics strength', () => {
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
