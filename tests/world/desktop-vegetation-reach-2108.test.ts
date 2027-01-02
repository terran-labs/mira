/**
 * Desktop High / Cinematic / Ultra vegetation and glowing flora draw-distance invariants (#2108).
 *
 * Verifies:
 *  (a) Desktop High < Cinematic <= Ultra vegetation and glowing flora reaches monotonically exceed Medium across biomes.
 *  (b) Mobile (all 6 levels) and Desktop Minimal / Low / Medium presets remain strictly untouched.
 *  (c) Outer distance fade is smooth, monotonic, bounded in [0, 1], and finite with zero NaN or negative scales.
 *  (d) Zero `betaDefault` splits on vegetation reach parameters (channel parity #680).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { biomeFloraReach, defaultForChannel, mireFloraReach, params } from '../../shared/params'
import { obsidianFloraBudget, obsidianFloraReach } from '../../shared/obsidianFloraParams'
import { marsPebbleReach } from '../../shared/previewParams'
import { presetCell, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { badlandsFloraReach, badlandsFloraTriangles } from '../../src/world/terrain/badlandsFlora/params'
import { coniferHeroReach, coniferImpostorFar, coniferMidReach } from '../../src/world/terrain/conifers/coniferForest'
import { farGlowcaps, glowcaps } from '../../src/world/terrain/flora'
import { fireFloraCutoffs } from '../../src/world/terrain/fireFlora/FireFlora'
import { glacialFloraViewFor } from '../../src/world/terrain/glacialFlora/GlacialFlora'
import {
  COVER_LEVELS,
  DESKTOP_MAX_COVER_REACH,
  coverReach,
  desktopCoverGridN,
  plantTop,
} from '../../src/world/terrain/groundcover'
import {
  FLORA_OUTER_FADE_FRACTION,
  MIRE_PHONE_REACH,
  outerDistanceFade,
  resolvedBiomeReach,
  resolvedMireReach,
} from '../../src/world/terrain/mireFlora/reach'
import { desertPlantReach } from '../../src/world/terrain/biomeFlora/biomeFloraForest'
import { lodEdge } from '../../src/world/lod/lodTransitions'

const saved = params.snapshot('all')

afterEach(() => {
  params.applySnapshot(saved)
})

const cell = (id: string, level: QualityLevel, profile: 'desktop' | 'mobile') =>
  Number(presetCell(id, level, profile))

describe('desktop High / Cinematic / Ultra vegetation draw distances (#2108)', () => {
  it('monotonically extends vegetation and glowing flora reaches across Medium < High < Cinematic <= Ultra on desktop', () => {
    // Mire glowing flora: High (~360 to 420 m) < Cinematic (~550 to 650 m) < Ultra (~700 to 800 m)
    const mireMed = resolvedMireReach('desktop', 2, mireFloraReach.def.default)
    const mireHigh = resolvedMireReach('desktop', 3, mireFloraReach.def.default)
    const mireCin = resolvedMireReach('desktop', 4, mireFloraReach.def.default)
    const mireUltra = resolvedMireReach('desktop', 5, mireFloraReach.def.default)
    expect(mireMed).toBe(MIRE_PHONE_REACH)
    expect(mireHigh).toBeGreaterThanOrEqual(360)
    expect(mireHigh).toBeLessThanOrEqual(420)
    expect(mireCin).toBeGreaterThanOrEqual(550)
    expect(mireCin).toBeLessThanOrEqual(650)
    expect(mireUltra).toBeGreaterThanOrEqual(700)
    expect(mireUltra).toBeLessThanOrEqual(800)
    expect(mireMed).toBeLessThan(mireHigh)
    expect(mireHigh).toBeLessThan(mireCin)
    expect(mireCin).toBeLessThanOrEqual(mireUltra)

    // Preset rows across all biome reach parameters monotonically climb from Medium -> High -> Cinematic -> Ultra
    const reachParams = [
      'flora.mireReach',
      'flora.biomeReach',
      'cover.reach',
      'trees.coniferHeroReach',
      'trees.coniferMidReach',
      'flora.obsidianReach',
      'flora.obsidianBudget',
      'flora.badlandsReach',
      'flora.badlandsTriangles',
      'terrain.marsPebbleReach',
    ] as const

    for (const id of reachParams) {
      const med = cell(id, 2, 'desktop')
      const high = cell(id, 3, 'desktop')
      const cin = cell(id, 4, 'desktop')
      const ultra = cell(id, 5, 'desktop')
      expect(high, `${id}: High > Medium`).toBeGreaterThan(med)
      expect(cin, `${id}: Cinematic > High`).toBeGreaterThan(high)
      expect(ultra, `${id}: Ultra >= Cinematic`).toBeGreaterThanOrEqual(cin)
    }

    // Derived biome reach helpers expand smoothly from Medium -> High -> Cinematic -> Ultra on desktop
    const scaleMed = resolvedBiomeReach('desktop', 2, biomeFloraReach.def.default)
    const scaleHigh = resolvedBiomeReach('desktop', 3, biomeFloraReach.def.default)
    const scaleCin = resolvedBiomeReach('desktop', 4, biomeFloraReach.def.default)
    const scaleUltra = resolvedBiomeReach('desktop', 5, biomeFloraReach.def.default)
    expect(scaleMed).toBe(1)
    expect(scaleHigh).toBeGreaterThan(scaleMed)
    expect(scaleCin).toBeGreaterThan(scaleHigh)
    expect(scaleUltra).toBeGreaterThanOrEqual(scaleCin)

    // Desert, Glacial, Fire, and Conifer impostors respect desktop High/Cinematic/Ultra expansion
    expect(desertPlantReach(3000, false, scaleHigh)).toBeGreaterThan(desertPlantReach(3000, false, scaleMed))
    expect(desertPlantReach(3000, false, scaleCin)).toBeGreaterThan(desertPlantReach(3000, false, scaleHigh))
    expect(desertPlantReach(3000, false, scaleUltra)).toBeGreaterThanOrEqual(desertPlantReach(3000, false, scaleCin))

    expect(glacialFloraViewFor(false, 3000, scaleHigh).far).toBeGreaterThan(glacialFloraViewFor(false, 3000, scaleMed).far)
    expect(glacialFloraViewFor(false, 3000, scaleCin).far).toBeGreaterThan(glacialFloraViewFor(false, 3000, scaleHigh).far)
    expect(glacialFloraViewFor(false, 3000, scaleUltra).far).toBeGreaterThanOrEqual(glacialFloraViewFor(false, 3000, scaleCin).far)

    expect(fireFloraCutoffs(false, 900 * scaleHigh, scaleHigh).rosettes).toBeGreaterThan(fireFloraCutoffs(false, 900, 1).rosettes)
    expect(fireFloraCutoffs(false, 900 * scaleCin, scaleCin).rosettes).toBeGreaterThan(fireFloraCutoffs(false, 900 * scaleHigh, scaleHigh).rosettes)
    expect(coniferImpostorFar(false, 3000)).toBeGreaterThan(coniferImpostorFar(true, 3000))
    expect(coniferImpostorFar(true, 3000)).toBe(1600)
  })

  it('keeps mobile (all levels) and desktop Minimal / Low / Medium presets strictly unchanged', () => {
    const mobileExpected: Record<string, readonly number[]> = {
      'flora.mireReach': [160, 160, 160, 160, 160, 160],
      'flora.biomeReach': [1, 1, 1, 1, 1, 1],
      'cover.reach': [0, 0.35, 0.45, 0.55, 0.7, 1],
      'trees.coniferHeroReach': [0, 0, 0, 16, 20, 24],
      'trees.coniferMidReach': [40, 42, 42, 75, 90, 110],
      'flora.obsidianReach': [50, 60, 80, 110, 140, 170],
      'flora.obsidianBudget': [8000, 14000, 25000, 40000, 70000, 110000],
      'flora.badlandsReach': [0.45, 0.5, 0.6, 0.75, 0.9, 1],
      'flora.badlandsTriangles': [8000, 14000, 24000, 36000, 60000, 90000],
      'terrain.marsPebbleReach': [0, 0, 0, 0, 40, 50],
    }

    for (const [id, expected] of Object.entries(mobileExpected)) {
      for (let level = 0; level <= 5; level++) {
        expect(cell(id, level as QualityLevel, 'mobile'), `mobile ${id} L${level}`).toBe(expected[level])
      }
    }

    // Even without QualityController running, mobile helpers enforce exact untouched phone caps
    params.set(qualityProfile.def.id, 1)
    for (let level = 0; level <= 5; level++) {
      params.set(qualityLevel.def.id, level)
      expect(resolvedMireReach(), `mobile resolvedMireReach L${level}`).toBe(MIRE_PHONE_REACH)
      expect(resolvedBiomeReach(), `mobile resolvedBiomeReach L${level}`).toBe(1)
    }
    expect(desertPlantReach(2600, true)).toBe(320)
    expect(glacialFloraViewFor(true, 2600).far).toBe(184)
    expect(fireFloraCutoffs(true, 420).rosettes).toBe(40)

    // Desktop Minimal (0), Low (1), Medium (2) stay strictly unchanged
    const desktopLowMedExpected: Record<string, readonly [number, number, number]> = {
      'flora.mireReach': [160, 160, 160],
      'flora.biomeReach': [1, 1, 1],
      'cover.reach': [0, 0.45, 0.6],
      'trees.coniferHeroReach': [0, 16, 22],
      'trees.coniferMidReach': [60, 90, 110],
      'flora.obsidianReach': [60, 80, 110],
      'flora.obsidianBudget': [12000, 25000, 45000],
      'flora.badlandsReach': [0.5, 0.6, 0.8],
      'flora.badlandsTriangles': [12000, 18000, 45000],
      'terrain.marsPebbleReach': [0, 0, 30],
    }

    for (const [id, expected] of Object.entries(desktopLowMedExpected)) {
      for (const level of [0, 1, 2] as const) {
        expect(cell(id, level, 'desktop'), `desktop ${id} L${level}`).toBe(expected[level])
      }
    }

    // Groundcover grid expansion never activates when reach <= 1
    expect(desktopCoverGridN(176, 1)).toBe(176)
    expect(desktopCoverGridN(176, 0.6)).toBe(176)
    expect(desktopCoverGridN(176, DESKTOP_MAX_COVER_REACH)).toBeGreaterThan(176)
    expect(desktopCoverGridN(176, DESKTOP_MAX_COVER_REACH) % 8).toBe(0)
    expect(COVER_LEVELS[0].reach).toBe(0)
    expect(COVER_LEVELS[1].reach).toBe(0.45)
    expect(COVER_LEVELS[2].reach).toBe(0.6)
  })

  it('provides a cheap far-LOD glowcaps mesh matching full height for extended Mire groundcover', () => {
    const full = glowcaps()
    const far = farGlowcaps()
    try {
      expect(far.getAttribute('position').count).toBeLessThanOrEqual(full.getAttribute('position').count / 2)
      expect(Math.abs(plantTop(far) - plantTop(full))).toBeLessThan(0.05)
    } finally {
      full.dispose()
      far.dispose()
    }
  })

  it('computes smooth, monotonic, finite outer distance fades with zero NaN or negative values', () => {
    expect(FLORA_OUTER_FADE_FRACTION).toBeGreaterThanOrEqual(0.2)
    expect(FLORA_OUTER_FADE_FRACTION).toBeLessThanOrEqual(0.25)

    for (const reach of [160, 400, 620, 760]) {
      const fadeStart = reach * (1 - FLORA_OUTER_FADE_FRACTION)
      expect(outerDistanceFade(0, reach)).toBe(1)
      expect(outerDistanceFade(fadeStart, reach)).toBe(1)
      expect(outerDistanceFade(reach, reach)).toBe(0)
      expect(outerDistanceFade(reach * 1.25, reach)).toBe(0)

      let prev = 1
      let strictlyFallingSteps = 0
      for (let step = 0; step <= 100; step++) {
        const d = (reach * step) / 100
        const v = outerDistanceFade(d, reach)
        expect(Number.isFinite(v), `finite at d=${d}`).toBe(true)
        expect(v, `>= 0 at d=${d}`).toBeGreaterThanOrEqual(0)
        expect(v, `<= 1 at d=${d}`).toBeLessThanOrEqual(1)
        expect(v, `monotonic at d=${d}`).toBeLessThanOrEqual(prev + 1e-12)
        if (d > fadeStart && d < reach && v < prev) strictlyFallingSteps++
        // Smoothness: no abrupt jump across 1% distance increments
        expect(prev - v, `smooth step at d=${d}`).toBeLessThan(0.15)
        prev = v
      }
      expect(strictlyFallingSteps).toBeGreaterThan(15)

      // lodEdge also remains smooth, finite, and bounded over the extended reach
      for (let step = 0; step <= 20; step++) {
        const d = (reach * step) / 20
        const edge = lodEdge(d, reach, step)
        expect(Number.isFinite(edge)).toBe(true)
        expect(edge).toBeGreaterThanOrEqual(0)
        expect(edge).toBeLessThanOrEqual(1)
      }
    }

    // Defensive edge cases: NaN, negative distance, zero/negative/non-finite reach
    for (const [d, r] of [
      [Number.NaN, 400],
      [100, Number.NaN],
      [100, 0],
      [100, -50],
      [Number.POSITIVE_INFINITY, 400],
      [-10, 400],
      [100, Number.POSITIVE_INFINITY],
    ] as const) {
      const v = outerDistanceFade(d, r)
      expect(Number.isFinite(v), `edge case d=${d} r=${r}`).toBe(true)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
  })

  it('declares zero betaDefault splits on all vegetation reach parameters (#680)', () => {
    const defs = [
      mireFloraReach.def,
      biomeFloraReach.def,
      coverReach.def,
      coniferHeroReach.def,
      coniferMidReach.def,
      obsidianFloraReach.def,
      obsidianFloraBudget.def,
      badlandsFloraReach.def,
      badlandsFloraTriangles.def,
      marsPebbleReach.def,
    ]
    for (const def of defs) {
      expect('betaDefault' in def, `${def.id} must not set betaDefault`).toBe(false)
      expect(defaultForChannel(def, 'beta'), def.id).toBe(def.default)
      expect(defaultForChannel(def, 'production'), def.id).toBe(def.default)
    }
  })
})
