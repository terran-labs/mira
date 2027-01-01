import { describe, expect, it } from 'vitest'
import { AURORA_TOP, hearthVisibility, orbitalSea, orbitalShare, polarEmission } from '../../src/world/sky/glacialOrbit'
import {
  GLACIAL_RING_SCALE, GLACIAL_SKY_RING_INNER, glacialSkyRingDensity, glacialSkyRingState, sampleGlacialSkyRing,
} from '../../src/world/sky/glacialSkyRing'

describe('Glacial pullback', () => {
  const axis = glacialSkyRingState(4, 180)
  const radius = GLACIAL_RING_SCALE * 1.72
  const xz = radius * axis[1], y = radius * axis[2]
  const along = (height: number) => {
    const dy = y - 1 - height, d = Math.hypot(xz, dy)
    return sampleGlacialSkyRing([0, dy / d, -xz / d], [1, 0, 0], axis, height)
  }

  it('follows one sunlit ringlet through horizontal and downward rays without an altitude gate', () => {
    expect(GLACIAL_RING_SCALE * GLACIAL_SKY_RING_INNER).toBeGreaterThan(AURORA_TOP)
    expect(GLACIAL_RING_SCALE * GLACIAL_SKY_RING_INNER * axis[1]).toBeGreaterThan(1)
    expect(along(y - 1).hit).toBe(true)
    let previous = along(0).alpha
    for (let step = 0; step <= 2400; step++) {
      const hit = along(step / 100)
      if (!hit.hit || Math.abs(hit.rNorm - 1.72) > 1e-6 || Math.abs(hit.alpha - previous) > 0.01)
        throw Error('Lost or popped ring at altitude ' + step / 100)
      previous = hit.alpha
    }
    expect(sampleGlacialSkyRing([0, -1, 0], [1, 0, 0], axis, 8).hit).toBe(false)
    expect(glacialSkyRingDensity(1.72, 1, -1)).not.toBe(glacialSkyRingDensity(1.72, 1, 1))
  })

  it('keeps twilight smooth, open water blue and readable, and the polar glow bounded', () => {
    let last = 0
    for (let i = -100; i <= 100; i++) {
      const [r, g, b] = orbitalSea(i / 100)
      const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
      expect(r < g && g < b && luminance > 0.01 && luminance < 0.3).toBe(true)
      if (i > -100) expect(luminance >= last && luminance - last < 0.01).toBe(true)
      last = luminance
      const light = polarEmission(i / 100, 3, 1)
      expect(light >= 0 && light < 0.15).toBe(true)
    }
    expect(polarEmission(1, 1, 1)).toBeGreaterThan(0)
    expect(orbitalShare(0, 1200)).toBe(0)
    expect(orbitalShare(900, 580, 0)).toBe(0) // on a high ridge
    expect(orbitalShare(5000, 1200)).toBe(1)
  })

  it('keeps the distant ember out of driving views and lit through both resident cutoffs', () => {
    expect(hearthVisibility(2, 300)).toBe(0)
    for (const distance of [449, 450, 451, 799, 800, 801, 16000])
      expect(hearthVisibility(distance, distance)).toBe(1)
  })
})
