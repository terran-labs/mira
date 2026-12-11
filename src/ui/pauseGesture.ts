/**
 * Four-or-more-finger simultaneous tap and quick middle-click pause activation (issue #481).
 *
 * Designed for crisp mid-action screenshots without interfering with driving or camera orbit:
 *   - Touch: >= 4 simultaneous touches activate Pause Mode immediately when either (a) at least
 *     4 touches landed within a tight chord window (<= 250 ms) OR (b) >= 4 active touches are on
 *     the non-control game viewport. Normal 3-finger play or holding (> 250 ms) + a 4th HUD
 *     button tap never triggers an accidental pause.
 *   - Trackpad 3-finger click / mouse middle-click (button === 1): a quick stationary tap
 *     (<= 6 px travel, <= 350 ms duration) activates Pause Mode (including while pointer-locked),
 *     preserving ChaseCamera's middle-button drag orbit (> 6 px or > 350 ms).
 *   - Activate-only: never unpauses when already paused, and absorbs stray clicks from the
 *     pause-triggering fingers lifting off `.pause-veil`.
 */

export const TOUCH_PAUSE_MIN_FINGERS = 4
export const TOUCH_CHORD_WINDOW_MS = 250
export const MIDDLE_CLICK_MAX_PX = 6
export const MIDDLE_CLICK_MAX_MS = 350
export const PAUSE_VEIL_GUARD_MS = 380

export interface TouchSample {
  readonly id: number
  readonly onControl: boolean
}

export interface PauseGestureCallbacks {
  readonly canPause: () => boolean
  readonly isPaused: () => boolean
  readonly onPause: () => void
  readonly onTouchCancel?: () => void
}

const TOUCH_CONTROL_SELECTOR = [
  'button', 'a', 'input', 'select', 'textarea', 'label', 'summary',
  '[role="button"]', '[role="slider"]', '[role="switch"]',
  '.touch-controls button', '.touch-actions button', '.gs-drum',
  '.world-inspector', '.hud-chat', '.hud-navigation', '.pause-actions',
].join(', ')

const MIDDLE_UI_SELECTOR = [
  'button', 'a', 'input', 'select', 'textarea', 'label', 'summary',
  '[role="button"]', '[role="slider"]', '[role="switch"]',
  '.world-inspector', '.hud-chat', '.hud-navigation', '.hud-accessories',
  '.gs-drum', '.pause-actions', '.lobby-panels', '.join-view',
  '.report-sheet', '.color-palette-modal', 'dialog',
].join(', ')

/** True when a touch contact landed on an interactive HUD control rather than open game view. */
export function isTouchControlTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(TOUCH_CONTROL_SELECTOR))
}

/** True when a middle-click landed on an interactive UI control, panel, link, or dialog. */
export function isMiddleClickUiTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(MIDDLE_UI_SELECTOR))
}

interface PendingMiddle {
  readonly pointerId: number
  readonly startX: number
  readonly startY: number
  movedX: number
  movedY: number
  maxTravel: number
  readonly downTime: number
  readonly locked: boolean
}

/** Pure state machine for 4+ finger touch pause and quick middle-click pause. */
export class PauseGestureTracker {
  private readonly activeTouches = new Map<number, { time: number; onControl: boolean }>()
  private chordFired = false
  private veilGuardUntil = -Infinity
  private middle: PendingMiddle | null = null

  constructor(private readonly cb: PauseGestureCallbacks) {}

  /** Active touch count currently tracked (exposed for diagnostics and tests). */
  get touchCount(): number { return this.activeTouches.size }

  /**
   * Process a `touchstart` snapshot. Returns `true` when the gesture just triggered Pause Mode
   * (caller should preventDefault to suppress stray browser gestures or clicks).
   */
  onTouchStart(touches: readonly TouchSample[], changed: readonly TouchSample[], now: number): boolean {
    const present = new Set<number>()
    for (const t of touches) present.add(t.id)
    for (const id of this.activeTouches.keys()) if (!present.has(id)) this.activeTouches.delete(id)
    for (const t of changed) this.activeTouches.set(t.id, { time: now, onControl: t.onControl })
    for (const t of touches) {
      if (!this.activeTouches.has(t.id)) this.activeTouches.set(t.id, { time: now, onControl: t.onControl })
    }

    // Never unpause when already paused; also guard .pause-veil against multi-finger screenshot lifts.
    if (this.cb.isPaused()) {
      if (this.activeTouches.size >= 2) this.veilGuardUntil = Math.max(this.veilGuardUntil, now + PAUSE_VEIL_GUARD_MS)
      return false
    }
    if (this.chordFired || this.activeTouches.size < TOUCH_PAUSE_MIN_FINGERS || !this.cb.canPause()) return false

    const times: number[] = []
    let nonControl = 0
    for (const entry of this.activeTouches.values()) {
      times.push(entry.time)
      if (!entry.onControl) nonControl++
    }
    times.sort((a, b) => b - a)
    const chord = times.length >= TOUCH_PAUSE_MIN_FINGERS && (times[0] - times[TOUCH_PAUSE_MIN_FINGERS - 1]) <= TOUCH_CHORD_WINDOW_MS
    const openCanvas = nonControl >= TOUCH_PAUSE_MIN_FINGERS
    if (!chord && !openCanvas) return false

    this.chordFired = true
    this.veilGuardUntil = Math.max(this.veilGuardUntil, now + PAUSE_VEIL_GUARD_MS)
    this.cb.onTouchCancel?.()
    this.cb.onPause()
    return true
  }

  /** Process `touchend` / `touchcancel` with the IDs of touches still resting on screen. */
  onTouchEnd(remainingIds: readonly number[], now: number): void {
    const present = new Set<number>(remainingIds)
    for (const id of this.activeTouches.keys()) if (!present.has(id)) this.activeTouches.delete(id)
    if (this.chordFired) this.veilGuardUntil = Math.max(this.veilGuardUntil, now + PAUSE_VEIL_GUARD_MS)
    if (this.activeTouches.size === 0) this.chordFired = false
  }

  /** Start tracking a potential quick middle-click (button === 1). Returns true when eligible. */
  onMiddleDown(pointerId: number, x: number, y: number, now: number, onUi: boolean, locked: boolean): boolean {
    if (onUi || this.cb.isPaused() || !this.cb.canPause()) {
      this.middle = null
      return false
    }
    this.middle = { pointerId, startX: x, startY: y, movedX: 0, movedY: 0, maxTravel: 0, downTime: now, locked }
    return true
  }

  /** Update travel while the middle button is held (handles both unlocked client coords and pointer-lock deltas). */
  onMiddleMove(pointerId: number, x: number, y: number, dx: number, dy: number, locked: boolean): void {
    const m = this.middle
    if (!m || m.pointerId !== pointerId) return
    const clientDist = Math.hypot(x - m.startX, y - m.startY)
    if (locked || m.locked) {
      m.movedX += dx
      m.movedY += dy
      const lockDist = Math.hypot(m.movedX, m.movedY)
      if (lockDist > m.maxTravel) m.maxTravel = lockDist
    }
    if (clientDist > m.maxTravel) m.maxTravel = clientDist
  }

  /** Complete a middle-click. Returns `true` when it qualifies as a quick tap and triggers Pause Mode. */
  onMiddleUp(pointerId: number, x: number, y: number, now: number): boolean {
    const m = this.middle
    if (!m || m.pointerId !== pointerId) return false
    const dist = Math.max(m.maxTravel, Math.hypot(x - m.startX, y - m.startY))
    const duration = now - m.downTime
    this.middle = null
    if (dist <= MIDDLE_CLICK_MAX_PX && duration <= MIDDLE_CLICK_MAX_MS && !this.cb.isPaused() && this.cb.canPause()) {
      this.veilGuardUntil = Math.max(this.veilGuardUntil, now + 120)
      this.cb.onPause()
      return true
    }
    return false
  }

  /** Cancel any in-flight middle-click tracking (e.g. pointercancel or window blur). */
  cancelMiddle(pointerId?: number): void {
    if (pointerId === undefined || this.middle?.pointerId === pointerId) this.middle = null
  }

  /** True while stray synthetic clicks on `.pause-veil` from the pause-triggering fingers should be ignored. */
  shouldIgnoreVeilClick(now: number): boolean {
    return this.activeTouches.size > 0 || now < this.veilGuardUntil
  }

  /** Reset all live touch and middle-click gesture tracking (blur, tab hidden, dispose). */
  reset(): void {
    this.activeTouches.clear()
    this.chordFired = false
    this.middle = null
  }
}

function samplesFrom(list: TouchList): TouchSample[] {
  const out: TouchSample[] = []
  for (let i = 0; i < list.length; i++) {
    const t = list[i]
    out.push({ id: t.identifier, onControl: isTouchControlTarget(t.target) })
  }
  return out
}

function idsFrom(list: TouchList): number[] {
  const out: number[] = []
  for (let i = 0; i < list.length; i++) out.push(list[i].identifier)
  return out
}

/** Attach capture-phase window listeners driving `tracker` cleanly until `signal` aborts. */
export function attachPauseGestures(
  tracker: PauseGestureTracker,
  canPause: () => boolean,
  signal: AbortSignal,
): void {
  const nowOf = (event: Event): number => (event.timeStamp > 0 ? event.timeStamp : performance.now())
  window.addEventListener('touchstart', (event: TouchEvent) => {
    if (tracker.onTouchStart(samplesFrom(event.touches), samplesFrom(event.changedTouches), nowOf(event))) {
      if (event.cancelable) event.preventDefault()
    }
  }, { capture: true, passive: false, signal })

  for (const name of ['touchend', 'touchcancel'] as const) {
    window.addEventListener(name, (event: TouchEvent) => {
      tracker.onTouchEnd(idsFrom(event.touches), nowOf(event))
    }, { capture: true, passive: true, signal })
  }

  // Suppress browser middle-click autoscroll on the game viewport without interfering with UI links/inputs.
  window.addEventListener('mousedown', (event: MouseEvent) => {
    if (event.button !== 1) return
    const locked = Boolean(document.pointerLockElement)
    if (!locked && isMiddleClickUiTarget(event.target)) return
    if (canPause() && event.cancelable) event.preventDefault()
  }, { capture: true, passive: false, signal })

  window.addEventListener('pointerdown', (event: PointerEvent) => {
    if (event.button !== 1 || event.pointerType === 'touch') return
    const locked = Boolean(document.pointerLockElement)
    const onUi = !locked && isMiddleClickUiTarget(event.target)
    if (tracker.onMiddleDown(event.pointerId, event.clientX, event.clientY, nowOf(event), onUi, locked)) {
      if (event.cancelable) event.preventDefault()
    }
  }, { capture: true, passive: false, signal })

  window.addEventListener('pointermove', (event: PointerEvent) => {
    tracker.onMiddleMove(event.pointerId, event.clientX, event.clientY, event.movementX || 0, event.movementY || 0, Boolean(document.pointerLockElement))
  }, { capture: true, passive: true, signal })

  window.addEventListener('pointerup', (event: PointerEvent) => {
    if (event.button !== 1 || event.pointerType === 'touch') return
    if (tracker.onMiddleUp(event.pointerId, event.clientX, event.clientY, nowOf(event))) {
      if (event.cancelable) event.preventDefault()
    }
  }, { capture: true, passive: false, signal })

  window.addEventListener('pointercancel', (event: PointerEvent) => {
    tracker.cancelMiddle(event.pointerId)
  }, { capture: true, passive: true, signal })

  window.addEventListener('auxclick', (event: MouseEvent) => {
    if (event.button === 1 && tracker.shouldIgnoreVeilClick(nowOf(event)) && event.cancelable) {
      event.preventDefault()
    }
  }, { capture: true, passive: false, signal })

  window.addEventListener('blur', () => tracker.reset(), { signal })
  document.addEventListener('visibilitychange', () => { if (document.hidden) tracker.reset() }, { signal })
}
