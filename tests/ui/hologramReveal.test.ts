import { describe, expect, it } from 'vitest'
import {
  HOLOGRAM_CLEAR, HOLOGRAM_TOP, hologramFront, hologramMaskPosition, hologramSample, originalMaskPosition, originalWipeSample, revealEase, valueNoise,
} from '../../src/ui/brand/hologramReveal'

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

  // Bug caught (#747): the shared reveal replaced the original hologram's drifting grain and rolling
  // scan with a still pattern. The banner's frames come from the original, which moves in time.
  it('plays the original moving hologram, hidden before and whole after', () => {
    for (const [x, y, z] of [[0, 0, 0], [3.2, 7.7, 1.1], [-4.5, 2.25, 9.9]]) {
      const n = valueNoise(x, y, z)
      expect(n).toBeGreaterThanOrEqual(0)
      expect(n).toBeLessThanOrEqual(1)
      expect(valueNoise(x, y, z)).toBe(n)
    }
    for (const x of [0.1, 0.5, 0.9]) for (const v of [0, 0.5, 1]) {
      expect(originalWipeSample(x, v, 3, 0).mask).toBe(0)
      expect(originalWipeSample(x, v, 3, 1)).toEqual({ mask: 1, glow: 0 })
    }
    // Mid-reveal the same point of the surface changes as the hologram clock runs.
    const at = (seconds: number) => Array.from({ length: 24 }, (_, i) => originalWipeSample(i / 24, 0.55, seconds, 0.5).mask)
    expect(at(2).some((mask, i) => Math.abs(mask - at(2.4)[i]) > 0.02)).toBe(true)
  })

  it('positions the banner atlas so its frontier matches the frames', () => {
    // With a three-pane-height mask at CSS position p, the pane's top row reads distance 1.5 - 2p/100.
    for (const wipe of [0, 0.3, 0.7, 1]) {
      const front = 1.30 + (-0.30 - 1.30) * wipe
      expect(1.5 - 2 * originalMaskPosition(wipe) / 100).toBeCloseTo(1 - front)
    }
    expect(revealEase(0)).toBe(0)
    expect(revealEase(1)).toBe(1)
    expect(revealEase(0.5)).toBeCloseTo(0.5)
  })
})
