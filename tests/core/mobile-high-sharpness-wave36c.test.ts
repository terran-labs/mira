/**
 * Wave 36C Mobile High sharpness-first base & boost ladder (#445):
 * - Mobile High (level 3) Auto starts at pixelRatio = 1.25 with full TAAU (0.85) + lite post (1).
 * - Below base: sheds post (1 -> 0) first while keeping 1.25 sharpness, then taauScale (0.85 -> 0.75 -> 0.65),
 *   then terrainRadius, then pixelRatio (1.0 -> 0.85 -> 0.80); recovery restores full 1.25 @ 0.85 sharpness
 *   BEFORE restoring lite post.
 * - Above base: boosts pixelRatio (1.25 -> 1.50) BEFORE expanding terrainRadius (32 -> 48).
 * - Warm thermalHeadroom (>= 0.90) holds cleanly at crisp 1.25 (instead of trapping at 1.0), while severe
 *   thermal (status >= 3) still drops a level and caps pixelRatio <= 1.0.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import {
  GOVERNOR,
  MOBILE_LEVELS,
  MOBILE_RESOLUTION_FLOOR,
  QualityGovernor,
  buildLadder,
  defaultMaxPixelRatio,
  presetTaauScale,
  qualityProfile,
} from '../../src/core/quality'

const VSYNC = 1000 / 60

beforeEach(() => params.set(qualityProfile.def.id, 1))
afterEach(() => params.set(qualityProfile.def.id, qualityProfile.def.default))

function run(g: QualityGovernor, ms: number, frameMs: number) {
  const changes = []
  for (let t = 0; t < ms; t += frameMs) {
    const c = g.sample(frameMs)
    if (c) changes.push(c)
  }
  return changes
}

describe('Mobile High sharpness-first base & ladder (Wave 36C, #445)', () => {
  it('starts Mobile High at pixelRatio 1.25 with lite post and 0.85 TAAU, leaving Medium light', () => {
    expect(MOBILE_LEVELS[2].pixelRatio).toBeLessThanOrEqual(1)
    expect(MOBILE_LEVELS[3].pixelRatio).toBe(1.25)

    const g = new QualityGovernor({
      level: 3,
      ceiling: 3,
      devicePixelRatio: 3,
      maxRatio: defaultMaxPixelRatio('phone'),
      terrainAuto: true,
      taauAuto: true,
    })
    g.setPostActive(true)
    expect(g.settings).toMatchObject({
      kind: 'base',
      pixelRatio: 1.25,
      post: 1,
      taauScale: presetTaauScale(3, 'mobile'),
      terrainRadius: 32,
    })
  })

  it('orders boost rungs pixelRatio (1.25 -> 1.50) BEFORE terrainRadius (32 -> 48) and sheds post before resolution', () => {
    const ladder = buildLadder(3, 3, true, null, 1.5, true, 'mobile', true)
    const base = ladder.findIndex(r => r.kind === 'base')
    expect(base).toBe(2)

    // Above base (climb order: base -> base-1 -> 0): sharpness boost first, terrain boost second.
    expect(ladder[base]).toMatchObject({ kind: 'base', pixelRatio: 1.25, post: 1, taauScale: 0.85, terrainRadius: 32 })
    expect(ladder[base - 1]).toMatchObject({ kind: 'resolution', pixelRatio: 1.5, post: 1, taauScale: 0.85, terrainRadius: 32 })
    expect(ladder[0]).toMatchObject({ kind: 'terrain', pixelRatio: 1.5, post: 1, taauScale: 0.85, terrainRadius: 48 })

    // Below base: post sheds first at 1.25, then taauScale 0.75 -> 0.65, then terrain, then pixelRatio down to 0.80.
    expect(ladder[base + 1]).toMatchObject({ kind: 'post', pixelRatio: 1.25, post: 0, taauScale: 0.85, terrainRadius: 32 })
    expect(ladder[base + 2]).toMatchObject({ kind: 'resolution', pixelRatio: 1.25, post: 0, taauScale: 0.75, terrainRadius: 32 })
    expect(ladder[base + 3]).toMatchObject({ kind: 'resolution', pixelRatio: 1.25, post: 0, taauScale: 0.65, terrainRadius: 32 })
    const lowPr = ladder.slice(base + 4).filter(r => r.pixelRatio < 1.25).map(r => r.pixelRatio)
    expect(lowPr).toEqual([1, 0.85, MOBILE_RESOLUTION_FLOOR])
  })

  it('restores full 1.25 @ 0.85 sharpness BEFORE restoring lite post, then boosts 1.25 -> 1.50 before terrain 32 -> 48', () => {
    const g = new QualityGovernor({
      level: 3,
      ceiling: 3,
      levelPinned: true,
      devicePixelRatio: 3,
      maxRatio: defaultMaxPixelRatio('phone'),
      terrainAuto: true,
      taauAuto: true,
    })
    g.setPostActive(true)

    // Shed down to floor (0.80 @ 0.65, post=0).
    run(g, 90_000, 35)
    expect(g.settings).toMatchObject({ pixelRatio: MOBILE_RESOLUTION_FLOOR, post: 0, taauScale: 0.65 })

    // Cool recovery: track every climb step all the way to rung 0.
    const climbs = run(g, 240_000, VSYNC / 2).filter(c => c.reason === 'climb')
    const fullSharpIdx = climbs.findIndex(c => c.settings.pixelRatio === 1.25 && c.settings.taauScale === 0.85 && c.settings.post === 0)
    const postRestoreIdx = climbs.findIndex(c => c.settings.post === 1)
    const prBoostIdx = climbs.findIndex(c => c.settings.pixelRatio === 1.5 && c.settings.terrainRadius === 32)
    const terrainBoostIdx = climbs.findIndex(c => c.settings.terrainRadius === 48)

    expect(fullSharpIdx).toBeGreaterThanOrEqual(0)
    expect(postRestoreIdx).toBeGreaterThan(fullSharpIdx)
    expect(prBoostIdx).toBeGreaterThan(postRestoreIdx)
    expect(terrainBoostIdx).toBeGreaterThan(prBoostIdx)
    expect(g.settings).toMatchObject({ pixelRatio: 1.5, post: 1, taauScale: 0.85, terrainRadius: 48 })
  })

  it('holds crisp 1.25 under warm thermalHeadroom >= 0.90 while preserving thermal >= 3 drop and <= 1.0 safety cap', () => {
    const g = new QualityGovernor({
      level: 3,
      ceiling: 3,
      devicePixelRatio: 3,
      maxRatio: defaultMaxPixelRatio('phone'),
      terrainAuto: true,
      taauAuto: true,
    })
    g.setPostActive(true)

    // Warm thermalHeadroom >= 0.90 right after startup compile: holds at crisp 1.25, blocks 1.50 boost.
    expect(g.noteThermalHeadroom(GOVERNOR.thermalHeadroomHoldAt)).toBeNull()
    run(g, 120_000, VSYNC / 2)
    expect(g.settings).toMatchObject({ pixelRatio: 1.25, post: 1, taauScale: 0.85, terrainRadius: 32 })
    expect(g.boosted).toBe(false)

    // Even at thermalHeadroom = 1.05, base (1.25) is NOT eased below base (only boosted rungs ease).
    expect(g.noteThermalHeadroom(1.05)).toBeNull()
    expect(g.settings.pixelRatio).toBe(1.25)

    // Severe thermal (status >= 3) still drops level 3 -> 2 and caps pixelRatio <= 1.0.
    const drop = g.noteThermal(GOVERNOR.thermalDropAt)
    expect(drop?.reason).toBe('thermal')
    expect(g.level).toBe(2)
    expect(g.settings.pixelRatio).toBeLessThanOrEqual(1)

    // Entry thermal safety cap at status 3+ still drops High -> Medium and caps <= 1.0.
    const hot = new QualityGovernor({
      level: 3,
      ceiling: 3,
      devicePixelRatio: 3,
      maxRatio: defaultMaxPixelRatio('phone'),
      taauAuto: true,
    })
    const entryDrop = hot.prepareEntryThermal(GOVERNOR.thermalDropAt)
    expect(entryDrop?.reason).toBe('thermal')
    expect(hot.level).toBe(2)
    expect(hot.settings.pixelRatio).toBeLessThanOrEqual(1)
  })
})
