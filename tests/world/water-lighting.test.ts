import { expect, it } from 'vitest'
import { UNDERWATER_DEFAULTS, underwaterLighting, underwaterLook, causticDepthRange } from '../../src/world/water/waterEffectsMath'
import { waterCausticDepth, waterNightLight } from '../../src/world/water/params'

it('darkens underwater fog as the sun sets at every dive depth', () => {
  for (const depth of [0, 5, 50]) {
    const scatter = (sun: number) => underwaterLook(depth, {
      ...UNDERWATER_DEFAULTS, daylight: underwaterLighting(sun, waterNightLight.value).ambient,
    }).green
    expect(scatter(-0.2)).toBeGreaterThan(0)
    expect(scatter(-0.2)).toBeLessThan(scatter(0))
    expect(scatter(0)).toBeLessThan(scatter(1))
  }
})

it('lights shafts at golden hour and noon and extinguishes them below the horizon', () => {
  const direct = (sun: number) => underwaterLighting(sun, waterNightLight.value).direct
  expect(direct(-1)).toBe(0)
  expect(direct(0)).toBe(0)
  expect(direct(0.05)).toBeGreaterThan(0)
  expect(direct(1)).toBeGreaterThan(direct(0.05))
})

it('lets shallow caustics reach full strength sooner on a dive than from the beach', () => {
  const range = causticDepthRange(waterCausticDepth.value)
  expect(range.above).toBeGreaterThan(range.submerged)
  expect(range.above).toBe(waterCausticDepth.value)
})
