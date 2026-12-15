// #643: Volcanic mineral accent (owner choice, 12 December 2026: Option A, violet mineral seams).
// Production keeps Today (0); beta enables rock-bed violet seams (1) on Volcanic worlds only.
import { afterEach, describe, expect, it } from 'vitest'
import { applyChannelDefaults, defaultForChannel, params } from '../../shared/params'
import { DESCRIPTIONS } from '../../src/ui/inspector/descriptions'
import { volcanicAccentBands, volcanicAccentBandWeight } from '../../src/world/terrain/material'

describe('volcanic mineral accent (#643)', () => {
  afterEach(() => {
    applyChannelDefaults('production')
  })

  it('registers terrain.volcanicAccentBands as client-scoped with unified default 1 (Option A)', () => {
    expect(volcanicAccentBands.def).toMatchObject({
      id: 'terrain.volcanicAccentBands',
      group: 'Terrain',
      scope: 'client',
      default: 1,
      min: 0,
      max: 1,
    })
    expect(defaultForChannel(volcanicAccentBands.def, 'production')).toBe(1)
    expect(defaultForChannel(volcanicAccentBands.def, 'beta')).toBe(1)
    expect(DESCRIPTIONS[volcanicAccentBands.def.id]).toBeTruthy()
    // Rejected preview-matrix controls (Options B and C) are not shipped.
    expect(params.get('terrain.volcanicAccentMute')).toBeUndefined()
    expect(params.get('terrain.volcanicAccentStrength')).toBeUndefined()
  })

  it('selects Option A (violet seams) across production and beta for Volcanic worlds only, and stays 0 when turned off', () => {
    applyChannelDefaults('production')
    expect(volcanicAccentBands.value).toBe(1)
    expect(volcanicAccentBandWeight(0, volcanicAccentBands.value)).toBe(1)

    applyChannelDefaults('beta')
    expect(volcanicAccentBands.value).toBe(1)
    expect(volcanicAccentBandWeight(0, volcanicAccentBands.value)).toBe(1)
    for (const look of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      expect(volcanicAccentBandWeight(look, volcanicAccentBands.value)).toBe(0)
    }
    expect(volcanicAccentBandWeight(0, 0)).toBe(0)
  })

  it('clamps slider values and rejects non-finite input', () => {
    expect(volcanicAccentBandWeight(0, -0.5)).toBe(0)
    expect(volcanicAccentBandWeight(0, 0.35)).toBeCloseTo(0.35, 9)
    expect(volcanicAccentBandWeight(0, 2)).toBe(1)
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(volcanicAccentBandWeight(0, bad)).toBe(0)
    }
  })
})
