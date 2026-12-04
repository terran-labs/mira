// The governor acting on a host's thermal status (core/thermal.ts). A warm device gets no level
// climbs; a severe status drops a level at once, one per step, and a hand-pinned level is never
// moved. Recovery is left to the frame-time rules once the status falls below the hold, so the
// usual climb waits are the hysteresis. Thresholds come from GOVERNOR.
import { describe, expect, it } from 'vitest'
import { GOVERNOR, QualityGovernor, type QualityLevel } from '../../src/core/quality'

const at = (level: QualityLevel, pinned = false) => new QualityGovernor({ level, auto: true, levelPinned: pinned, devicePixelRatio: 1, resolution: 1 })

it('holds level climbs while the device is warm and allows them again once it cools', () => {
  const g = at(2)
  expect(g.climbWaitMs()).not.toBeNull()
  expect(g.noteThermal(GOVERNOR.thermalHoldAt)).toBeNull()
  expect(g.climbWaitMs()).toBeNull()
  g.noteThermal(GOVERNOR.thermalHoldAt - 1)
  expect(g.climbWaitMs()).not.toBeNull()
})

it('drops one level per step into severe and above, keeping what the rung had shed', () => {
  const g = at(3)
  const change = g.noteThermal(GOVERNOR.thermalDropAt)
  expect(change?.reason).toBe('thermal')
  expect(g.level).toBe(2)
  expect(g.thermalDrops).toBe(1)
  // The same status again is not new evidence.
  expect(g.noteThermal(GOVERNOR.thermalDropAt)).toBeNull()
  expect(g.level).toBe(2)
  // A further step drops again; cooling back drops nothing and frees the climb.
  expect(g.noteThermal(GOVERNOR.thermalDropAt + 1)?.level).toBe(1)
  expect(g.noteThermal(0)).toBeNull()
  expect(g.level).toBe(1)
  expect(g.climbWaitMs()).not.toBeNull()
})

it('never moves a hand-pinned level, a level 0, or a governor with automation off', () => {
  expect(at(3, true).noteThermal(GOVERNOR.thermalDropAt + 2)).toBeNull()
  expect(at(0).noteThermal(GOVERNOR.thermalDropAt + 2)).toBeNull()
  const off = at(3); off.setAuto(false)
  expect(off.noteThermal(GOVERNOR.thermalDropAt + 2)).toBeNull()
  expect(off.level).toBe(3)
})

it('caps entry level and render scale before world entry when already at thermal status 3+', () => {
  const hot = new QualityGovernor({ level: 3, auto: true, levelPinned: false, devicePixelRatio: 2, maxRatio: 1.5 })
  expect(hot.settings.pixelRatio).toBe(1.25)
  const drop3 = hot.prepareEntryThermal(GOVERNOR.thermalDropAt)
  expect(drop3?.reason).toBe('thermal')
  expect(hot.level).toBe(2)
  expect(hot.settings.pixelRatio).toBeLessThanOrEqual(1)
  // At status 4+, drop further to Low and scale <= 0.85
  const drop4 = hot.prepareEntryThermal(GOVERNOR.thermalDropAt + 1)
  expect(drop4?.reason).toBe('thermal')
  expect(hot.level).toBe(1)
  expect(hot.settings.pixelRatio).toBeLessThanOrEqual(0.85)
  // Pinned levels stay untouched
  const pinned = new QualityGovernor({ level: 3, auto: true, levelPinned: true, devicePixelRatio: 2, maxRatio: 1.5 })
  expect(pinned.prepareEntryThermal(GOVERNOR.thermalDropAt + 1)).toBeNull()
  expect(pinned.level).toBe(3)
})

describe('the thermal line in the panel and the report (4 December 2026)', () => {
  it('names the status, carries the headroom, and says so plainly where no host reports one', async () => {
    const { thermalText, THERMAL_NAMES } = await import('../../src/core/thermal')
    expect(THERMAL_NAMES).toHaveLength(7)
    expect(thermalText(null)).toBe('Not reported by this browser')
    expect(thermalText(2, NaN)).toBe('moderate (2)')
    expect(thermalText(3, 1.12)).toBe('severe (3), headroom 1.12')
    expect(thermalText(9, 0.5)).toBe('shutdown (9), headroom 0.50')
  })
})
