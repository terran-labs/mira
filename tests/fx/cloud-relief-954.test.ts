/**
 * Cloud relief (#954): what must stay true whatever the looks are tuned to. A world with no cloud stays clear,
 * a heavy deck is never made heavier, and with the settings at 0 the deck keeps its own density.
 */
import { describe, expect, it } from 'vitest'
import { BODY_DENSITY, TAPS_TWO, TAPS_TWO_NEAR, cloudBodyDensity, cloudCarve, cloudShapeStep } from '../../src/fx/post/cloudRelief'

describe('cloud relief (#954)', () => {
  it('builds the deck as it was unless a whole shape is asked for, and never in the look that has none', () => {
    for (const off of [0, -1, 0.4, NaN, undefined, 'x']) expect(cloudShapeStep(off)).toBe(0)
    for (const step of [1, 2, 3]) {
      expect(cloudShapeStep(step)).toBe(step)
      expect(cloudShapeStep(step, 1)).toBe(0)
    }
    expect(cloudShapeStep(9)).toBe(3)
  })

  it('leaves the deck alone at 0, never thins it, and puts no cloud in a clear or airless sky', () => {
    for (const density of [0, 1e-4, 0.05, 0.16, 0.4, 1, 1.65]) {
      expect(cloudBodyDensity(density, 0)).toBe(density)
      let last = density
      for (let body = 0; body <= 1.001; body += 0.1) {
        const solid = cloudBodyDensity(density, body)
        expect(Number.isFinite(solid)).toBe(true)
        expect(solid).toBeGreaterThanOrEqual(last)
        expect(solid).toBeLessThanOrEqual(Math.max(density, BODY_DENSITY))
        last = solid
      }
      // An airless world draws none of it.
      expect(cloudBodyDensity(density, 1, 0)).toBe(density)
    }
    expect(cloudBodyDensity(0, 1)).toBe(0)
    // Fading a deck out never pops: a trace of cloud takes a trace of body.
    expect(cloudBodyDensity(1e-4, 1)).toBeLessThan(0.01)
  })

  it('only ever carves, so no cloud stands where the deck without domes and lumps is clear', () => {
    const levels = [0, 0.25, 0.48, 0.6, 1]
    for (const within of [0, 0.3, 1]) for (const g of levels) for (const b of levels) for (const a of levels) {
      expect(cloudCarve(within, [g, b, a], 0, 0)).toBe(0)
      for (const [domes, lumps] of [[1, 0], [0, 1], [1, 1]]) {
        const more = cloudCarve(within, [g, b, a], domes, lumps)
        expect(Number.isFinite(more)).toBe(true)
        expect(more).toBeGreaterThanOrEqual(0)
      }
    }
  })

  it('has the sun taps stand for the same length of cloud with and without self-shadow', () => {
    const whole = (taps: readonly (readonly number[])[]) => taps.reduce((sum, [, stands]) => sum + stands, 0)
    expect(whole(TAPS_TWO_NEAR)).toBeCloseTo(whole(TAPS_TWO), 12)
  })
})
