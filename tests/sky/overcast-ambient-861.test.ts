// Bugs this catches: the setting at 0 changing the light at all (every world would shift), a step in the
// light as weather drifts across the threshold, and a non-finite or negative colour reaching the sky light.
import { expect, it } from 'vitest'
import { applyOvercastAmbient, overcastShare, OVERCAST_FROM, OVERCAST_FULL } from '../../src/world/sky/overcastAmbient'

const blue = () => ({ r: 0.2, g: 0.35, b: 0.9 })

it('leaves the sky light exactly as it was when off or under open sky', () => {
  expect(applyOvercastAmbient(blue(), 1, 0, 1)).toEqual(blue())
  expect(applyOvercastAmbient(blue(), 0, 1, 1)).toEqual(blue())
  expect(applyOvercastAmbient(blue(), OVERCAST_FROM, 1, 1)).toEqual(blue())
})

it('rises smoothly with cover, with no step at either end', () => {
  let last = 0
  for (let cover = 0; cover <= 1.0001; cover += 0.01) {
    const share = overcastShare(cover)
    expect(share).toBeGreaterThanOrEqual(last)
    expect(share - last).toBeLessThan(0.04)
    last = share
  }
  expect(overcastShare(OVERCAST_FULL)).toBe(1)
  expect(overcastShare(2)).toBe(1)
})

it('takes a closed deck toward neutral, brighter by day and no brighter at night, and stays finite', () => {
  const day = applyOvercastAmbient(blue(), 1, 1, 1), night = applyOvercastAmbient(blue(), 1, 1, 0)
  const spread = (c: { r: number; g: number; b: number }) => (Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)) / Math.max(c.r, c.g, c.b)
  const lum = (c: { r: number; g: number; b: number }) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
  expect(spread(day)).toBeLessThan(spread(blue()) * 0.5)
  expect(lum(day)).toBeGreaterThan(lum(blue()))
  expect(lum(night)).toBeCloseTo(lum(blue()), 10)
  for (const c of [day, night, applyOvercastAmbient({ r: 0, g: 0, b: 0 }, 1, 5, 9)]) {
    for (const v of [c.r, c.g, c.b]) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0) }
  }
})
