/**
 * Auto must not sharpen a level past its own resolution at the cost of the next level's frame
 * rate (#1001, an experiment behind gfx.boostHoldsTarget).
 *
 * The bug this guards against: a phone falls to Low for missing 60 frames a second, Low aims at
 * 30, so 40 counts as room to spare and is spent on resolution until the game is less smooth than
 * the level it left. The opposite bug matters as much: a phone that can only manage Low at 35 must
 * still get there from Minimal, and a phone with real room must still get its sharper picture.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { boostHoldsTarget, LEVELS, QualityGovernor, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { params } from '../../shared/params'

const VSYNC = 1000 / 60
/** A phone whose GPU time is a fixed cost for the level and a cost per rendered pixel, on a 60 Hz screen. */
interface Phone { fixed(level: number): number; perPixel: number }
/**
 * Fitted to the two Pixel 11 Pro drives of 24 December 2026: about 11 ms at Low's 0.85 and about
 * 21 to 25 ms at 1.5. Medium costs more than a 60 Hz frame at any resolution it can fall to.
 */
const PIXEL: Phone = { fixed: level => level >= 2 ? 16 : 5.5, perPixel: 7.5 }
/** Misses 60 on every level, and makes 30 on Low and Minimal. */
const WEAK: Phone = { fixed: () => 19, perPixel: 3 }
const STRONG: Phone = { fixed: () => 3, perPixel: 2 }

function drive(phone: Phone, level: QualityLevel, minutes: number) {
  const g = new QualityGovernor({ level, devicePixelRatio: 2.6, maxRatio: 1.5, auto: true })
  const last: number[] = []
  let t = 0
  while (t < minutes * 60000) {
    const ms = Math.max(VSYNC, phone.fixed(g.level) + phone.perPixel * g.settings.pixelRatio ** 2)
    g.sample(ms); t += ms
    if (t > (minutes - 3) * 60000) last.push(ms)
  }
  last.sort((a, b) => a - b)
  return { g, median: last[last.length >> 1], p95: last[Math.floor(last.length * 0.95)] }
}

describe('sharpening past a level must keep the next level\'s frame rate', () => {
  beforeEach(() => { params.set(qualityProfile.def.id, 1); params.set(boostHoldsTarget.def.id, true) })
  afterEach(() => { params.set(qualityProfile.def.id, qualityProfile.def.default); params.set(boostHoldsTarget.def.id, boostHoldsTarget.def.default) })

  it('is off by default', () => { expect(boostHoldsTarget.def.default).toBe(false) })

  it('keeps a phone that fell from Medium smooth on Low, where it gave up frames for resolution before', () => {
    params.set(boostHoldsTarget.def.id, false)
    const before = drive(PIXEL, 2, 10)
    // The control: without the switch this phone shows the fault, or the test proves nothing.
    expect(before.g.level).toBe(1)
    expect(before.median).toBeGreaterThan(VSYNC * 1.25)

    params.set(boostHoldsTarget.def.id, true)
    const after = drive(PIXEL, 2, 10)
    expect(after.g.level).toBe(1)
    expect(after.median).toBeLessThanOrEqual(VSYNC * 1.1)
    expect(after.g.settings.pixelRatio).toBeGreaterThanOrEqual(after.g.ladder[after.g.startRung()].pixelRatio)
  })

  it('still lets a phone that cannot reach 60 climb from Minimal to Low', () => {
    expect(LEVELS[1].targetFps).toBe(LEVELS[0].targetFps)
    expect(drive(WEAK, 0, 10).g.level).toBe(1)
  })

  it('never shrinks a phone below the level\'s own resolution in chase of the next level\'s frame rate', () => {
    const { g } = drive(WEAK, 1, 10)
    expect(g.level).toBe(1)
    expect(g.rung).toBeLessThanOrEqual(g.startRung())
  })

  it('still sharpens and climbs a phone with room to spare', () => {
    expect(drive(STRONG, 1, 10).g.level).toBeGreaterThan(1)
  })
})
