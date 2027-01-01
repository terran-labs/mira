import { expect, it } from 'vitest'
import { BUGGY_CHASSIS } from '../../src/vehicles/MiraBuggy'
import { TUB } from '../../src/vehicles/buggygen/parts/interior'

it('keeps the Buggy cabin floor inside the hull when the suspension bottoms out', () => {
  const floor = Math.min(...BUGGY_CHASSIS.hull.filter((_, i) => i % 3 === 1))
  expect(TUB.floor - floor).toBeGreaterThanOrEqual(.03 - 1e-6)
})
