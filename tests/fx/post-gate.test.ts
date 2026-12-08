import { describe, expect, it } from 'vitest'
import { type PostGateInput, drawsEffects, postTier, rayDryness, shaftTaps, sunHeightFactor, sunScreenFade } from '../../src/fx/post/gate'
import { LOOKS, gradeFor, lookForKind } from '../../src/fx/post/looks'
import { postOverride } from '../../src/fx/post/params'

const full: PostGateInput = { on: true, tier: 'full', shed: 0 }

describe('post tier', () => {
  it('is off when switched off or when the quality level has no post effects', () => {
    expect(postTier({ ...full, on: false })).toBe('off')
    expect(postTier({ ...full, tier: 'off' })).toBe('off')
    expect(postTier({ ...full, tier: 'off', shed: 1 })).toBe('off')
  })
  it('follows the tier the quality level allows, with no device class of its own', () => {
    expect(postTier(full)).toBe('full')
    expect(postTier({ ...full, tier: 'lite' })).toBe('lite')
    expect(postTier({ ...full, tier: 'base' })).toBe('base')
  })
  it('keeps its tier while the budget only fades, and falls to base when it is spent', () => {
    for (const tier of ['lite', 'full'] as const) {
      for (const shed of [0, 0.25, 0.5, 0.99]) expect(postTier({ on: true, tier, shed })).toBe(tier)
      expect(postTier({ on: true, tier, shed: 1 })).toBe('base')
    }
    expect(postTier({ on: true, tier: 'base', shed: 0.5 })).toBe('base')
  })
  it('draws effects on lite and full only', () => {
    expect(drawsEffects('off')).toBe(false)
    expect(drawsEffects('base')).toBe(false)
    expect(drawsEffects('lite')).toBe(true)
    expect(drawsEffects('full')).toBe(true)
  })
  it('marches fewer shaft taps on cheaper tiers and none on base', () => {
    expect(shaftTaps('full')).toBeGreaterThan(shaftTaps('lite'))
    expect(shaftTaps('base')).toBe(0)
  })
})

describe('sun visibility', () => {
  it('is zero behind the camera and fades out past the screen edge', () => {
    expect(sunScreenFade(0.5, 0.5, false)).toBe(0)
    expect(sunScreenFade(0.5, 0.5, true)).toBe(1)
    expect(sunScreenFade(1.05, 0.5, true)).toBeGreaterThan(0)
    expect(sunScreenFade(1.7, 0.5, true)).toBe(0)
  })
  it('is zero below the horizon and strongest at low sun', () => {
    expect(sunHeightFactor(-0.1, 1)).toBe(0)
    expect(sunHeightFactor(0.1, 1)).toBeGreaterThan(sunHeightFactor(0.8, 1))
    expect(sunHeightFactor(0.8, 1)).toBeCloseTo(1)
    expect(sunHeightFactor(0.1, 0)).toBeCloseTo(1)
  })
})

describe('planet looks', () => {
  it('picks the look by terrain kind, volcanic by default', () => {
    expect(lookForKind(1)).toBe(LOOKS.desert)
    expect(lookForKind(2)).toBe(LOOKS.alpine)
    expect(lookForKind(undefined)).toBe(LOOKS.volcanic)
  })
  it('is neutral at amount 0 with neutral sliders', () => {
    const g = gradeFor(LOOKS.volcanic, 0, { contrast: 0, saturation: 1, warmth: 0 })
    expect(g.gain).toEqual([1, 1, 1])
    expect(g.lift).toEqual([0, 0, 0])
    expect(g.contrast).toBe(0)
    expect(g.saturation).toBe(1)
  })
  it('warms with warmth', () => {
    const g = gradeFor(LOOKS.alpine, 0, { contrast: 0, saturation: 1, warmth: 1 })
    expect(g.gain[0]).toBeGreaterThan(g.gain[2])
  })
})

describe('?post= override', () => {
  it('reads on and off', () => {
    expect(postOverride('?post=1')).toBe(true)
    expect(postOverride('?post')).toBe(true)
    expect(postOverride('?post=0')).toBe(false)
    expect(postOverride('?seed=3')).toBeUndefined()
  })
})

// Bug this catches: sun rays drawn through the water with the camera under the surface, as
// hard white spokes from the horizon (the owner, v26.11.1713, iPhone, a desert lake's bed).
describe('sun rays under a liquid surface', () => {
  it('are full in air, gone once the medium has half blended in, and never jump between', () => {
    expect(rayDryness(0)).toBe(1)
    expect(rayDryness(0.5)).toBe(0)
    expect(rayDryness(1)).toBe(0)
    let last = 1
    for (let a = 0; a <= 0.5; a += 0.01) { const d = rayDryness(a); expect(d).toBeLessThanOrEqual(last + 1e-12); expect(last - d).toBeLessThan(0.05); last = d }
  })
})

// Issue 445: shedding the effects must not strip the anti-aliasing or shade more pixels.
import { antialiasFor, scenePixelShare } from '../../src/fx/post/gate'

describe('anti-aliasing through a shed of the effects (issue 445)', () => {
  /** A phone's level as the mobile presets set it: the level's own upscaler below the whole canvas. */
  const phone = { debug: 0, aaMode: 0, temporal: false, taauPreset: true }

  it('keeps the upscaler and its render scale, so a shed never shades more pixels', () => {
    for (const taauScale of [0.65, 0.7, 0.75, 0.8, 0.85, 1]) {
      const full = antialiasFor({ ...phone, taauScale, effects: true, shedOfEffects: false })
      const shed = antialiasFor({ ...phone, taauScale, effects: false, shedOfEffects: true })
      expect(shed, `scale ${taauScale}`).toEqual(full)
      expect(shed.aaMode).toBe(3)
      expect(shed.temporalOn).toBe(true)
      expect(scenePixelShare(shed)).toBeLessThanOrEqual(scenePixelShare(full))
    }
  })

  it('keeps whatever anti-aliasing the level had, of any kind', () => {
    for (const aaMode of [0, 1, 2, 3]) for (const temporal of [false, true]) for (const taauPreset of [false, true]) {
      const input = { debug: 0, aaMode, temporal, taauPreset, taauScale: 0.75 }
      expect(antialiasFor({ ...input, effects: false, shedOfEffects: true })).toEqual(antialiasFor({ ...input, effects: true, shedOfEffects: false }))
    }
  })

  it('a level that draws no effects of its own is as it was: the whole canvas, no temporal pass', () => {
    const none = antialiasFor({ ...phone, taauScale: 0.75, effects: false, shedOfEffects: false })
    expect(none).toEqual({ aaMode: 0, taauScale: 1, temporalOn: false })
  })

  it('never draws more than the canvas or less than half of it each way, whatever the setting holds', () => {
    for (const taauScale of [-1, 0, 0.2, 0.5, 0.99, 1, 3, Number.NaN, Infinity]) {
      const aa = antialiasFor({ ...phone, taauScale, effects: true, shedOfEffects: false })
      expect(aa.taauScale).toBeGreaterThanOrEqual(0.5)
      expect(aa.taauScale).toBeLessThanOrEqual(1)
    }
  })
})
