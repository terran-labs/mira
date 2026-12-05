import { describe, expect, it } from 'vitest'
import { SanctuaryVisit } from '../../src/world/terrain/sanctuaryVisit'

describe('monument sanctuary', () => {
  it('deals every phenomenon once and avoids a repeat between decks', () => {
    const visit = new SanctuaryVisit(() => 0.4)
    const effects: number[] = []
    for (let i = 0; i < 24; i++) {
      expect(visit.step(1, true, true, 1, -1)).toBe(true)
      effects.push(visit.effect)
      visit.step(30, true, true, 1, -1)
    }
    for (let i = 0; i < effects.length; i += 6) {
      expect(new Set(effects.slice(i, i + 6)).size).toBe(6)
      if (i) expect(effects[i]).not.toBe(effects[i - 1])
    }
  })

  it('requires uninterrupted dwell and releases the radiograph on exit', () => {
    const visit = new SanctuaryVisit()
    visit.step(4, true, true, 6, 2)
    visit.step(1, false, true, 6, 2)
    expect(visit.charge).toBe(0)
    expect(visit.step(6, true, false, 6, 2)).toBe(false)
    expect(visit.step(6, true, true, 6, 2)).toBe(true)
    visit.step(1, true, true, 6, 2)
    expect(visit.strength).toBe(1)
    visit.step(0.4, false, true, 6, 2)
    expect(visit.strength).toBeCloseTo(0.5)
    visit.step(0.4, false, true, 6, 2)
    expect(visit.effect).toBe(-1)
    expect(visit.strength).toBe(0)
  })
})
