/**
 * The frame-rate cap (gfx.frameCap, 4 December 2026). Bugs these catch: a capped device read as
 * a slow one and stepped down for frames it was told to hold; a cap the governor cannot see
 * through, so it never climbs under one; a phone starting uncapped, a desktop capped.
 */
import { describe, expect, it } from 'vitest'
import { GOVERNOR, QualityGovernor, RUNG_TIMING, defaultFrameCap, frameCapMs, FRAME_CAP_CHOICES } from '../../src/core/quality'

const VSYNC = 1000 / 60
function run(g: QualityGovernor, ms: number, frame: (g: QualityGovernor) => number) {
  const log = []
  for (let t = 0; t < ms;) { const f = frame(g); t += f; const c = g.sample(f); if (c) log.push(c) }
  return log
}

describe('frame-rate cap', () => {
  it('defaults to 60 everywhere and keeps Max (0) available as a player choice', () => {
    expect(defaultFrameCap('phone')).toBe(60); expect(defaultFrameCap('tablet')).toBe(60); expect(defaultFrameCap('desktop')).toBe(60)
    expect(FRAME_CAP_CHOICES).toContain(60); expect(FRAME_CAP_CHOICES).toContain(0)
    // The loop's threshold sits a tenth under the cap so an animation frame a hair early still draws.
    expect(frameCapMs(60)).toBeCloseTo(15); expect(frameCapMs(30)).toBeCloseTo(30); expect(frameCapMs(0)).toBe(0)
  })
  it('targets the cap: frames paced to a 30 fps cap are never slow, and count as headroom', () => {
    const g = new QualityGovernor({ level: 4, ceiling: 4, devicePixelRatio: 2, frameCap: 30, maxRatio: 1.5 })
    for (let i = 0; i < 240; i++) g.noteInterval(1000 / 120)
    expect(Math.round(1000 / g.targetMs)).toBe(30)
    expect(run(g, 120000, () => 1000 / 30 - 0.5)).toEqual([])
    // With headroom under the cap it still climbs: the rung above comes back after the usual wait.
    run(g, 20000, () => 50); expect(g.rung).toBeGreaterThan(g.startRung())
    const climbs = run(g, 120000, () => 1000 / 30 - 0.5).filter(c => c.reason === 'climb')
    expect(climbs.length).toBeGreaterThan(0)
  })
  it('on a 120 Hz display under a 60 cap, 60 fps is on target and headroom, not a fast display missing its rate', () => {
    const g = new QualityGovernor({ level: 3, devicePixelRatio: 2, frameCap: 60 })
    for (let i = 0; i < 240; i++) g.noteInterval(1000 / 120)
    expect(g.targetMs).toBeCloseTo(VSYNC)
    const log = run(g, 200000, () => VSYNC)
    expect(log.every(c => c.reason === 'climb' || c.reason === 'level-climb')).toBe(true)
    expect(log.length).toBeGreaterThan(0)
  })
  it('changing the cap restarts the evidence and retargets at once; the same cap is a no-op', () => {
    const g = new QualityGovernor({ level: 3, devicePixelRatio: 1 })
    expect(g.setFrameCap(0)).toBeNull()
    expect(g.setFrameCap(30)).toMatchObject({ reason: 'manual' })
    expect(Math.round(1000 / g.targetMs)).toBe(30)
    expect(g.setFrameCap(30)).toBeNull()
    expect(g.setFrameCap(0)).toMatchObject({ reason: 'manual' })
    expect(Math.round(1000 / g.targetMs)).toBe(60)
    expect(GOVERNOR.manualSettleMs).toBeGreaterThan(0); expect(RUNG_TIMING.resolution.shedMs).toBeGreaterThan(0)
  })
})
