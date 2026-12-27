import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import {
  LEVELS,
  MOBILE_LEVELS,
  levelsForProfile,
  qualityProfile,
  resolvedQualityProfile,
  startRatio,
  type QualityLevel,
} from '../../src/core/quality'

describe('mobile and desktop quality profiles', () => {
  afterEach(() => {
    params.set(qualityProfile.def.id, 0)
  })

  it('keeps the same player-facing names on mobile and desktop, and a phone never sharper', () => {
    expect(MOBILE_LEVELS.map(l => l.name)).toEqual(LEVELS.map(l => l.name))
    for (let i = 0; i < LEVELS.length; i++) expect(MOBILE_LEVELS[i].pixelRatio).toBeLessThanOrEqual(LEVELS[i].pixelRatio)
  })

  it('keeps all numeric mobile level budgets monotonically non-decreasing', () => {
    const keys = ['pixelRatio', 'targetFps', 'shadows', 'shading', 'particles', 'bots', 'drawDistance', 'detail', 'effectsRate'] as const
    for (let i = 1; i < MOBILE_LEVELS.length; i++) {
      for (const k of keys) {
        expect(MOBILE_LEVELS[i][k], `${k} at level ${i}`).toBeGreaterThanOrEqual(MOBILE_LEVELS[i - 1][k])
      }
    }
  })

  it('resolves Auto from device class and honors explicit Mobile/Desktop override', () => {
    params.set(qualityProfile.def.id, 0)
    expect(resolvedQualityProfile('phone')).toBe('mobile')
    expect(resolvedQualityProfile('tablet')).toBe('mobile')
    expect(resolvedQualityProfile('desktop')).toBe('desktop')

    params.set(qualityProfile.def.id, 1)
    expect(resolvedQualityProfile('desktop')).toBe('mobile')
    expect(levelsForProfile()).toBe(MOBILE_LEVELS)
    expect(startRatio(4 as QualityLevel, 2.625, null, 2)).toBe(MOBILE_LEVELS[4].pixelRatio)

    params.set(qualityProfile.def.id, 2)
    expect(resolvedQualityProfile('phone')).toBe('desktop')
    expect(levelsForProfile()).toBe(LEVELS)
    expect(startRatio(4 as QualityLevel, 2.625, null, 2)).toBe(LEVELS[4].pixelRatio)
  })
})
