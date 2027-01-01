import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import {
  effectiveQuality,
  presetFor,
  QualityController,
  qualityLevel,
  qualityProfile,
  vehicleShading,
  type QualityLevel,
} from '../../src/core/quality'
import { shadowQuality } from '../../src/world/sky/skyParams'

const saved = () => ({
  profile: qualityProfile.value,
  level: qualityLevel.value,
  shading: vehicleShading.value,
  shadows: shadowQuality.value,
})

describe('zero-stall uncovered Auto drops for vehicleShading (#408)', () => {
  const initial = saved()

  afterEach(() => {
    vi.unstubAllGlobals()
    params.set(qualityProfile.def.id, initial.profile)
    params.set(qualityLevel.def.id, initial.level)
    params.set(vehicleShading.def.id, initial.shading)
    params.set(shadowQuality.def.id, initial.shadows)
  })

  it('clamps uncovered Auto drops to the lowest warmed vehicleShading tier while dropping all other relief axes immediately', () => {
    params.set(qualityProfile.def.id, 1) // mobile profile: High/Med shading = 2, Low/Minimal shading = 0
    params.set(qualityLevel.def.id, 3) // High
    const controller = new QualityController()
    const apply = (by: 'player' | 'governor' | 'start', covered?: boolean) =>
      (controller as unknown as { apply(b: 'player' | 'governor' | 'start', c?: boolean): void }).apply(by, covered)
    try {
      apply('start', true)
      expect(vehicleShading.value).toBe(2)
      expect(shadowQuality.value).toBe(presetFor(3)['gfx.shadowQuality'])

      // Mobile High entry only warms High (2) and Medium (2); tier 0 was NOT warmed.
      controller.markVehicleShadingWarmed(2)

      // Uncovered Auto drop to Low (1): vehicleShading stays clamped at 2, while shadows/post/budget drop immediately.
      controller.governor.reset(1 as QualityLevel, 'level-drop')
      apply('governor', false)
      expect(vehicleShading.value).toBe(2)
      expect(effectiveQuality().vehicleShading).toBe(2)
      expect(shadowQuality.value).toBe(presetFor(1)['gfx.shadowQuality'])
      expect(qualityLevel.value).toBe(1)

      // Uncovered Auto drop to Minimal (0): vehicleShading still stays at 2 (never compiles unwarmed tier 0).
      controller.governor.reset(0 as QualityLevel, 'level-drop')
      apply('governor', false)
      expect(vehicleShading.value).toBe(2)
      expect(effectiveQuality().vehicleShading).toBe(2)
      expect(qualityLevel.value).toBe(0)

      // Manual covered player change to Low (1) switches freely to tier 0 behind the veil.
      controller.setLevel(1)
      expect(vehicleShading.value).toBe(0)
      expect(effectiveQuality().vehicleShading).toBe(0)
    } finally {
      controller.dispose()
    }
  })

  it('allows tier 3 -> 2 on Desktop Ultra drops (programTier alias) while blocking unwarmed tier 1 and tier 0', () => {
    params.set(qualityProfile.def.id, 2) // desktop profile: Ultra/Cin=3, High=2, Med=1, Low=0
    params.set(qualityLevel.def.id, 5) // Ultra
    const controller = new QualityController()
    const apply = (by: 'player' | 'governor' | 'start', covered?: boolean) =>
      (controller as unknown as { apply(b: 'player' | 'governor' | 'start', c?: boolean): void }).apply(by, covered)
    try {
      apply('start', true)
      expect(vehicleShading.value).toBe(3)

      // Desktop Ultra warms tier 3 (which also covers tier 2 via showroom.ts programTier()).
      controller.markVehicleShadingWarmed(3)

      // Uncovered drop Ultra -> High (target shading 2): allowed immediately (zero compile).
      controller.governor.reset(3 as QualityLevel, 'level-drop')
      apply('governor', false)
      expect(vehicleShading.value).toBe(2)
      expect(effectiveQuality().vehicleShading).toBe(2)

      // Uncovered drop High -> Medium (target shading 1): clamped to 2 (lowest warmed >= 1).
      controller.governor.reset(2 as QualityLevel, 'level-drop')
      apply('governor', false)
      expect(vehicleShading.value).toBe(2)
      expect(shadowQuality.value).toBe(presetFor(2)['gfx.shadowQuality'])

      // Uncovered drop Medium -> Low (target shading 0): clamped to 2.
      controller.governor.reset(1 as QualityLevel, 'level-drop')
      apply('governor', false)
      expect(vehicleShading.value).toBe(2)

      // Once tier 0 is warmed (e.g. Desktop High entry warming lower levels), uncovered Auto drop uses 0 freely.
      controller.markVehicleShadingWarmed(0)
      controller.governor.reset(2 as QualityLevel, 'level-drop')
      apply('governor', false)
      expect(vehicleShading.value).toBe(2) // tier 1 still unwarmed -> lowest warmed >= 1 is 2
      controller.governor.reset(1 as QualityLevel, 'level-drop')
      apply('governor', false)
      expect(vehicleShading.value).toBe(0) // tier 0 is warmed -> drops directly to 0!
    } finally {
      controller.dispose()
    }
  })

  it('keeps Desktop High entry at tier 2 across uncovered Auto High->Medium->Low->Minimal drops while manual setLevel still switches (#962)', () => {
    params.set(qualityProfile.def.id, 2) // desktop profile: High=2, Med=1, Low/Minimal=0
    params.set(qualityLevel.def.id, 3) // High
    const controller = new QualityController()
    const apply = (by: 'player' | 'governor' | 'start', covered?: boolean) =>
      (controller as unknown as { apply(b: 'player' | 'governor' | 'start', c?: boolean): void }).apply(by, covered)
    try {
      apply('start', true)
      expect(vehicleShading.value).toBe(2)

      // Desktop High cold entry only warms tier 2 across its relief levels and Minimal direct-to-canvas target.
      controller.markVehicleShadingWarmed(2)

      for (const targetLevel of [2, 1, 0] as QualityLevel[]) {
        controller.governor.reset(targetLevel, 'level-drop')
        apply('governor', false)
        expect(qualityLevel.value).toBe(targetLevel)
        expect(vehicleShading.value).toBe(2)
        expect(effectiveQuality().vehicleShading).toBe(2)
        expect(shadowQuality.value).toBe(presetFor(targetLevel)['gfx.shadowQuality'])
      }

      // Manual covered Switches to Medium (1) and Low (0) still apply their native shading tiers.
      controller.setLevel(2)
      expect(vehicleShading.value).toBe(1)
      controller.setLevel(1)
      expect(vehicleShading.value).toBe(0)
    } finally {
      controller.dispose()
    }
  })
})
