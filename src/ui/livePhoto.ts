/**
 * Live Photo Camera input & HUD gesture controller (#597).
 *
 * Pure state machine + AbortSignal-bound DOM wiring:
 *  - Keyboard: WASD / Arrows move forward/back/left/right, E/Space rise, Q descend, Shift boost.
 *  - Mouse: click-drag looks around, Shift+drag or right-drag pans, scroll wheel dollies.
 *  - Touch: 1-finger drag looks around, 2-finger pinch dollies and midpoint drag pans.
 *  - All listeners live on a per-session AbortSignal aborted on exit so nothing leaks.
 */
import type { LivePhotoAxes } from '../core/livePhotoCamera'

export const LIVE_PHOTO_PINCH_SCALE = 2.0

export const LIVE_PHOTO_MOVE_KEYS = new Set([
  'KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyE', 'KeyQ',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Space', 'ShiftLeft', 'ShiftRight',
])

export interface LivePhotoGestureCallbacks {
  onAxes: (axes: LivePhotoAxes) => void
  onLook: (dx: number, dy: number) => void
  onPan: (dx: number, dy: number) => void
  onDolly: (deltaY: number, deltaMode: number, source: 'wheel' | 'pinch') => void
}

interface ActivePointer {
  id: number
  pointerType: string
  button: number
  x: number
  y: number
}

export class LivePhotoInputController {
  private readonly keys = new Set<string>()
  private readonly pointers = new Map<number, ActivePointer>()
  private lastPinchDist = 0
  private lastPinchMidX = 0
  private lastPinchMidY = 0
  private _hudHidden = false

  constructor(private readonly cb: LivePhotoGestureCallbacks) {}

  get hudHidden(): boolean { return this._hudHidden }

  setHudHidden(hidden: boolean): boolean {
    if (this._hudHidden === hidden) return false
    this._hudHidden = hidden
    return true
  }

  toggleHudHidden(): boolean {
    this._hudHidden = !this._hudHidden
    return this._hudHidden
  }

  /** Compute current movement axes from held keys. */
  currentAxes(): LivePhotoAxes {
    const forward = (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0)
      - (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0)
    const right = (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0)
      - (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0)
    const up = (this.keys.has('KeyE') || this.keys.has('Space') ? 1 : 0)
      - (this.keys.has('KeyQ') ? 1 : 0)
    const boost = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')
    return { forward, right, up, boost }
  }

  onKeyDown(code: string): boolean {
    if (!LIVE_PHOTO_MOVE_KEYS.has(code)) return false
    this.keys.add(code)
    this.cb.onAxes(this.currentAxes())
    return true
  }

  onKeyUp(code: string): boolean {
    if (!this.keys.delete(code)) return false
    this.cb.onAxes(this.currentAxes())
    return true
  }

  private touchPointers(): ActivePointer[] {
    const list: ActivePointer[] = []
    for (const p of this.pointers.values()) if (p.pointerType === 'touch') list.push(p)
    return list
  }

  onPointerDown(pointerId: number, pointerType: string, button: number, x: number, y: number): boolean {
    if (pointerType === 'mouse' && button !== 0 && button !== 1 && button !== 2) return false
    this.pointers.set(pointerId, { id: pointerId, pointerType, button, x, y })
    const touches = this.touchPointers()
    if (touches.length === 2) {
      this.lastPinchDist = Math.hypot(touches[0].x - touches[1].x, touches[0].y - touches[1].y)
      this.lastPinchMidX = (touches[0].x + touches[1].x) * 0.5
      this.lastPinchMidY = (touches[0].y + touches[1].y) * 0.5
    }
    return true
  }

  onPointerMove(pointerId: number, x: number, y: number, shiftKey: boolean): boolean {
    const entry = this.pointers.get(pointerId)
    if (!entry) return false
    const dx = x - entry.x
    const dy = y - entry.y
    entry.x = x
    entry.y = y

    const touches = this.touchPointers()
    if (touches.length >= 3) return false
    if (touches.length === 2) {
      const dist = Math.hypot(touches[0].x - touches[1].x, touches[0].y - touches[1].y)
      const midX = (touches[0].x + touches[1].x) * 0.5
      const midY = (touches[0].y + touches[1].y) * 0.5
      const deltaDist = this.lastPinchDist - dist
      const mdx = midX - this.lastPinchMidX
      const mdy = midY - this.lastPinchMidY
      this.lastPinchDist = dist
      this.lastPinchMidX = midX
      this.lastPinchMidY = midY
      if (Math.abs(deltaDist) > 0.25) this.cb.onDolly(deltaDist * LIVE_PHOTO_PINCH_SCALE, 0, 'pinch')
      if (mdx !== 0 || mdy !== 0) this.cb.onPan(mdx, mdy)
      return true
    }

    if (this.pointers.size !== 1 || (dx === 0 && dy === 0)) return false
    if (entry.pointerType === 'mouse' && (entry.button === 2 || entry.button === 1 || shiftKey)) {
      this.cb.onPan(dx, dy)
    } else {
      this.cb.onLook(dx, dy)
    }
    return true
  }

  onPointerUp(pointerId: number): void {
    if (!this.pointers.delete(pointerId)) return
    const touches = this.touchPointers()
    if (touches.length === 2) {
      this.lastPinchDist = Math.hypot(touches[0].x - touches[1].x, touches[0].y - touches[1].y)
      this.lastPinchMidX = (touches[0].x + touches[1].x) * 0.5
      this.lastPinchMidY = (touches[0].y + touches[1].y) * 0.5
    } else {
      this.lastPinchDist = 0
    }
  }

  onWheel(deltaY: number, deltaMode: number, ctrlKey: boolean): boolean {
    if (!Number.isFinite(deltaY) || deltaY === 0) return false
    this.cb.onDolly(deltaY, deltaMode, ctrlKey ? 'pinch' : 'wheel')
    return true
  }

  reset(): void {
    this.keys.clear()
    this.pointers.clear()
    this.lastPinchDist = 0
    this._hudHidden = false
    this.cb.onAxes({ forward: 0, right: 0, up: 0, boost: false })
  }
}

/** Attach per-session Live Photo Camera pointer/wheel/blur listeners; all detach when `signal` aborts. */
export function attachLivePhotoInput(
  canvas: HTMLElement,
  controller: LivePhotoInputController,
  signal: AbortSignal,
): void {
  canvas.addEventListener('pointerdown', (event: PointerEvent) => {
    if (!controller.onPointerDown(event.pointerId, event.pointerType, event.button, event.clientX, event.clientY)) return
    event.stopImmediatePropagation()
    event.preventDefault()
    try { canvas.setPointerCapture(event.pointerId) } catch { /* Synthetic or unsupported capture. */ }
  }, { capture: true, signal })

  canvas.addEventListener('pointermove', (event: PointerEvent) => {
    if (!controller.onPointerMove(event.pointerId, event.clientX, event.clientY, event.shiftKey)) return
    event.stopImmediatePropagation()
    event.preventDefault()
  }, { capture: true, signal })

  const end = (event: PointerEvent) => { controller.onPointerUp(event.pointerId) }
  canvas.addEventListener('pointerup', end, { capture: true, signal })
  canvas.addEventListener('pointercancel', end, { capture: true, signal })
  canvas.addEventListener('lostpointercapture', end, { capture: true, signal })

  canvas.addEventListener('wheel', (event: WheelEvent) => {
    if (!controller.onWheel(event.deltaY, event.deltaMode, event.ctrlKey)) return
    event.stopImmediatePropagation()
    event.preventDefault()
  }, { capture: true, passive: false, signal })

  window.addEventListener('blur', () => {
    const wasHidden = controller.hudHidden
    controller.reset()
    controller.setHudHidden(wasHidden)
  }, { signal })
}
