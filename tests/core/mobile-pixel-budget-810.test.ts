/**
 * The mobile render pixel budget (#810). What must stay true:
 *  - An unfolded foldable (Galaxy Fold 8 inner screen, about 880 x 900 CSS px at ratio 2.6) never
 *    draws more than its level's megapixels at Medium or High on any rung, boosts included. (A phone
 *    GPU silently filling a desktop-class buffer.)
 *  - An ordinary phone's ladder is unchanged. (Phones losing sharpness they could afford.)
 *  - The desktop is never capped, and a render resolution chosen by hand is never capped.
 *  - The cap never goes below the mobile floor. (An unreadable picture on a big tablet.)
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { MOBILE_RENDER_MEGAPIXELS, MOBILE_RESOLUTION_FLOOR, QualityGovernor, pixelBudgetRatio, qualityProfile, type QualityLevel } from '../../src/core/quality'

const mobile = () => params.set(qualityProfile.def.id, 1)
const desktop = () => params.set(qualityProfile.def.id, 2)
afterEach(() => params.set(qualityProfile.def.id, qualityProfile.def.default))

const FOLD = { w: 884, h: 904, dpr: 2.6 }
const PHONE = { w: 412, h: 915, dpr: 2.625 }
const buffer = (g: QualityGovernor, v: { w: number; h: number }) => Math.max(...g.ladder.map(r => v.w * r.pixelRatio * v.h * r.pixelRatio))

describe('mobile render pixel budget (#810)', () => {
  it.each([2, 3] as QualityLevel[])('caps an unfolded foldable at level %i on every rung', level => {
    mobile()
    const free = new QualityGovernor({ level, devicePixelRatio: FOLD.dpr, maxRatio: 3 })
    const capped = new QualityGovernor({ level, devicePixelRatio: FOLD.dpr, maxRatio: 3, viewportPixels: FOLD.w * FOLD.h })
    expect(buffer(free, FOLD)).toBeGreaterThan(MOBILE_RENDER_MEGAPIXELS[level] * 1e6)
    expect(buffer(capped, FOLD)).toBeLessThanOrEqual(MOBILE_RENDER_MEGAPIXELS[level] * 1e6)
    for (const rung of capped.ladder) expect(rung.pixelRatio).toBeGreaterThanOrEqual(MOBILE_RESOLUTION_FLOOR)
  })

  it('caps a foldable that opens mid-session', () => {
    mobile()
    const g = new QualityGovernor({ level: 2, devicePixelRatio: FOLD.dpr, maxRatio: 3, viewportPixels: PHONE.w * PHONE.h })
    expect(g.setViewport(FOLD.w, FOLD.h)).not.toBeNull()
    expect(buffer(g, FOLD)).toBeLessThanOrEqual(MOBILE_RENDER_MEGAPIXELS[2] * 1e6)
    expect(g.settings.pixelRatio * g.settings.pixelRatio * FOLD.w * FOLD.h).toBeLessThanOrEqual(MOBILE_RENDER_MEGAPIXELS[2] * 1e6)
  })

  it.each([0, 1, 2, 3, 4, 5] as QualityLevel[])('leaves an ordinary phone ladder at level %i as it was', level => {
    mobile()
    // A phone's own default highest automatic scale (defaultMaxPixelRatio('mobile')).
    const free = new QualityGovernor({ level, devicePixelRatio: PHONE.dpr, maxRatio: 1.5 })
    const capped = new QualityGovernor({ level, devicePixelRatio: PHONE.dpr, maxRatio: 1.5, viewportPixels: PHONE.w * PHONE.h })
    expect(capped.ladder).toEqual(free.ladder)
  })

  it('never caps the desktop or a chosen render resolution', () => {
    desktop()
    expect(pixelBudgetRatio(2, 2560 * 1440)).toBe(Infinity)
    const free = new QualityGovernor({ level: 3, devicePixelRatio: 2 })
    const big = new QualityGovernor({ level: 3, devicePixelRatio: 2, viewportPixels: 2560 * 1440 })
    expect(big.ladder).toEqual(free.ladder)
    mobile()
    const chosen = new QualityGovernor({ level: 2, devicePixelRatio: FOLD.dpr, resolution: 1, viewportPixels: FOLD.w * FOLD.h })
    expect(Math.max(...chosen.ladder.map(r => r.pixelRatio))).toBeCloseTo(FOLD.dpr, 2)
  })

  it('holds the floor on a very large tablet', () => {
    mobile()
    expect(pixelBudgetRatio(0, 4000 * 3000)).toBe(MOBILE_RESOLUTION_FLOOR)
    expect(pixelBudgetRatio(2, 0)).toBe(Infinity)
  })
})
