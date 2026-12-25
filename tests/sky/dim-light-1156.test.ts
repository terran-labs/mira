/**
 * Issue 1156, the owner 24 December 2026: at sunset and twilight broadleaf trees glowed green in front of
 * conifers crushed to black, beside a cliff that stayed bright, all in the same light.
 *
 * What must stay true, however the setting is tuned: daylight is untouched; dusk never spreads pale and
 * dark paint further apart on screen than noon does, on any world's grade; what is paler stays paler; the
 * world's ground keeps the night level the owner chose (#715).
 */
import { describe, expect, it } from 'vitest'
import { DIM_FROM, dimAlbedo, dimAmount, dimGain, lightDimContrast } from '../../src/world/sky/dimLight'
import { groundReference } from '../../src/world/lightRig'
import { shownFor } from '../../src/world/terrain/caves/skyAccessParams'
import { BIOME_LOOKS, gradeFor } from '../../src/fx/post/looks'
import { luminance } from '../../src/world/sky/skyMath'

const NEEDLE = 0.04, ROCK = 0.3
/** Exposed light on level ground, over pi for a matt surface: noon, sunset and starlight as Alpine has them. */
const NOON = 3, DIM = [0.35, 0.2, 0.127]
const setting = lightDimContrast.def.default

describe('dim light keeps every kind of surface in the same scene', () => {
  it('does nothing by day', () => {
    for (const y of [DIM_FROM, 0.3, 0.7, 1]) expect(dimAmount(y)).toBe(0)
    expect(dimAlbedo([0.02, 0.4, 0.9], 0.1, 0)).toEqual([0.02, 0.4, 0.9])
    expect(dimAmount(NaN)).toBe(0)
  })

  it('has come in by sunset, never eases back on the way to night', () => {
    let last = 0
    for (let y = 1; y >= -1; y -= 0.01) { const now = dimAmount(y); expect(now).toBeGreaterThanOrEqual(last); last = now }
    expect(last).toBe(1)
    // The owner's sunset frame, where the ground's night minimum used to be exactly 0.
    expect(dimAmount(0.011)).toBeGreaterThan(0.5)
  })

  it('shows needles, leaves and rock no further apart at dusk than at noon, on every world grade', () => {
    for (const [name, look] of Object.entries(BIOME_LOOKS)) {
      const g0 = gradeFor(look, 1, { contrast: 0, saturation: 1, warmth: 0 })
      const g = { gain: luminance(g0.gain), lift: luminance(g0.lift), contrast: g0.contrast }
      const spread = (light: number, x: number) => {
        const shown = (c: number) => shownFor(c * dimGain(c, 0.1, x) * light / Math.PI, g)
        return shown(ROCK) / shown(NEEDLE)
      }
      for (const light of DIM) {
        expect(spread(light, 0), `${name} without the rule`).toBeGreaterThan(spread(NOON, 0))
        expect(spread(light, setting), `${name} at ${light}`).toBeLessThanOrEqual(spread(NOON, 0))
      }
    }
  })

  it('keeps the order of tones at any setting, on any world, and holds the ground still', () => {
    for (let look = 0; look < Object.keys(BIOME_LOOKS).length; look++) {
      const ref = groundReference(look)
      expect(ref).toBeGreaterThan(0)
      for (let x = 0; x <= Number(lightDimContrast.def.max); x += 0.1) {
        expect(dimGain(ref, ref, x)).toBeCloseTo(1, 9)
        let last = 0
        for (let c = 0.001; c <= 1; c *= 1.05) { const now = c * dimGain(c, ref, x); expect(now, `look ${look}, setting ${x}, reflectance ${c}`).toBeGreaterThan(last); last = now }
      }
    }
  })
})
