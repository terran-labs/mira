/**
 * Unified floating toast messaging stack (#540), styled consistently with the floating chat strip:
 * shared smoked-glass chrome, fade-in/out only (zero slide animations or layout jumps), keyed
 * in-place replacement (e.g. tapping C updates the active 'camera' toast instead of flooding),
 * and full desktop/phone safe-area compatibility.
 */

import { cameraModeName } from '../core/cameraModes'
import { getVehicleShellSnapshot, subscribeVehicleShellStatus, type VehicleShellSnapshot } from '../core/vehicleShellStatus'

export interface ToastOptions {
  /** Stable replacement key (e.g. 'camera', 'headlights', 'vehicle'); updates existing item in place. */
  key?: string
  /** Auto-dismiss delay in milliseconds. Defaults to 4000 (or 2600 for keyed action toasts). */
  durationMs?: number
  /** High-priority notice styling (tags, hits, warnings). */
  urgent?: boolean
  /** Pre-rendered inline DOM nodes (e.g. bot/player marks from markedText). Falls back to plain text. */
  nodes?: readonly Node[]
  /** Never pushed out by later toasts: it leaves on its own timer or by dismissKey (#902). */
  sticky?: boolean
}

interface ToastEntry {
  id: number
  key: string | null
  element: HTMLElement
  content: HTMLElement
  text: string
  urgent: boolean
  dismissTimer?: ReturnType<typeof setTimeout>
  removeTimer?: ReturnType<typeof setTimeout>
  leaving: boolean
  sticky?: boolean
}

export const DEFAULT_DURATION_MS = 4500
const KEYED_DEFAULT_DURATION_MS = 2800
const LEAVE_FADE_MS = 320
const MAX_VISIBLE_TOASTS = 3
export const VEHICLE_SHELL_TOAST_KEY = 'vehicle-shell'
export const VEHICLE_SHELL_TOAST_COOLDOWN_MS = 10_000
const VEHICLE_SHELL_TOAST_DURATION_MS = 12_000

/** Human-readable warning toast copy when vehicle shell loads fail and retry (#2085). */
export function vehicleShellWarningText(retrying: number): string {
  return retrying === 1
    ? 'Vehicle shell failed to load; retrying...'
    : 'Vehicle shells failed to load; retrying...'
}

/**
 * Bind vehicle shell load failure telemetry to a ToastStack with rate limiting.
 * Displays a concise smoked-glass warning toast when any shell enters retry and
 * clears it automatically as soon as all shells recover or are disposed (#2085).
 */
export function bindVehicleShellToast(
  toastStack: Pick<ToastStack, 'show' | 'dismissKey'>,
  options: { cooldownMs?: number; now?: () => number } = {},
): () => void {
  const cooldownMs = options.cooldownMs ?? VEHICLE_SHELL_TOAST_COOLDOWN_MS
  const now = options.now ?? (() => Date.now())
  let shown = false
  let lastShownAt = -Infinity
  let lastText = ''

  const sync = (snapshot: VehicleShellSnapshot) => {
    if (snapshot.retrying <= 0) {
      if (shown) {
        shown = false
        lastText = ''
        lastShownAt = -Infinity
        toastStack.dismissKey(VEHICLE_SHELL_TOAST_KEY)
      }
      return
    }
    const text = vehicleShellWarningText(snapshot.retrying)
    const t = now()
    if (!shown || text !== lastText || t - lastShownAt >= cooldownMs) {
      shown = true
      lastText = text
      lastShownAt = t
      toastStack.show(text, {
        key: VEHICLE_SHELL_TOAST_KEY,
        urgent: true,
        durationMs: VEHICLE_SHELL_TOAST_DURATION_MS,
      })
    }
  }

  sync(getVehicleShellSnapshot())
  return subscribeVehicleShellStatus(sync)
}

/** Human-readable toast text for a camera mode switch (`C` key or settings). */
export function cameraModeToastText(mode: number): string {
  return `Switched camera to ${cameraModeName(mode)}`
}

/** Human-readable toast text for a headlights toggle. */
export function headlightsToastText(enabled: boolean): string {
  return enabled ? 'Headlights on' : 'Headlights off'
}

/** Human-readable toast text for switching vehicle or loadout configuration. */
export function vehicleSwitchToastText(vehicleLabel: string, configName?: string): string {
  const cleanLabel = vehicleLabel.trim()
  const cleanConfig = configName?.trim()
  if (cleanConfig && cleanConfig.toLowerCase() !== 'standard' && cleanConfig.toLowerCase() !== 'stock') {
    return `Switched to ${cleanLabel} · ${cleanConfig}`
  }
  return `Switched to ${cleanLabel}`
}

export class ToastStack {
  private readonly entries: ToastEntry[] = []
  private nextId = 1
  private disposed = false

  constructor(
    readonly container: HTMLElement,
    private readonly onLatestText?: (text: string) => void,
    private readonly maxVisible = MAX_VISIBLE_TOASTS,
  ) {
    this.container.classList.add('toast-stack')
    this.container.hidden = true
  }

  /** Number of active (non-leaving) toasts currently displayed. */
  get count(): number {
    let n = 0
    for (const entry of this.entries) if (!entry.leaving) n++
    return n
  }

  /** Active toast texts in display order (oldest to newest), for tests and diagnostics. */
  activeTexts(): string[] {
    return this.entries.filter((e) => !e.leaving).map((e) => e.text)
  }

  /** Active toast keys currently on screen. */
  activeKeys(): string[] {
    return this.entries.filter((e) => !e.leaving && e.key !== null).map((e) => e.key!)
  }

  /**
   * Show a toast message. When `options.key` matches an active toast, updates that toast in place
   * and resets its dismiss timer without reordering or jumping any other items on screen.
   */
  show(text: string, options: ToastOptions = {}): number {
    if (this.disposed) return -1
    const clean = text.trim()
    if (!clean) return -1

    const key = options.key ?? null
    const urgent = Boolean(options.urgent)
    const rawDuration = options.durationMs
    const durationMs = typeof rawDuration === 'number' && Number.isFinite(rawDuration)
      ? Math.min(60_000, Math.max(400, rawDuration))
      : (key ? KEYED_DEFAULT_DURATION_MS : DEFAULT_DURATION_MS)

    const existing = key !== null
      ? this.entries.find((e) => e.key === key && !e.leaving)
      : this.entries.find((e) => e.key === null && !e.leaving && e.text === clean)
    if (existing) {
      this.applyContent(existing, clean, options.nodes, urgent)
      this.armDismiss(existing, durationMs)
      this.syncContainer()
      this.onLatestText?.(clean)
      return existing.id
    }

    const item = document.createElement('div')
    item.className = 'toast-line'
    if (key) item.dataset.toastKey = key
    const content = document.createElement('span')
    content.className = 'toast-content'
    item.append(content)

    const entry: ToastEntry = {
      id: this.nextId++,
      key,
      element: item,
      content,
      text: clean,
      urgent,
      leaving: false,
      sticky: Boolean(options.sticky),
    }
    this.applyContent(entry, clean, options.nodes, urgent)
    this.entries.push(entry)
    this.container.append(item)
    this.armDismiss(entry, durationMs)

    // Cap visible stack size by fading out the oldest active entry.
    while (this.count > this.maxVisible) {
      const oldest = this.entries.find((e) => !e.leaving && !e.sticky)
      if (!oldest) break
      this.dismissEntry(oldest)
    }

    this.syncContainer()
    this.onLatestText?.(clean)
    return entry.id
  }

  /** Dismiss a specific keyed toast immediately if present. */
  dismissKey(key: string): void {
    const entry = this.entries.find((e) => e.key === key && !e.leaving)
    if (entry) this.dismissEntry(entry)
  }

  /** Remove all toasts immediately. */
  clear(): void {
    for (const entry of this.entries) {
      clearTimeout(entry.dismissTimer)
      clearTimeout(entry.removeTimer)
      entry.element.remove()
    }
    this.entries.length = 0
    this.syncContainer()
    this.onLatestText?.('')
  }

  dispose(): void {
    this.disposed = true
    this.clear()
  }

  private applyContent(entry: ToastEntry, text: string, nodes: readonly Node[] | undefined, urgent: boolean): void {
    entry.text = text
    entry.urgent = urgent
    if (nodes && nodes.length > 0) entry.content.replaceChildren(...nodes)
    else entry.content.textContent = text
    entry.element.classList.toggle('is-urgent', urgent)
  }

  private armDismiss(entry: ToastEntry, durationMs: number): void {
    clearTimeout(entry.dismissTimer)
    entry.dismissTimer = setTimeout(() => this.dismissEntry(entry), durationMs)
  }

  private dismissEntry(entry: ToastEntry): void {
    if (entry.leaving) return
    entry.leaving = true
    clearTimeout(entry.dismissTimer)
    entry.element.classList.add('is-leaving')
    entry.removeTimer = setTimeout(() => {
      const idx = this.entries.indexOf(entry)
      if (idx >= 0) this.entries.splice(idx, 1)
      entry.element.remove()
      this.syncContainer()
      if (this.entries.length === 0) this.onLatestText?.('')
    }, LEAVE_FADE_MS)
  }

  private syncContainer(): void {
    const hasItems = this.entries.length > 0
    this.container.hidden = !hasItems
    this.container.classList.toggle('is-shot-toast', this.entries.some((e) => !e.leaving && e.urgent))
  }
}
