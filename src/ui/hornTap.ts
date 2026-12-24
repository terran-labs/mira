/**
 * The horn on a touch screen (#847): tap your own vehicle. Chosen by the owner on 23 December
 * 2026 over a fifth thumb button, so the thumb cluster stays as it is.
 *
 * A tap is a finger down and up on the game canvas, quickly and without dragging, that lands on
 * the vehicle as drawn. Seen from inside the vehicle there is nothing to land on, so the target
 * is the middle of the view. A drag still steers, aims or swings the camera as before: this only
 * listens, it never takes the pointer or stops the event.
 *
 * Each finger is followed by its own pointer id, so a thumb already steering does not stop
 * another finger honking, and a press on a button can never be mistaken for the tap that
 * follows it. Two fingers that land together are a pinch or a two finger tap, never a honk.
 */
import type * as THREE from 'three/webgpu'
import { DRAG_THRESHOLD } from './TouchControls'

/** The longest a touch may rest and still be a tap, ms. */
export const HORN_TAP_MS = 300
/** The least radius of the target on screen, CSS px: a far or small vehicle is still a thumb wide. */
export const HORN_TAP_MIN_RADIUS = 36
/** From inside the vehicle: the target's radius as a share of the view's shorter side. */
export const HORN_TAP_INSIDE = 0.18

/** Whether a touch that went down and came up at these points, `ms` apart, is a tap inside a circle at (cx, cy). */
export function isHornTap(downX: number, downY: number, upX: number, upY: number, ms: number, cx: number, cy: number, radius: number): boolean {
  if (!(ms >= 0 && ms <= HORN_TAP_MS)) return false
  if (Math.hypot(upX - downX, upY - downY) > DRAG_THRESHOLD) return false
  const r = Math.max(HORN_TAP_MIN_RADIUS, Number.isFinite(radius) ? radius : 0)
  return Math.hypot(downX - cx, downY - cy) <= r
}

interface Finger { x: number; y: number; at: number; canvas: boolean; together: boolean }

/** Follows every finger on the screen by its id and says which lift could be a horn tap. */
export class HornTapFingers {
  private readonly down = new Map<number, Finger>()
  private readonly spare: Finger[] = []
  /** A finger went down; `canvas` is whether it landed on the game canvas itself. */
  press(id: number, x: number, y: number, at: number, canvas: boolean): void {
    const finger = this.down.get(id) ?? this.spare.pop() ?? { x: 0, y: 0, at: 0, canvas: false, together: false }
    finger.x = x; finger.y = y; finger.at = at; finger.canvas = canvas; finger.together = false
    // Landing within a tap's length of another finger makes the two one gesture: a pinch or a
    // two finger tap. A thumb that has been steering for longer is left out of it.
    for (const other of this.down.values()) if (other !== finger && at - other.at <= HORN_TAP_MS) other.together = finger.together = true
    this.down.set(id, finger)
  }
  /**
   * A finger lifted (or was cancelled: pass `cancelled`). Returns where and when it went down if
   * it began alone on the canvas, else null. The returned object is reused by a later press.
   */
  lift(id: number, cancelled = false): Readonly<Finger> | null {
    const finger = this.down.get(id)
    if (!finger) return null
    this.down.delete(id); this.spare.push(finger)
    return !cancelled && finger.canvas && !finger.together ? finger : null
  }
  get count(): number { return this.down.size }
}

export interface HornTapSource {
  /** Whether a tap may honk now: in play, not paused, no menu or text field in the way. */
  active(): boolean
  camera(): THREE.PerspectiveCamera
  /** The local vehicle's position and its radius seen from above, metres. */
  vehicle(): { position: THREE.Vector3; radius: number } | null
  horn(): void
}

/** Listen for taps on the local vehicle on `canvas` until `signal` aborts. */
export function mountHornTap(canvas: HTMLCanvasElement, source: HornTapSource, signal: AbortSignal, scratch: THREE.Vector3): void {
  const fingers = new HornTapFingers()
  // Window and capture: a control that stops the event or captures the pointer is still counted.
  window.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch') fingers.press(event.pointerId, event.clientX, event.clientY, event.timeStamp, event.target === canvas)
  }, { signal, passive: true, capture: true })
  const end = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch') return
    const began = fingers.lift(event.pointerId, event.type !== 'pointerup')
    if (!began || !source.active()) return
    const vehicle = source.vehicle()
    if (!vehicle) return
    const camera = source.camera(), rect = canvas.getBoundingClientRect()
    scratch.copy(vehicle.position).applyMatrix4(camera.matrixWorldInverse)
    const depth = scratch.z, inside = scratch.length() < vehicle.radius
    if (!inside && !(depth < -0.1)) return // outside it and looking away: nothing to tap
    let cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2, radius = Math.min(rect.width, rect.height) * HORN_TAP_INSIDE
    if (!inside) {
      // Seen from outside: where the vehicle is drawn, at its size on screen at that distance.
      scratch.copy(vehicle.position).project(camera)
      cx = rect.left + (scratch.x + 1) / 2 * rect.width; cy = rect.top + (1 - scratch.y) / 2 * rect.height
      radius = vehicle.radius * camera.projectionMatrix.elements[5] / -depth * rect.height / 2
    }
    if (isHornTap(began.x, began.y, event.clientX, event.clientY, event.timeStamp - began.at, cx, cy, radius)) source.horn()
  }
  for (const name of ['pointerup', 'pointercancel'] as const) window.addEventListener(name, end, { signal, passive: true, capture: true })
}
