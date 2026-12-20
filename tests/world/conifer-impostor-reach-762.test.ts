/**
 * Distant conifers stay visible across the valley (issue 762, the owner on 20 December 2026: "on
 * mobile, even at high level, trees are popping in when I get close to them from completely
 * invisible across the valley"). Phones stopped drawing impostors at about 600 m with no fade.
 *
 * Invariants: a phone draws conifer impostors as far as its forest draw distance up to 1,600 m
 * (High's 1,600 m, Medium's 1,200 m), never less than 1,400 m when it may draw that far; and the
 * impostors fade out over a real band before that distance instead of being clipped at it.
 */
import { describe, expect, it } from 'vitest'
import { coniferImpostorFar } from '../../src/world/terrain/conifers/coniferForest'
import { IMPOSTOR_FAR_BAND } from '../../src/world/terrain/conifers/coniferImpostor'

describe('conifer impostor reach (#762)', () => {
  it('reaches across the valley on phones and desktops', () => {
    expect(coniferImpostorFar(true, 1600)).toBeGreaterThanOrEqual(1400)
    expect(coniferImpostorFar(true, 1200)).toBe(1200)
    expect(coniferImpostorFar(false, 1800)).toBe(1800)
    // Never beyond the forest's own draw distance.
    for (const d of [700, 1200, 1600, 2400]) {
      expect(coniferImpostorFar(true, d)).toBeLessThanOrEqual(d)
      expect(coniferImpostorFar(false, d)).toBeLessThanOrEqual(d)
    }
  })

  it('fades distant trees out over a band rather than clipping them', () => {
    for (const far of [1200, 1600, 2000]) {
      const band = Math.min(IMPOSTOR_FAR_BAND.max, Math.max(IMPOSTOR_FAR_BAND.min, far * IMPOSTOR_FAR_BAND.share))
      expect(band).toBeGreaterThanOrEqual(60)
      expect(band).toBeLessThan(far / 4)
    }
  })
})
