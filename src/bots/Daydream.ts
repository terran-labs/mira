/**
 * Daydream: when the player leaves the controls alone, their own vehicle goes exploring.
 *
 * After `daydream.seconds` without a key, touch, click, wheel or gamepad input while playing,
 * a Mind takes the controls: it follows roads, strikes out for ground it has not seen, tails
 * bots and shows off. Any input hands the vehicle straight back. It writes only to the input
 * layer, exactly where the keyboard and touch stick write, so the vehicle's physics, the
 * network and the camera cannot tell the difference, and it never teleports the player.
 *
 * It does nothing in the lobby or a menu (input is suspended there), in a hidden tab, or for
 * a vehicle no pilot can drive yet. Nor does it begin by itself beside an animal that notices
 * visitors: whoever stopped there is watching it (#1194), nor before the first touch of the controls
 * of a visit that began beside an animal from a link: whoever opened it came to look (#1065).
 */
import { readGamepads } from '../../shared/gamepad'
import { params, worldSeed } from '../../shared/params'
import { CAMERA_MODE, camMode, normalizeCameraMode } from '../core/ChaseCamera'
import type { Game, System } from '../core/Game'
import { emptyInput } from '../core/Input'
import type { Vehicle } from '../vehicles/Vehicle'
import { wildlifeCompanyAt } from '../world/wildlifeRegistry'
import type { BotTerrain } from './BotBrain'
import { Mind, type MindOptions } from './mind/Mind'
import type { Personality } from './mind/personality'
import { daydreamSeconds } from './params'
import { setLiveText } from '../ui/liveText'
import { createPilot } from './pilot'
import type { Navigator, Pilot } from './pilot/types'

/** Lively by design: the owner asked for rambunctious and playful. */
export const DAYDREAM_PERSONALITY: Personality = { boldness: 0.7, curiosity: 0.85, sociability: 0.5, mischief: 0.7, patience: 0.35, archetype: 'explorer' }

const ALWAYS_EXIT_KEYS = new Set([
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Space', 'ShiftRight', 'KeyR', 'KeyF', 'KeyZ', 'KeyU', 'KeyL', 'Enter',
])
const ROAM_CAMERA_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft'])
const TOUCH_EXIT_SELECTOR = '.touch-actions button, .gear-selector, .gear-actions button, .gs-drum'

/**
 * True when pressing `code` is a driving/gameplay command that should hand control back to the
 * player. Camera controls (`KeyC`, `Equal`, `Minus`, and `WASD`/`QE`/`ShiftLeft` while in
 * Roam camera mode 4) keep Daydream active so the player can look around scenically.
 */
export function isDaydreamExitKey(code: string, roamMode: boolean): boolean {
  if (ALWAYS_EXIT_KEYS.has(code)) return true
  if (ROAM_CAMERA_KEYS.has(code)) return !roamMode
  return false
}

export interface DaydreamOptions {
  /** UI state that must not allow automatic driving, including settings and text entry. */
  blocked?: () => boolean
  /** Other vehicles it may tail. */
  others?: () => readonly Vehicle[]
  navigator?: Navigator
  /** Places worth a visit; see MindOptions.places. */
  places?: MindOptions['places']
  /** Replace the pilot lookup, for tests. */
  pilot?: Pilot | null
}

export class Daydream implements System {
  /** True while the vehicle is driving itself. */
  active = false
  /** Seconds since the last human input while playing. */
  idleFor = 0
  mind: Mind | null = null
  /** Set where a link put the visitor beside an animal: no drive begins by itself until the controls are first touched. */
  waitsForDriver = false
  private pilot: Pilot | null
  private readonly auto = emptyInput()
  private wroteAuto = false
  private touched = false
  private manual = false
  private specialBefore = false
  private engagements = 0
  private pill?: HTMLDivElement
  private lastCaption = ''
  private readonly abort = typeof AbortController === 'undefined' ? undefined : new AbortController()
  private readonly unsubscribe?: () => void
  private blocked?: () => boolean

  constructor(
    private readonly game: Game,
    private readonly terrain: BotTerrain,
    private player: Vehicle,
    private readonly options: DaydreamOptions = {},
  ) {
    this.blocked = options.blocked
    this.pilot = options.pilot !== undefined ? options.pilot : createPilot(player, terrain)
    if (typeof window !== 'undefined' && this.abort) {
      const signal = this.abort.signal
      // Capture phase: driving/gameplay controls hand the vehicle straight back, while scenic
      // camera controls (look, orbit, zoom, ride toggle, camera mode, roam flight) keep Daydream active.
      window.addEventListener('keydown', (event: KeyboardEvent) => {
        const target = event.target
        if (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return
        const roam = normalizeCameraMode(camMode.value) === CAMERA_MODE.roam
        if (isDaydreamExitKey(event.code, roam)) this.noteActivity()
        else if (!this.active) this.idleFor = 0
      }, { capture: true, passive: true, signal })
      window.addEventListener('pointerdown', (event: PointerEvent) => {
        if (event.pointerType === 'touch') {
          const target = event.target
          if (typeof Element !== 'undefined' && target instanceof Element && target.closest(TOUCH_EXIT_SELECTOR)) this.noteActivity()
          return
        }
        // Right-click toggles ride view; middle-click and Alt+left-click orbit; unlocked left-drag
        // orbits while Daydream is active. Only pointer-locked left-click (fire) exits Daydream.
        if (event.button === 0 && !event.altKey) {
          const locked = typeof document !== 'undefined' && document.pointerLockElement === this.game.canvas
          if (locked) this.noteActivity()
          else if (!this.active) this.idleFor = 0
        } else if (!this.active) {
          this.idleFor = 0
        }
      }, { capture: true, passive: true, signal })
      window.addEventListener('pointermove', (event: PointerEvent) => {
        if (!this.active && (event.movementX || event.movementY)) this.idleFor = 0
      }, { capture: true, passive: true, signal })
      window.addEventListener('wheel', () => { if (!this.active) this.idleFor = 0 }, { capture: true, passive: true, signal })
      // Touch driving stick (>= 8 px drag on drive side) and touch gameplay action buttons.
      window.addEventListener('mira:driveActivity', () => this.noteActivity(), { signal })
      // ?daydream=5 sets the idle time for a quick look or an automated check; 0 turns it off.
      const override = new URLSearchParams(window.location.search).get('daydream')
      if (override !== null && override !== '') params.set(daydreamSeconds.def.id, Number(override) || 0, 'preset')
    }
    this.unsubscribe = terrain.onRegenerate?.(() => this.mind?.reset())
  }

  /** Call when a human did something this class cannot see for itself. */
  noteActivity(): void {
    this.touched = true; this.waitsForDriver = false; this.idleFor = 0
    // Release during the input event, before the next physics step can write auto controls.
    if (this.active) this.release()
  }

  /**
   * Start Daydream immediately (e.g. from Pause), even when idle Daydream (`daydream.seconds`)
   * is set to 0 ("off"). Cleared automatically on release when the player drives or pauses.
   */
  engageNow(): boolean {
    if (!this.pilot || this.player.detached || !this.player.body.isValid()) return false
    this.manual = true
    this.touched = false
    this.idleFor = 0
    if (!this.active) this.engage()
    return this.active
  }

  /** The shell is created after the bot manager; bind its UI state once it exists. */
  setBlocker(blocked: () => boolean): void { this.blocked = blocked; if (blocked()) this.noteActivity() }

  /**
   * The player changed vehicle in place. A daydream in progress ends, as if a control had been
   * touched: its mind and pilot were built for the old vehicle. A pilot for the new kind is
   * made now, and the idle clock starts again.
   */
  setPlayer(next: Vehicle): void {
    if (next === this.player) return
    if (this.active) this.release()
    this.mind = null
    this.player = next
    this.pilot = this.options.pilot !== undefined ? this.options.pilot : createPilot(next, this.terrain)
    this.idleFor = 0; this.touched = false; this.manual = false
  }

  update(dt: number): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    const input = this.game.input
    const limit = daydreamSeconds.value
    const allowed = this.manual || limit > 0
    if (
      input.suspended || input.typing || !this.pilot || !allowed || this.player.detached
      || this.blocked?.() || (typeof document !== 'undefined' && document.hidden)
      || !this.player.body.isValid()
    ) {
      this.idleFor = 0; this.touched = false
      if (this.active) this.release()
      return
    }
    // Check cheap touch/keyboard flags before polling navigator.getGamepads(): while actively
    // driving with keyboard or touch, we skip gamepad reads altogether.
    let human = this.touched
    if (!human && !this.active) {
      const s = input.state
      human = s.x !== 0 || s.y !== 0 || s.z !== 0 || s.w !== 0 || s.brakes || s.fire
    }
    if (!human) human = this.gamepadBusy()
    // An arrival is noted as activity too (`noteActivity`), before the link's start is taken: that is nobody's touch.
    if (human && !this.touched) this.waitsForDriver = false
    this.touched = false
    if (human) {
      this.idleFor = 0
      if (this.active) this.release()
      return
    }
    this.idleFor += safeDt
    if (!this.active && limit > 0 && this.idleFor >= limit) {
      // Asked only here, once per limit: a drive under way or begun from Pause passes animals freely.
      const { x, z } = this.player.body.translation()
      if (this.waitsForDriver || wildlifeCompanyAt(x, z, this.terrain.wrapSize)) this.idleFor = 0
      else this.engage()
    }
    // Every frame while daydreaming, so the text node is edited in place and only when the caption
    // changes: replacing it each frame re-checked the page's :has() rules (the pill is in body).
    if (this.active && this.pill && this.mind) {
      const caption = this.mind.caption
      if (caption !== this.lastCaption) {
        this.lastCaption = caption
        setLiveText(this.pill, `Daydreaming: ${caption}. Look around freely, or drive to take over.`)
      }
    }
  }

  fixedUpdate(dt: number): void {
    if (!this.active || !this.mind) return
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    // Physics runs before update. A pause, chat typing, or gamepad input must win on this step too.
    if (!(this.manual || daydreamSeconds.value > 0) || this.game.input.suspended || this.game.input.typing || this.blocked?.() || (typeof document !== 'undefined' && document.hidden) || !this.player.body.isValid() || this.gamepadBusy()) { this.noteActivity(); return }
    this.mind.step(safeDt, this.auto)
    this.write(this.auto.x, this.auto.y, this.auto.z, this.auto.w, this.auto.brakes, this.auto.special)
  }

  private engage(): void {
    this.specialBefore = this.game.input.state.special
    this.wroteAuto = false
    Object.assign(this.auto, emptyInput())
    // A fresh mind each time, seeded so no two daydreams in a session take the same drive.
    const mind = new Mind(this.player, this.terrain, this.pilot!, {
      seed: `${worldSeed.value}:daydream:${this.engagements++}:${this.game.tick}`,
      personality: DAYDREAM_PERSONALITY, navigator: this.options.navigator, places: this.options.places, others: this.options.others,
    })
    this.pilot!.reset()
    this.mind = mind
    // Publish control ownership only after the mind and pilot are ready.
    this.player.object.userData.autopilot = true
    this.active = true
    this.lastCaption = ''
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      this.pill ??= this.createPill()
      this.pill.hidden = false
    }
    this.announce()
  }

  private release(): void {
    this.active = false
    this.manual = false
    delete this.player.object.userData.autopilot
    // Hand back only what this class put there: a thumb already on the touch stick has
    // written its own values by now, and those are the player's.
    const { state, external } = this.game.input
    const auto = this.auto
    state.x = 0; state.y = 0; state.z = 0; state.w = 0
    state.brakes = false; state.special = this.specialBefore
    if (external && this.wroteAuto) {
      if (external.x === auto.x) external.x = 0
      if (external.y === auto.y) external.y = 0
      if (external.z === auto.z) external.z = 0
      if (external.w === auto.w) external.w = 0
      if (external.brakes === auto.brakes) external.brakes = false
    }
    this.wroteAuto = false
    Object.assign(auto, emptyInput())
    this.pilot?.reset()
    if (this.pill) this.pill.hidden = true
    this.announce()
  }

  /**
   * Put the controls where a human's would go. `external` is added in by the next poll, so
   * the value survives into the next frame; `state` is written too so the remaining physics
   * steps of this frame already see it.
   */
  private write(x: number, y: number, z: number, w: number, brakes: boolean, special: boolean): void {
    const sx = Number.isFinite(x) ? x : 0
    const sy = Number.isFinite(y) ? y : 0
    const sz = Number.isFinite(z) ? z : 0
    const sw = Number.isFinite(w) ? w : 0
    this.auto.x = sx; this.auto.y = sy; this.auto.z = sz; this.auto.w = sw
    this.auto.brakes = brakes; this.auto.fire = false; this.auto.special = special
    this.wroteAuto = true
    const { state, external } = this.game.input
    state.x = sx; state.y = sy; state.z = sz; state.w = sw
    state.brakes = brakes; state.fire = false; state.special = special
    if (external) {
      external.x = sx; external.y = sy; external.z = sz; external.w = sw
      external.brakes = brakes; external.fire = false
    }
  }

  private gamepadBusy(): boolean {
    const pads = readGamepads()
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i]
      if (!pad?.connected) continue
      const axes = pad.axes
      for (let a = 0; a < axes.length; a++) if (Math.abs(axes[a]) > 0.25) return true
      const buttons = pad.buttons
      for (let b = 0; b < buttons.length; b++) {
        const btn = buttons[b]
        if (btn.pressed || btn.value > 0.25) return true
      }
    }
    return false
  }

  private createPill(): HTMLDivElement {
    // The screen reader's status line, read and not drawn (.daydream-pill, src/ui/shell.css). What
    // the player sees is the "Daydreaming" line in the top left corner (src/ui/ContextHelp.ts, #1084).
    const pill = document.createElement('div')
    pill.className = 'daydream-pill'; pill.setAttribute('role', 'status')
    document.body.append(pill)
    return pill
  }

  /** `mira:daydream` on window, detail `{ active }`, for the camera, HUD or music to react. */
  private announce(): void {
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') window.dispatchEvent(new CustomEvent('mira:daydream', { detail: { active: this.active } }))
  }

  dispose(): void {
    if (this.active) this.release()
    this.abort?.abort(); this.unsubscribe?.(); this.pill?.remove()
    this.pill = undefined
    this.mind = null
  }
}
