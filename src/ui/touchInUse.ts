/**
 * Whether the player is using the touchscreen right now (#972). A laptop with a touchscreen reports touch
 * for good, so having one says nothing about what the hands are on: it got the phone's thumb buttons, and
 * no cursor capture, under a mouse and keyboard.
 *
 * It starts from the device's main pointer. A touch turns it on; a mouse, on a device that has one, or a
 * driving key turns it off, but never while a finger is down: that would end the finger's look or stick.
 * It listens in the capture phase, so whatever handles the same press already sees the new answer.
 */
import { HELD_DRIVE_KEYS } from '../core/Input'

export interface TouchDevice {
  available: boolean
  /** The main pointer is a finger: (pointer: coarse). */
  coarse: boolean
  /** Some pointer is a mouse or trackpad: (any-pointer: fine). */
  fine: boolean
  /** The page can capture a cursor. */
  captures: boolean
}

/**
 * Whether the screen is laid out for thumbs, as on a phone, or as a desktop. Asked once, at the start,
 * so nothing already on screen moves when the player changes hands: only the thumb buttons come and go.
 * A desktop opens and closes its panels by the cursor's capture, so a tablet that has none keeps the
 * touch layout and its Controls button, whatever is plugged into it.
 */
export const thumbLayout = ({ available, coarse, fine, captures }: TouchDevice): boolean => available && (coarse || !fine || !captures)

export function watchTouchInUse(target: EventTarget, device: TouchDevice, typing: () => boolean, change: (inUse: boolean) => void, signal: AbortSignal): boolean {
  let inUse = device.available && (device.coarse || !device.fine)
  const start = inUse
  if (!device.available) return start
  const set = (next: boolean) => { if (next !== inUse) { inUse = next; change(next) } }
  const fingers = new Set<number>()
  const pointer = (event: Event) => {
    const { type, pointerType, pointerId, isPrimary, movementX, movementY } = event as PointerEvent
    if (pointerType === 'touch') {
      // The first finger down is the only one, whatever became of the ones before it.
      if (type === 'pointerdown') { if (isPrimary) fingers.clear(); fingers.add(pointerId) }
      set(true)
    } else if (pointerType === 'mouse' && device.fine && !fingers.size) {
      // A move that goes nowhere is the browser saying where the cursor stands, not a hand on the mouse.
      if (type === 'pointerdown' || movementX !== 0 || movementY !== 0) set(false)
    }
  }
  for (const type of ['pointerdown', 'pointermove']) target.addEventListener(type, pointer, { capture: true, passive: true, signal })
  for (const type of ['pointerup', 'pointercancel']) target.addEventListener(type, event => { fingers.delete((event as PointerEvent).pointerId) }, { capture: true, passive: true, signal })
  target.addEventListener('blur', () => fingers.clear(), { signal })
  target.addEventListener('keydown', event => {
    // The thumb buttons press keys of their own (LET OUT is V); none of those is a driving key.
    const { code, repeat } = event as KeyboardEvent
    if (!repeat && !fingers.size && !typing() && HELD_DRIVE_KEYS.has(code)) set(false)
  }, { capture: true, signal })
  return start
}
