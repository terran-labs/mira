import { describe, expect, it } from 'vitest'
import { CONIFER_ALPHA_CUTOFF, coniferAtlasLevels, sprayTile } from '../../src/world/terrain/conifers/coniferAtlasPaint'
import { twigMean, twigPush } from '../../src/world/terrain/conifers/coniferImpostor'
import { CONIFER_VARIANTS } from '../../src/world/terrain/conifers/coniferVariants'

/*
 * #1256: painted sprays break a distant tree's blocky edge into twigs. If the push is too strong, leaves
 * hang in clear air beside every distant tree or holes open in its crown.
 */
describe('twigs on a distant tree (#1256)', () => {
  const levels = coniferAtlasLevels(1)
  const pictured = CONIFER_VARIANTS.filter(v => !v.meshOnly)

  it('every pictured tree has a painted spray, with leaf and air in it', () => {
    for (const v of pictured) {
      expect(v.twig, v.form).toBeDefined()
      const mean = twigMean(sprayTile(v.twig!, levels).mean)
      expect(mean, v.form).toBeGreaterThan(0.1)
      expect(mean, v.form).toBeLessThan(0.9)
    }
  })

  it('puts no leaf in clear air, opens no hole in a full crown and keeps the covered area', () => {
    for (const v of pictured) {
      const full = v.upright ? 0.68 : 1, mean = twigMean(sprayTile(v.twig!, levels).mean), push = twigPush(mean, full)
      expect(push, v.form).toBeGreaterThan(0)
      expect(push * (1 - mean), v.form).toBeLessThan(CONIFER_ALPHA_CUTOFF)
      expect(full - push * mean, v.form).toBeGreaterThan(CONIFER_ALPHA_CUTOFF)
      // An even edge from clear air to full crown, under a spray that is leaf for `mean` of its area.
      let plain = 0, twigs = 0
      for (let i = 0; i < 2000; i++) {
        const cover = (i + 0.5) / 2000 * full
        if (cover >= CONIFER_ALPHA_CUTOFF) plain++
        if (cover + push * (1 - mean) >= CONIFER_ALPHA_CUTOFF) twigs += mean
        if (cover - push * mean >= CONIFER_ALPHA_CUTOFF) twigs += 1 - mean
      }
      expect(Math.abs(twigs - plain) / 2000, v.form).toBeLessThan(0.005)
    }
  })
})
