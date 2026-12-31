import { afterEach, expect, it } from 'vitest'
import {
  SNOW_INDENT_HALF_SPAN, SNOW_INDENT_SLOTS_PER_CELL, recordSnowIndent,
  resetSnowIndents, sampleSnowIndentAt, setSnowIndentClock, snowTrackRefillRate, syncSnowIndents,
} from '../../src/world/terrain/snowIndents'
import { PRESSED_SNOW } from '../../src/vehicles/effects/treads'

afterEach(resetSnowIndents)

function roll(ax: number, az: number, bx: number, bz: number) {
  return recordSnowIndent(ax, az, bx, bz, 0.17, 0.9, PRESSED_SNOW.life, 0)
}

it('repeated crossings saturate without a transverse dam or a normal flip', () => {
  roll(-2, 0, 2, 0)
  syncSnowIndents(0, 0)
  const single = sampleSnowIndentAt(0, 0)
  for (let i = 0; i < 6; i++) {
    roll(0, -2, 0, 2)
    roll(-2, 0, 2, 0)
  }
  syncSnowIndents(0, 0)
  expect(sampleSnowIndentAt(0, 0)).toEqual(single)
  for (let k = -22; k <= 22; k++) {
    const x = k / 100
    const a = sampleSnowIndentAt(x, x - 0.0001)
    const b = sampleSnowIndentAt(x, x + 0.0001)
    expect(a.bowl).toBeLessThanOrEqual(single.bowl)
    expect(Math.hypot(a.dhdx - b.dhdx, a.dhdz - b.dhdz)).toBeLessThan(0.02)
  }
})

it('never drops half a capsule at a saturated cell boundary', () => {
  roll(-1, 0.4, 1, 0.4)
  for (let i = 0; i < SNOW_INDENT_SLOTS_PER_CELL; i++) roll(0.6, 1, 1, 1)
  syncSnowIndents(0, 0)
  expect(sampleSnowIndentAt(-0.001, 0.4)).toEqual(sampleSnowIndentAt(0.001, 0.4))
  expect(sampleSnowIndentAt(0.8, 1).bowl).toBeGreaterThan(0)
})

it('fades to zero smoothly before a capsule leaves the window', () => {
  const edge = SNOW_INDENT_HALF_SPAN
  roll(edge - 2, 0, edge + 1, 0)
  syncSnowIndents(0, 0)
  const inner = sampleSnowIndentAt(edge - 1, 0)
  const mid = sampleSnowIndentAt(edge - 0.5, 0)
  expect(mid.bowl).toBeGreaterThan(0)
  expect(mid.bowl).toBeLessThan(inner.bowl)
  expect(sampleSnowIndentAt(edge - 0.001, 0).bowl).toBeLessThan(0.0001)
  expect(sampleSnowIndentAt(edge, 0).bowl).toBe(0)
})

it('keeps the first winding trail through 20 seconds of four wheels in a storm, then fills it', () => {
  roll(-1, 0, 1, 0)
  for (let i = 0; i < 800; i++) {
    const a = i * 0.1
    roll(9 * Math.cos(a), 9 * Math.sin(a), 9 * Math.cos(a + 0.1), 9 * Math.sin(a + 0.1))
  }
  setSnowIndentClock(20 * snowTrackRefillRate(1, 1))
  syncSnowIndents(0, 0)
  expect(sampleSnowIndentAt(0, 0).bowl).toBeGreaterThan(0.4)
  setSnowIndentClock(PRESSED_SNOW.life)
  expect(syncSnowIndents(0, 0)).toBe(0)
})
