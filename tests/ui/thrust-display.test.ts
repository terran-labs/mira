import { expect, it } from 'vitest'
import { buggyForwardHeld, thrustPercent } from '../../src/ui/inspector/FocusHud'

it('shows signed resolved thrust, including neutral flight thrust', () => {
  expect(thrustPercent(.5)).toBe('50%')
  expect(thrustPercent(1)).toBe('100%')
  expect(thrustPercent(-1)).toBe('-100%')
  expect(thrustPercent(0)).toBe('0%')
  expect(thrustPercent(NaN)).toBe('0%')
})

it('shows forward hold only while the driven buggy has its forward latch set', () => {
  expect(buggyForwardHeld({ kind: 'buggy', throttleLatchState: 1, zorbed: false })).toBe(true)
  expect(buggyForwardHeld({ kind: 'buggy-syn3h', throttleLatchState: 1, zorbed: false })).toBe(true)
  expect(buggyForwardHeld({ kind: 'buggy-classic', throttleLatchState: 1, zorbed: false })).toBe(true)
  // Manual throttle (even fully depressed), release and brake all leave the latch clear.
  expect(buggyForwardHeld({ kind: 'buggy', throttleLatchState: null, zorbed: false })).toBe(false)
  expect(buggyForwardHeld({ kind: 'buggy', throttleLatchState: 0, zorbed: false })).toBe(false)
  expect(buggyForwardHeld({ kind: 'buggy', throttleLatchState: 1, zorbed: true })).toBe(false)
  expect(buggyForwardHeld({ kind: 'jet', throttleLatchState: 1, zorbed: false })).toBe(false)
  expect(buggyForwardHeld(null)).toBe(false)
})
