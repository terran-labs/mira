/**
 * The gear rack: which piece of gear the player has in hand. Players read "gear"; files keep
 * the folder name src/gear.
 *
 * Keys 1 to 9 pick directly (no key cycles: the owner's call, 17 November 2026); a gamepad's
 * D-pad left and right step back and forward. Only gear
 * the host allows is on the rack, so with the Grapple off the rack holds just Plasma Tag and
 * nothing changes for anyone. The portal pair also needs the player's own setting, off by
 * default (`gear.gatewayGun`, #1038); no key, button or step reaches it otherwise. The HUD chip and touch button belong to the UX lane: they read
 * `current`, `label` and `list()` and call `select` or `next`.
 *
 * Key hints and touch buttons read `controls()` (see GearControls) and never reach into the
 * gear itself. Ids, parameter ids, wire messages and cue names keep the older words (beam,
 * red, pester, bungee); only the names players read changed.
 */
import { readGamepads } from '../../shared/gamepad'
import { params } from '../../shared/params'
import type { Game, System } from '../core/Game'
import { gearWaits } from '../core/lateGear'
import type { BigRed } from './BigRed'
import type { Bungee } from './bungee/Bungee'
import type { Pesters } from './pester/Pesters'
import type { PortalGun } from './portal/PortalGun'
import type { Yoink } from './yoink/Yoink'
import { bungeeAllowed } from './bungee/params'
import { yoinkAllowed } from './yoink/params'
import { bigRedAllowed } from './bigRedParams'
import { pesterAllowed } from './pester/params'
import { gatewayGunOffered, portalAllowed } from './portal/params'
import { displayUnits, distanceText } from '../ui/units'
import { lasersAllowed } from './params'

export type GearId = 'beam' | 'bungee' | 'yoink' | 'red' | 'pester' | 'portal'

/** Player-facing names. Kept here so the wording test sees them. */
export const GEAR_LABELS: Record<GearId, string> = {
  beam: 'Plasma Tag',
  bungee: 'Grapple',
  yoink: 'Yoink',
  red: 'Plasma Thunder',
  pester: 'Chaser',
  portal: 'Portal Gun',
}

/** One line each: what the gear does, in plain words. */
export const GEAR_DESCRIPTIONS: Record<GearId, string> = {
  beam: 'Touch another vehicle with a streak of plasma to tag it.',
  bungee: 'Hook the ground or another vehicle and reel yourself in.',
  yoink: 'Lift another vehicle, carry it about, and let go to fling it.',
  red: 'Hold to gather light, then let go to send a wide pulse that shoves what it touches.',
  pester: 'Send a glowing cloud of light to chase another vehicle and tag it.',
  portal: 'Open a linked amber and cyan doorway pair on terrain or cliffs and drive straight through.',
}

/**
 * What the gear in hand can do right now, for key hints, touch buttons and sound. The UX
 * lane reads this every frame; it is the same object until gear, state, status or the list
 * of actions changes. `level` is live.
 */
export interface GearControls {
  readonly gear: GearId
  /** Player-facing name. */
  readonly name: string
  /** One line: what it does, plain words. */
  readonly description: string
  /** Grapple: idle, flying, ground, vehicle. Yoink: idle, holding. Plasma Thunder: idle, charging, ready. Others: idle. */
  readonly state: string
  /** Short HUD readout, such as "Cord 42 m" or "Holding Bot 3". */
  readonly status?: string
  /** 0 to 1, for sound and ring gauge: Grapple length share, Plasma Thunder charge, Yoink 1 while holding. Read live. */
  readonly level?: number
  /** Only the actions that apply in this state, in display order. */
  readonly actions: readonly GearAction[]
}

export interface GearAction {
  /** 'launch' | 'reelIn' | 'payOut' | 'release' | 'grab' | 'fling' | 'charge' | 'fire' */
  readonly id: string
  readonly label: string
  /** Display form, such as ["Click", "L"] or ["X"]. */
  readonly keys: readonly string[]
  /** True: acts while held, call `stop` on release. False: one press. */
  readonly hold: boolean
  start(): void
  stop?(): void
}

/** The live gear, given to the rack once networking has made it. */
export interface GearSystems {
  bungee: Bungee
  yoink: Yoink
  bigRed: BigRed
  pesters: Pesters
  portals?: PortalGun
  /** Player-facing name of a vehicle, for "Holding <name>". Falls back to the id. */
  nameOf?(id: number): string
}

const NO_ACTIONS: readonly GearAction[] = Object.freeze([])

const ORDER: GearId[] = ['beam', 'red', 'pester', 'bungee', 'yoink', 'portal']
/** The room allows portals and this player has asked for the tool that opens them (#1038). */
const portalOffered = { get value() { return portalAllowed.value && gatewayGunOffered.value } }
const ALLOWED_PARAMS = [lasersAllowed, bigRedAllowed, pesterAllowed, bungeeAllowed, yoinkAllowed, portalOffered] as const
const ALLOWED: Record<GearId, { value: boolean }> = { beam: lasersAllowed, bungee: bungeeAllowed, yoink: yoinkAllowed, red: bigRedAllowed, pester: pesterAllowed, portal: portalOffered }
/** Gear that works while the button is held: a press let go of before the gear is ready starts nothing. */
const HELD: ReadonlySet<GearId> = new Set(['bungee', 'yoink'])
const DIGIT_RE = /^Digit([1-9])$/

export class GearRack implements System {
  private ridingRey = false
  private chosen: GearId = 'beam'
  private readonly listeners = new Set<(id: GearId) => void>()
  private padWas = { left: false, right: false }
  private last: GearId
  private systems: GearSystems | null = null
  private shown: GearControls | null = null
  /** What `shown` was built from; `detail` is cord metres or the carried vehicle's id. */
  private shownKey = { gear: '' as GearId | '', state: '', detail: NaN, nextSlot: -1, bound: false, units: NaN }
  private actions: Partial<Record<string, readonly GearAction[]>> = {}
  /** A one press action raised the tag control; drop it once a step has seen it. */
  private pulse = false
  private readonly target: Window
  private readonly onKeyDown: (e: KeyboardEvent) => void
  private readonly unparam: () => void
  private readonly unsubClear?: () => void
  /** Gear pressed while its shaders were still being built (#1477), and whether that press is going out now. */
  private kept: GearId | null = null
  private sending = false
  private disposed = false

  constructor(private readonly game: Game, target: Window = window) {
    this.ridingRey = game.vehicleKind?.() === 'rey'
    if (this.ridingRey) this.chosen = 'bungee'
    this.last = this.current
    this.target = target
    this.onKeyDown = (e) => {
      if (e.repeat || game.input.suspended || game.input.typing) return
      if (typeof HTMLInputElement !== 'undefined' && e.target instanceof HTMLInputElement) return
      if (typeof HTMLTextAreaElement !== 'undefined' && e.target instanceof HTMLTextAreaElement) return
      if (typeof HTMLSelectElement !== 'undefined' && e.target instanceof HTMLSelectElement) return
      const m = DIGIT_RE.exec(e.code)
      if (m) {
        const g = this.list()[Number(m[1]) - 1]
        if (g) this.select(g)
      }
    }
    target.addEventListener('keydown', this.onKeyDown)
    if (game.input) game.input.fireGate = fire => this.whenReady(fire)
    this.unsubClear = game.input?.onClear?.(() => { this.kept = null; this.sending = false })
    this.unparam = params.onChange((id) => {
      if (
        id === lasersAllowed.def.id || id === bigRedAllowed.def.id
        || id === pesterAllowed.def.id || id === bungeeAllowed.def.id
        || id === yoinkAllowed.def.id || id === portalAllowed.def.id
        || id === gatewayGunOffered.def.id
      ) this.notifyIfChanged()
    })
  }

  private listMask = -1
  private cachedList: GearId[] = ['beam']

  /** Gear the host allows and the player has on, in rack order. Never empty: the tag beam stands in. */
  list(): GearId[] {
    let mask = 0
    for (let i = 0; i < ORDER.length; i++) if (ALLOWED_PARAMS[i].value) mask |= 1 << i
    if (mask === this.listMask) return this.cachedList
    this.listMask = mask
    const on: GearId[] = []
    for (let i = 0; i < ORDER.length; i++) if (mask & (1 << i)) on.push(ORDER[i])
    this.cachedList = on.length ? on : ['beam']
    return this.cachedList
  }

  /** The chosen gear if allowed, else the first allowed. Same as `list()` gives, without allocating. */
  get current(): GearId {
    if (ALLOWED[this.chosen].value) return this.chosen
    for (let i = 0; i < ORDER.length; i++) if (ALLOWED_PARAMS[i].value) return ORDER[i]
    return 'beam'
  }

  get label(): string {
    return GEAR_LABELS[this.current]
  }

  select(id: GearId): void {
    this.chosen = id
    this.notifyIfChanged()
  }

  next(step = 1): void {
    const list = this.list()
    const i = list.indexOf(this.current)
    this.select(list[(i + step + list.length) % list.length])
  }

  /** Hand the rack the live gear. Networking calls this once, after making them. */
  bind(systems: GearSystems): void {
    this.systems = systems
    this.actions = {}
    this.shown = null
  }

  /**
   * What the gear in hand can do now. Returns the same object until something a hint would
   * show changes, and allocates nothing when it has not.
   */
  controls(): GearControls {
    const gear = this.current
    const sys = this.systems
    let state = 'idle'
    let detail = NaN
    if (sys) {
      if (gear === 'bungee') {
        const c = sys.bungee.mine
        if (c) {
          state = c.hook ? 'flying' : c.to !== null ? 'vehicle' : 'ground'
          if (!c.hook) detail = Math.round(c.rest)
        }
      } else if (gear === 'yoink') {
        const held = sys.yoink.holding
        if (held !== null) { state = 'holding'; detail = held }
      } else if (gear === 'red') {
        const charge = sys.bigRed.charge
        state = charge < 0 ? 'idle' : charge < 1 ? 'charging' : 'ready'
      } else if (gear === 'portal' && sys.portals) {
        state = sys.portals.state
        detail = Math.round(sys.portals.statusDetail)
      }
    }
    const nextSlot = gear === 'portal' && sys?.portals ? (sys.portals.nextSlot ?? 0) : -1
    const k = this.shownKey
    const bound = sys !== null
    const units = displayUnits.value
    if (
      this.shown && k.gear === gear && k.state === state
      && (k.detail === detail || (k.detail !== k.detail && detail !== detail))
      && k.nextSlot === nextSlot && k.bound === bound && k.units === units
    ) return this.shown
    k.gear = gear; k.state = state; k.detail = detail; k.nextSlot = nextSlot; k.bound = bound; k.units = units
    this.shown = this.build(gear, state, detail, nextSlot)
    return this.shown
  }

  onChange(listener: (id: GearId) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Press the tag control for exactly one physics step: the touch Tag stick's shot on release. */
  tap(): void {
    // On touch, Portal Gun's primary tap alternates Portal A and Portal B directly (#37).
    if (this.current === 'portal' && this.systems?.portals) {
      this.systems.portals.placeNext()
      return
    }
    this.game.input.external.fire = true
    this.pulse = true
  }

  /**
   * The fire button as the gear may see it (#1477). While the shaders of the gear in hand are still being built, a press
   * is kept rather than shown half: no cord without its rope. A button still held then counts as pressed at that moment.
   * One let go of meanwhile is one press, for exactly one physics step, except for gear that works while held.
   */
  private whenReady(fire: boolean): boolean {
    const gear = this.current
    if (this.kept !== null && this.kept !== gear) this.kept = null
    if (gearWaits(gear, fire || this.kept !== null)) {
      if (fire) this.kept = gear
      else if (HELD.has(gear)) this.kept = null
      return false
    }
    this.sending = this.kept !== null
    return fire || this.sending
  }

  private syncRider(): void {
    const rey = this.game.vehicleKind?.() === 'rey'
    if (this.ridingRey === rey) return
    this.ridingRey = rey
    this.shown = null
    if (rey) this.select('bungee')
  }

  fixedUpdate(): void {
    this.syncRider()
    if (this.sending && this.game.input.state.fire) { this.sending = false; this.kept = null }
    // A one press action holds the tag control for exactly the step that sees it.
    if (this.pulse && this.game.input.state.fire) {
      this.pulse = false
      this.game.input.external.fire = false
    }
  }

  update(): void {
    this.syncRider()
    const pads = readGamepads()
    let pad: Gamepad | null = null
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i]
      if (p && p.connected) { pad = p; break }
    }
    if (!pad) return
    const left = Boolean(pad.buttons[14]?.pressed)
    const right = Boolean(pad.buttons[15]?.pressed)
    if (left && !this.padWas.left) this.next(-1)
    if (right && !this.padWas.right) this.next(1)
    this.padWas.left = left
    this.padWas.right = right
  }

  private build(gear: GearId, state: string, detail: number, nextSlot: number): GearControls {
    const sys = this.systems
    let status: string | undefined
    if (gear === 'bungee' && detail === detail) status = `Cord ${distanceText(detail)}`
    if (gear === 'yoink' && detail === detail) status = `Holding ${sys?.nameOf?.(detail) ?? detail}`
    if (gear === 'portal' && detail === detail) {
      status = detail === -1 ? 'Portal A open' : detail === -2 ? 'Portal B open' : `Linked ${distanceText(detail)}`
    }
    const base = {
      gear, name: GEAR_LABELS[gear], description: GEAR_DESCRIPTIONS[gear], state, status,
      actions: sys ? this.actionsFor(gear, state, sys, nextSlot) : NO_ACTIONS,
    }
    if (!sys || (gear !== 'bungee' && gear !== 'yoink' && gear !== 'red')) return Object.freeze(base)
    return Object.freeze(Object.defineProperty(base, 'level', {
      enumerable: true,
      get: gear === 'bungee' ? () => sys.bungee.lengthRatio
        : gear === 'yoink' ? () => (sys.yoink.holding !== null ? 1 : 0)
          : () => Math.max(0, sys.bigRed.charge),
    }) as GearControls)
  }

  /** Action lists, made once per gear and state and then reused. */
  private actionsFor(gear: GearId, state: string, sys: GearSystems, nextSlot = 0): readonly GearAction[] {
    const key = gear === 'portal' ? `${gear}:${state}:${nextSlot}:${this.ridingRey}` : `${gear}:${state}`
    const made = this.actions[key]
    if (made) return made
    const input = this.game.input
    // The tag control, as the touch TAG button drives it (Input.external.fire).
    const press = () => { this.pulse = false; input.external.fire = true }
    const unpress = () => { this.pulse = false; input.external.fire = false }
    const tap = () => { input.external.fire = true; this.pulse = true }
    const act = (a: GearAction) => Object.freeze(a)
    const release = act({ id: 'release', label: 'Let go', keys: ['G', 'Double tap'], hold: false, start: () => sys.bungee.letGo('released') })
    const reel = (d: -1 | 1) => () => { if (sys.bungee.reel === d) sys.bungee.setReel(0) }
    let list: GearAction[]
    switch (`${gear}:${state}`) {
      case 'beam:idle':
        list = [act({ id: 'fire', label: 'Tag', keys: ['Click', 'L'], hold: true, start: press, stop: unpress })]
        break
      case 'pester:idle':
        list = [act({ id: 'launch', label: 'Send a Chaser', keys: ['Click', 'L'], hold: false, start: tap })]
        break
      case 'bungee:idle':
        // Straight to the launcher, not the tag control: nothing can be left held down.
        list = [act({ id: 'launch', label: 'Launch', keys: ['Click', 'L'], hold: false, start: () => { if (gearWaits('bungee', true)) tap(); else sys.bungee.launch() } })]
        break
      case 'bungee:flying':
        list = [release]
        break
      case 'bungee:ground':
      case 'bungee:vehicle':
        list = [
          act({ id: 'reelIn', label: 'Reel in', keys: ['Hold click'], hold: true, start: () => sys.bungee.setReel(-1), stop: reel(-1) }),
          act({ id: 'payOut', label: 'Let out', keys: ['X'], hold: true, start: () => sys.bungee.setReel(1), stop: reel(1) }),
          release,
        ]
        break
      case 'yoink:idle':
        list = [act({ id: 'grab', label: 'Grab', keys: ['Hold click', 'Hold L'], hold: true, start: press, stop: unpress })]
        break
      case 'yoink:holding':
        // Letting go of the grab flings. As its own button, it lets go of the tag control and
        // flings at once; a held key then lets go with nothing left to fling.
        list = [act({ id: 'fling', label: 'Fling', keys: ['Let go of click'], hold: false, start: () => { unpress(); sys.yoink.release() } })]
        break
      case 'red:idle':
      case 'red:charging':
        list = [act({ id: 'charge', label: 'Charge', keys: ['Hold click', 'Hold L'], hold: true, start: press, stop: unpress })]
        break
      case 'red:ready':
        list = [act({ id: 'fire', label: 'Let go to send', keys: ['Let go of click'], hold: true, start: press, stop: unpress })]
        break
      case 'portal:idle':
        list = [
          act({ id: nextSlot === 1 ? 'placeB' : 'placeA', label: 'Place A/B', keys: this.ridingRey ? ['Click'] : ['Click', 'E'], hold: false, start: () => { sys.portals?.placeNext() } }),
        ]
        break
      case 'portal:one':
      case 'portal:linked':
        list = [
          act({ id: nextSlot === 1 ? 'placeB' : 'placeA', label: 'Place A/B', keys: this.ridingRey ? ['Click'] : ['Click', 'E'], hold: false, start: () => { sys.portals?.placeNext() } }),
          act({ id: 'clear', label: 'Close pair', keys: ['R'], hold: false, start: () => { sys.portals?.clearOwn() } }),
        ]
        break
      default:
        list = []
    }
    const frozen = Object.freeze(list)
    this.actions[key] = frozen
    return frozen
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.target.removeEventListener?.('keydown', this.onKeyDown)
    this.unparam()
    this.unsubClear?.()
    if (this.game.input) this.game.input.fireGate = null
    this.listeners.clear()
    this.systems = null
    this.actions = {}
    this.shown = null
  }

  private notifyIfChanged(): void {
    const now = this.current
    if (now === this.last) return
    this.last = now
    for (const l of this.listeners) l(now)
  }
}
