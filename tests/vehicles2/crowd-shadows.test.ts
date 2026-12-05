import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { presetFor } from '../../src/core/quality'
import { shadowFar, vehicleShadowFar } from '../../src/vehicles/skins/mergeStatic'

afterEach(() => {
  params.set('vehicle.shadowFar', vehicleShadowFar.def.default)
})

describe('remote vehicle shadow distance culling', () => {
  it('never disables shadows for the local player vehicle', () => {
    params.set('vehicle.shadowFar', 0)
    expect(shadowFar(1000, false, false)).toBe(false)
    expect(shadowFar(1000, false, true)).toBe(false)
  })

  it('culls remote shadows past vehicle.shadowFar with outward hysteresis', () => {
    params.set('vehicle.shadowFar', 40)
    expect(shadowFar(35, true, false)).toBe(false)
    expect(shadowFar(44, true, false)).toBe(false)
    expect(shadowFar(47, true, false)).toBe(true)
    expect(shadowFar(42, true, true)).toBe(true)
    expect(shadowFar(39, true, true)).toBe(false)
  })

  it('scales vehicle.shadowFar monotonically across quality levels', () => {
    const vals = ([0, 1, 2, 3, 4, 5] as const).map(l => Number(presetFor(l)['vehicle.shadowFar']))
    expect(vals).toEqual([0, 0, 35, 45, 70, 110])
  })
})
