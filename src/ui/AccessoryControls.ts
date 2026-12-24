/**
 * The vehicle's accessory controls: one row per optional state of the vehicle being driven
 * (src/vehicles/accessories.ts), each with its key cap, its name and its state, switched by
 * the key, a click or a tap. Part of the HUD's left column (hud-column.css), drawn by light
 * like the gear selector above it: no backgrounds, hairlines, tracked small capitals. State is
 * shown by the row's node on the spine and its brightness, never in words on screen; the
 * words are in its accessible name and its tooltip (the HUD's own, .wi-tooltip).
 *
 * `update()` runs every frame. It rebuilds rows only when the vehicle kind changes and
 * touches the DOM only when a state changes; otherwise it allocates and writes nothing.
 */
import type { Input } from '../core/Input'
import { type Accessory, type AccessoryVehicle, accessoriesOf, newAccessoryState } from '../vehicles/accessories'
import { keycapHtml } from './keycap'

interface Row {
  readonly accessory: Accessory
  readonly button: HTMLButtonElement
  on: boolean
  shown: string
  unavailable: string
  moving: number
  /** The gauge ring's level, or -1 with none. */
  level: number
  ariaLabel: string
  /** Whether the row shows: an accessory with `shown` appears only while it can act (Flip). */
  visible: boolean
}

/** How long the column stays awake after a change, in milliseconds. */
const WAKE_MS = 2600

export class AccessoryControls {
  readonly element = document.createElement('div')
  private kind = ''
  private rows: Row[] = []
  private readonly state = newAccessoryState()
  private awakeUntil = 0
  private awake = false
  private hovered = false
  /** One tooltip for every row, in the HUD's tooltip style, opening upward beside the row. */
  private readonly tip = document.createElement('div')
  private tipTimer: ReturnType<typeof setTimeout> | undefined
  private tipRow: Row | null = null
  private tipShown = false
  private readonly abort = new AbortController()

  constructor(parent: HTMLElement, private readonly input: Input, private readonly onToggle?: () => void, signal?: AbortSignal) {
    this.element.className = 'hud-accessories'
    this.element.setAttribute('role', 'group'); this.element.setAttribute('aria-label', 'Vehicle accessories')
    const ownSignal = this.abort.signal
    signal?.addEventListener('abort', () => this.abort.abort(), { once: true })
    this.element.addEventListener('pointerenter', () => { this.hovered = true; this.wake() }, { signal: ownSignal })
    this.element.addEventListener('pointerleave', () => { this.hovered = false }, { signal: ownSignal })
    const clearHover = () => { this.hovered = false; this.hideTip() }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('blur', clearHover, { signal: ownSignal })
    }
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => { if (document.hidden) clearHover() }, { signal: ownSignal })
    }
    this.tip.className = 'wi-glass wi-tooltip hud-column-tip'; this.tip.setAttribute('role', 'tooltip'); this.tip.hidden = true
    this.tip.innerHTML = '<strong></strong><p></p>'
    parent.append(this.element, this.tip)
  }

  /** Rows for a vehicle kind. Allocates; runs only when the kind changes. */
  private build(kind: string): void {
    this.hideTip()
    this.kind = kind
    this.element.replaceChildren()
    this.rows = accessoriesOf(kind).map((accessory) => {
      const button = document.createElement('button')
      button.type = 'button'; button.className = 'acc-row'; button.dataset.id = accessory.id
      button.setAttribute('aria-pressed', 'false'); button.setAttribute('aria-disabled', 'false')
      button.innerHTML = `${keycapHtml(accessory.code === 'Space' ? 'SP' : accessory.cap)}<span class="acc-name" aria-hidden="true">${accessory.name}</span><i class="acc-pip" aria-hidden="true"></i>`
      const row: Row = { accessory, button, on: false, shown: '', unavailable: '', moving: -2, level: -2, ariaLabel: '', visible: true }
      const { hold } = accessory
      if (hold) {
        const release = () => hold(this.input, false)
        button.addEventListener('pointerdown', event => {
          if (event.button !== 0 || row.unavailable) return
          button.setPointerCapture?.(event.pointerId); hold(this.input, true)
        })
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) button.addEventListener(type, release)
      }
      button.addEventListener('click', event => {
        this.wake()
        // A pointer has already held it; a click with none (detail 0) came from the keyboard or a screen reader.
        if (hold && event.detail > 0) { button.blur(); return }
        if (!row.unavailable) { accessory.toggle(this.input); if (!accessory.quiet) this.onToggle?.() }
        button.blur()
      })
      button.addEventListener('pointerenter', () => this.showTip(row, 450))
      button.addEventListener('focus', () => this.showTip(row, 0))
      for (const type of ['pointerleave', 'blur', 'pointerdown'] as const) button.addEventListener(type, () => this.hideTip())
      this.element.append(button)
      return row
    })
    this.count()
  }

  /** The column above stacks on the number of rows showing (hud-column.css, --acc-rows), and
   *  locked-cursor contextual help clears any live-gauge rows that remain visible (--acc-focus-rows). */
  private count(): void {
    let shown = 0, gauges = 0
    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i]
      if (!row.visible) continue
      shown++
      if (row.level >= 0) gauges++
    }
    const text = String(shown)
    this.element.dataset.count = text
    this.element.parentElement?.style.setProperty('--acc-rows', text)
    this.element.parentElement?.style.setProperty('--acc-focus-rows', String(gauges))
  }

  /** Show the column at full strength for a moment: after a change, or while pointed at. */
  wake(now = performance.now()): void { this.awakeUntil = now + WAKE_MS }

  update(vehicle: AccessoryVehicle | null, now = performance.now()): void {
    if (!vehicle) return
    if (vehicle.kind !== this.kind) this.build(vehicle.kind)
    let recount = false
    const rows = this.rows
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      const visible = row.accessory.shown?.(vehicle) ?? true
      if (visible !== row.visible) {
        row.visible = visible; row.button.hidden = !visible; recount = true
        if (visible) this.wake(now)
        else if (this.tipRow === row) this.hideTip()
      }
      if (!visible) continue
      this.state.level = -1
      const s = row.accessory.read(vehicle, this.input.state, this.state)
      const level = s.level ?? -1
      if (level !== row.level) {
        // The gauge ring (hud-column.css .has-gauge): shown only for a row that reports a level.
        const hasGauge = level >= 0
        if (hasGauge !== (row.level >= 0)) {
          row.button.classList.toggle('has-gauge', hasGauge)
          recount = true
        }
        if (hasGauge) row.button.style.setProperty('--acc-level', String(level))
        row.level = level
      }
      // Wings move for about a second: a coarse step keeps the writes to a few.
      const moving = s.moving < 0 ? -1 : Math.round(s.moving * 10) / 10
      if (s.on === row.on && s.value === row.shown && s.unavailable === row.unavailable && moving === row.moving) continue
      if (s.on !== row.on || s.unavailable !== row.unavailable) this.wake(now)
      // Each part is written only when its own value moved: while the wings open, only the
      // progress changes, about ten times in a second, and Chrome counts rewriting an attribute
      // with its own value as a change.
      if (s.on !== row.on) {
        row.button.setAttribute('aria-pressed', s.on ? 'true' : 'false')
        row.button.classList.toggle('is-on', s.on)
      }
      if (moving !== row.moving) {
        const isMoving = moving >= 0
        if (isMoving !== (row.moving >= 0)) row.button.classList.toggle('is-moving', isMoving)
        row.button.style.setProperty('--acc-moving', String(isMoving ? moving : 0))
      }
      if (s.unavailable !== row.unavailable) row.button.setAttribute('aria-disabled', s.unavailable ? 'true' : 'false')
      row.on = s.on; row.shown = s.value; row.unavailable = s.unavailable; row.moving = moving
      const label = `${row.accessory.name}: ${s.unavailable ? this.reason(row) : s.value}. Key ${row.accessory.cap}.`
      if (row.ariaLabel !== label) { row.ariaLabel = label; row.button.setAttribute('aria-label', label) }
      if (this.tipRow === row && this.tipShown) this.fillTip(row)
    }
    if (recount) this.count()
    const awake = now < this.awakeUntil || this.hovered
    if (awake !== this.awake) { this.awake = awake; this.element.classList.toggle('is-awake', awake) }
  }

  private reason(row: Row): string { return row.accessory.reasons?.[row.unavailable] ?? row.unavailable }
  private fillTip(row: Row): void {
    this.tip.firstElementChild!.textContent = `${row.accessory.name} · ${row.unavailable ? row.unavailable : row.shown}`
    this.tip.lastElementChild!.textContent = row.unavailable ? `${this.reason(row)} ${row.accessory.title}` : row.accessory.title
  }
  /** Beside the row, its bottom on the row's bottom, so it grows upward and never covers chat below. */
  private showTip(row: Row, delay: number): void {
    clearTimeout(this.tipTimer)
    this.tipTimer = setTimeout(() => {
      if (!row.button.isConnected || row.button.hidden) return
      this.tipRow = row; this.fillTip(row)
      const box = row.button.getBoundingClientRect()
      this.tip.style.left = `${Math.round(box.right + 12)}px`; this.tip.style.top = 'auto'
      this.tip.style.bottom = `${Math.round(innerHeight - box.bottom)}px`
      this.tip.hidden = false
      this.tipShown = true
    }, delay)
  }
  private hideTip(): void { clearTimeout(this.tipTimer); this.tip.hidden = true; this.tipShown = false; this.tipRow = null }

  dispose(): void { this.hideTip(); this.abort.abort(); this.element.remove(); this.tip.remove() }
}
