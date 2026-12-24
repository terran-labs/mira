// Landing haptics (#851). The bugs these would catch: a crash on a browser with no
// navigator.vibrate (every iPhone), a buzz that never stops on a bouncing landing, and a
// vibration the player switched off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { hapticsWhenSilenced, GRAPPLE_FEEL, HAPTIC_GAP_MS, HAPTIC_LANDING, HAPTIC_MS, grappleCatchPulse, hapticPulse, landingFeel, nativeHaptics, resetHaptics, vibrateOnImpact } from '../../src/audio/haptics'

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
})

// Haptics in Mira's own apps (#874). The bugs these would catch: the experiment changing anything
// while it is off, an iPhone (no navigator.vibrate) staying silent with it on, both the app and
// the browser buzzing for one landing, and the app's pulse escaping the pause between pulses or
// the player's own off switch.
describe('haptics in the Mira app', () => {
  let vibrate: ReturnType<typeof vi.fn>, haptic: ReturnType<typeof vi.fn>
  beforeEach(() => {
    resetHaptics(); params.set(vibrateOnImpact.def.id, true); params.set(nativeHaptics.def.id, true)
    vibrate = vi.fn(() => true); haptic = vi.fn()
    vi.stubGlobal('navigator', { vibrate }); vi.stubGlobal('MiraNative', { haptic })
  })
  afterEach(() => { vi.unstubAllGlobals(); params.set(nativeHaptics.def.id, false) })

  it('is off by default and then changes nothing: the browser pulse, no app pulse, no grapple', () => {
    expect(nativeHaptics.def.default).toBe(false)
    params.set(nativeHaptics.def.id, false)
    expect(hapticPulse(1, 0)).toBe(true)
    expect(grappleCatchPulse()).toBe(false)
    expect(vibrate).toHaveBeenCalledTimes(1)
    expect(haptic).not.toHaveBeenCalled()
  })
  it('sends the pulse to the app with its strength, and not to the browser as well', () => {
    expect(hapticPulse(0.6, 0)).toBe(true)
    expect(haptic).toHaveBeenCalledWith(0.6, false)
    expect(vibrate).not.toHaveBeenCalled()
  })
  // The bug this would catch: a game thumping on a phone its owner silenced without being asked to.
  it('tells the app to stay still on a silenced phone unless the player chose otherwise', () => {
    expect(hapticsWhenSilenced.def.default).toBe(false)
    expect(hapticPulse(1, 0)).toBe(true)
    expect(haptic).toHaveBeenLastCalledWith(1, false)
    params.set(hapticsWhenSilenced.def.id, true)
    expect(hapticPulse(1, 10_000)).toBe(true)
    expect(haptic).toHaveBeenLastCalledWith(1, true)
    params.set(hapticsWhenSilenced.def.id, false)
  })
  it('is felt on an iPhone, where the browser cannot vibrate at all', () => {
    vi.stubGlobal('navigator', {})
    expect(hapticPulse(7, 0)).toBe(true)
    expect(haptic).toHaveBeenCalledWith(1, false)
  })
  it('keeps the gap between pulses and the off switch', () => {
    expect(hapticPulse(1, 1000)).toBe(true)
    expect(hapticPulse(1, 1000 + HAPTIC_GAP_MS - 1)).toBe(false)
    params.set(vibrateOnImpact.def.id, false)
    expect(hapticPulse(1, 9000)).toBe(false)
    expect(haptic).toHaveBeenCalledTimes(1)
  })
  it('falls back to the browser in an app without haptics, and survives an app that throws', () => {
    vi.stubGlobal('MiraNative', { version: () => 'mira-android 1' })
    expect(hapticPulse(1, 0)).toBe(true)
    expect(vibrate).toHaveBeenCalledTimes(1)
    vi.stubGlobal('MiraNative', { haptic: () => { throw new Error('bridge gone') } })
    expect(hapticPulse(1, 10_000)).toBe(false)
  })
  it('feels the grapple catch as a firm tap', () => {
    expect(grappleCatchPulse()).toBe(true)
    expect(haptic).toHaveBeenCalledWith(GRAPPLE_FEEL, false)
  })
})
