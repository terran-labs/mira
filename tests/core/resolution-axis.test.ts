/**
 * Resolution as its own axis (4 December 2026): the governor sets the render scale by itself,
 * whatever the level. Bugs these catch: a level dragging resolution with it, a phone climbing to
 * a scale it cannot pay, the first frame drawn at the top of the axis instead of the level's
 * start, and a level change throwing away a resolution already found.
 */
import { describe, expect, it } from 'vitest'
import { LEVELS, QualityGovernor, RESOLUTION_LADDER, buildLadder, defaultMaxPixelRatio, startRatio, topRatio, type QualityLevel } from '../../src/core/quality'

const VSYNC = 1000 / 60
const ALL = [0, 1, 2, 3, 4, 5] as QualityLevel[]
function run(g: QualityGovernor, ms: number, frame: (g: QualityGovernor) => number) {
  const log = []
  for (let t = 0; t < ms;) { const f = frame(g); t += f; const c = g.sample(f); if (c) log.push(c) }
  return log
}

describe('the resolution axis', () => {
  it('is the same ladder of ratios for every level, below the display or the automatic ceiling', () => {
    for (const dpr of [1, 2, 3]) for (const max of [1.5, 2]) {
      const ratios = ALL.map(level => buildLadder(level, dpr, false, null, max).map(r => r.pixelRatio))
      for (const r of ratios) expect(r).toEqual(ratios[0])
      expect(ratios[0][0]).toBe(Math.min(dpr, max))
      expect(ratios[0].slice(1)).toEqual(RESOLUTION_LADDER.filter(r => r < Math.min(dpr, max)))
      expect(ratios[0].every(r => r <= dpr)).toBe(true)
    }
    expect(topRatio(2.6, null, 1.5)).toBe(1.5); expect(topRatio(1, null, 2)).toBe(1); expect(topRatio(2, 0.75, 2)).toBe(1.5)
  })
  it('starts every level at its own ratio, the post budget full, and nowhere above the top in force', () => {
    for (const level of ALL) for (const dpr of [1, 2, 3]) {
      const g = new QualityGovernor({ level, devicePixelRatio: dpr, maxRatio: 2 })
      expect(g.settings.pixelRatio).toBe(Math.min(dpr, 2, LEVELS[level].pixelRatio))
      expect(g.settings.pixelRatio).toBe(startRatio(level, dpr, null, 2))
      expect(g.settings.post).toBe(0); expect(g.easing).toBe(false); expect(g.boosted).toBe(false)
    }
    // Phones and tablets stop at 1.5; desktops at 2.
    expect(defaultMaxPixelRatio('phone')).toBe(1.5); expect(defaultMaxPixelRatio('desktop')).toBe(2)
  })
  it('climbs resolution above the level\'s ratio with headroom, up to the ceiling, and never past the display', () => {
    const g = new QualityGovernor({ level: 2, ceiling: 2, devicePixelRatio: 3, maxRatio: 1.5 })
    expect(g.settings.pixelRatio).toBe(1)
    run(g, 300000, () => VSYNC / 2)
    expect(g.settings.pixelRatio).toBe(1.5); expect(g.level).toBe(2); expect(g.boosted).toBe(true); expect(g.rung).toBe(0)
    const low = new QualityGovernor({ level: 2, ceiling: 2, devicePixelRatio: 1, maxRatio: 2 })
    run(low, 300000, () => VSYNC / 2)
    expect(low.settings.pixelRatio).toBe(1)
  })
  it('keeps the resolution it found across a level drop and a level climb', () => {
    const g = new QualityGovernor({ level: 4, devicePixelRatio: 2, maxRatio: 2 })
    // Too slow for Cinematic at any resolution it tries, until it gives the level up: the drop keeps the ratio it reached.
    const log = run(g, 60000, () => 40)
    const drop = log.find(c => c.reason === 'level-drop')!
    const before = log[log.indexOf(drop) - 1]
    expect(drop.settings.pixelRatio).toBe(before.settings.pixelRatio)
    // Headroom from here: the ratio climbs back along the axis before the level, and the level climb lands at the same ratio.
    const up = new QualityGovernor({ level: 3, devicePixelRatio: 1, maxRatio: 2 })
    const climbs = run(up, 400000, () => VSYNC)
    const levelClimb = climbs.find(c => c.reason === 'level-climb')!
    expect(levelClimb).toBeDefined()
    expect(levelClimb.settings.pixelRatio).toBe(climbs[climbs.indexOf(levelClimb) - 1]?.settings.pixelRatio ?? 1)
  })
  it('lets the player\'s render resolution replace the top, and Auto returns to the level\'s start', () => {
    const g = new QualityGovernor({ level: 3, ceiling: 3, devicePixelRatio: 2, maxRatio: 2, resolution: 0.6 })
    expect(g.settings.pixelRatio).toBe(1.2)
    run(g, 300000, () => VSYNC / 2)
    expect(g.settings.pixelRatio).toBe(1.2)
    g.setResolution(null)
    expect(g.settings.pixelRatio).toBe(LEVELS[3].pixelRatio)
  })
  it('a lower automatic ceiling takes effect without a jump, and a higher one opens the axis', () => {
    const g = new QualityGovernor({ level: 4, devicePixelRatio: 2, maxRatio: 2 })
    expect(g.settings.pixelRatio).toBe(1.5)
    expect(g.setMaxRatio(1.25)).toMatchObject({ reason: 'manual' })
    expect(g.settings.pixelRatio).toBe(1.25)
    expect(g.setMaxRatio(1.25)).toBeNull()
    g.setMaxRatio(2); expect(g.settings.pixelRatio).toBe(1.25)
    run(g, 300000, () => VSYNC / 2); expect(g.settings.pixelRatio).toBe(2)
  })
})
