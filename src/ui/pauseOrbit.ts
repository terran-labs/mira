/**
 * Pause photo framing (#487): orbit and zoom the paused camera directly on `.pause-veil`
 * without unpausing or advancing physics.
 *
 * - Mouse click-drag or 1-finger touch drag past PAUSE_DRAG_SLOP_PX (5 px) orbits smoothly,
 *   clears the pause scrim while leaving the title visible, and suppresses `.pause-veil`'s click-to-resume.
 * - Mouse wheel, trackpad pinch, or 2-finger touch pinch zooms smoothly within vehicle limits,
 *   fading the scrim during active zoom and restoring it cleanly after wheel/pinch settles.
 * - Redraws are coalesced via a single `requestAnimationFrame` ONLY while input is moving:
 *   zero idle GPU redraws when still.
 * - Stationary click/tap on `.pause-veil` (`<= 5 px` travel) still resumes immediately.
 */

export const PAUSE_DRAG_SLOP_PX = 5
export const PAUSE_WHEEL_FADE_MS = 380
export const PAUSE_CLICK_SUPPRESS_MS = 450
export const PAUSE_PINCH_SCALE = 2.2

export interface PauseOrbitCallbacks {
  /** True only while user-paused and no blocking dialog/sheet owns the screen. */
  isPaused: () => boolean
  /** Orbit the paused camera by CSS pixels. Return true if the pose changed. */
  onOrbit: (dx: number, dy: number) => boolean
  /** Zoom the paused camera (wheel pixels, positive = zoom out). Return true if the pose changed. */
  onZoom: (deltaY: number, deltaMode: number, source: 'wheel' | 'pinch') => boolean
  /** Redraw one paused frame. Coalesced to one rAF per active input burst. */
  onRedraw: () => void
  /** Toggle pause veil visibility during active framing (`true` fades scrim out). */
  onFramingChange: (framing: boolean) => void
  /** A single-pointer orbit has crossed drag slop. Wheel and pinch keep their own presentation. */
  onDragChange?: (dragging: boolean) => void
  /** Optional clock override for deterministic unit tests. */
  now?: () => number
  /** Optional rAF override for deterministic unit tests. */
  scheduleFrame?: (cb: () => void) => number
  cancelFrame?: (id: number) => void
  /** Optional timer override for deterministic unit tests. */
  setTimeoutFn?: (cb: () => void, ms: number) => number
  clearTimeoutFn?: (id: number) => void
}

interface PointerState {
  id: number
  pointerType: string
  startX: number
  startY: number
  x: number
  y: number
}

export class PauseOrbitController {
  private readonly pointers = new Map<number, PointerState>()
  private dragging = false
  private pinching = false
  private wheelFraming = false
  private framing = false
  private reportedDrag = false
  private lastPinchDist = 0
  private suppressClickUntil = 0
  private rafId: number | null = null
  private wheelTimer: number | null = null
  private readonly getNow: () => number
  private readonly scheduleFrame: (cb: () => void) => number
  private readonly cancelFrame: (id: number) => void
  private readonly setTimer: (cb: () => void, ms: number) => number
  private readonly clearTimer: (id: number) => void

  constructor(private readonly cb: PauseOrbitCallbacks) {
    this.getNow = cb.now ?? (() => performance.now())
    this.scheduleFrame = cb.scheduleFrame ?? (fn => requestAnimationFrame(fn))
    this.cancelFrame = cb.cancelFrame ?? (id => cancelAnimationFrame(id))
    this.setTimer = cb.setTimeoutFn ?? ((fn, ms) => window.setTimeout(fn, ms))
    this.clearTimer = cb.clearTimeoutFn ?? (id => window.clearTimeout(id))
  }

  get isFraming(): boolean { return this.framing }

  private syncFraming(): void {
    if (this.reportedDrag !== this.dragging) {
      this.reportedDrag = this.dragging
      this.cb.onDragChange?.(this.dragging)
    }
    const next = this.dragging || this.pinching || this.wheelFraming
    if (next === this.framing) return
    this.framing = next
    this.cb.onFramingChange(next)
  }

  private requestRedraw(): void {
    if (this.rafId !== null) return
    this.rafId = this.scheduleFrame(() => {
      this.rafId = null
      if (this.cb.isPaused()) this.cb.onRedraw()
    })
  }

  private touchPointers(): PointerState[] {
    const list: PointerState[] = []
    for (const p of this.pointers.values()) if (p.pointerType === 'touch') list.push(p)
    return list
  }

  private pinchDistance(a: PointerState, b: PointerState): number {
    return Math.hypot(a.x - b.x, a.y - b.y)
  }

  onPointerDown(pointerId: number, pointerType: string, button: number, x: number, y: number, timeStamp?: number): boolean {
    if (!this.cb.isPaused() || !Number.isFinite(x + y)) return false
    // Mouse uses primary button (left) or middle button; touch/pen use any contact.
    if (pointerType === 'mouse' && button !== 0 && button !== 1) return false
    const now = timeStamp && timeStamp > 0 ? timeStamp : this.getNow()
    this.pointers.set(pointerId, { id: pointerId, pointerType, startX: x, startY: y, x, y })
    const touches = this.touchPointers()
    if (touches.length >= 3) {
      // Yield to 3+ finger OS screenshot gestures (#481) without unpausing.
      this.dragging = false
      this.pinching = false
      this.lastPinchDist = 0
      this.suppressClickUntil = Math.max(this.suppressClickUntil, now + PAUSE_CLICK_SUPPRESS_MS)
      this.syncFraming()
      return false
    }
    if (touches.length === 2) {
      this.dragging = false
      this.pinching = true
      this.lastPinchDist = this.pinchDistance(touches[0], touches[1])
      this.suppressClickUntil = Math.max(this.suppressClickUntil, now + PAUSE_CLICK_SUPPRESS_MS)
      this.syncFraming()
      return true
    }
    return true
  }

  onPointerMove(pointerId: number, x: number, y: number, timeStamp?: number): boolean {
    if (!this.cb.isPaused() || !Number.isFinite(x + y)) return false
    const entry = this.pointers.get(pointerId)
    if (!entry) return false
    const dx = x - entry.x
    const dy = y - entry.y
    entry.x = x
    entry.y = y
    const now = timeStamp && timeStamp > 0 ? timeStamp : this.getNow()

    const touches = this.touchPointers()
    if (touches.length >= 3) return false
    if (touches.length === 2) {
      const nextDist = this.pinchDistance(touches[0], touches[1])
      if (!this.pinching) {
        this.pinching = true
        this.dragging = false
        this.lastPinchDist = nextDist
        this.suppressClickUntil = Math.max(this.suppressClickUntil, now + PAUSE_CLICK_SUPPRESS_MS)
        this.syncFraming()
        return true
      }
      const deltaDist = this.lastPinchDist - nextDist
      this.lastPinchDist = nextDist
      if (Math.abs(deltaDist) > 0.25) {
        this.suppressClickUntil = Math.max(this.suppressClickUntil, now + PAUSE_CLICK_SUPPRESS_MS)
        if (this.cb.onZoom(deltaDist * PAUSE_PINCH_SCALE, 0, 'pinch')) this.requestRedraw()
      }
      return true
    }

    if (this.pointers.size !== 1) return false
    if (!this.dragging) {
      const travel = Math.hypot(x - entry.startX, y - entry.startY)
      if (travel <= PAUSE_DRAG_SLOP_PX) return false
      this.dragging = true
      this.suppressClickUntil = Math.max(this.suppressClickUntil, now + PAUSE_CLICK_SUPPRESS_MS)
      this.syncFraming()
      // Apply accumulated movement from start so the first drag step feels immediate.
      if (this.cb.onOrbit(x - entry.startX, y - entry.startY)) this.requestRedraw()
      return true
    }
    if (dx !== 0 || dy !== 0) {
      this.suppressClickUntil = Math.max(this.suppressClickUntil, now + PAUSE_CLICK_SUPPRESS_MS)
      if (this.cb.onOrbit(dx, dy)) this.requestRedraw()
    }
    return true
  }

  onPointerUp(pointerId: number, timeStamp?: number): void {
    if (!this.pointers.delete(pointerId)) return
    const now = timeStamp && timeStamp > 0 ? timeStamp : this.getNow()
    if (this.dragging || this.pinching) {
      this.suppressClickUntil = Math.max(this.suppressClickUntil, now + PAUSE_CLICK_SUPPRESS_MS)
    }
    const touches = this.touchPointers()
    if (touches.length === 2) {
      this.pinching = true
      this.dragging = false
      this.lastPinchDist = this.pinchDistance(touches[0], touches[1])
    } else {
      this.pinching = false
      this.lastPinchDist = 0
      if (this.pointers.size === 0) {
        this.dragging = false
      } else if (this.pointers.size === 1) {
        // Re-anchor remaining finger so lifting one finger of a pinch never snaps the orbit.
        const remaining = this.pointers.values().next().value
        if (remaining) { remaining.startX = remaining.x; remaining.startY = remaining.y }
        this.dragging = false
      }
    }
    this.syncFraming()
  }

  onWheel(deltaY: number, deltaMode: number, ctrlKey: boolean, timeStamp?: number): boolean {
    if (!this.cb.isPaused() || !Number.isFinite(deltaY) || deltaY === 0) return false
    const now = timeStamp && timeStamp > 0 ? timeStamp : this.getNow()
    this.wheelFraming = true
    this.suppressClickUntil = Math.max(this.suppressClickUntil, now + PAUSE_WHEEL_FADE_MS)
    this.syncFraming()
    if (this.wheelTimer !== null) this.clearTimer(this.wheelTimer)
    this.wheelTimer = this.setTimer(() => {
      this.wheelTimer = null
      this.wheelFraming = false
      this.syncFraming()
    }, PAUSE_WHEEL_FADE_MS)
    if (this.cb.onZoom(deltaY, deltaMode, ctrlKey ? 'pinch' : 'wheel')) this.requestRedraw()
    return true
  }

  /** True when `.pause-veil`'s click-to-resume should be ignored because a drag or pinch just occurred. */
  shouldIgnoreVeilClick(timeStamp?: number): boolean {
    if (this.dragging || this.pinching) return true
    const now = timeStamp && timeStamp > 0 ? timeStamp : this.getNow()
    return now < this.suppressClickUntil
  }

  /** End an interrupted gesture while keeping the last camera redraw and suppressing its click. */
  cancelGesture(): void {
    if (this.framing) this.suppressClickUntil = this.getNow() + PAUSE_CLICK_SUPPRESS_MS
    this.pointers.clear()
    this.dragging = false
    this.pinching = false
    this.wheelFraming = false
    this.lastPinchDist = 0
    if (this.wheelTimer !== null) { this.clearTimer(this.wheelTimer); this.wheelTimer = null }
    this.syncFraming()
  }

  /** Clear all gesture state and redraws on resume or dispose. */
  reset(): void {
    this.cancelGesture()
    this.suppressClickUntil = 0
    if (this.rafId !== null) { this.cancelFrame(this.rafId); this.rafId = null }
  }
}

/** Bind pause-framing pointer and wheel listeners onto `.pause-veil`. */
export function attachPauseOrbit(veil: HTMLElement, controller: PauseOrbitController, signal: AbortSignal): void {
  veil.addEventListener('pointerdown', event => {
    if (!controller.onPointerDown(event.pointerId, event.pointerType, event.button, event.clientX, event.clientY, event.timeStamp)) return
    try { veil.setPointerCapture(event.pointerId) } catch { /* Synthetic or unsupported pointer capture. */ }
  }, { signal })

  veil.addEventListener('pointermove', event => {
    controller.onPointerMove(event.pointerId, event.clientX, event.clientY, event.timeStamp)
  }, { signal })

  const release = (event: PointerEvent) => {
    controller.onPointerUp(event.pointerId, event.timeStamp)
    try { if (veil.hasPointerCapture(event.pointerId)) veil.releasePointerCapture(event.pointerId) } catch { /* Already released. */ }
  }
  veil.addEventListener('pointerup', release, { signal })
  veil.addEventListener('pointercancel', release, { signal })
  veil.addEventListener('lostpointercapture', event => controller.onPointerUp(event.pointerId, event.timeStamp), { signal })
  window.addEventListener('blur', () => controller.cancelGesture(), { signal })
  document.addEventListener('visibilitychange', () => { if (document.hidden) controller.cancelGesture() }, { signal })

  veil.addEventListener('wheel', event => {
    if (controller.onWheel(event.deltaY, event.deltaMode, event.ctrlKey, event.timeStamp)) {
      event.preventDefault()
    }
  }, { signal, passive: false })

  signal.addEventListener('abort', () => controller.reset(), { once: true })
}
