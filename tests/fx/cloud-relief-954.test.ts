/**
 * Cloud relief (#954): what must stay true whatever the looks are tuned to. A world with no cloud stays clear,
 * a heavy deck is never made heavier, and with the settings at 0 the deck keeps its own density.
 */
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { bakeCloudShape } from '../../src/fx/post/cloudAtlas'
import { kindTop } from '../../src/fx/post/cloudLook'
import { BODY_DENSITY, CLOUD_EXTINCTION, DENSITY_FOOT, DENSITY_RISE, cloudBody, cloudBodyDensity, cloudSolidity } from '../../src/fx/post/cloudMedium'
import { postCloudBillow, postCloudBody, postCloudDepth, postCloudShape, postClouds } from '../../src/fx/post/params'
import { cloudCarve, cloudShapeStep, sunTaps } from '../../src/fx/post/cloudRelief'
import { CREASE_CUT, EXTINCTION } from '../../src/fx/post/cloudStrata'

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

  it('makes a painted column as solid as the march makes it, and leaves a gap clear', () => {
    expect(CLOUD_EXTINCTION).toBe(EXTINCTION)
    for (const kind of [0, 0.3, 0.5, 0.8, 1]) for (const density of [0.05, 0.16, 1]) {
      expect(cloudSolidity(0, kind, 0.5, density, 208)).toBe(0)
      expect(cloudSolidity(1, kind, 0.5, 0, 208)).toBe(0)
      // The march's own steps, straight up through a column that is all cloud.
      const top = kindTop(kind, 0.5), steps = 400
      let depth = 0
      for (let i = 0; i < steps; i++) depth += CLOUD_EXTINCTION * density * (DENSITY_FOOT + DENSITY_RISE * top * (i + 0.5) / steps) * 208 * top / steps
      expect(cloudSolidity(1, kind, 0.5, density, 208)).toBeCloseTo(1 - Math.exp(-depth), 6)
    }
  })

  it('never tells a painted deck there is more cloud than the weather map has', () => {
    expect(cloudBody.number(0, 0.5, 0.5)).toBe(0)
    let last = 0
    for (const cover of [0.1, 0.3, 0.5, 0.8]) {
      const solid = cloudBody.number(cover, 0.5, 0.5)
      expect(solid).toBeGreaterThan(last)
      expect(solid).toBeLessThanOrEqual(cover)
      last = solid
    }
  })

  it('gives every player the same shared cloud whatever they set their own to', () => {
    const before = cloudBody.number(0.5, 0.5, 0.5)
    try {
      for (const [id, value] of [['post.clouds', 0.3], ['post.cloudDepth', 400], ['post.cloudBillow', 0], ['post.cloudShape', 3], ['post.cloudBody', 0.5]] as const) expect(params.set(id, value), id).toBe(true)
      expect(cloudBody.number(0.5, 0.5, 0.5)).toBe(before)
    } finally {
      for (const p of [postClouds, postCloudDepth, postCloudBillow, postCloudShape, postCloudBody]) params.set(p.def.id, p.def.default)
    }
  })

  it('only ever carves, and leaves nine tenths of the cloud a painted deck draws from the same map', () => {
    const shape = bakeCloudShape()
    // At its very top a column always needs 0.85 or more, whatever its cover.
    for (const needed of [0.4, 0.55, 0.7, 0.85, 0.95]) for (const within of needed < 0.85 ? [0.05, 0.35, 0.7] : [0.05, 0.35, 0.7, 1]) for (const lumps of [0, 1]) {
      let today = 0, left = 0, least = 0
      // One voxel in seven: the noise is 64 to a side, so this visits every row.
      for (let i = 0; i < shape.length; i += 28) {
        const r = shape[i] / 255, g = shape[i + 1] / 255, b = shape[i + 2] / 255, a = shape[i + 3] / 255
        const carved = cloudCarve(needed, within, [g, b, a], 1, lumps)
        least = Math.min(least, carved)
        // What the march holds against `needed`: the shape, creased by its own cells.
        const clears = r - (1 - (g * 0.625 + b * 0.25 + a * 0.125)) * CREASE_CUT + CREASE_CUT * 0.5
        if (clears > needed) today++
        if (clears > needed + carved) left++
      }
      expect(least).toBe(0)
      expect(left / today, `needed ${needed}, height ${within}, lumps ${lumps}`).toBeGreaterThanOrEqual(0.9)
    }
  })

  it('takes the same near tap and stands for the same length of cloud with two sun taps or three', () => {
    // Alpine's light step at midday and at dusk, then a thin deck and a towering one.
    for (const lightStep of [52, 94, 148, 1, 20, 400]) {
      const two = sunTaps(2, lightStep), three = sunTaps(3, lightStep)
      expect(two[0][0]).toBe(three[0][0])
      if (lightStep >= 52 && lightStep <= 148) expect(two[0][0] * lightStep).toBeCloseTo(18, 9)
      for (const taps of [two, three]) {
        expect(taps.reduce((sum, [, share]) => sum + share, 0)).toBeCloseTo(3, 9)
        taps.forEach(([at, share], i) => {
          expect(share).toBeGreaterThan(0)
          expect(at).toBeGreaterThan(i ? taps[i - 1][0] : 0)
        })
      }
    }
  })
})
