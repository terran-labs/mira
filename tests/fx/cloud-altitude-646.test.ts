// Issue 646: flying through the streaky cloud layers they must never snap in or out. A thin layer's
// share of opacity from the camera's height is continuous through the layer, the same climbing and
// descending, and the owner's visibility settings change nothing at 1.
import { describe, expect, it } from 'vitest'
import { cloudOpacity, cloudVisibility, thinLayerAbove, thinLayerNear } from '../../src/fx/post/cloudOrbit'
import { sunriseGlowGain } from '../../src/fx/post/cloudLook'

const MID = 570, CIRRUS = 680, APPROACH = 200

/** The camera-height part of a thin layer's opacity, as the shader composes it, for a sight line whose share over the planet is `p`. */
const layerShare = (y: number, altitude: number, p: number) =>
  thinLayerNear(y, altitude, APPROACH) * (1 + (p - 1) * thinLayerAbove(y, altitude, APPROACH))

describe('thin cloud layers through altitude (#646)', () => {
  it('has no step anywhere through either layer, for sight lines on and off the planet', () => {
    for (const altitude of [MID, CIRRUS]) {
      for (const p of [0, 0.3, 1]) {
        let last = layerShare(0, altitude, p)
        for (let y = 0.25; y <= 3000; y += 0.25) {
          const v = layerShare(y, altitude, p)
          expect(Math.abs(v - last)).toBeLessThan(0.01)
          last = v
        }
      }
    }
  })

  it('is gone at the layer itself and whole beyond the approach distance', () => {
    expect(thinLayerNear(MID, MID, APPROACH)).toBe(0)
    expect(thinLayerNear(MID - APPROACH, MID, APPROACH)).toBe(1)
    expect(thinLayerNear(MID + APPROACH, MID, APPROACH)).toBe(1)
  })

  it('is the same climbing and descending: a function of height alone', () => {
    const up: number[] = [], down: number[] = []
    for (let y = 300; y <= 900; y += 5) up.push(layerShare(y, MID, 0.4))
    for (let y = 900; y >= 300; y -= 5) down.unshift(layerShare(y, MID, 0.4))
    expect(down).toEqual(up)
  })

  it('leaves the sky from the ground untouched', () => {
    for (const y of [0, 10, 50, 100]) {
      expect(thinLayerNear(y, MID, APPROACH)).toBe(1)
      expect(thinLayerAbove(y, MID, APPROACH)).toBe(0)
    }
  })
})

describe('cloud visibility from the ground and from space (#646)', () => {
  it('changes nothing at 1 and 1', () => {
    for (const y of [0, 500, 1000, 5000]) expect(cloudVisibility(1, 1, y, CIRRUS)).toBe(1)
  })

  it('is the ground value up to the cirrus and the space value from 2.5 times it', () => {
    expect(cloudVisibility(0.5, 2, 100, CIRRUS)).toBe(0.5)
    expect(cloudVisibility(0.5, 2, CIRRUS, CIRRUS)).toBe(0.5)
    expect(cloudVisibility(0.5, 2, CIRRUS * 2.5, CIRRUS)).toBeCloseTo(2, 9)
  })

  it('blends without a step as the camera climbs', () => {
    let last = cloudVisibility(0.2, 1.8, 0, CIRRUS)
    for (let y = 1; y <= 4000; y += 1) {
      const v = cloudVisibility(0.2, 1.8, y, CIRRUS)
      expect(Math.abs(v - last)).toBeLessThan(0.01)
      last = v
    }
  })
})

describe('sunrise glow in clouds (#646)', () => {
  it('changes nothing at 1, and nothing under a high sun at any setting', () => {
    for (const y of [-0.2, 0, 0.1, 0.5, 1]) expect(sunriseGlowGain(1, y)).toBe(1)
    for (const g of [0, 2, 3]) for (const y of [0.35, 0.6, 1]) expect(sunriseGlowGain(g, y)).toBe(1)
  })

  it('is the setting in full with the sun at or near the horizon', () => {
    for (const y of [-0.1, 0, 0.05, 0.08]) expect(sunriseGlowGain(2.5, y)).toBe(2.5)
  })

  it('moves smoothly as the sun rises, with no step', () => {
    let last = sunriseGlowGain(3, -0.2)
    for (let y = -0.2; y <= 0.6; y += 0.001) {
      const v = sunriseGlowGain(3, y)
      expect(Math.abs(v - last)).toBeLessThan(0.05)
      last = v
    }
  })
})

describe('cloud visibility above 1 thickens, never over-brightens (#646)', () => {
  it('is unchanged at 1, fades in proportion below it', () => {
    for (const a of [0, 0.2, 0.7, 1]) {
      expect(cloudOpacity(a, 1)).toBeCloseTo(a, 12)
      expect(cloudOpacity(a, 0.5)).toBeCloseTo(a * 0.5, 12)
    }
  })
  it('above 1 raises opacity toward 1 and never past it', () => {
    for (const a of [0.1, 0.4, 0.9]) {
      const thick = cloudOpacity(a, 2)
      expect(thick).toBeGreaterThan(a)
      expect(thick).toBeLessThanOrEqual(1)
    }
    expect(cloudOpacity(1, 2)).toBe(1)
  })
  it('is continuous through 1', () => {
    for (const a of [0.1, 0.5, 0.9]) expect(Math.abs(cloudOpacity(a, 1.001) - cloudOpacity(a, 0.999))).toBeLessThan(0.01)
  })
})
