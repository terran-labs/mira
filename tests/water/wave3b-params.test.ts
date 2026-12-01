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

  it('keeps underwater window translucent and TIR angle wider than classic 48 deg', () => {
    expect(waterUnderWindowOpacity.def.default).toBeLessThan(0.5)
    expect(waterUnderTirAngle.def.default).toBeGreaterThan(50)
  })

  it('keeps tyre spray rate and drop size restrained below legacy thresholds', () => {
    expect(waterTyreSpray.def.default).toBeLessThan(60)
    expect(waterTyreSpraySize.def.default).toBeLessThanOrEqual(1)
    expect(waterSplashWheel.def.default).toBeLessThan(1)
  })
})
