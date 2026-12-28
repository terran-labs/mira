// Issue 1041: phone Low and Minimal ignored their render scale and shaded the whole canvas, so the
// levels meant to relieve a phone cost more than the one they relieved. Catches: a lower phone level
// that draws a larger scene than the level above it, from its start or after a drop for heat.
import { describe, expect, it } from 'vitest'
import { MOBILE_LEVELS, QualityGovernor, presetFor, presetTaauScale, qualityProfile, startRatio, type QualityLevel } from '../../src/core/quality'
import { params } from '../../shared/params'
import { antialiasFor, drawsEffects } from '../../src/fx/post/gate'
import '../../src/fx/post/params'

const DPR = 2.625
/** The scene's pixels as a share of the CSS viewport, as the post chain draws the level. */
function scenePixels(level: QualityLevel, pixelRatio: number): number {
  const values = presetFor(level, 'mobile'), tier = MOBILE_LEVELS[level].postTier
  const v = (id: string) => values[id] ?? params.get(id)!.def.default
  const on = Boolean(v('post.on')) // off, the scene goes straight to the canvas
  const aa = antialiasFor({
    effects: on && drawsEffects(tier), shedOfEffects: false, debug: 0, aaMode: Number(v('post.aaMode')), temporal: Boolean(v('post.temporal')),
    taauPreset: Boolean(v('post.taauPreset')), taauScale: Number(v('post.taauScale')), upscaleAlone: on && tier === 'base' && Boolean(v('post.upscaleAlone')),
  })
  return (pixelRatio * aa.taauScale) ** 2
}

describe('phone levels draw no more than the level above (#1041)', () => {
  it('from where each level starts', () => {
    const start = ([0, 1, 2, 3, 4, 5] as QualityLevel[]).map((l) => scenePixels(l, startRatio(l, DPR, null, 1.5, 'mobile')))
    for (let l = 1; l < start.length; l++) expect(start[l - 1], `level ${l - 1} against ${l}`).toBeLessThanOrEqual(start[l])
    expect(start[1]).toBeLessThan(start[2])
    expect(start[0]).toBeLessThan(start[1])
  })

  it('uses the scale its own row lists at Low and Minimal', () => {
    for (const l of [0, 1] as QualityLevel[]) expect(scenePixels(l, 1)).toBeCloseTo(presetTaauScale(l, 'mobile') ** 2, 6)
  })

  it('after a drop for heat, even from a boosted picture', () => {
    const before = qualityProfile.value
    params.set(qualityProfile.def.id, 1)
    try {
      for (const level of [5, 4, 3, 2, 1] as QualityLevel[]) {
        const g = new QualityGovernor({ level, devicePixelRatio: DPR, maxRatio: 1.5, taauAuto: true })
        g.rung = 0
        const was = scenePixels(level, g.settings.pixelRatio)
        expect(g.noteThermal(3)?.reason).toBe('thermal')
        expect(g.level).toBe(level - 1)
        expect(g.settings.pixelRatio).toBeLessThanOrEqual(startRatio(g.level, DPR, null, 1.5, 'mobile'))
        expect(scenePixels(g.level, g.settings.pixelRatio)).toBeLessThanOrEqual(was)
      }
    } finally { params.set(qualityProfile.def.id, before) }
  })
})
