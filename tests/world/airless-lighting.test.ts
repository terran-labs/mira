import { expect, it } from 'vitest'
import { nightAmbient, starRadiance } from '../../src/world/sky/airlessLighting'
import { sunMoonIntensity, sunStarlight } from '../../src/world/sky/skyParams'

it.each([0, 1])('preserves exposed airless star brightness at night fraction %s', night => {
  expect(starRadiance(1, night, 0, 0.28) * 0.28).toBeCloseTo(1)
  expect(starRadiance(0, night, 0, 0.28)).toBe(0)
})

it('lights airless terrain on the far side and adds planetshine on the near side', () => {
  const far = nightAmbient(sunStarlight.value, 1, sunMoonIntensity.value, 0)
  expect(far).toBeGreaterThanOrEqual(sunStarlight.value)
  expect(far * 0.28).toBeGreaterThan(0.01)
  expect(nightAmbient(sunStarlight.value, 1, sunMoonIntensity.value, 1)).toBeGreaterThan(far)
})
