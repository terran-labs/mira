/**
 * #926: photographs add detail to the ground, they do not repaint a hill. Gravel laid matt over Fire's glossy
 * glass lost the sky's reflection and turned whole hillsides into black stains.
 */
import { describe, expect, it } from 'vitest'
import { photoRoughness } from '../../src/world/terrain/pbrLayeredGround'
import { matteDielectricSpecular } from '../../src/world/terrain/vegBlend'

const laid = (photo: number, own: number, wet = 0) => photoRoughness(photo, own, wet, Math.min, Math.max, (a, b, t) => a + (b - a) * t)
/** How much of the sky ground of this roughness mirrors, 0 to 1. */
const sky = matteDielectricSpecular
const steps = (from: number, to: number) => Array.from({ length: 21 }, (_, i) => from + (to - from) * i / 20)

describe('what a photograph does to the shine of the ground under it (#926)', () => {
  it('leaves glossy ground its share of the sky, however matt the gravel on it is', () => {
    for (const own of steps(0.1, 0.7)) for (const photo of steps(0.7, 1)) {
      expect(sky(laid(photo, own)), `gravel ${photo} on ground ${own}`).toBeGreaterThan(sky(own) * 0.85)
    }
  })

  it('leaves matt ground as matt as it was', () => {
    for (const own of steps(0.73, 1)) for (const photo of steps(0.73, 1)) {
      expect(sky(laid(photo, own)), `gravel ${photo} on ground ${own}`).toBe(0)
    }
  })

  it('leaves wet sand its narrow glint of the sun', () => {
    for (const own of steps(0.1, 0.3)) for (const photo of steps(0.3, 1)) {
      expect(laid(photo, own, 1), `sand ${photo} on wet ground ${own}`).toBeCloseTo(own, 10)
    }
  })

  it('never makes polished rock rougher than it is by itself', () => {
    // A wall's photograph only varies the rock's own roughness; where it does not, the rock is as polished as before.
    for (const own of steps(0.05, 0.5)) {
      expect(laid(own, own)).toBeCloseTo(own, 10)
      expect(laid(own - 0.4, own)).toBeGreaterThan(0)
    }
  })
})
