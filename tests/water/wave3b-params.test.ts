/**
 * Parameter invariants for ocean altitude breakup, underwater Snell window/TIR,
 * and restrained buggy tyre splashes.
 */
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import {
  waterAltitudeBreakup,
  waterUnderTirAngle,
  waterUnderWindowOpacity,
  waterUnderWindowSoftness,
  waterUnderDistortion,
} from '../../src/world/water/params'
import {
  waterSplashWheel,
  waterTyreSpray,
  waterTyreSpraySize,
} from '../../src/world/water/spray'

describe('Wave 3B water parameter bounds', () => {
  const entries = [
    waterAltitudeBreakup,
    waterUnderWindowOpacity,
    waterUnderTirAngle,
    waterUnderWindowSoftness,
    waterUnderDistortion,
    waterTyreSpray,
    waterTyreSpraySize,
    waterSplashWheel,
  ]

  it('registers all parameters with finite defaults inside their bounds', () => {
    for (const p of entries) {
      expect(params.get(p.def.id)).toBeDefined()
      expect(Number.isFinite(p.def.default)).toBe(true)
      expect(typeof p.def.min).toBe('number')
      expect(typeof p.def.max).toBe('number')
      expect(p.def.default).toBeGreaterThanOrEqual(p.def.min as number)
      expect(p.def.default).toBeLessThanOrEqual(p.def.max as number)
    }
  })

  it('keeps tyre spray rate and drop size restrained below legacy thresholds', () => {
    expect(waterTyreSpray.def.default).toBeLessThan(60)
    expect(waterTyreSpraySize.def.default).toBeLessThanOrEqual(1)
    expect(waterSplashWheel.def.default).toBeLessThan(1)
  })
})
