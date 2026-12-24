/**
 * The horn on a touch screen (#847): touch your own vehicle. Chosen by the owner on 23 December
 * 2026 over a fifth thumb button, so the thumb cluster stays as it is. It sounds for as long as
 * the finger stays there, as he asked on 24 December (#1039); a quick tap is one short toot.
 *
 * The finger must land on the vehicle as drawn. Seen from inside the vehicle there is nothing to
 * land on, so the target is the middle of the view. A drag still steers, aims or swings the
 * camera as before: this only listens, it never takes the pointer or stops the event. It waits a
 * moment to be sure that a finger landing on the vehicle is not the start of a drag, and stops
 * when a finger already honking becomes one.
 *
 * Each finger is followed by its own pointer id, so a thumb already steering does not stop
 * another finger honking, and a press on a button can never be mistaken for a touch that
 * follows it. Two fingers that land together are a pinch or a two finger tap, never a honk.
 */
import type * as THREE from 'three/webgpu'
import { DRAG_THRESHOLD } from './TouchControls'

/** How long a finger must rest before the horn starts under it, ms. One that lifts sooner sounds a toot as it does. */
export const HORN_REST_MS = 120
/**
 * How far a finger holding the horn may slide from where it landed, CSS px: a thumb rolls and
 * trembles more than the DRAG_THRESHOLD that starts a drag, but one that goes further is steering.
 */
export const HORN_SLIDE = 24
/** Two fingers landing within this of each other are one gesture, ms. */
export const HORN_PAIR_MS = 300
/** The least radius of the target on screen, CSS px: a far or small vehicle is still a thumb wide. */
export const HORN_TAP_MIN_RADIUS = 36
/** From inside the vehicle: the target's radius as a share of the view's shorter side. */
export const HORN_TAP_INSIDE = 0.18

/** Whether a finger at (x, y) is on a vehicle drawn as a circle at (cx, cy). */
export function onHornTarget(x: number, y: number, cx: number, cy: number, radius: number): boolean {
  return Math.hypot(x - cx, y - cy) <= Math.max(HORN_TAP_MIN_RADIUS, Number.isFinite(radius) ? radius : 0)
}

/** Follows every finger on the screen by its id, and holds the horn while one rests on the vehicle. */
export class HornTouch {
  /** When each finger down landed. */
  private readonly landed = new Map<number, number>()
  /** The finger that landed on the vehicle, and where. */
  private finger: number | undefined
  private x = 0
  private y = 0
  private sounding = false
  private timer: ReturnType<typeof setTimeout> | undefined

  /** `onVehicle` is whether a point is on the vehicle now, and false whenever it may not honk. */
  constructor(private readonly onVehicle: (x: number, y: number) => boolean, private readonly horn: (down: boolean) => void) {}

  /** A finger went down; `canvas` is whether it landed on the game canvas itself. */
  press(id: number, x: number, y: number, at: number, canvas: boolean): void {
    // Its last lift was never heard.
    if (id === this.finger) this.drop()
    this.landed.delete(id)
    let paired = false
    for (const [other, when] of this.landed) if (at - when <= HORN_PAIR_MS) { paired = true; if (other === this.finger) this.drop() }
    this.landed.set(id, at)
    if (paired || !canvas || this.finger !== undefined || !this.onVehicle(x, y)) return
    this.finger = id; this.x = x; this.y = y
    this.timer = setTimeout(() => { this.sounding = true; this.horn(true) }, HORN_REST_MS)
  }

  /** A finger moved: far enough, and it is steering or looking, not honking. */
  move(id: number, x: number, y: number): void {
    if (id === this.finger && Math.hypot(x - this.x, y - this.y) > (this.sounding ? HORN_SLIDE : DRAG_THRESHOLD)) this.drop()
  }

  /** A finger lifted, or was `cancelled`. */
  lift(id: number, x: number, y: number, cancelled = false): void {
    this.move(id, x, y)
    this.landed.delete(id)
    if (id !== this.finger) return
    const tap = !this.sounding && !cancelled && this.onVehicle(x, y)
    this.drop()
    if (tap) { this.horn(true); this.horn(false) }
  }

  /** Forget every finger, as when the window loses them. */
  reset(): void { this.drop(); this.landed.clear() }

  private drop(): void {
    clearTimeout(this.timer)
    this.finger = undefined
    if (this.sounding) { this.sounding = false; this.horn(false) }
  }
}

export interface HornTapSource {
  /** Whether a touch may honk now: in play, not paused, no menu or text field in the way. */
  active(): boolean
  camera(): THREE.PerspectiveCamera
  /** The local vehicle's position and its radius seen from above, metres. */
  vehicle(): { position: THREE.Vector3; radius: number } | null
  /** The horn starts, or stops. */
  horn(down: boolean): void
}

/** Listen for fingers on the local vehicle on `canvas` until `signal` aborts. */
export function mountHornTap(canvas: HTMLCanvasElement, source: HornTapSource, signal: AbortSignal, scratch: THREE.Vector3): void {
  const onVehicle = (x: number, y: number): boolean => {
    const vehicle = source.active() ? source.vehicle() : null
    if (!vehicle) return false
    const camera = source.camera(), rect = canvas.getBoundingClientRect()
    scratch.copy(vehicle.position).applyMatrix4(camera.matrixWorldInverse)
    const depth = scratch.z, inside = scratch.length() < vehicle.radius
    if (!inside && !(depth < -0.1)) return false // outside it and looking away: nothing to touch
    if (inside) return onHornTarget(x, y, rect.left + rect.width / 2, rect.top + rect.height / 2, Math.min(rect.width, rect.height) * HORN_TAP_INSIDE)
    // Seen from outside: where the vehicle is drawn, at its size on screen at that distance.
    scratch.copy(vehicle.position).project(camera)
    return onHornTarget(x, y, rect.left + (scratch.x + 1) / 2 * rect.width, rect.top + (1 - scratch.y) / 2 * rect.height,
      vehicle.radius * camera.projectionMatrix.elements[5] / -depth * rect.height / 2)
  }
  const touch = new HornTouch(onVehicle, down => source.horn(down))
  // Window and capture: a control that stops the event or captures the pointer is still counted.
  const listen = (name: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', heard: (event: PointerEvent) => void): void =>
    window.addEventListener(name, event => { if (event.pointerType === 'touch') heard(event) }, { signal, passive: true, capture: true })
  listen('pointerdown', event => touch.press(event.pointerId, event.clientX, event.clientY, event.timeStamp, event.target === canvas))
  listen('pointermove', event => touch.move(event.pointerId, event.clientX, event.clientY))
  listen('pointerup', event => touch.lift(event.pointerId, event.clientX, event.clientY))
  listen('pointercancel', event => touch.lift(event.pointerId, event.clientX, event.clientY, true))
  window.addEventListener('blur', () => touch.reset(), { signal })
  signal.addEventListener('abort', () => touch.reset(), { once: true })
}
