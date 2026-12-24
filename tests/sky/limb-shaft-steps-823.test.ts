import { describe, expect, it } from 'vitest'
import { SHAFT_SOFT, shaftLandStep } from '../../src/world/sky/atmoNodes'

// #823: the sky's march asked each step "lit or shaded" at its middle, so a low sun drew hard
// wedges and arcs across the sky. Each step now reports the share of its length clear of the
// land's shadow, which must move continuously as a shadow edge sweeps through the step.
describe('Limb shaft step share (#823)', () => {
  it('is 1 clear of the shadow, 0 deep in it and half at the top', () => {
    expect(shaftLandStep(400, 900, SHAFT_SOFT)).toBe(1)
    expect(shaftLandStep(-400, -900, SHAFT_SOFT)).toBe(0)
    expect(shaftLandStep(-300, 300, SHAFT_SOFT)).toBeCloseTo(0.5, 9)
    expect(shaftLandStep(0, 0, SHAFT_SOFT)).toBeCloseTo(0.5, 9)
    for (const bad of [NaN, Infinity]) expect(shaftLandStep(bad, 1, 1)).toBe(1)
  })

  it('has no hard edge as a shadow edge sweeps along a long step', () => {
    // A 600 m step whose clearance runs from -300 to +300 m; slide the shadow's top through it in
    // 1 m moves. The old point sample jumped from 0 to 1 within the 36 m soft band in one move.
    let last = shaftLandStep(-300 - 400, 300 - 400, SHAFT_SOFT), worst = 0
    for (let shift = -399; shift <= 400; shift++) {
      const share = shaftLandStep(-300 + shift, 300 + shift, SHAFT_SOFT)
      worst = Math.max(worst, Math.abs(share - last))
      last = share
    }
    // 600 m of step over 1 m moves: the share changes by about 1/600 a move, never a step.
    expect(worst).toBeLessThan(0.004)
  })

  it('stays continuous where the two ends nearly agree', () => {
    for (const a of [-30, -10, -1, 0, 1, 10, 30]) {
      const flat = shaftLandStep(a, a, SHAFT_SOFT)
      expect(Math.abs(shaftLandStep(a, a + 0.01, SHAFT_SOFT) - flat)).toBeLessThan(1e-3)
      expect(Math.abs(shaftLandStep(a, a + 1, SHAFT_SOFT) - flat)).toBeLessThan(0.02)
    }
  })
})
