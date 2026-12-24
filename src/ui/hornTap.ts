/**
 * The horn on a touch screen (#847): tap your own vehicle. Chosen by the owner on 23 December
 * 2026 over a fifth thumb button, so the thumb cluster stays as it is.
 *
 * A tap is one finger down and up on the game canvas, quickly and without dragging, that lands
 * on the vehicle as drawn. A drag still steers, aims or swings the camera as before: this only
 * listens, it never takes the pointer or stops the event.
 */
import type * as THREE from 'three/webgpu'
import { DRAG_THRESHOLD } from './TouchControls'

/** The longest a touch may rest and still be a tap, ms. */
export const HORN_TAP_MS = 300
/** The least radius of the target on screen, CSS px: a far or small vehicle is still a thumb wide. */
export const HORN_TAP_MIN_RADIUS = 36

/** Whether a touch that went down and came up at these points, `ms` apart, is a tap inside a circle at (cx, cy). */
export function isHornTap(downX: number, downY: number, upX: number, upY: number, ms: number, cx: number, cy: number, radius: number): boolean {
  if (!(ms >= 0 && ms <= HORN_TAP_MS)) return false
  if (Math.hypot(upX - downX, upY - downY) > DRAG_THRESHOLD) return false
  const r = Math.max(HORN_TAP_MIN_RADIUS, Number.isFinite(radius) ? radius : 0)
  return Math.hypot(downX - cx, downY - cy) <= r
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
  let id = -1, downX = 0, downY = 0, downAt = 0, fingers = 0
  canvas.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch') return
    // A second finger makes it a pinch or a drive-and-look, never a tap.
    id = ++fingers === 1 ? event.pointerId : -1
    downX = event.clientX; downY = event.clientY; downAt = event.timeStamp
  }, { signal, passive: true })
  const end = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch') return
    fingers = Math.max(0, fingers - 1)
    const mine = event.pointerId === id
    if (mine) id = -1
    if (!mine || event.type !== 'pointerup' || !source.active()) return
    const vehicle = source.vehicle()
    if (!vehicle) return
    const camera = source.camera(), rect = canvas.getBoundingClientRect()
    const depth = scratch.copy(vehicle.position).applyMatrix4(camera.matrixWorldInverse).z
    if (!(depth < -0.1)) return // behind the camera, or the camera is inside it (cockpit view)
    scratch.copy(vehicle.position).project(camera)
    const cx = rect.left + (scratch.x + 1) / 2 * rect.width, cy = rect.top + (1 - scratch.y) / 2 * rect.height
    // The vehicle's size on screen at that distance.
    const radius = vehicle.radius * camera.projectionMatrix.elements[5] / -depth * rect.height / 2
    if (isHornTap(downX, downY, event.clientX, event.clientY, event.timeStamp - downAt, cx, cy, radius)) source.horn()
  }
  // Window, not canvas: a control that captures the pointer still lets the count fall.
  for (const name of ['pointerup', 'pointercancel'] as const) window.addEventListener(name, end, { signal, passive: true })
}
