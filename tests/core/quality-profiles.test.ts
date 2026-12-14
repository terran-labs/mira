import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import {
  LEVELS,
  MOBILE_LEVELS,
  levelsForProfile,
  presetCell,
  presetFor,
  qualityProfile,
  resolvedQualityProfile,
  startRatio,
  type QualityLevel,
} from '../../src/core/quality'

describe('mobile and desktop quality profiles', () => {
  afterEach(() => {
    params.set(qualityProfile.def.id, 0)
  })

  it('keeps the exact same six player-facing names on mobile and desktop', () => {
    expect(MOBILE_LEVELS.map(l => l.name)).toEqual(LEVELS.map(l => l.name))
    expect(MOBILE_LEVELS.map(l => l.name)).toEqual(['Minimal', 'Low', 'Medium', 'High', 'Cinematic', 'Ultra'])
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

  it('keeps Mobile High lighter than Desktop High while preserving clearcoat and shadows', () => {
    for (let i = 0; i < LEVELS.length; i++) {
      expect(MOBILE_LEVELS[i].pixelRatio).toBeLessThanOrEqual(LEVELS[i].pixelRatio)
    }
    expect(presetCell('post.clouds', 3, 'mobile')).toBe(0)
    expect(presetCell('weather.cloudShadows', 3, 'mobile')).toBe(0)
    expect(presetCell('post.clouds', 3, 'desktop')).toBeUndefined()
    expect(presetCell('post.clouds', 4, 'mobile')).toBeUndefined()
    expect(presetCell('post.underwaterFocus', 3, 'mobile')).toBe(0)
    expect(presetCell('post.underwaterFocus', 3, 'desktop')).toBeUndefined()
    expect(presetCell('post.underwaterFocus', 4, 'mobile')).toBeUndefined()
    expect(Number(presetCell('terrain.lodRadius', 3, 'mobile'))).toBeLessThan(Number(presetCell('terrain.lodRadius', 3, 'desktop')))
    params.set(qualityProfile.def.id, 1)
    expect(presetFor(3)['gfx.vehicleShading']).toBe(2)
    expect(Number(presetCell('lava.particleBudget', 3, 'mobile'))).toBeLessThan(Number(presetCell('lava.particleBudget', 3, 'desktop')))
  })
})
