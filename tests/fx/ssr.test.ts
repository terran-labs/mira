/**
 * Screen-space reflections on the sea (issue 432 stage 2, src/fx/post/ssr.ts), what must stay
 * true: off as shipped and off below Cinematic; the sea is found where the planet's curve puts
 * it, and only the sea; the water mirrors most at a grazing view and least looking down; a hit
 * fades at the screen's edge and the end of its reach; the pass does not run with the lens in
 * a liquid, over a lava sea or under the surface; and nothing is ever non-finite.
 */
import { describe, expect, it } from 'vitest'
import { PRESET_IDS, presetCell } from '../../src/core/quality'
import { postSsr, postSsrSteps } from '../../src/fx/post/params'
import {
  SSR_EDGE, SSR_F0, SSR_HIT_POWER, SSR_MIN_HEIGHT, SSR_REACH, SSR_REACH_FADE, SSR_STORM_LEAST,
  isSeaPixel, seaHit, seaNormal, ssrAmount, ssrCalm, ssrEdgeFade, ssrFresnel, ssrHitPower, ssrHitShare, ssrReach, ssrReachFade, ssrStepShare,
} from '../../src/fx/post/ssr'

const WILD = [NaN, Infinity, -Infinity, 1e12, -1e12]

describe('sea reflections', () => {
  it('is a preview: off as shipped, on for the beta, and a level decides whether it runs', () => {
    expect(postSsr.def.default).toBe(0)
    expect((postSsr.def as { betaDefault?: number }).betaDefault).toBe(1)
    expect(postSsr.def.scope).toBe('client')
    // A fresh page, at any level before one sets it, runs none.
    expect(postSsrSteps.def.default).toBe(0)
    const steps = [0, 1, 2, 3, 4, 5].map(level => Number(presetCell('post.ssrSteps', level as never)))
    // Minimal to High: off. Cinematic and Ultra: on, and Ultra takes no fewer steps.
    expect(steps.slice(0, 4)).toEqual([0, 0, 0, 0])
    expect(steps[4]).toBeGreaterThan(0)
    expect(steps[5]).toBeGreaterThanOrEqual(steps[4])
    for (const n of steps) { expect(Number.isInteger(n)).toBe(true); expect(n).toBeLessThanOrEqual(postSsrSteps.def.max as number) }
    // The switch itself is not in the table: it is the preview's, not a level's.
    expect(PRESET_IDS).toContain('post.ssrSteps')
    expect(PRESET_IDS).not.toContain('post.ssr')
  })

  it('finds the sea where the drawn planet puts it', () => {
    // Flat: straight down is the camera's height away, level and upward lines never meet it.
    expect(seaHit(10, -1, 0)).toBeCloseTo(10, 9)
    expect(seaHit(10, -0.5, 0)).toBeCloseTo(20, 9)
    expect(seaHit(10, 0, 0)).toBe(-1)
    expect(seaHit(10, 0.3, 0)).toBe(-1)
    // Round (the sea a sphere of radius 770 m): straight down is still the height away...
    expect(seaHit(10, -1, 770)).toBeCloseTo(10, 6)
    // ...the hit point lies on the sphere...
    for (const [h, dy] of [[10, -0.3], [150, -0.6], [408, -0.9], [2, -0.08]] as const) {
      const t = seaHit(h, dy, 770)
      expect(t).toBeGreaterThan(0)
      const across = Math.sqrt(1 - dy * dy) * t, up = h + 770 + dy * t
      expect(Math.hypot(across, up)).toBeCloseTo(770, 4)
      // ...and its normal there is unit, and leans away from the camera as the sea falls away.
      const n = seaNormal(h, dy, 770, t)
      expect(Math.hypot(n[0], n[1])).toBeCloseTo(1, 9)
      expect(n[1]).toBeGreaterThan(0.5)
      expect(n[0]).toBeGreaterThan(0)
    }
    // A line that clears the planet's edge meets no sea: from 408 m the edge is 49 degrees down.
    expect(seaHit(408, -0.3, 770)).toBe(-1)
    expect(seaHit(408, -0.9, 770)).toBeGreaterThan(0)
    // A round sea falls away from the camera: farther along the same downward line than a flat one.
    expect(seaHit(10, -0.2, 770)).toBeGreaterThan(seaHit(10, -0.2, 0))
    // Under the surface or on it there is no sea to look down on.
    expect(seaHit(0, -1, 770)).toBe(-1)
    expect(seaHit(-3, -1, 770)).toBe(-1)
    expect(seaNormal(10, -1, 0, 10)).toEqual([0, 1])
    for (const v of WILD) for (const out of [seaHit(v, -0.5, 770), seaHit(10, v, 770), seaHit(10, -0.5, v)]) expect(Number.isNaN(out)).toBe(false)
  })

  it('takes only the sea: land, hulls and the sky are left alone', () => {
    // Water: the bed lies beyond the surface.
    expect(isSeaPixel(50, 58, false)).toBe(true)
    expect(isSeaPixel(50, 1e6, false)).toBe(true)
    // Something in front of the water, or at it: a rock, a hull.
    expect(isSeaPixel(50, 30, false)).toBe(false)
    expect(isSeaPixel(50, 50, false)).toBe(false)
    // A frozen sea is opaque: the ice is what the depth holds, at the sea.
    expect(isSeaPixel(50, 50.1, true)).toBe(true)
    // From a low camera the ice a few centimetres off the sea's level is metres off along the line: still ice.
    expect(isSeaPixel(50, 53, true, 2.5)).toBe(true)
    expect(isSeaPixel(50, 53, true, 400)).toBe(false)
    expect(isSeaPixel(50, 30, true)).toBe(false)
    expect(isSeaPixel(50, 80, true)).toBe(false)
    expect(isSeaPixel(50, 80, true, 0.2)).toBe(false)
    // No sea under the line, no sea pixel.
    expect(isSeaPixel(-1, 80, false)).toBe(false)
    for (const v of WILD) { expect(isSeaPixel(50, NaN, false)).toBe(false); expect(typeof isSeaPixel(v, 60, false)).toBe('boolean') }
  })

  it('mirrors most at a grazing view and least looking straight down', () => {
    expect(ssrFresnel(1)).toBeCloseTo(SSR_F0, 12)
    expect(ssrFresnel(0)).toBeCloseTo(1, 12)
    let last = 2
    for (let c = 0; c <= 1.0001; c += 0.05) { const f = ssrFresnel(c); expect(f).toBeLessThanOrEqual(last); expect(f).toBeGreaterThanOrEqual(SSR_F0 - 1e-12); expect(f).toBeLessThanOrEqual(1); last = f }
    // Looking down the bed shows: under a twentieth is reflection until the view is well off the vertical.
    expect(ssrFresnel(0.8)).toBeLessThan(0.05)
    expect(ssrFresnel(0.1)).toBeGreaterThan(0.55)
    for (const v of WILD) expect(Number.isFinite(ssrFresnel(v))).toBe(true)
    // A hit's share is lifted from that, as a grade: never under Fresnel's, never over 1, still least looking down.
    for (let c = 0; c <= 1.0001; c += 0.1) { expect(ssrHitShare(c)).toBeGreaterThanOrEqual(ssrFresnel(c) - 1e-12); expect(ssrHitShare(c)).toBeLessThanOrEqual(1) }
    expect(ssrHitShare(1)).toBeLessThan(0.12)
    expect(ssrHitShare(0)).toBeCloseTo(1, 12)
    // The strength setting: 0 is Fresnel's own, the default is the grade, more is never less.
    expect(ssrHitPower(0)).toBe(1)
    expect(ssrHitPower(0.5)).toBeCloseTo(SSR_HIT_POWER, 12)
    expect(ssrHitPower(1)).toBeGreaterThan(0)
    for (const c of [0.2, 0.6, 1]) { expect(ssrHitShare(c, 0)).toBeCloseTo(ssrFresnel(c), 12); expect(ssrHitShare(c, 1)).toBeGreaterThanOrEqual(ssrHitShare(c, 0.5)) }
    for (const v of WILD) { expect(ssrHitPower(v)).toBeGreaterThan(0); expect(ssrHitPower(v)).toBeLessThanOrEqual(1) }
  })

  it('fades a hit at the screen\'s edge, at the end of its reach and in rough weather', () => {
    expect(ssrEdgeFade(0.5, 0.5)).toBe(1)
    for (const [x, y] of [[0, 0.5], [1, 0.5], [0.5, 0], [0.5, 1], [SSR_EDGE, 0.5], [-0.2, 0.5], [0.5, 1.3]]) expect(ssrEdgeFade(x, y)).toBe(0)
    expect(ssrEdgeFade(SSR_EDGE * 1.5, 0.5)).toBeGreaterThan(0)
    expect(ssrEdgeFade(SSR_EDGE * 1.5, 0.5)).toBeLessThan(1)
    expect(ssrReachFade(0)).toBe(1)
    expect(ssrReachFade(SSR_REACH_FADE)).toBe(1)
    expect(ssrReachFade(1)).toBe(0)
    expect(ssrReachFade(0.9)).toBeGreaterThan(0)
    expect(ssrReachFade(0.9)).toBeLessThan(1)
    expect(ssrCalm(0)).toBe(1)
    expect(ssrCalm(1)).toBeCloseTo(SSR_STORM_LEAST, 12)
    expect(ssrCalm(0.5)).toBeGreaterThan(ssrCalm(1))
    // The march: within its bounds, and its steps go outward without turning back.
    for (const d of [0, 5, 200, 5000]) { expect(ssrReach(d)).toBeGreaterThanOrEqual(SSR_REACH[1]); expect(ssrReach(d)).toBeLessThanOrEqual(SSR_REACH[2]) }
    for (const steps of [10, 14]) for (const jitter of [0, 0.5, 1]) {
      let before = -1
      for (let i = 0; i < steps; i++) { const s = ssrStepShare(i, steps, jitter); expect(s).toBeGreaterThan(before); expect(s).toBeLessThanOrEqual(1); before = s }
    }
    for (const v of WILD) for (const out of [ssrEdgeFade(v, 0.5), ssrReachFade(v), ssrCalm(v), ssrReach(v)]) expect(Number.isNaN(out)).toBe(false)
  })

  it('does not run when there is no sea to mirror', () => {
    expect(ssrAmount(true, false, 0, 20, 0)).toBe(1)
    // The setting off, a lava sea, the lens in the water, the camera at or under the surface.
    expect(ssrAmount(false, false, 0, 20, 0)).toBe(0)
    expect(ssrAmount(true, true, 0, 20, 0)).toBe(0)
    expect(ssrAmount(true, false, 1, 20, 0)).toBe(0)
    expect(ssrAmount(true, false, 0, 0, 0)).toBe(0)
    expect(ssrAmount(true, false, 0, -5, 0)).toBe(0)
    expect(ssrAmount(true, false, 0, SSR_MIN_HEIGHT, 0)).toBe(0)
    // It comes in over the first metre above the sea and with the lens leaving the water: no pop.
    expect(ssrAmount(true, false, 0, SSR_MIN_HEIGHT * 2, 0)).toBeGreaterThan(0)
    expect(ssrAmount(true, false, 0, SSR_MIN_HEIGHT * 2, 0)).toBeLessThan(1)
    expect(ssrAmount(true, false, 0.5, 20, 0)).toBeCloseTo(0.5, 12)
    expect(ssrAmount(true, false, 0, 20, 1)).toBeCloseTo(SSR_STORM_LEAST, 12)
    for (const v of WILD) for (const out of [ssrAmount(true, false, v, 20, 0), ssrAmount(true, false, 0, v, 0), ssrAmount(true, false, 0, 20, v)]) { expect(Number.isFinite(out)).toBe(true); expect(out).toBeGreaterThanOrEqual(0); expect(out).toBeLessThanOrEqual(1) }
  })
})
