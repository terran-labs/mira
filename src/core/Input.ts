/**
 * Input: keyboard and gamepad mapped to the original Mars Explorer control vector.
 *
 * Original mapping (VehicleMe.js): input.x Horizontal, input.y Vertical, input.z Throttle,
 * input.w Yaw, Space toggles the special ability (buggy wings, jet hover), Shift brakes.
 * X toggles zorb mode, the original "/x" command (Messaging.js 67, Settings.js 423).
 */

import { readGamepads } from '../../shared/gamepad'

export interface InputState {
  /** -1 left to +1 right. */
  x: number
  /** -1 back or pitch down to +1 forward or pitch up. */
  y: number
  /** Throttle, -1 to +1. */
  z: number
  /** Yaw, -1 to +1. */
  w: number
  brakes: boolean
  /** Toggled ability: buggy wings, jet hover mode. */
  special: boolean
  fire: boolean
  /** Toggled: ride inside a zorb ball (src/vehicles/zorb.ts). */
  zorb: boolean
}

/** Input states whose next Zorb close keeps `special` on (Input.pressSpecial). */
export const KEEP_SPECIAL_ON_EXIT = new WeakSet<InputState>()

export function emptyInput(): InputState {
  return { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false, zorb: false }
}

const HELD_DRIVE_KEYS = new Set([
  'KeyW', 'KeyS', 'KeyA', 'KeyD',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'KeyR', 'KeyF', 'KeyE', 'KeyQ',
  'ShiftLeft', 'ShiftRight',
])

export class Input {
  readonly state: InputState = emptyInput()
  /** Additive UI controls. Special and zorb remain toggles on state; see `toggleZorb`. */
  readonly external: Partial<Omit<InputState, 'special' | 'zorb'>> = {}
  /** E/Q also drive vertical trim for the hovercraft's submarine mode. */
  hoverSubTrim = false
  private readonly keys = new Set<string>()
  /** Set true by UI code (chat, text fields) to stop driving while typing. */
  private paused = false
  get suspended(): boolean { return this.paused }
  set suspended(value: boolean) {
    if (value && !this.paused) this.clearThrottle()
    this.paused = value
  }
  /**
   * Set by the chat field while it has focus (src/ui/chat). Separate from `suspended`, which
   * the shell recomputes from its own state at pause, menu and invite changes: typing must
   * hold however those change, and nothing but the chat field clears it.
   */
  private editing = false
  get typing(): boolean { return this.editing }
  set typing(value: boolean) {
    if (value && !this.editing) this.clearThrottle()
    this.editing = value
  }

  throttleRevision = 0
  private clearThrottle(): void {
    this.throttlePresses.length = 0
    this.throttleRevision++
  }

  private readonly throttlePresses: { direction: number; at: number }[] = []
  pressThrottle(direction: number, timeMs = performance.now()): void {
    if (this.suspended || this.typing || this.state.zorb) return
    if (this.throttlePresses.length >= 2) this.throttlePresses.shift()
    this.throttlePresses.push({ direction, at: timeMs / 1000 })
  }
  takeThrottlePresses() { return this.throttlePresses.length ? this.throttlePresses.splice(0) : undefined }

  constructor(target: Window = window) {
    target.addEventListener('keydown', (e) => {
      if (this.typing || e.repeat) return
      const isField =
        (typeof HTMLInputElement !== 'undefined' && e.target instanceof HTMLInputElement) ||
        (typeof HTMLTextAreaElement !== 'undefined' && e.target instanceof HTMLTextAreaElement)
      if (isField) return
      if (this.suspended) {
        if (HELD_DRIVE_KEYS.has(e.code)) this.keys.add(e.code)
        return
      }
      this.keys.add(e.code)
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') this.clearThrottle()
      if (e.code === 'KeyE' || e.code === 'KeyR') this.pressThrottle(1, e.timeStamp)
      if (e.code === 'KeyQ' || e.code === 'KeyF') this.pressThrottle(-1, e.timeStamp)
      if (e.code === 'Space') {
        this.pressSpecial()
        e.preventDefault()
      }
      if (e.code === 'KeyX') this.toggleZorb()
      if (e.code === 'KeyU') this.requestFlip()
    })
    target.addEventListener('keyup', (e) => this.keys.delete(e.code))
    target.addEventListener('blur', () => { this.keys.clear(); this.clearThrottle() })
  }

  /**
   * Whether a physical key is down right now (KeyboardEvent.code). For a vehicle that gives a
   * key its own meaning, where the shared axes cannot say which key produced a value. False
   * while input is suspended or another mode has taken the key (roam camera).
   */
  held(code: string): boolean { return !this.suspended && !this.typing && this.keys.has(code) }

  private axis(neg: string[], pos: string[]): number {
    let v = 0
    for (const k of neg) if (this.keys.has(k)) v -= 1
    for (const k of pos) if (this.keys.has(k)) v += 1
    return Math.max(-1, Math.min(1, v))
  }

  /** Call once per rendered frame, before the fixed steps. */
  poll(): InputState {
    const s = this.state
    if (this.typing) {
      this.keys.clear()
      Object.assign(s, emptyInput(), { special: s.special, zorb: s.zorb })
      return s
    }
    if (this.suspended) {
      // Drop non-drive keys and held mouse fire on suspend so resuming never fires without a fresh press.
      for (const code of [...this.keys]) if (!HELD_DRIVE_KEYS.has(code)) this.keys.delete(code)
      this.mouseFire = false
      Object.assign(s, emptyInput(), { special: s.special, zorb: s.zorb })
      return s
    }
    s.x = this.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight'])
    s.y = this.axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp'])
    s.z = this.hoverSubTrim ? this.axis(['KeyF', 'KeyQ'], ['KeyR', 'KeyE']) : this.axis(['KeyF'], ['KeyR'])
    s.w = this.hoverSubTrim ? 0 : this.axis(['KeyQ'], ['KeyE'])
    s.brakes = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')
    s.fire = this.keys.has('KeyL') || this.keys.has('Enter') || this.mouseFire

    const pad = readGamepads().find((p) => p && p.connected)
    if (pad) {
      const dz = (v: number) => (Math.abs(v) < 0.12 ? 0 : v)
      const px = dz(pad.axes[0] ?? 0)
      const trigger = (pad.buttons[7]?.value ?? 0) - (pad.buttons[6]?.value ?? 0)
      const py = Math.abs(trigger) > 0.05 ? trigger : -dz(pad.axes[1] ?? 0)
      if (px !== 0) s.x = px
      if (py !== 0) s.y = py
      s.w = s.w || dz(pad.axes[2] ?? 0)
      // Throttle (z) on the right stick's vertical axis, with the D-pad as a digital fallback.
      // The jet uses z to lift off. The hovercraft uses it for submarine trim.
      const pz = -dz(pad.axes[3] ?? 0) || (pad.buttons[12]?.pressed ? 1 : 0) - (pad.buttons[13]?.pressed ? 1 : 0)
      if (pz !== 0) s.z = pz
      s.brakes = s.brakes || Boolean(pad.buttons[1]?.pressed)
      s.fire = s.fire || Boolean(pad.buttons[0]?.pressed)
      const specialDown = Boolean(pad.buttons[3]?.pressed)
      if (specialDown && !this.padSpecialWasDown) this.pressSpecial()
      this.padSpecialWasDown = specialDown
    }
    for (const axis of ['x', 'y', 'z', 'w'] as const) {
      s[axis] = Math.max(-1, Math.min(1, s[axis] + (this.external[axis] ?? 0)))
    }
    s.brakes ||= this.external.brakes ?? false
    s.fire ||= this.external.fire ?? false
    return s
  }

  /**
   * Let go of everything, toggles included: wings or flight mode (`special`), Zorb, held keys,
   * the touch and gear controls' additions and a held mouse fire. For entering a different
   * world, where the player arrives in a fresh vehicle (src/core/worldEntry.ts). Suspending
   * input (the menus) keeps the toggles; this does not.
   */
  releaseAll(preserveHeld = false): void {
    this.clearThrottle()
    if (preserveHeld) {
      for (const code of [...this.keys]) if (!HELD_DRIVE_KEYS.has(code)) this.keys.delete(code)
    } else {
      this.keys.clear()
    }
    Object.assign(this.state, emptyInput())
    for (const key of Object.keys(this.external) as (keyof typeof this.external)[]) delete this.external[key]
    this.mouseFire = false
    this.flipRequested = false
  }

  /** Ask for Flip upright (the U key, or a touch button): the local vehicle takes it next step. */
  requestFlip(): void {
    this.flipRequested = true
  }

  /** Whether Flip upright was asked for since the last call. The local vehicle calls this each step. */
  takeFlip(): boolean {
    const asked = this.flipRequested
    this.flipRequested = false
    return asked
  }
  private flipRequested = false

  /**
   * Switch zorb mode: the X key, the touch ZORB button and the left column's Zorb all come here.
   * Turning it on also turns the wings (or the jet's flight mode, `special`) off at once (the
   * owner, 22 November 2026: "if I have wings on, then tap zorb, wings should turn off as the
   * zorb turns on"). The ball already stowed them for the ride and cleared `special` when it
   * ended (src/vehicles/zorb.ts, `hold`); clearing it here too makes the Wings button go dark
   * with the press, and the same state message carries both changes to other players. Inside
   * the ball Space closes it and opens the wings (pressSpecial).
   */
  /**
   * The special press (Space, the pad's Y, the touch WINGS or FLIGHT button, the left column's
   * Wings and Flight): flips the wings or the jet's flight mode. Inside the Zorb it closes the
   * ball and opens them instead (owner, 30 November 2026: "Tapping the spacebar when the Zorb
   * is open should close the Zorb and open the wings"). It replaces the Zorb hop on Space. The
   * ball stows the wings when it closes (zorb.ts, `hold`); KEEP_SPECIAL_ON_EXIT tells it this
   * close is the one that keeps them open.
   */
  pressSpecial(): void {
    this.clearThrottle()
    if (this.state.zorb) {
      this.state.zorb = false
      this.state.special = true
      KEEP_SPECIAL_ON_EXIT.add(this.state)
      return
    }
    this.state.special = !this.state.special
  }

  toggleZorb(): void {
    this.clearThrottle()
    this.state.zorb = !this.state.zorb
    if (this.state.zorb) this.state.special = false
  }

  /** Set by the game when the pointer is held on the canvas. */
  mouseFire = false
  private padSpecialWasDown = false
}
