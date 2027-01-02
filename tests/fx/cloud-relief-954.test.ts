/**
 * Cloud relief (#954): what must stay true whatever the looks are tuned to. A world with no cloud stays clear,
 * a heavy deck is never made heavier, and with the settings at 0 the deck keeps its own density.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { presetFor } from '../../src/core/quality'
import { bakeCloudDetail, bakeCloudShape } from '../../src/fx/post/cloudAtlas'
import { kindTop } from '../../src/fx/post/cloudLook'
import { BODY_DENSITY, CLOUD_EXTINCTION, DENSITY_FOOT, DENSITY_RISE, cloudBody, cloudBodyDensity, cloudSolidity } from '../../src/fx/post/cloudMedium'
import { postCloudBillow, postCloudBody, postCloudDepth, postCloudShape, postClouds } from '../../src/fx/post/params'
import { BILLOWS, BODY_LOW, BODY_SPAN, REACH, bakeCloudBillows, billowBlend, knobMean, knobbed, knobsKept, plainCloud } from '../../src/fx/post/cloudBillows'
import { KNOB_STEPS, NUMBERS, OUTLINE_STEPS, cloudShapeStep, stepsForShape, sunTaps } from '../../src/fx/post/cloudRelief'
import { EXTINCTION } from '../../src/fx/post/cloudStrata'
import { marchSource, shaderReads } from '../lib/cloudMarchSource'
import { shaderScopeErrors } from '../lib/shaderScope'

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
      for (const [id, value] of [['post.clouds', 0.3], ['post.cloudDepth', 400], ['post.cloudBillow', 0], ['post.cloudShape', 0], ['post.cloudBody', 0.5]] as const) expect(params.set(id, value), id).toBe(true)
      expect(cloudBody.number(0.5, 0.5, 0.5)).toBe(before)
    } finally {
      for (const p of [postClouds, postCloudDepth, postCloudBillow, postCloudShape, postCloudBody]) params.set(p.def.id, p.def.default)
    }
  })

  it('keeps the weather with billows on: as much cloud, only beside cloud there was', () => {
    const shape = bakeCloudShape(), plain = plainCloud(shape), n = Math.round(Math.cbrt(plain.length)), wrap = n - 1
    const near: [number, number, number][] = []
    for (let c = -REACH; c <= REACH; c++) for (let b = -REACH; b <= REACH; b++) for (let a = -REACH; a <= REACH; a++) if (a * a + b * b + c * c <= REACH * REACH) near.push([a, b, c])
    const bytes = bakeCloudBillows(shape, BILLOWS), at = (i: number, c: number) => bytes[i * 4 + c] / 255 * BODY_SPAN + BODY_LOW
    // Shape 3's knobs, one sample to a voxel: eight to the detail noise's side cover each of its places as evenly as the march does.
    const detail = bakeCloudDetail(), d = Math.round(Math.cbrt(detail.length / 4)), mean = knobMean(detail)
    const knob = (x: number, y: number, z: number) => detail[(((z * 2 + (x + y & 1)) % d * d + (y * 2 + (z & 1)) % d) * d + (x * 2 + (y >> 1 & 1)) % d) * 4 + 1] / 255 - mean
    for (const need of [0.4, 0.55, 0.7, 0.85, 0.95]) {
      let was = 0, astray = 0, whole = 0, half = 0, knobs = 0, halfKnobs = 0, held = 0
      for (let i = 0; i < plain.length; i++) {
        const x = i % n, y = Math.floor(i / n) % n, z = Math.floor(i / n / n), cell = knob(x, y, z), faded = billowBlend(NUMBERS, at(i, 0), at(i, 1), at(i, 2), 0.5, 0.5, BILLOWS.back)
        if (plain[i] > need) was++
        if (faded > need) half++
        if (knobbed(NUMBERS, faded, cell, 0.5) > need) halfKnobs++
        if (knobbed(NUMBERS, at(i, 2), cell, 1) > need) knobs++
        if (knobbed(NUMBERS, at(i, 2), cell, knobsKept(NUMBERS, at(i, 2), bytes[i * 4 + 3] / 255, need)) > need) held++
        if (at(i, 2) <= need) continue
        whole++
        // Half a byte's width is given, for what the texture rounds.
        const bar = need - BODY_SPAN / 255
        if (plain[i] <= bar && !near.some(([a, b, c]) => plain[((z + c & wrap) * n + (y + b & wrap)) * n + (x + a & wrap)] > bar)) astray++
      }
      expect(astray, `needing ${need}`).toBe(0)
      // Whole or half faded with distance, within the 5 percent billows may change a weather cell's cover by.
      for (const [name, now] of Object.entries({ whole, half, knobs, halfKnobs, held })) expect(Math.abs(now / was - 1), `${name}, needing ${need}`).toBeLessThanOrEqual(0.05)
    }
  })

  it('takes the steps knobs need only for the shape that has them, and never on a level that draws billows in light alone', () => {
    for (let steps = 8; steps <= 32; steps += 4) {
      for (const shape of [0, 1, 2]) expect(stepsForShape(steps, shape)).toBe(steps)
      expect(stepsForShape(steps, 3)).toBe(steps < OUTLINE_STEPS ? steps : KNOB_STEPS)
    }
  })

  it('draws billowed clouds with see-through edges at Cinematic and Ultra on computers, and plain ones everywhere else', () => {
    for (const profile of ['desktop', 'mobile'] as const) for (const level of [0, 1, 2, 3, 4, 5] as const) {
      const row = presetFor(level, profile), steps = Number(row['post.cloudSteps']), shape = cloudShapeStep(row['post.cloudShape']), at = `${profile} level ${level}`
      // The plain cloud's soft rim is a computer's, and one value there: an automatic step down reads it live.
      expect([row['post.cloudThinEdge'], row['post.cloudThinAir']], at).toEqual(profile === 'desktop' ? [params.get('post.cloudThinEdge')!.def.default, params.get('post.cloudThinAir')!.def.default] : [0, 0])
      expect(shape > 0, at).toBe(profile === 'desktop' && level >= 4)
      if (!shape) continue
      // Fewer steps only make the plain outline thicker.
      expect(steps, at).toBeGreaterThanOrEqual(OUTLINE_STEPS)
      expect(Number(row['post.cloudSoftEdge']), at).toBeGreaterThan(0)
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

  it('builds a shader every browser takes, whole and with all the lights of #1053', () => {
    const paths = [['WGSL f16', THREE.WGSLNodeBuilder, true], ['WGSL f32', THREE.WGSLNodeBuilder, false], ['GLSL', THREE.GLSLNodeBuilder, false]] as const
    for (const [name, Builder, f16] of paths) {
      const errors = (s: { vertex: string; fragment: string }): string[] => shaderScopeErrors(s.vertex, s.fragment, name === 'GLSL' ? 'glsl' : 'wgsl')
      const plain = errors(marchSource(Builder, f16))
      for (const shape of [1, 2, 3]) expect(errors(marchSource(Builder, f16, { shape, steps: stepsForShape(24, shape), skySun: true, groundLight: true })), `${name}, shape ${shape}`).toEqual(plain)
      // The soft edge builds too, reads no texture of its own, and is not there at 0 or in a march too short to draw a shape.
      const crisp = marchSource(Builder, f16, { shape: 3, steps: KNOB_STEPS }), soft = marchSource(Builder, f16, { shape: 3, steps: KNOB_STEPS, softEdge: true })
      expect(errors(soft), name).toEqual(plain)
      expect(soft.fragment, name).not.toBe(crisp.fragment)
      expect(shaderReads(soft.fragment), name).toBe(shaderReads(crisp.fragment))
      // The same for the plain cloud's own edge (#1053).
      const flat = marchSource(Builder, f16), vapour = marchSource(Builder, f16, { softEdge: true })
      expect(errors(vapour), name).toEqual(plain)
      expect(vapour.fragment, name).not.toBe(flat.fragment)
      expect(shaderReads(vapour.fragment), name).toBe(shaderReads(flat.fragment))
    }
  })
})
