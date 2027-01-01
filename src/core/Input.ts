/**
 * Input: keyboard and gamepad mapped to the original Mars Explorer control vector.
 *
 * Original mapping (VehicleMe.js): input.x Horizontal, input.y Vertical, input.z Throttle,
 * input.w Yaw, Space toggles the special ability (buggy wings, jet hover), Shift brakes.
 * Z toggles zorb mode (#711; X before, the original "/x" command, Messaging.js 67, Settings.js 423).
 */

import { readGamepads } from '../../shared/gamepad'

export interface InputState {
  /** -1 left to +1 right. */
  x: number
  /** -1 back or nose up to +1 forward or nose down. */
  y: number
  /** Throttle, -1 to +1. */
  z: number
  /** Yaw, -1 to +1. */
  w: number
  brakes: boolean
  /** Local foot motor only. Remote gait follows replicated velocity. */
  sprint?: boolean
  /** Toggled ability: buggy wings, jet hover mode. */
  special: boolean
  fire: boolean
  /** Toggled: ride inside a zorb ball (src/vehicles/zorb.ts). */
  zorb: boolean
}

/** Input states whose next Zorb close keeps `special` on (Input.pressSpecial). */
export const KEEP_SPECIAL_ON_EXIT = new WeakSet<InputState>()

const finiteAxis = (v: number | undefined): number => Number.isFinite(v) ? Math.max(-1, Math.min(1, v!)) : 0
const finiteTrigger = (v: number | undefined): number => Number.isFinite(v) ? Math.max(0, Math.min(1, v!)) : 0

export function emptyInput(): InputState {
  return { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false, zorb: false }
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target) return false
  if (typeof HTMLInputElement !== 'undefined' && target instanceof HTMLInputElement) return true
  if (typeof HTMLTextAreaElement !== 'undefined' && target instanceof HTMLTextAreaElement) return true
  if (typeof HTMLSelectElement !== 'undefined' && target instanceof HTMLSelectElement) return true
  return (target as { isContentEditable?: boolean }).isContentEditable === true
}

export const HELD_DRIVE_KEYS = new Set([
  'KeyW', 'KeyS', 'KeyA', 'KeyD',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'KeyR', 'KeyF', 'KeyE', 'KeyQ',
  'ShiftLeft', 'ShiftRight',
])

type ThrottleEdge = { source: string; direction: number; at: number; kind: 'press' | 'release' | 'move' | 'cancel' }
const NEUTRAL = .12
const FULL_STROKE = .75
// A channel must return near centre before another full stroke counts.
class ThrottleAxis {
  direction = 0
  full = false
  waitForNeutral = false

  constructor(readonly name: string) {}

  sample(value: number, input: Input, timeMs?: number): void {
    const direction = Math.abs(value) > NEUTRAL ? Math.sign(value) : 0
    if (!direction) {
      if (this.direction && !this.full) input.throttleEdge(this.name, 0, 'cancel', timeMs)
      this.direction = 0
      this.full = this.waitForNeutral = false
      return
    }
    if (this.waitForNeutral) return
    if (direction !== this.direction) {
      if (this.direction) {
        input.throttleEdge(this.name, 0, 'cancel', timeMs)
        this.waitForNeutral = true
        return
      }
      this.direction = direction
      input.throttleEdge(this.name, direction, 'move', timeMs)
    }
    if (!this.full && Math.abs(value) >= FULL_STROKE) {
      this.full = true
      input.throttleEdge(this.name, direction, 'press', timeMs)
    }
  }
}

/** How long a wave request waits for a rider to take it, in milliseconds: a few frames, no more (#889). */
export const WAVE_REQUEST_MS = 400

/** What can hold the horn. */
export type HornHold = 'key' | 'row' | 'touch'

export class Input {
  readonly state: InputState = emptyInput()
  /** Additive UI controls. Special and zorb remain toggles on state; see `toggleZorb`. */
  readonly external: Partial<Omit<InputState, 'special' | 'zorb'>> = {}
  /** E/Q also drive vertical trim for the hovercraft's submarine mode. */
  hoverSubTrim = false
  /** Q/E change depth instead of strafing in the water. */
  reySwimming = false
  private reyControls = false
  // A tap can start and end between frames. Keep it for one physics step, separately
  // from the physical hold, so a cancelled touch cannot erase a keyboard tap.
  private jumpTap = false
  private tuckTap = false
  private strafeTap = 0
  private touchJumpTap = false
  private touchTuckTap = false
  private clearReyTaps(): void {
    this.strafeTap = 0
    this.jumpTap = this.tuckTap = this.touchJumpTap = this.touchTuckTap = false
  }
  setReyTouchTap(action: 'brakes' | 'special', pending: boolean): void {
    if (action === 'brakes') this.touchJumpTap = pending
    else this.touchTuckTap = pending
  }
  get jumpOnSpace() { return this.reyControls }
  set jumpOnSpace(on: boolean) {
    if (on !== this.reyControls) {
      this.clearReyTaps()
      this.throttleButtons.clear()
      this.cancelThrottle()
      this.reySwimming = false
    }
    this.reyControls = on
    if (on) this.state.zorb = false
    else delete this.state.sprint
  }
  private strafeEnabled = false
  /** The hovercraft uses these physical keys separately from gamepad yaw and throttle. */
  get hoverStrafeEnabled(): boolean { return this.strafeEnabled }
  set hoverStrafeEnabled(enabled: boolean) {
    if (enabled === this.strafeEnabled) return
    this.strafeEnabled = enabled
    if (!enabled) return
    this.throttleButtons.delete('KeyQ')
    this.throttleButtons.delete('KeyE')
    for (let i = this.throttlePresses.length - 1; i >= 0; i--) {
      const { source } = this.throttlePresses[i]
      if (source === 'KeyQ' || source === 'KeyE') this.throttlePresses.splice(i, 1)
    }
  }
  get hoverStrafeAxis(): number {
    return this.strafeEnabled && !this.hoverSubTrim ? Number(this.held('KeyE')) - Number(this.held('KeyQ')) : 0
  }
  private readonly keys = new Set<string>()
  private readonly clearListeners = new Set<() => void>()
  /** Subscribe to synchronous input-clear transitions (suspend, typing, blur, tab hide, releaseHeld). */
  onClear(listener: () => void): () => void {
    this.clearListeners.add(listener)
    return () => { this.clearListeners.delete(listener) }
  }
  private crabTapUntil = 0
  private crabDirection = 0

  /** A single press from Search yields to held controls and ends on any input reset. */
  tapCrab(direction: -1 | 1): void {
    this.crabDirection = direction
    this.crabTapUntil = performance.now() + 250
  }

  private notifyClear(): void {
    this.clearReyTaps()
    this.waveRequested = false
    this.padWaveWasDown = true // Require a release after a menu, where X selects a private room.
    this.crabTapUntil = 0
    this.endHorn()
    if (this.physicalSpecial) this.physicalSpecial = 'cancelled'
    for (const fn of this.clearListeners) fn()
  }
  /** Set true by UI code (chat, text fields) to stop driving while typing. */
  private paused = false
  get suspended(): boolean { return this.paused }
  set suspended(value: boolean) {
    const entering = value && !this.paused
    this.paused = value
    if (entering) {
      if (this.jumpOnSpace) {
        this.keys.delete('Space')
        this.keys.delete('KeyC')
        this.keys.delete('KeyF')
      }
      this.throttleButtons.clear()
      this.cancelThrottle()
      this.mouseFire = false
      this.mouseRollLeft = false
      this.mouseRollRight = false
      this.notifyClear()
    }
  }
  /**
   * Set by the chat field while it has focus (src/ui/chat). Separate from `suspended`, which
   * the shell recomputes from its own state at pause, menu and invite changes: typing must
   * hold however those change, and nothing but the chat field clears it.
   */
  private editing = false
  get typing(): boolean { return this.editing }
  set typing(value: boolean) {
    const entering = value && !this.editing
    this.editing = value
    if (entering) this.releaseHeld()
  }

  private veilBlocksThrottle = false
  get throttleBlocked() { return this.veilBlocksThrottle }
  set throttleBlocked(value: boolean) {
    const entering = value && !this.veilBlocksThrottle
    if (value !== this.veilBlocksThrottle) {
      if (entering) this.throttleButtons.clear()
      this.cancelThrottle()
    }
    this.veilBlocksThrottle = value
    if (entering) {
      this.mouseFire = false
      this.mouseRollLeft = false
      this.mouseRollRight = false
      this.notifyClear()
    }
  }

  throttleRevision = 0
  private readonly throttlePresses: ThrottleEdge[] = []
  private readonly throttleButtons = new Set<string>()
  private readonly triggers = new ThrottleAxis('triggers')
  private readonly rightStick = new ThrottleAxis('rightStick')
  private readonly dpad = new ThrottleAxis('dpad')
  private readonly driveStick = new ThrottleAxis('driveStick')
  private readonly touchDrive = new ThrottleAxis('touchDrive')
  private readonly externalThrottle = new ThrottleAxis('externalThrottle')
  private readonly throttleAxes = [this.triggers, this.rightStick, this.dpad, this.driveStick, this.touchDrive, this.externalThrottle]
  private throttlePad: Gamepad | null = null
  private forgetThrottlePad(): void {
    this.throttlePad = null
    this.throttleEdge('disconnectedPad', 0, 'cancel')
    for (const axis of [this.triggers, this.rightStick, this.dpad, this.driveStick]) {
      axis.direction = 0
      axis.full = false
      axis.waitForNeutral = true
    }
    this.opposedPad = false
  }
  private opposedPad = false

  cancelThrottle(): void {
    this.throttlePresses.length = 0
    this.throttleRevision++
    for (const axis of this.throttleAxes) axis.waitForNeutral = true
  }
  throttleEdge(source: string, direction: number, kind: ThrottleEdge['kind'], timeMs = performance.now()): void {
    // A second stride, tuck or swim stroke must never latch forward motion.
    if (this.jumpOnSpace || this.reySwimming) return
    if (this.suspended || this.typing || this.state.zorb || this.throttleBlocked) return
    if (!Number.isFinite(direction)) return
    const atMs = Number.isFinite(timeMs) ? timeMs : performance.now()
    if (this.throttlePresses.length >= 16) { this.throttlePresses.length = 0; this.throttleRevision++ }
    this.throttlePresses.push({ source, direction, kind, at: atMs / 1000 })
  }
  private throttleDown(source: string, direction: number, timeMs: number): void {
    if (this.throttleButtons.has(source)) return
    const overlap = this.throttleButtons.size > 0
    this.throttleButtons.add(source)
    if (overlap) this.cancelThrottle()
    else this.throttleEdge(source, direction, 'press', timeMs)
  }
  /** Pointer strokes can start and end between polls. Both paths sample the same axis. */
  sampleTouchDrive(value: number, timeMs?: number): void {
    const clean = finiteAxis(value)
    this.external.y = clean
    this.touchDrive.sample(clean, this, timeMs)
  }
  pressThrottle(direction: number, timeMs = performance.now()): void {
    if (!Number.isFinite(direction) || direction === 0) return
    const dir = direction > 0 ? 1 : -1
    this.throttleDown(dir > 0 ? 'touchUp' : 'touchDown', dir, timeMs)
  }
  releaseThrottle(direction: number, timeMs?: number): void {
    if (!Number.isFinite(direction) || direction === 0) return
    const dir = direction > 0 ? 1 : -1
    const source = dir > 0 ? 'touchUp' : 'touchDown'
    if (this.throttleButtons.delete(source) && timeMs !== undefined) {
      this.throttleEdge(source, dir, 'release', timeMs)
    }
  }
  private get touchThrottleHeld(): boolean { return this.throttleButtons.has('touchUp') || this.throttleButtons.has('touchDown') }
  conflictingThrottle(jet: boolean, source?: string): boolean {
    if (this.opposedPad) return true
    let count = this.throttleButtons.size - Number(source !== undefined && this.throttleButtons.has(source))
    for (const axis of this.throttleAxes) {
      if (!axis.direction || axis.name === source) continue
      if (jet && (axis === this.driveStick || axis === this.touchDrive)) continue
      count++
    }
    return count > (source === undefined ? 1 : 0)
  }
  /**
   * Let go of every held key, the throttle hold and mouse fire, as if each were released (#747):
   * opening Search in a world does this, so a key held as it opened, or one whose release a shortcut
   * swallowed, never drives on after it closes. A key still physically down drives again only on its
   * next press. Toggles (wings, Zorb) stay as they are, unlike releaseAll.
   */
  releaseHeld(): void {
    this.keys.clear(); this.throttleButtons.clear(); this.cancelThrottle(); this.mouseFire = false; this.mouseRollLeft = false; this.mouseRollRight = false
    this.notifyClear()
  }
  takeThrottlePresses() { return this.throttlePresses.length ? this.throttlePresses.splice(0) : undefined }

  private readonly unbindListeners: Array<() => void> = []

  constructor(target: Window = window) {
    const listen = <T extends Event>(
      emitter: { addEventListener(type: string, fn: EventListener): void; removeEventListener?: (type: string, fn: EventListener) => void },
      type: string,
      fn: (e: T) => void,
    ) => {
      const handler = fn as EventListener
      emitter.addEventListener(type, handler)
      if (typeof emitter.removeEventListener === 'function') {
        this.unbindListeners.push(() => emitter.removeEventListener!(type, handler))
      }
    }

    listen<KeyboardEvent>(target as unknown as EventTarget, 'keydown', (e) => {
      if (this.typing || e.repeat) return
      // A key pressed with Ctrl or Command held is a shortcut (Search's Ctrl or Command K, the
      // browser's own), never driving (#747). Its release still clears below. On a Mac a letter's
      // release while Command is held may never arrive, so it must not be recorded as held.
      if (e.metaKey) this.releaseHorn('key') // On a Mac, T's own release may never come now.
      if (e.ctrlKey || e.metaKey) return
      if (isEditableTarget(e.target)) return
      if (this.suspended) {
        if (HELD_DRIVE_KEYS.has(e.code) && !(this.jumpOnSpace && e.code === 'KeyF')) this.keys.add(e.code)
        return
      }
      this.keys.add(e.code)
      if (e.code === 'KeyW' || e.code === 'ArrowUp' || e.code === 'KeyS' || e.code === 'ArrowDown') {
        this.throttleEdge('driveKeys', 0, 'cancel', e.timeStamp)
      }
      const shift = e.code === 'ShiftLeft' || e.code === 'ShiftRight', swapped = this.jumpOnSpace
      if (swapped && !this.reySwimming) {
        if (e.code === 'KeyQ' || e.code === 'KeyE') this.strafeTap = Number(this.keys.has('KeyE')) - Number(this.keys.has('KeyQ'))
        if (e.code === 'Space') this.jumpTap = true
        if (e.code === 'KeyC' || e.code === 'KeyF') this.tuckTap = true
      }
      if (swapped ? e.code === 'Space' : shift) this.cancelThrottle()
      if (!swapped && !this.reySwimming) {
        if (e.code === 'KeyR' || (e.code === 'KeyE' && !this.strafeEnabled)) this.throttleDown(e.code, 1, e.timeStamp)
        if (e.code === 'KeyF' || (e.code === 'KeyQ' && !this.strafeEnabled)) this.throttleDown(e.code, -1, e.timeStamp)
      }
      if (e.code === 'Space') {
        if (!swapped) this.pressSpecial(true)
        e.preventDefault()
      }
      if (e.code === 'KeyZ') this.toggleZorb()
      if (e.code === 'KeyU') this.requestFlip()
      if (e.code === 'KeyH') this.pressHorn('key')
      if (e.code === 'KeyN' && !e.repeat) this.requestWave()
    })
    listen<GamepadEvent>(target as unknown as EventTarget, 'gamepaddisconnected', event => {
      this.padSpecialWasDown = false
      // A replacement can occupy the same slot with the same model before the next poll.
      if (this.throttlePad?.index === event.gamepad.index && this.throttlePad?.id === event.gamepad.id) {
        this.forgetThrottlePad()
      }
    })
    listen<KeyboardEvent>(target as unknown as EventTarget, 'keyup', (e) => {
      this.keys.delete(e.code); this.throttleButtons.delete(e.code); if (e.code === 'KeyH') this.releaseHorn('key')
      // A Mac sends no keyup for a key lifted while Command is down, so any key held before Command
      // may be up already: let go of them all, here and in the camera, or the vehicle drives on (#952).
      if (e.code === 'MetaLeft' || e.code === 'MetaRight') this.releaseHeld()
    })
    // Optional Mouse 4 / 5 side thumb buttons mirror Q / E (Cyber yaw) during active play.
    listen<PointerEvent>(target as unknown as EventTarget, 'pointerdown', (e) => {
      if (e.button !== 3 && e.button !== 4) return
      if (this.suspended || this.typing) return
      if (isEditableTarget(e.target)) return
      e.preventDefault()
      if (e.button === 3) this.mouseRollLeft = true
      else this.mouseRollRight = true
    })
    listen<PointerEvent>(target as unknown as EventTarget, 'pointerup', (e) => {
      if (e.button === 3) this.mouseRollLeft = false
      else if (e.button === 4) this.mouseRollRight = false
    })
    listen<Event>(target as unknown as EventTarget, 'pointercancel', () => {
      this.mouseFire = false
      this.mouseRollLeft = false
      this.mouseRollRight = false
    })
    listen<MouseEvent>(target as unknown as EventTarget, 'auxclick', (e) => {
      if ((e.button === 3 || e.button === 4) && !this.suspended && !this.typing) e.preventDefault()
    })
    const clearHeldAndAxes = () => {
      this.releaseHeld()
      const s = this.state
      s.x = 0; s.y = 0; s.z = 0; s.w = 0; s.brakes = false; s.fire = false
      if (this.jumpOnSpace) s.sprint = false
    }
    listen<Event>(target as unknown as EventTarget, 'blur', clearHeldAndAxes)
    const doc = (target as { document?: Document }).document
      ?? (typeof document !== 'undefined' && typeof window !== 'undefined' && target === window ? document : undefined)
    if (typeof doc?.addEventListener === 'function') {
      listen<Event>(doc as unknown as EventTarget, 'visibilitychange', () => { if (doc.hidden) clearHeldAndAxes() })
      listen<Event>(doc as unknown as EventTarget, 'pointerlockchange', () => {
        if ((doc as { pointerLockElement?: unknown }).pointerLockElement) return
        if (!this.mouseFire && !this.mouseRollLeft && !this.mouseRollRight) return
        this.mouseFire = false
        this.mouseRollLeft = false
        this.mouseRollRight = false
        this.state.fire = false
        if (this.keys.size === 0) this.state.w = 0
        this.notifyClear()
      })
    }
  }

  /** Detach all window/document event listeners and release held inputs. */
  dispose(): void {
    while (this.unbindListeners.length) this.unbindListeners.pop()!()
    this.releaseAll()
  }

  /**
   * Whether a physical key is down right now (KeyboardEvent.code). For a vehicle that gives a
   * key its own meaning, where the shared axes cannot say which key produced a value. False
   * while input is suspended or another mode has taken the key (roam camera).
   */
  held(code: string): boolean { return !this.suspended && !this.typing && this.keys.has(code) }

  /**
   * Brakes locked on, with nothing else reaching the vehicle from keys, pads or thumbs: while the build
   * camera flies free of it (#542). It holds through typing and menus too, so a vehicle on a slope stays put.
   */
  private locked = false
  get brakesLocked(): boolean { return this.locked }
  set brakesLocked(on: boolean) {
    if (on === this.locked) return
    this.locked = on
    this.cancelThrottle()
    if (!on) this.state.brakes = false
  }

  /**
   * Whether the vehicle ability control is physically down right now: Space on the keyboard or
   * Y on a gamepad. `state.special` is a toggle, so a vehicle that treats the control as a hold
   * (Cyber Standard's thrusters, #970) reads the release here and clears the toggle itself.
   * Touch is not included: its button presses and releases the toggle on its own.
   * A menu or a text field lets go of both, though the pad is not read again until it closes.
   */
  specialHeld(): boolean {
    return this.held('Space') || (!this.suspended && !this.typing && this.padSpecialWasDown)
  }

  /** Call once per rendered frame, before the fixed steps. */
  poll(physicsDue = true): InputState {
    const s = this.gather()
    if (physicsDue || this.locked || this.reySwimming) this.clearReyTaps()
    if (this.jumpOnSpace) s.zorb = false
    if (this.locked) {
      s.x = 0; s.y = 0; s.z = 0; s.w = 0; s.fire = false
      if (this.jumpOnSpace) s.sprint = false
      if (!s.brakes) { s.brakes = true; this.cancelThrottle() }
    }
    return s
  }

  private gather(): InputState {
    const s = this.state
    if (this.jumpOnSpace) s.sprint = false
    if (this.typing) {
      if (this.keys.size) this.keys.clear()
      this.mouseFire = false
      this.mouseRollLeft = false; this.mouseRollRight = false
      s.x = 0; s.y = 0; s.z = 0; s.w = 0; s.brakes = false; s.fire = false
      return s
    }
    if (this.suspended) {
      // Drop non-drive keys and held mouse fire on suspend so resuming never fires without a fresh press.
      if (this.keys.size) {
        for (const code of this.keys) if (!HELD_DRIVE_KEYS.has(code)) this.keys.delete(code)
      }
      this.mouseFire = false
      this.mouseRollLeft = false; this.mouseRollRight = false
      s.x = 0; s.y = 0; s.z = 0; s.w = 0; s.brakes = false; s.fire = false
      return s
    }
    const keys = this.keys
    const mouseW = (this.mouseRollRight ? 1 : 0) - (this.mouseRollLeft ? 1 : 0)
    if (keys.size > 0) {
      let vx = 0
      if (keys.has('KeyA')) vx -= 1
      if (keys.has('ArrowLeft')) vx -= 1
      if (keys.has('KeyD')) vx += 1
      if (keys.has('ArrowRight')) vx += 1
      s.x = vx < -1 ? -1 : vx > 1 ? 1 : vx

      let vy = 0
      if (keys.has('KeyS')) vy -= 1
      if (keys.has('ArrowDown')) vy -= 1
      if (keys.has('KeyW')) vy += 1
      if (keys.has('ArrowUp')) vy += 1
      s.y = vy < -1 ? -1 : vy > 1 ? 1 : vy

      const qe = Number(keys.has('KeyE')) - Number(keys.has('KeyQ'))
      if (this.hoverSubTrim || this.reySwimming) {
        const vz = this.reySwimming ? qe + mouseW : qe + Number(keys.has('KeyR')) - Number(keys.has('KeyF'))
        s.z = vz < -1 ? -1 : vz > 1 ? 1 : vz
        s.w = 0
      } else {
        // R closes portals for Rey and must not also trigger a jump.
        s.z = this.jumpOnSpace ? 0 : Number(keys.has('KeyR')) - Number(keys.has('KeyF'))
        const vw = qe + mouseW
        s.w = vw < -1 ? -1 : vw > 1 ? 1 : vw
      }
      s.brakes = this.jumpOnSpace ? keys.has('Space') : keys.has('ShiftLeft') || keys.has('ShiftRight')
      s.fire = keys.has('KeyL') || keys.has('Enter') || this.mouseFire
    } else {
      s.x = 0; s.y = 0; s.z = this.reySwimming ? mouseW : 0; s.w = this.hoverSubTrim || this.reySwimming ? 0 : mouseW
      s.brakes = false
      s.fire = this.mouseFire
    }

    const pads = readGamepads()
    let pad: Gamepad | null = null
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i]
      if (p && p.connected) { pad = p; break }
    }
    if (this.throttlePad && (!pad || this.throttlePad.index !== pad.index || this.throttlePad.id !== pad.id)) {
      this.forgetThrottlePad()
    }
    this.throttlePad = pad
    // West face button (X / Square). Only Rey consumes this one-shot.
    const waveDown = !!pad?.buttons[2]?.pressed
    if (waveDown && !this.padWaveWasDown) this.requestWave()
    this.padWaveWasDown = waveDown
    const rt = finiteTrigger(pad?.buttons[7]?.value), lt = finiteTrigger(pad?.buttons[6]?.value)
    const up = !!pad?.buttons[12]?.pressed, down = !!pad?.buttons[13]?.pressed
    const bothTriggers = rt > NEUTRAL && lt > NEUTRAL
    const opposed = bothTriggers || (up && down)
    if (opposed && !this.opposedPad) this.cancelThrottle()
    this.opposedPad = opposed
    // Opposed buttons sum to zero while both are still held. Only a physical
    // release can rearm them for the next stroke.
    if (bothTriggers) this.triggers.waitForNeutral = true
    else this.triggers.sample(rt - lt, this)
    this.rightStick.sample(-finiteAxis(pad?.axes[3]), this)
    if (up && down) this.dpad.waitForNeutral = true
    else this.dpad.sample(Number(up) - Number(down), this)
    this.driveStick.sample(-finiteAxis(pad?.axes[1]), this)
    this.touchDrive.sample(finiteAxis(this.external.y), this)
    this.externalThrottle.sample(this.touchThrottleHeld ? 0 : finiteAxis(this.external.z), this)
    if (pad) {
      const a0 = finiteAxis(pad.axes[0])
      const px = Math.abs(a0) < 0.12 ? 0 : a0
      const trigger = rt - lt
      const a1 = finiteAxis(pad.axes[1])
      const py = Math.abs(trigger) > 0.05 ? trigger : -(Math.abs(a1) < 0.12 ? 0 : a1)
      if (px !== 0) s.x = px
      if (py !== 0) s.y = py
      if (!s.w) {
        const a2 = finiteAxis(pad.axes[2])
        s.w = Math.abs(a2) < 0.12 ? 0 : a2
      }
      // Throttle (z) on the right stick's vertical axis, with the D-pad as a digital fallback.
      // The jet uses z to lift off. The hovercraft uses it for submarine trim.
      const a3 = finiteAxis(pad.axes[3])
      const pz = -(Math.abs(a3) < 0.12 ? 0 : a3) || (Number(up) - Number(down))
      if (pz !== 0) s.z = pz
      s.brakes = s.brakes || Boolean(pad.buttons[1]?.pressed)
      s.fire = s.fire || Boolean(pad.buttons[0]?.pressed)
      const specialDown = Boolean(pad.buttons[3]?.pressed)
      if (specialDown && !this.padSpecialWasDown) this.pressSpecial(true)
      this.padSpecialWasDown = specialDown
    } else {
      this.padSpecialWasDown = false
    }
    const ext = this.external
    if (ext.x !== undefined && Number.isFinite(ext.x)) s.x = Math.max(-1, Math.min(1, s.x + ext.x))
    if (ext.y !== undefined && Number.isFinite(ext.y)) s.y = Math.max(-1, Math.min(1, s.y + ext.y))
    if (ext.z !== undefined && Number.isFinite(ext.z)) s.z = Math.max(-1, Math.min(1, s.z + ext.z))
    if (ext.w !== undefined && Number.isFinite(ext.w)) s.w = Math.max(-1, Math.min(1, s.w + ext.w))
    if (this.crabTapUntil) {
      if (s.w || performance.now() >= this.crabTapUntil) this.crabTapUntil = 0
      else s.w = this.crabDirection
    }
    if (this.jumpOnSpace) {
      // Full stick travel sprints, leaving the other thumb free to jump.
      s.sprint = keys.has('ShiftLeft') || keys.has('ShiftRight') ||
        Math.hypot(ext.x ?? 0, ext.y ?? 0) > .86 || !!pad?.buttons[10]?.pressed
      if (!this.reySwimming) {
        if (keys.has('KeyC') || keys.has('KeyF') || this.tuckTap || this.touchTuckTap) s.z = -1
        s.brakes ||= this.jumpTap || this.touchJumpTap
        if (!s.w) s.w = this.strafeTap
      }
    }
    if (this.reySwimming) s.w = 0
    s.brakes ||= ext.brakes ?? false
    if (s.brakes && !this.brakeWasDown) this.cancelThrottle()
    this.brakeWasDown = s.brakes
    s.fire ||= ext.fire ?? false
    if (this.fireGate) s.fire = this.fireGate(s.fire)
    return s
  }

  /** The gear rack's: keeps a press while the gear in hand is not ready to be seen working (GearRack.whenReady). */
  fireGate: ((fire: boolean) => boolean) | null = null

  /**
   * Let go of everything, toggles included: wings or flight mode (`special`), Zorb, held keys,
   * the touch and gear controls' additions and a held mouse fire. For entering a different
   * world, where the player arrives in a fresh vehicle (src/core/worldEntry.ts). Suspending
   * input (the menus) keeps the toggles; this does not.
   */
  releaseAll(preserveHeld = false): void {
    this.physicalSpecial = null
    this.cancelThrottle()
    if (preserveHeld) {
      for (const code of this.keys) if (!HELD_DRIVE_KEYS.has(code)) this.keys.delete(code)
    } else {
      this.keys.clear()
    }
    this.throttleButtons.clear()
    const s = this.state
    s.x = 0; s.y = 0; s.z = 0; s.w = 0
    if (this.jumpOnSpace) s.sprint = false
    s.brakes = false; s.special = false; s.fire = false; s.zorb = false
    for (const key in this.external) delete this.external[key as keyof typeof this.external]
    this.mouseFire = false
    this.mouseRollLeft = false
    this.mouseRollRight = false
    this.flipRequested = false
    this.notifyClear()
  }

  /** Ask for Flip upright (the U key, or a touch button): the local vehicle takes it next step. */
  requestFlip(): void {
    this.cancelThrottle()
    this.flipRequested = true
  }

  /** Whether Flip upright was asked for since the last call. The local vehicle calls this each step. */
  takeFlip(): boolean {
    const asked = this.flipRequested
    this.flipRequested = false
    return asked
  }
  private flipRequested = false

  /** The horn starts (`down`) or stops. The shell sets this to the audio's horn. It changes nothing about the drive. */
  onHorn?: (down: boolean) => void
  private hornStarted = -Infinity
  private lastToot = -Infinity
  /** Keep even a short tap until the next wildlife observation. */
  get gentleHonk() { return performance.now() - this.lastToot < 900 }
  /** What is holding the horn: the H key, its row in the HUD, a finger on your vehicle. */
  private readonly hornHolds = new Set<HornHold>()
  /** Hold the horn (#1039): it sounds until everything that holds it lets go. */
  pressHorn(by: HornHold): void {
    // Pressed twice with no release between: that release was lost, so this is a new horn.
    this.releaseHorn(by)
    this.hornHolds.add(by)
    if (this.hornHolds.size === 1) {
      this.hornStarted = performance.now()
      this.onHorn?.(true)
    }
  }
  releaseHorn(by: HornHold): void {
    if (this.hornHolds.delete(by) && !this.hornHolds.size) {
      const now = performance.now()
      if (now - this.hornStarted < 650) this.lastToot = now
      this.onHorn?.(false)
    }
  }
  /** Everything lets go at once: a pause, a menu, typing, another window. A key still down honks again only on its next press. */
  private endHorn(): void {
    if (!this.hornHolds.size) return
    this.hornHolds.clear(); this.onHorn?.(false)
  }
  /** Ask for a wave (the N key, or the accessory row): a rider that can wave takes it next step (#889). */
  requestWave(now = performance.now()): void {
    this.waveRequested = true
    this.waveRequestedAt = now
  }

  /** Whether a wave was asked for since the last call. The local rider calls this each step. */
  takeWave(now = performance.now()): boolean {
    // A press is for now. One made where it could not act (another vehicle, inside the Zorb, while
    // paused) must not fire a wave later, when the player has forgotten it.
    const asked = this.waveRequested && now - this.waveRequestedAt <= WAVE_REQUEST_MS
    this.waveRequested = false
    return asked
  }
  private padWaveWasDown = false
  private waveRequestedAt = 0
  private waveRequested = false

  /**
   * Switch zorb mode: the Z key, the touch ZORB button and the left column's Zorb all come here.
   * Turning it on also turns the wings (or the jet's flight mode, `special`) off at once (the
   * owner, 22 November 2026: "if I have wings on, then tap zorb, wings should turn off as the
   * zorb turns on"). The ball already stowed them for the ride and cleared `special` when it
   * ended (src/vehicles/zorb.ts, `hold`); clearing it here too makes the Wings button go dark
   * with the press, and the same state message carries both changes to other players. Inside
   * the ball Space closes it and opens the wings (pressSpecial).
   */
  /**
   * The special press (Space, the pad's Y, the touch WINGS, MODE, ROOF or HOP button, the left
   * column's Wings and Flight): flips the vehicle's own Space mode (wings, the jet's flight mode,
   * the hovercraft's sub, the Omega's roof). Inside the Zorb, on every vehicle, it is the ball's:
   * each press pulses the shield and hops (issue 527, which replaces the 30 November rule that
   * Space closed the ball). The ball reads each change of `special` as one press and keeps it
   * from the vehicle (zorb.ts, `hold`), and stows whatever it set when the ball closes, so to
   * change the vehicle's mode the player turns the Zorb off first.
   */
  pressSpecial(physical = false): void {
    this.physicalSpecial = physical && !this.state.zorb ? 'pressed' : null
    this.cancelThrottle()
    this.state.special = !this.state.special
  }

  toggleZorb(): void {
    if (this.jumpOnSpace) {
      this.state.zorb = false
      this.pressSpecial()
      return
    }
    this.physicalSpecial = null
    this.cancelThrottle()
    this.state.zorb = !this.state.zorb
    if (this.state.zorb) this.state.special = false
  }

  /** Set by the game when the pointer is held on the canvas; ignored while paused or typing in Chat. */
  private mouseFireHeld = false
  get mouseFire(): boolean { return this.mouseFireHeld }
  set mouseFire(value: boolean) { this.mouseFireHeld = value && !this.paused && !this.editing }
  private mouseRollLeft = false
  private mouseRollRight = false
  private brakeWasDown = false
  private padSpecialWasDown = false
  private physicalSpecial: 'pressed' | 'cancelled' | null = null

  /** Only hold-based vehicles call this. Remember the press at event time so a tap
   * between physics steps cannot leave Space toggled on. Touch owns its release. */
  syncHeldSpecial(): void {
    if (!this.physicalSpecial || this.state.zorb) return
    this.state.special = this.physicalSpecial === 'pressed' && this.specialHeld()
    if (!this.state.special) this.physicalSpecial = null
  }
}
