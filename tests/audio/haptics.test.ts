// Landing haptics (#851). The bugs these would catch: a crash on a browser with no
// navigator.vibrate (every iPhone), a buzz that never stops on a bouncing landing, and a
// vibration the player switched off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { HAPTIC_GAP_MS, HAPTIC_HARDER, HAPTIC_LANDING, HAPTIC_MS, HAPTIC_SKIP_MS, HAPTIC_WATER, feelWater, hapticPulse, landingFeel, resetHaptics, vibrateOnImpact } from '../../src/audio/haptics'

describe('landing haptics', () => {
  let vibrate: ReturnType<typeof vi.fn>
  beforeEach(() => { resetHaptics(); params.set(vibrateOnImpact.def.id, true); vibrate = vi.fn(() => true); vi.stubGlobal('navigator', { vibrate }) })
  afterEach(() => { vi.unstubAllGlobals() })

  it('does nothing, and does not throw, where the browser cannot vibrate', () => {
    vi.stubGlobal('navigator', {})
    expect(hapticPulse(1, 0)).toBe(false)
  })
  it('stays silent when the player turned it off', () => {
    params.set(vibrateOnImpact.def.id, false)
    expect(hapticPulse(1, 0)).toBe(false)
    expect(vibrate).not.toHaveBeenCalled()
  })
  it('feels a row of bounces once, then again after the gap', () => {
    expect(hapticPulse(1, 1000)).toBe(true)
    expect(hapticPulse(1, 1000 + HAPTIC_GAP_MS - 1)).toBe(false)
    expect(hapticPulse(1, 1000 + HAPTIC_GAP_MS)).toBe(true)
    expect(vibrate).toHaveBeenCalledTimes(2)
  })
  it('keeps every pulse a thump, never a buzz', () => {
    hapticPulse(0.01, 0); hapticPulse(50, 10_000)
    for (const [ms] of vibrate.mock.calls) { expect(ms).toBeGreaterThanOrEqual(HAPTIC_MS[0]); expect(ms).toBeLessThanOrEqual(HAPTIC_MS[1]) }
  })
  it('ignores a soft landing and a broken reading', () => {
    expect(landingFeel(HAPTIC_LANDING[0])).toBe(0)
    expect(landingFeel(NaN)).toBe(0)
    expect(landingFeel(HAPTIC_LANDING[1] * 3)).toBe(1)
    expect(hapticPulse(landingFeel(HAPTIC_LANDING[0] - 1), 0)).toBe(false)
  })
  it('creeps into water unfelt, and feels a plunge once however long it stays in', () => {
    expect(feelWater(HAPTIC_WATER[0], 0)).toBe(false)
    expect(feelWater(HAPTIC_WATER[1], 5000)).toBe(true)
    for (let ms = 5017; ms < 9000; ms += 17) feelWater(0, ms)
    expect(vibrate).toHaveBeenCalledTimes(1)
  })
  it('feels a row of skips across a lake once', () => {
    for (let skip = 0; skip < 8; skip++) feelWater(HAPTIC_WATER[1], skip * (HAPTIC_SKIP_MS - 100))
    expect(vibrate).toHaveBeenCalledTimes(1)
  })
  // Seen on a real phone: wheels brushed the beach at 6.4 m/s, the buggy hit the lake at 24 m/s
  // 169 ms later, and only the brush was felt.
  it('does not let a light touch hide the hard one right behind it', () => {
    expect(hapticPulse(landingFeel(6.4), 1000)).toBe(true)
    expect(feelWater(HAPTIC_WATER[1], 1169)).toBe(true)
    const [[brush], [plunge]] = vibrate.mock.calls
    expect(plunge).toBeGreaterThan(brush)
    // A gentle first hop, then the plunge, inside one crossing.
    expect(feelWater(HAPTIC_WATER[0] + 2, 9000)).toBe(true)
    expect(feelWater(HAPTIC_WATER[1], 9600)).toBe(true)
  })
  // Bug caught: the exception above turning a tumble or a choppy crossing back into a buzz.
  it('still gives few pulses however the blows are ordered', () => {
    for (let ms = 0; ms < HAPTIC_GAP_MS; ms += 20) hapticPulse(ms / HAPTIC_GAP_MS, 1000 + ms)
    expect(vibrate.mock.calls.length).toBeLessThanOrEqual(Math.ceil(1 / HAPTIC_HARDER))
  })
})
