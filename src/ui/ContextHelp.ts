/**
 * Contextual help (issue 82): one stack, one look and one placement for every line of help the
 * game gives in play. The owner on the beta: "All contextual helper text should be consistent,
 * uniform, and intelligently positioned for wherever the most useful place is on the user's
 * active device."
 *
 * Two kinds of entry, from one table (`helpEntries`), each a row of caps then words:
 *  - `keys`: the controls of the vehicle being driven that the column does not already list (the
 *    jet's hover and flight keys, issue 74). On a desktop they show only while the cursor is free,
 *    like the other rows of the left column. Touch has thumb buttons instead of keys, so it shows
 *    them once, as a short first-use list naming those buttons (the jet's THR + and THR − and
 *    MODE), gone on a tap or after a few seconds and not shown again on that device.
 *  - `prompt`: a situation the player can act on now: sunk in lava or water (the Zorb, or the
 *    wings where the world has the Zorb off), lying on the roof (Flip upright), a parked jet that
 *    is being pushed but not lifted. They show whatever the cursor does: they matter in play.
 *
 * Placement (hud-column.css, "Contextual help"): on a desktop directly under whatever the left
 * column shows, in its flow: under Chat while the cursor is free, under the gear drum while it is
 * captured (the rows between fade out then). On touch, under the gear drum in the top-left
 * corner, the one consistent slot (mirrored for left-handed play). Rows are ordered by priority:
 * key lists first, then prompts, so a prompt is added below what is already shown and nothing on
 * screen moves when it appears. Rows fade in and out where they stand; nothing slides.
 *
 * Daydream (issue 1084): while the game drives, the gear list above is hidden (#499), so the stack
 * stands at the top of the corner and holds two lines only: "Esc Unlock controls" while the cursor
 * is captured, then "Daydreaming" directly under it. It fades there and back with the Daydream
 * HUD's own timing.
 *
 * `update()` runs every frame and touches the DOM only when the rows or their anchor change.
 */
import { bungeeAllowed } from '../gear/bungee/params'
import type { PilotingAction } from './PilotingHints'
import { keycap } from './keycap'

export type HelpKind = 'keys' | 'prompt'
/** What tapping or clicking a row does. Rows without one are text. */
export type HelpAction = 'zorb' | 'flip' | 'flight' | 'dismiss' | 'vehicles'
export interface HelpEntry {
  /** Stable per row: the DOM row is kept while its id stays. */
  readonly id: string
  readonly kind: HelpKind
  /** Lower comes first. Key lists are 10 to 19, prompts 20 and up. */
  readonly priority: number
  /** Keys on a keyboard, button names on touch; drawn as caps. */
  readonly caps: readonly string[]
  readonly text: string
  readonly learned?: boolean
  readonly action?: HelpAction
  /** Said to a screen reader by something else (Daydream's status line), so not read here too. */
  readonly quiet?: boolean
}

/** What the stack reads about play, each frame. */
export interface HelpState {
  /** The driven vehicle's kind; null when none is driven. */
  readonly kind: string | null
  readonly touch: boolean
  /** Desktop: the cursor is captured for driving. */
  readonly locked: boolean
  readonly zorbed: boolean
  /** The jet's forward flight (input `special`), as opposed to hover. */
  readonly flight: boolean
  /** Flip upright would act now (Vehicle.canFlip). */
  readonly canFlip: boolean
  /** Lift me out would act now: there is no way to drive out (Vehicle.canLift). */
  readonly canLift?: boolean
  /** Sunk in lava or water: what floats this vehicle out (PlayHints.sunk). */
  readonly sunk: 'zorb' | 'wings' | null
  /** Driven and going nowhere, where the Zorb would roll it clear (PlayHints.wedged). */
  readonly wedged?: boolean
  /** A parked jet pushed but not lifted (PlayHints), for a few seconds. */
  readonly liftOff: boolean
  /** Touch: the jet's first-use list is still to be seen on this device. */
  readonly performed?: ReadonlySet<PilotingAction>
  readonly jetIntro: boolean
  /** A jet hovering slowly near the ground, where Space (flight mode) is what gets it going. */
  readonly nearPad?: boolean
  /** Hide tow invitations while the player already has a Grapple attached. */
  readonly grappleAttached?: boolean
  readonly tipsDisabled?: boolean
  readonly toFly?: boolean
  readonly subMode?: 'dive' | 'sub' | null
  /** True while a nearby whale shark has greeted the player and is inviting a grapple tow (#1150). */
  readonly whaleSharkInvite?: boolean
  /** The game is driving for an idle player (Daydream): the corner holds only the way out and the notice. */
  readonly daydream?: boolean
}

/** E up and Q down, as Jet.ts JET_LIFT_KEYS (1) sets them; not imported, to keep the jet out of the HUD's bundle. */
const UP = 'E', DOWN = 'Q'
const CAPS_ESC = ['Esc'] as const
const CAPS_V = ['V'] as const
const CAPS_EMPTY: readonly string[] = []
const CAPS_EQ = [UP, DOWN] as const
const CAPS_ARROWS = ['↑', '↓'] as const
const CAPS_THR = ['THR +', 'THR −'] as const
const CAPS_DOWN_S = ['↓', 'S'] as const
const CAPS_STICK_DOWN = ['Stick ↓'] as const
const CAPS_SPACE = ['Space'] as const
const CAPS_SHIFT = ['Shift'] as const
const CAPS_SP = ['SP'] as const
const CAPS_MODE = ['MODE'] as const
const CAPS_UP = [UP] as const
const CAPS_THR_PLUS = ['THR +'] as const
const CAPS_Z = ['Z'] as const
const CAPS_ZORB = ['ZORB'] as const
const CAPS_WINGS = ['WINGS'] as const
const CAPS_U = ['U'] as const
const CAPS_FLIP = ['FLIP'] as const
const CAPS_LIFT = ['LIFT'] as const
const CAPS_G = ['G'] as const
const CAPS_GRAPPLE = ['GRAPPLE'] as const

/** The jet's keys on a keyboard, in order. Pull back (S) is nose up in flight (Input.poll: y is W minus S). */
export const JET_KEYS: readonly { caps: readonly string[]; hover: string; flight: string }[] = [
  { caps: CAPS_EQ, hover: 'Up / down', flight: 'Thrust / idle, tap twice to hold' },
  { caps: ['W', 'S'], hover: 'Forward / back', flight: 'Dive / pull up' },
  { caps: ['A', 'D'], hover: 'Turn', flight: 'Bank' },
  { caps: ['Shift'], hover: 'Brake', flight: 'Brake' },
]
/** The jet's thumb buttons (TouchControls: THR +, THR −, MODE), for its first-use list on touch. The
 * stick has its own first-run hint ("Drag on the left to fly", TouchControls). */
export const JET_TOUCH: readonly { caps: readonly string[]; hover: string; flight: string }[] = [
  { caps: CAPS_THR, hover: 'Up / down', flight: 'Tap twice: full / zero throttle' },
  { caps: CAPS_STICK_DOWN, hover: '', flight: 'Pull up in flight' },
  { caps: CAPS_MODE, hover: 'Switch to fly', flight: 'Switch to hover' },
]

/** Maximum contextual help rows that fit above the speed readout on portrait touch screens (#1753, #2128). */
export const TOUCH_HELP_MAX_ROWS = 5

/**
 * Retention tier when touch rows exceed `TOUCH_HELP_MAX_ROWS` (lower is kept first):
 * Escape unlock, then situational prompts and the pad vehicle switch, then unlearned vehicle
 * keys (kept from lowest priority first so upper rows stay anchored), then already-learned rows.
 */
function touchRetentionRank(entry: HelpEntry): number {
  if (entry.id === 'unlock') return 0
  if (entry.kind === 'prompt' || entry.id === 'vehicles') return 1
  return entry.learned ? 3 : 2
}

/**
 * The rows for this frame, sorted. The Flip prompt is left out on a desktop while the cursor is
 * free: the column's own Flip row (U) says it there, and is clickable.
 */
export function helpEntries(s: HelpState): HelpEntry[] {
  const out: HelpEntry[] = []
  if (s.locked) out.push({ id: 'unlock', kind: 'keys', priority: 99, caps: CAPS_ESC, text: 'Unlock controls' })
  // Daydream: nobody is driving, so no key list or prompt applies. The notice is plain words, no cap.
  if (s.daydream) { out.push({ id: 'daydream', kind: 'keys', priority: 100, caps: CAPS_EMPTY, text: 'Daydreaming', quiet: true }); return out }
  if (s.nearPad) out.unshift({ id: 'vehicles', kind: 'keys', priority: 30, caps: s.touch ? CAPS_EMPTY : CAPS_V, text: 'Switch vehicle', action: 'vehicles' })
  if (!s.kind || s.tipsDisabled) return out
  if (s.kind === 'rey' && !s.zorbed && s.touch) {
    // A phone has room for five short rows between the gear drum and the speed readout, and its
    // buttons carry their own names, so the list keeps one row a button and leaves the reel, the
    // let go and the stick to the buttons themselves (#1753). When contextual rows (like Switch
    // vehicle near a pad) join on touch, the shared TOUCH_HELP_MAX_ROWS budget below lets the
    // lowest-priority key rows give way (#2128).
    if (bungeeAllowed.value) out.push({ id: 'rey.hook', kind: 'keys', priority: 10, caps: ['HOOK'], text: 'Grapple by default' })
    out.push({ id: 'rey.board', kind: 'keys', priority: 13, caps: ['BOARD'], text: s.flight ? 'Step off' : 'Hoverboard' })
    out.push({ id: 'rey.jump', kind: 'keys', priority: 14, caps: [s.flight ? 'Hold JUMP' : 'JUMP'], text: s.flight ? 'Ollie' : 'Tap twice to flip' })
    out.push({ id: 'rey.glide', kind: 'keys', priority: 17, caps: ['Hold JUMP'], text: 'Glider' })
    if (!s.grappleAttached) out.push({ id: 'rey.greet', kind: 'keys', priority: 19, caps: ['WAVE'], text: 'High-five a Yeti' })
  } else if (s.kind === 'rey' && !s.zorbed) {
    if (bungeeAllowed.value) {
      out.push({ id: 'rey.hook', kind: 'keys', priority: 10, caps: ['Click', 'L'], text: 'Grapple equipped by default' })
      out.push({ id: 'rey.reel', kind: 'keys', priority: 11, caps: ['Hold L'], text: 'Tow fast uphill or on flats' })
      out.push({ id: 'rey.release', kind: 'keys', priority: 12, caps: CAPS_G, text: 'Slingshot past the anchor' })
    }
    // `flight` is the board key's state: for Rey, riding the hoverboard (#1753). The rows name
    // the controls as they are on the ride and on foot, so nothing listed does something else.
    if (s.flight) {
      out.push({ id: 'rey.board', kind: 'keys', priority: 13, caps: CAPS_Z, text: 'Step off the board' })
      out.push({ id: 'rey.jump', kind: 'keys', priority: 14, caps: ['Hold Space'], text: 'Crouch, let go to ollie' })
      out.push({ id: 'rey.slide', kind: 'keys', priority: 15, caps: ['S', 'A', 'D'], text: 'Brake and turn to power slide' })
      out.push({ id: 'rey.grab', kind: 'keys', priority: 16, caps: ['Q', 'E'], text: 'Grab in the air, switch stance on a rail' })
    } else {
      out.push({ id: 'rey.board', kind: 'keys', priority: 13, caps: CAPS_Z, text: 'Hoverboard' })
      out.push({ id: 'rey.jump', kind: 'keys', priority: 14, caps: CAPS_SPACE, text: 'Jump, tap again to flip' })
      out.push({ id: 'rey.walk', kind: 'keys', priority: 15, caps: ['WASD'], text: 'Walk' })
      out.push({ id: 'rey.run', kind: 'keys', priority: 15, caps: CAPS_SHIFT, text: 'Sprint, vault and wall run' })
      out.push({ id: 'rey.coil', kind: 'keys', priority: 16, caps: ['C'], text: 'Crouch, slide or tuck' })
    }
    out.push({ id: 'rey.glide', kind: 'keys', priority: 17, caps: ['Hold Space'], text: 'Overhead glider while falling' })
    out.push({ id: 'rey.wing', kind: 'keys', priority: 18, caps: ['A', 'D', 'W', 'S'], text: 'Glider: bank, dive, flare' })
    if (!s.grappleAttached) out.push({ id: 'rey.greet', kind: 'keys', priority: 19, caps: ['N'], text: 'High-five a nearby Yeti' })
  }
  const jet = s.kind === 'jet' && !s.zorbed, mode = s.flight ? 'flight' : 'hover'
  if (jet && (s.touch ? !s.jetIntro : s.locked)) {
    out.push({ id: 'jet.throttle', kind: 'keys', priority: 10, caps: s.touch ? CAPS_THR : CAPS_EQ, text: s.flight ? 'Tap twice: full / zero throttle' : 'Hold to climb / descend' })
    if (s.flight) out.push({ id: 'jet.pitch', kind: 'keys', priority: 11, caps: s.touch ? CAPS_STICK_DOWN : CAPS_DOWN_S, text: 'Pull up in flight' })
    out.push({ id: 'jet.mode', kind: 'keys', priority: 12, caps: s.touch ? CAPS_MODE : CAPS_SPACE, text: s.flight ? 'Switch to hover' : 'Switch to fly', action: 'flight' })
  }
  if (jet && !s.touch && !s.locked) {
    for (let i = 0; i < JET_KEYS.length; i++) {
      const row = JET_KEYS[i]
      out.push({ id: `jet.${i}`, kind: 'keys', priority: 10 + i, caps: row.caps, text: row[mode] })
    }
  }
  if (jet && s.touch && s.jetIntro) {
    for (let i = 0; i < JET_TOUCH.length; i++) {
      const row = JET_TOUCH[i]
      if (row[mode]) out.push({ id: `jet.touch.${i}`, kind: 'keys', priority: 10 + i, caps: row.caps, text: row[mode], action: 'dismiss' })
    }
  }
  if (s.liftOff && s.kind === 'jet') out.push({ id: 'liftoff', kind: 'prompt', priority: 20, caps: s.touch ? CAPS_THR_PLUS : CAPS_UP, text: 'Hold to lift off' })
  // A key names nothing by itself, so its words say what it is; a thumb button already does.
  // Owner, 30 November 2026: a slow jet hovering near the ground gets "Space to fly", styled and
  // placed as the Zorb prompt is.
  let hasFly = false
  if (s.toFly && s.kind === 'jet' && !s.zorbed && !s.flight && !s.liftOff && !s.sunk && !s.jetIntro) {
    hasFly = true
    out.push({ id: 'fly', kind: 'prompt', priority: 21, caps: s.touch ? CAPS_MODE : CAPS_SPACE, text: 'Switch to fly', action: 'flight' })
  }
  if (s.kind !== 'rey' && s.sunk === 'zorb') out.push({ id: 'zorb', kind: 'prompt', priority: 21, caps: s.touch ? CAPS_ZORB : CAPS_Z, text: s.touch ? 'Floats you out' : 'Zorb floats you out', action: 'zorb' })
  else if (s.sunk === 'wings') out.push({ id: 'wings', kind: 'prompt', priority: 21, caps: s.touch ? CAPS_WINGS : CAPS_SPACE, text: s.touch ? 'Lift you out' : 'Wings lift you out' })
  // Shut in with no way to drive out (#542), Lift me out below is the answer: a ball may not clear the walls.
  else if (s.kind !== 'rey' && s.wedged && !(s.canLift && (s.touch || s.locked))) out.push({ id: 'zorb', kind: 'prompt', priority: 21, caps: s.touch ? CAPS_ZORB : CAPS_Z, text: s.touch ? 'Rolls you clear' : 'Zorb rolls you clear', action: 'zorb' })
  if (s.canFlip && (s.touch || s.locked)) out.push({ id: 'flip', kind: 'prompt', priority: 22, caps: s.touch ? CAPS_FLIP : CAPS_U, text: s.touch ? 'Sets you upright' : 'Flip upright', action: 'flip' })
  else if (s.canLift && (s.touch || s.locked)) out.push({ id: 'lift', kind: 'prompt', priority: 22, caps: s.touch ? CAPS_LIFT : CAPS_U, text: s.touch ? 'Lifts you out' : 'Lift me out', action: 'flip' })
  if (s.whaleSharkInvite && !s.grappleAttached) out.push({ id: 'whale-shark-tow', kind: 'prompt', priority: 23, caps: s.touch ? CAPS_GRAPPLE : CAPS_G, text: 'Hook on for a tow' })
  if (s.kind === 'hovercraft' && !s.zorbed && s.subMode) {
    if (s.subMode === 'sub') out.push({ id: 'hovercraft.trim', kind: 'keys', priority: 31, caps: s.touch ? CAPS_ARROWS : CAPS_EQ, text: 'Surface / dive' })
    out.push({ id: 'hovercraft.mode', kind: 'prompt', priority: 32, caps: s.touch ? CAPS_MODE : CAPS_SP, text: s.subMode === 'sub' ? 'Switch to hover' : 'Switch to sub', action: 'flight' })
  }
  if (hasFly) {
    for (let i = 0; i < out.length; i++) {
      if (out[i].id === 'jet.mode') { out.splice(i, 1); break }
    }
  }
  // Keep a learned row's grid cell so later hints and the Escape key stay anchored.
  if (s.performed?.size) {
    for (let i = 0; i < out.length; i++) {
      const row = out[i]
      // Entering sub mode demonstrates the switch, but the return instruction still applies.
      if (s.subMode === 'sub' && row.id === 'hovercraft.mode') continue
      if (row.id === 'hovercraft.trim' && !s.touch) continue
      const action = pilotingAction(row.id, s.flight)
      if (action && s.performed.has(action)) out[i] = { ...row, learned: true }
    }
  }
  if (out.length > 1) out.sort((a, b) => a.priority - b.priority)
  if (s.touch && out.length > TOUCH_HELP_MAX_ROWS) {
    out.sort((a, b) => touchRetentionRank(a) - touchRetentionRank(b) || a.priority - b.priority)
    out.length = TOUCH_HELP_MAX_ROWS
    out.sort((a, b) => a.priority - b.priority)
  }
  return out
}

// Expanded keyboard, locked keyboard and touch rows teach the same controls.
function pilotingAction(id: string, flight: boolean): PilotingAction | undefined {
  switch (id) {
    case 'jet.0': case 'jet.touch.0': case 'jet.throttle': return flight ? 'latch' : 'lift'
    case 'jet.1': return flight ? 'pitch' : 'move'
    case 'jet.pitch': case 'jet.touch.1': return 'pitch'
    case 'jet.2': return flight ? 'bank' : 'turn'
    case 'jet.3': return 'brake'
    case 'jet.mode': case 'jet.touch.2': case 'fly': case 'hovercraft.mode': return 'mode'
    case 'hovercraft.trim': return 'trim'
  }
}

/**
 * Where the stack hangs: under the column's rows (desktop, cursor free), under the gear drum, or at
 * the top of the corner, where the drum starts, while Daydream hides the drum.
 */
export type HelpAnchor = 'column' | 'drum' | 'corner'

/** How long a row takes to fade in or out, and the stack to change anchor, ms (hud-column.css). */
export const HELP_FADE_MS = 160
/** The same for a move to or from the corner: the Daydream HUD's fade (hud-column.css, #499). */
export const DAYDREAM_FADE_MS = 220

function sameCaps(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function sameEntries(a: readonly HelpEntry[] | null, b: readonly HelpEntry[]): boolean {
  if (a === b) return true
  if (!a || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    if (x === y) continue
    if (x.id !== y.id || x.text !== y.text || Boolean(x.learned) !== Boolean(y.learned) || !sameCaps(x.caps, y.caps)) return false
  }
  return true
}

interface Row { entry: HelpEntry; el: HTMLElement; leaving: number }

export class ContextHelp {
  readonly element = document.createElement('div')
  private rows: Row[] = []
  private anchor: HelpAnchor | '' = ''
  /** While the stack fades out to change anchor: the time it may reappear at the new one. */
  private moveAt = 0
  private hasLeaving = false
  private lastEntries: readonly HelpEntry[] | null = null

  constructor(parent: HTMLElement, private readonly act: (action: HelpAction) => void) {
    this.element.className = 'hud-help'
    this.element.setAttribute('role', 'group'); this.element.setAttribute('aria-label', 'Help')
    this.element.setAttribute('aria-live', 'polite')
    this.element.hidden = true
    parent.append(this.element)
  }

  update(entries: readonly HelpEntry[], anchor: HelpAnchor, now?: number): void {
    // Zero-allocation fast exit when nothing is fading, anchor is unchanged, and entry contents match.
    if (!this.hasLeaving && this.moveAt === 0 && anchor === this.anchor && sameEntries(this.lastEntries, entries)) {
      this.lastEntries = entries
      return
    }
    const t = now ?? performance.now()
    // Leaving rows hold their place while they fade, then go.
    if (this.hasLeaving) {
      let expired = false, stillLeaving = false
      for (let i = 0; i < this.rows.length; i++) {
        const l = this.rows[i].leaving
        if (l) {
          if (t >= l) expired = true
          else stillLeaving = true
        }
      }
      if (expired) {
        for (const r of this.rows) if (r.leaving && t >= r.leaving) r.el.remove()
        this.rows = this.rows.filter(r => !r.leaving || t < r.leaving)
        if (!this.rows.length) this.hide(true)
      }
      this.hasLeaving = stillLeaving
    }
    if (anchor !== this.anchor) {
      // A change of anchor with rows on screen: fade the stack out where it is, then in at the new
      // place, rather than slide it.
      const shown = this.rows.length > 0 && !this.element.hidden
      // To or from the corner the stack keeps time with the gear list fading beside it.
      const dreamy = anchor === 'corner' || this.anchor === 'corner'
      if (this.moveAt === 0) { if (dreamy) this.element.classList.add('is-daydream-fade'); else this.element.classList.remove('is-daydream-fade') }
      if (this.moveAt === 0 && shown && this.anchor) { this.moveAt = t + (dreamy ? DAYDREAM_FADE_MS : HELP_FADE_MS); this.element.classList.add('is-moving') }
      if (this.moveAt && t < this.moveAt) return
      this.moveAt = 0; this.anchor = anchor; this.element.dataset.anchor = anchor
      // The new place starts from what applies there, without the rows of the old one fading.
      for (const r of this.rows) if (!entries.some(e => e.id === r.entry.id)) r.el.remove()
      this.rows = this.rows.filter(r => entries.some(e => e.id === r.entry.id))
      for (const r of this.rows) { r.leaving = 0; r.el.classList.remove('is-leaving') }
      this.hasLeaving = false
      this.lastEntries = null
      this.element.classList.remove('is-moving')
      this.hide(!this.rows.length)
    } else if (this.moveAt > 0) {
      this.moveAt = 0
      this.element.classList.remove('is-moving')
    }
    if (sameEntries(this.lastEntries, entries)) { this.lastEntries = entries; return }
    this.lastEntries = entries
    const ids = new Set<string>()
    for (let i = 0; i < entries.length; i++) ids.add(entries[i].id)
    for (const r of this.rows) if (!ids.has(r.entry.id) && !r.leaving) { r.leaving = t + HELP_FADE_MS; r.el.classList.add('is-leaving'); this.hasLeaving = true }
    let incoming = 0
    for (let i = 0; i < entries.length; i++) if (!this.rows.some(r => r.entry.id === entries[i].id)) incoming++
    if (incoming > 0) {
      // A row replaced in place drops the displaced leaving row immediately instead of pushing it
      // into an extra grid row while it fades out (which would overflow the 5-row phone budget, #2128).
      const cap = Math.max(this.rows.length, entries.length)
      let drop = this.rows.length + incoming - cap
      if (drop > 0) {
        for (let i = this.rows.length - 1; i >= 0 && drop > 0; i--) {
          if (!this.rows[i].leaving || ids.has(this.rows[i].entry.id)) continue
          this.rows[i].el.remove()
          this.rows.splice(i, 1)
          drop--
        }
        this.hasLeaving = this.rows.some(r => r.leaving > 0)
      }
    }
    let before: Row | undefined
    for (const entry of entries) {
      let row = this.rows.find(r => r.entry.id === entry.id)
      if (row) {
        if (row.leaving) { row.leaving = 0; row.el.classList.remove('is-leaving') }
        if (row.entry.text !== entry.text || !sameCaps(row.entry.caps, entry.caps)) this.fill(row.el, entry)
        if (row.entry.learned !== entry.learned) this.setLearned(row.el, entry)
        row.entry = entry
      } else {
        row = { entry, el: this.make(entry), leaving: 0 }
        // In priority order among the rows kept (leaving ones hold their place).
        const after = before ? before.el.nextSibling : this.element.firstChild
        this.element.insertBefore(row.el, after)
        this.rows.splice(before ? this.rows.indexOf(before) + 1 : 0, 0, row)
      }
      before = row
    }
    this.hide(!this.rows.length)
  }

  /**
   * Written only on a change: Chrome counts a same-value write of hidden as a change, and the
   * shell's :has() rules then restyle the whole page.
   */
  private hide(hidden: boolean): void { if (this.element.hidden !== hidden) this.element.hidden = hidden }

  private make(entry: HelpEntry): HTMLElement {
    const el = document.createElement(entry.action ? 'button' : 'div')
    if (el instanceof HTMLButtonElement) {
      el.type = 'button'
      const action = entry.action!
      el.addEventListener('click', () => { this.act(action); el.blur() })
    }
    el.className = 'hh-row'; el.dataset.id = entry.id; el.dataset.kind = entry.kind
    if (entry.quiet) el.setAttribute('aria-hidden', 'true')
    this.fill(el, entry)
    if (entry.learned) this.setLearned(el, entry)
    return el
  }

  private setLearned(el: HTMLElement, entry: HelpEntry): void {
    el.inert = Boolean(entry.learned)
    el.classList.toggle('is-learned', el.inert)
  }

  private fill(el: HTMLElement, entry: HelpEntry): void {
    const text = document.createElement('span'); text.className = 'hh-text'; text.textContent = entry.text
    // A row with no cap is words alone, from the column's left edge (hud-column.css, .is-plain).
    if (entry.caps.length) {
      const caps = document.createElement('span'); caps.className = 'hh-caps'
      caps.append(...entry.caps.map(keycap))
      el.classList.remove('is-plain'); el.replaceChildren(caps, text)
    } else { el.classList.add('is-plain'); el.replaceChildren(text) }
    // A prompt's lit node on the column's spine (hud-column.css), as a switch that is on.
    if (entry.kind === 'prompt') { const pip = document.createElement('i'); pip.className = 'hh-pip'; pip.setAttribute('aria-hidden', 'true'); el.append(pip) }
  }

  dispose(): void { this.element.remove() }
}

const JET_INTRO_KEY = 'mira.help.jetTouch'
/** Seconds the touch jet list stays when not tapped away. */
export const JET_INTRO_SECONDS = 12

/** The touch jet list's first use: shown until tapped away or timed out, then never again on this device. */
export class FirstUse {
  private left = JET_INTRO_SECONDS
  private seen: boolean
  constructor(private readonly key = JET_INTRO_KEY) { this.seen = read(key) }
  /** True while it should show. Counts down only while `showing`. */
  pending(dt: number, showing: boolean): boolean {
    if (this.seen) return false
    if (showing && Number.isFinite(dt) && dt > 0) { this.left -= dt; if (this.left <= 0) this.done() }
    return !this.seen
  }
  done(): void { if (this.seen) return; this.seen = true; try { localStorage.setItem(this.key, '1') } catch { /* No storage: it shows again next visit. */ } }
}
function read(key: string): boolean { try { return localStorage.getItem(key) === '1' } catch { return false } }
