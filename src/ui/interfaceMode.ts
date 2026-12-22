/**
 * The Hidden interface (hud.mode 2): nothing on screen but the world. The Driving view
 * (hud.mode 1) needs nothing here: Shell treats it exactly as a captured cursor, through the
 * same decision, so the two cannot drift apart. This module only owns the key, the cycle and
 * the photo-mode veil with its one-line hint.
 */
import { interfaceMode } from './inspector/params'
import { params } from '../../shared/params'
import { flashSwitches } from '../core/flashSwitches'
import './interface-mode.css'

/** The key that cycles Full, Driving and Hidden. Free in Input.ts and every Shell shortcut. */
export const INTERFACE_KEY = 'KeyI'
export const HIDDEN_HINT_MS = 2000

/** Full, Driving, Hidden, Full. */
export function nextInterfaceMode(value: number): number {
  const current = Number.isFinite(value) ? Math.round(value) : 0
  return (((current + 1) % 3) + 3) % 3
}

/** Set the mode through the registry, so the Me panel's control and Shell both follow. */
export function setInterfaceMode(value: number): void {
  if (interfaceMode.value !== value) params.set(interfaceMode.def.id, value, 'local')
}

/**
 * Applies the Hidden mode to the page: the class that hides every overlay, and the hint shown
 * once on entry. `playing` is whether the driving view is on screen; the lobby, menus and
 * pause are never hidden, so a player can always find their way back.
 */
export class InterfaceVeil {
  private readonly hint = document.createElement('div')
  private readonly hideHint = () => { this.hint.hidden = true }
  private timer: ReturnType<typeof setTimeout> | undefined
  private bare = false
  /** ?capture=1: the page is down to the canvas (html.is-capture) while driving. */
  private filming = false
  /** ?capture=1 given up for this visit with Escape: the interface stays. */
  private captureReleased = false
  private readonly releaseCapture = (event: KeyboardEvent) => {
    if (event.code !== 'Escape' || this.captureReleased) return
    this.captureReleased = true
    this.setFilming(false)
  }

  constructor(parent: HTMLElement = document.body) {
    this.hint.className = 'interface-hint'
    this.hint.setAttribute('role', 'status')
    this.hint.textContent = 'Interface hidden · press I to bring it back'
    this.hint.hidden = true
    parent.append(this.hint)
    if (flashSwitches.capture) addEventListener('keydown', this.releaseCapture, true)
  }

  /**
   * ?capture=1 (core/flashSwitches.ts, tools/cinema.mjs): only while driving, nothing on the page
   * but the canvas (interface-mode.css). The lobby, loading, menus and pause keep their interface,
   * so an accidental ?capture=1 is not a blank page, and Escape gives the interface back for the visit.
   */
  private setFilming(on: boolean): void {
    if (on === this.filming) return
    this.filming = on
    document.documentElement.classList.toggle('is-capture', on)
  }

  update(playing: boolean): void {
    if (flashSwitches.capture) this.setFilming(playing && !this.captureReleased)
    const bare = playing ? Math.round(interfaceMode.value) === 2 : false
    if (bare === this.bare) return
    this.bare = bare
    document.body.classList.toggle('is-bare-interface', bare)
    clearTimeout(this.timer)
    // ?capture=1 is filming: the hint would be in the picture.
    const hint = bare && !flashSwitches.capture
    this.hint.hidden = !hint
    if (hint) this.timer = setTimeout(this.hideHint, HIDDEN_HINT_MS)
  }

  dispose(): void { removeEventListener('keydown', this.releaseCapture, true); this.setFilming(false); clearTimeout(this.timer); document.body.classList.remove('is-bare-interface'); this.hint.remove() }
}
