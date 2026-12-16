import { describe, expect, it } from 'vitest'
import { HOLOGRAM_CLEAR, HOLOGRAM_TOP, hologramFront, hologramMaskPosition, hologramSample } from '../../src/ui/brand/hologramReveal'

describe('shared logo and biome banner reveal', () => {
  it('places the same top-first frontier on the logo surface and the scrolling banner mask', () => {
    for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
      const front = hologramFront(progress, 0, 1)
      // A three-pane-height mask at CSS position p is offset by two pane heights times p.
      const distanceAtTop = 1.5 - 2 * hologramMaskPosition(progress) / 100
      expect(distanceAtTop).toBeCloseTo(1 - front)
    }
    expect(1 - hologramFront(0, 0, 1)).toBeCloseTo(HOLOGRAM_CLEAR)
    expect(-hologramFront(1, 0, 1)).toBeCloseTo(HOLOGRAM_TOP)
  })

  it('has a feather and visible seam only between the clear and fully revealed regions', () => {
    expect(hologramSample(0.4, HOLOGRAM_CLEAR)).toEqual({ coverage: 0, glow: 0 })
    expect(hologramSample(0.4, HOLOGRAM_TOP)).toEqual({ coverage: 1, glow: 0 })
    const seam = hologramSample(0.4, -0.012)
    expect(seam.coverage).toBeGreaterThan(0)
    expect(seam.coverage).toBeLessThan(1)
    expect(seam.glow).toBeGreaterThan(0)
    expect(hologramSample(0.4, NaN)).toEqual({ coverage: 0, glow: 0 })
  })
})
