/**
 * Unit tests for 4+ finger simultaneous tap and quick middle-click Pause Mode activation (#481).
 */
import { describe, expect, it, vi } from 'vitest'
import {
  MIDDLE_CLICK_MAX_MS, MIDDLE_CLICK_MAX_PX, PAUSE_VEIL_GUARD_MS, TOUCH_CHORD_WINDOW_MS,
  TOUCH_PAUSE_MIN_FINGERS, PauseGestureTracker, type TouchSample,
} from '../../src/ui/pauseGesture'

function makeTracker(initial = { canPause: true, isPaused: false }) {
  const state = { ...initial }
  const onPause = vi.fn(() => { state.isPaused = true; state.canPause = false })
  const onTouchCancel = vi.fn()
  const tracker = new PauseGestureTracker({
    canPause: () => state.canPause,
    isPaused: () => state.isPaused,
    onPause,
    onTouchCancel,
  })
  return { tracker, state, onPause, onTouchCancel }
}

describe('PauseGestureTracker (#481)', () => {
  it('requires at least 4 simultaneous touches and ignores a 3-finger tap even on open canvas', () => {
    expect(TOUCH_PAUSE_MIN_FINGERS).toBe(4)
    const { tracker, onPause, onTouchCancel } = makeTracker()
    const t1: TouchSample = { id: 1, onControl: false }
    const t2: TouchSample = { id: 2, onControl: false }
    const t3: TouchSample = { id: 3, onControl: false }

    expect(tracker.onTouchStart([t1], [t1], 1000)).toBe(false)
    expect(tracker.onTouchStart([t1, t2], [t2], 1030)).toBe(false)
    expect(tracker.onTouchStart([t1, t2, t3], [t3], 1060)).toBe(false)
    expect(onPause).not.toHaveBeenCalled()
    expect(onTouchCancel).not.toHaveBeenCalled()
  })

  it('activates pause immediately on a 4-finger simultaneous tap and cancels stray touch controls', () => {
    const { tracker, onPause, onTouchCancel } = makeTracker()
    const t1: TouchSample = { id: 1, onControl: false }
    const t2: TouchSample = { id: 2, onControl: false }
    const t3: TouchSample = { id: 3, onControl: true }
    const t4: TouchSample = { id: 4, onControl: false }

    expect(tracker.onTouchStart([t1], [t1], 1000)).toBe(false)
    expect(tracker.onTouchStart([t1, t2], [t2], 1030)).toBe(false)
    expect(tracker.onTouchStart([t1, t2, t3], [t3], 1080)).toBe(false)
    expect(tracker.onTouchStart([t1, t2, t3, t4], [t4], 1120)).toBe(true)

    expect(onPause).toHaveBeenCalledTimes(1)
    expect(onTouchCancel).toHaveBeenCalledTimes(1)
    // Lifting the 4 fingers must not immediately resume on .pause-veil.
    tracker.onTouchEnd([1, 2], 1150)
    tracker.onTouchEnd([], 1170)
    expect(tracker.shouldIgnoreVeilClick(1220)).toBe(true)
    expect(tracker.shouldIgnoreVeilClick(1170 + PAUSE_VEIL_GUARD_MS + 10)).toBe(false)
  })

  it('activates pause on a 5-finger simultaneous tap without double-firing', () => {
    const { tracker, onPause } = makeTracker()
    const touches: TouchSample[] = [
      { id: 1, onControl: false },
      { id: 2, onControl: false },
      { id: 3, onControl: false },
      { id: 4, onControl: false },
      { id: 5, onControl: false },
    ]
    expect(tracker.onTouchStart(touches, touches, 2000)).toBe(true)
    expect(onPause).toHaveBeenCalledTimes(1)
  })

  it('does NOT pause when 3 fingers are held (> 250 ms) and a 4th delayed HUD button is tapped', () => {
    const { tracker, onPause } = makeTracker()
    const drive: TouchSample = { id: 1, onControl: false }
    const aim: TouchSample = { id: 2, onControl: false }
    const look: TouchSample = { id: 3, onControl: false }
    const hudBtn: TouchSample = { id: 4, onControl: true }

    expect(tracker.onTouchStart([drive], [drive], 1000)).toBe(false)
    expect(tracker.onTouchStart([drive, aim], [aim], 1040)).toBe(false)
    expect(tracker.onTouchStart([drive, aim, look], [look], 1080)).toBe(false)
    // 500 ms later while driving with 3 fingers, tap Jump/Boost/Brake HUD button: must NOT pause!
    expect(tracker.onTouchStart([drive, aim, look, hudBtn], [hudBtn], 1080 + TOUCH_CHORD_WINDOW_MS + 250)).toBe(false)
    expect(onPause).not.toHaveBeenCalled()
  })

  it('does not pause on 3 staggered open-canvas touches, and activates once 4 simultaneous fingers rest on open canvas', () => {
    const { tracker, onPause } = makeTracker()
    const a: TouchSample = { id: 1, onControl: false }
    const b: TouchSample = { id: 2, onControl: false }
    const c: TouchSample = { id: 3, onControl: false }
    const d: TouchSample = { id: 4, onControl: false }

    expect(tracker.onTouchStart([a], [a], 1000)).toBe(false)
    expect(tracker.onTouchStart([a, b], [b], 1500)).toBe(false)
    expect(tracker.onTouchStart([a, b, c], [c], 2000)).toBe(false)
    expect(onPause).not.toHaveBeenCalled()
    expect(tracker.onTouchStart([a, b, c, d], [d], 2500)).toBe(true)
    expect(onPause).toHaveBeenCalledTimes(1)
  })

  it('never unpauses on 3-finger or 4-finger tap when already paused, and never pauses in lobby/menu/modals', () => {
    // Already paused: 3-finger and 4-finger taps do not fire onPause and guard .pause-veil against screenshot lifts.
    const paused = makeTracker({ canPause: false, isPaused: true })
    const three: TouchSample[] = [
      { id: 1, onControl: false },
      { id: 2, onControl: false },
      { id: 3, onControl: false },
    ]
    const four: TouchSample[] = [...three, { id: 4, onControl: false }]
    expect(paused.tracker.onTouchStart(three, three, 4500)).toBe(false)
    expect(paused.tracker.onTouchStart(four, four, 5000)).toBe(false)
    expect(paused.onPause).not.toHaveBeenCalled()
    expect(paused.tracker.shouldIgnoreVeilClick(5100)).toBe(true)

    // In lobby/menu or blocking modal (canPause = false, isPaused = false): never pauses.
    const lobby = makeTracker({ canPause: false, isPaused: false })
    expect(lobby.tracker.onTouchStart(four, four, 6000)).toBe(false)
    expect(lobby.onPause).not.toHaveBeenCalled()
  })

  it('activates pause on quick middle-click (<= 6 px, <= 350 ms) including pointer-locked, and preserves middle-drag orbit', () => {
    // 1. Quick unlocked middle-click -> pauses.
    const a = makeTracker()
    expect(a.tracker.onMiddleDown(1, 500, 400, 1000, false, false)).toBe(true)
    a.tracker.onMiddleMove(1, 503, 402, 3, 2, false)
    expect(a.tracker.onMiddleUp(1, 503, 402, 1120)).toBe(true)
    expect(a.onPause).toHaveBeenCalledTimes(1)

    // 2. Quick pointer-locked middle-click -> pauses.
    const b = makeTracker()
    expect(b.tracker.onMiddleDown(2, 0, 0, 2000, false, true)).toBe(true)
    b.tracker.onMiddleMove(2, 0, 0, 2, -1, true)
    expect(b.tracker.onMiddleUp(2, 0, 0, 2100)).toBe(true)
    expect(b.onPause).toHaveBeenCalledTimes(1)

    // 3. Middle-button drag orbit (> 6 px) -> does NOT pause (even if returned to start point!).
    const c = makeTracker()
    expect(c.tracker.onMiddleDown(3, 500, 400, 3000, false, false)).toBe(true)
    c.tracker.onMiddleMove(3, 500 + MIDDLE_CLICK_MAX_PX + 10, 400, 16, 0, false)
    c.tracker.onMiddleMove(3, 500, 400, -16, 0, false)
    expect(c.tracker.onMiddleUp(3, 500, 400, 3150)).toBe(false)
    expect(c.onPause).not.toHaveBeenCalled()

    // 4. Pointer-locked middle-drag (> 6 px via movementX) -> does NOT pause.
    const d = makeTracker()
    expect(d.tracker.onMiddleDown(4, 0, 0, 4000, false, true)).toBe(true)
    d.tracker.onMiddleMove(4, 0, 0, 25, 0, true)
    expect(d.tracker.onMiddleUp(4, 0, 0, 4120)).toBe(false)
    expect(d.onPause).not.toHaveBeenCalled()

    // 5. Long middle hold (> 350 ms) -> does NOT pause.
    const e = makeTracker()
    expect(e.tracker.onMiddleDown(5, 500, 400, 5000, false, false)).toBe(true)
    expect(e.tracker.onMiddleUp(5, 500, 400, 5000 + MIDDLE_CLICK_MAX_MS + 50)).toBe(false)
    expect(e.onPause).not.toHaveBeenCalled()

    // 6. Middle-click on interactive UI -> ignored.
    const f = makeTracker()
    expect(f.tracker.onMiddleDown(6, 100, 100, 6000, true, false)).toBe(false)
    expect(f.tracker.onMiddleUp(6, 100, 100, 6050)).toBe(false)
    expect(f.onPause).not.toHaveBeenCalled()
  })

  it('clears live gesture state cleanly on reset()', () => {
    const { tracker, onPause } = makeTracker()
    const a: TouchSample = { id: 1, onControl: false }
    const b: TouchSample = { id: 2, onControl: false }
    tracker.onTouchStart([a, b], [a, b], 1000)
    expect(tracker.touchCount).toBe(2)
    tracker.onMiddleDown(1, 300, 300, 1000, false, false)
    tracker.reset()
    expect(tracker.touchCount).toBe(0)
    expect(tracker.onMiddleUp(1, 300, 300, 1050)).toBe(false)
    expect(onPause).not.toHaveBeenCalled()
  })
})
