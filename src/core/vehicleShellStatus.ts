/**
 * Shared vehicle shell load retry backoff, timer management, and session telemetry (#2085).
 *
 * Kept free of Three.js, Rapier, and DOM imports so vehicles, UI warning toasts, and
 * Diagnostics reports share one source of truth with zero circular dependencies.
 */

export const SHELL_RETRY_BASE_MS = 1000
export const SHELL_RETRY_CAP_MS = 15_000

/** Capped exponential backoff in milliseconds: 1s -> 2s -> 4s -> 8s -> 15s cap. */
export function shellRetryDelayMs(failureCount: number): number {
  const step = Math.max(0, Math.floor(failureCount) - 1)
  return Math.min(SHELL_RETRY_CAP_MS, SHELL_RETRY_BASE_MS * 2 ** Math.min(step, 10))
}

/**
 * Single cancellable retry timer with optional browser online recovery nudge.
 * Calling `cancel()` clears both the timeout and any window listener cleanly.
 */
export class ShellRetryTimer {
  private timer: ReturnType<typeof setTimeout> | undefined
  private onlineHandler: (() => void) | undefined

  schedule(delayMs: number, run: () => void): void {
    this.cancel()
    const safeDelay = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : SHELL_RETRY_BASE_MS
    const fire = () => {
      this.cancel()
      run()
    }
    this.timer = setTimeout(fire, safeDelay)
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this.onlineHandler = fire
      window.addEventListener('online', fire, { once: true })
    }
  }

  cancel(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    if (this.onlineHandler && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', this.onlineHandler)
    }
    this.onlineHandler = undefined
  }
}

export type VehicleShellState = 'loading' | 'mounted' | 'retrying'

export interface VehicleShellSnapshot {
  readonly mounted: number
  readonly loading: number
  readonly retrying: number
  readonly totalFailures: number
  readonly lastReason: string | null
  readonly lastKind: string | null
}

export interface VehicleShellHandle {
  markMounted(): void
  markRetrying(error: unknown): void
  dispose(): void
}

interface ShellEntry {
  kind: string
  state: VehicleShellState
}

const activeShells = new Set<ShellEntry>()
const listeners = new Set<(snapshot: VehicleShellSnapshot) => void>()
let totalFailures = 0
let lastReason: string | null = null
let lastKind: string | null = null

/** Sanitize a shell load error into a short diagnostic reason with zero URLs or private paths. */
export function sanitizeShellError(error: unknown): string {
  const raw = error instanceof Error
    ? error.message || error.name
    : typeof error === 'string'
      ? error
      : 'load failed'
  const stripped = raw
    .replace(/https?:\/\/\S+/gi, 'asset')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\u2014|\u2013|--+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!stripped) return 'load failed'
  return stripped.length > 80 ? `${stripped.slice(0, 77)}...` : stripped
}

export function getVehicleShellSnapshot(): VehicleShellSnapshot {
  let mounted = 0
  let loading = 0
  let retrying = 0
  for (const entry of activeShells) {
    if (entry.state === 'mounted') mounted++
    else if (entry.state === 'retrying') retrying++
    else loading++
  }
  return { mounted, loading, retrying, totalFailures, lastReason, lastKind }
}

function notifyListeners(): void {
  if (listeners.size === 0) return
  const snapshot = getVehicleShellSnapshot()
  for (const listener of [...listeners]) {
    try { listener(snapshot) } catch { /* Listener errors must never block vehicle loading. */ }
  }
}

export function subscribeVehicleShellStatus(listener: (snapshot: VehicleShellSnapshot) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Register one vehicle's async shell lifecycle for Diagnostics and warning toasts. */
export function beginVehicleShell(kind: string): VehicleShellHandle {
  const entry: ShellEntry = { kind, state: 'loading' }
  let disposed = false
  activeShells.add(entry)
  return {
    markMounted() {
      if (disposed || entry.state === 'mounted') return
      const wasRetrying = entry.state === 'retrying'
      entry.state = 'mounted'
      if (wasRetrying) notifyListeners()
    },
    markRetrying(error: unknown) {
      if (disposed) return
      entry.state = 'retrying'
      totalFailures++
      lastKind = kind
      lastReason = sanitizeShellError(error)
      notifyListeners()
    },
    dispose() {
      if (disposed) return
      disposed = true
      const wasRetrying = entry.state === 'retrying'
      activeShells.delete(entry)
      if (wasRetrying) notifyListeners()
    },
  }
}

/** Single-line Diagnostics summary of mounted, loading, and retrying vehicle shells. */
export function vehicleShellReportLine(snapshot: VehicleShellSnapshot = getVehicleShellSnapshot()): string {
  const base = `Vehicle shells: mounted ${snapshot.mounted}, loading ${snapshot.loading}, retrying ${snapshot.retrying}, failures ${snapshot.totalFailures}`
  if (!snapshot.lastReason) return base
  const prefix = snapshot.lastKind ? `${snapshot.lastKind}: ` : ''
  return `${base} (last failure: ${prefix}${snapshot.lastReason})`
}

/** Reset module-level shell telemetry between isolated unit tests. */
export function resetVehicleShellStatusForTests(): void {
  activeShells.clear()
  listeners.clear()
  totalFailures = 0
  lastReason = null
  lastKind = null
}
