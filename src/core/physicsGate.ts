import type { PhysicsRetryInfo, PhysicsRetryNotice } from './physicsWasm'

/**
 * The physics engine's download, retried in place behind the open lobby. The lobby opens
 * without waiting for the 3 MB binary; only entering a world needs it.
 *
 * In production, Rapier's WebAssembly loader (`loadPhysicsWasm` in physicsWasm.ts) runs its own
 * automatic retry loop with `cache: 'reload'`, `online` recovery, and launch analytics, reporting
 * waiting/failed states through `gate.notice`. In development rehearsal and unit tests where
 * `load()` rejects directly, `PhysicsGate` drives its own backoff timer (`RETRY_DELAYS_MS`).
 */
export type PhysicsState = 'loading' | 'waiting' | 'failed' | 'ready'

/** Pauses before each automatic retry when driven by rejection, in order; the last repeats. */
export const RETRY_DELAYS_MS: readonly number[] = [2000, 5000, 10000, 20000]

export interface GateClock { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }
const realClock: GateClock = { set: (fn, ms) => setTimeout(fn, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) }

export class PhysicsGate {
  state: PhysicsState = 'loading'
  /** Attempts started so far. */
  attempts = 0
  /** The last failure, for diagnostics. */
  lastError: unknown = null
  /** Milliseconds until the next automatic attempt, while waiting. */
  nextDelayMs = 0
  /** Resolves once the engine is loaded. Never rejects. */
  readonly ready: Promise<void>
  private resolve!: () => void
  private timer: unknown = null
  private resumeWasm: (() => void) | null = null
  private readonly listeners = new Set<(gate: PhysicsGate) => void>()

  /** Hook passed to `setPhysicsRetryNotice` so `loadPhysicsWasm` updates this gate instead of the hidden veil. */
  readonly notice: PhysicsRetryNotice = {
    starting: (attempt: number) => {
      if (this.state === 'ready') return
      this.state = 'loading'
      this.attempts = Math.max(this.attempts, attempt)
      this.nextDelayMs = 0
      this.resumeWasm = null
      this.emit()
    },
    retrying: (info?: PhysicsRetryInfo) => {
      if (this.state === 'ready') return
      if (info) {
        this.state = 'waiting'
        this.attempts = Math.max(this.attempts, info.attempt)
        this.nextDelayMs = info.delayMs
        this.resumeWasm = info.retryNow
      } else {
        this.state = 'loading'
        this.nextDelayMs = 0
        this.resumeWasm = null
      }
      this.emit()
    },
    failed: (retry: () => void) => {
      if (this.state === 'ready') return
      this.state = 'failed'
      this.nextDelayMs = 0
      this.resumeWasm = retry
      this.emit()
    },
    clear: () => {
      this.resumeWasm = null
      this.lastError = null
    },
  }

  constructor(private readonly load: () => Promise<void>, private readonly delays: readonly number[] = RETRY_DELAYS_MS, private readonly clock: GateClock = realClock) {
    this.ready = new Promise<void>(resolve => { this.resolve = resolve })
  }

  /** Start the first attempt. Safe to call more than once. */
  start(): Promise<void> {
    if (this.attempts === 0) this.attempt()
    return this.ready
  }

  /** While waiting to retry or failed, retry now (a player pressed Try again now). Otherwise does nothing. */
  retryNow(): void {
    const resume = this.resumeWasm
    if (resume) {
      this.resumeWasm = null
      resume()
      return
    }
    if (this.state !== 'waiting') return
    this.clock.clear(this.timer); this.timer = null
    this.attempt()
  }

  /** Called on every change of state. Returns the function that stops it. */
  onChange(listener: (gate: PhysicsGate) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private attempt(): void {
    this.state = 'loading'; this.attempts++; this.emit()
    let settled = false
    this.load().then(() => {
      if (settled) return
      settled = true
      this.state = 'ready'; this.lastError = null; this.nextDelayMs = 0; this.resumeWasm = null
      this.emit(); this.resolve()
    }, error => {
      if (settled) return
      settled = true
      this.lastError = error
      this.nextDelayMs = this.delays[Math.min(this.attempts - 1, this.delays.length - 1)] ?? 0
      this.state = 'waiting'; this.resumeWasm = null
      this.emit()
      this.timer = this.clock.set(() => { this.timer = null; if (this.state === 'waiting') this.attempt() }, this.nextDelayMs)
    })
  }

  private emit(): void {
    if (this.listeners.size > 0) for (const listener of this.listeners) listener(this)
  }
}
