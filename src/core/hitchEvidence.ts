/** Asynchronous observations use the performance clock. Delivery can lag the frame
 * that did the work. Browser entries join by overlapping time, queue probes by submission. */
export interface QueueProbe { frame: number; latencyMs: number | null }

type BrowserEvidence = {
  type: string; startMs: number; durationMs: number; deliveredMs: number; deliveredFrame: number
  blockingMs: number | null; scripts: { name: string; durationMs: number }[]
}
type AnimationEntry = PerformanceEntry & {
  blockingDuration?: number
  scripts?: readonly { sourceFunctionName?: string; invoker?: string; duration: number }[]
}

const BROWSER_CAP = 256
const BROWSER_MASK = BROWSER_CAP - 1
const EMPTY_BROWSER: BrowserEvidence[] = []
const EMPTY_SCRIPTS: { name: string; durationMs: number }[] = []

export class HitchEvidence {
  private readonly observers: PerformanceObserver[] = []
  private readonly browser = new Array<BrowserEvidence | undefined>(BROWSER_CAP)
  private browserCount = 0
  private nextProbe = 0
  private pending = false
  private disposed = false
  private frame = 0
  readonly observedTypes: string[] = []

  constructor(readonly enabled: boolean) {
    if (!enabled || typeof PerformanceObserver === 'undefined') return
    for (const type of ['long-animation-frame', 'longtask']) {
      if (!PerformanceObserver.supportedEntryTypes?.includes(type)) continue
      const observer = new PerformanceObserver(list => this.collect(list.getEntries()))
      try {
        observer.observe({ type })
        this.observers.push(observer)
        this.observedTypes.push(type)
        break
      } catch { observer.disconnect() }
    }
  }

  begin(frame: number) { this.frame = frame }

  private collect(entries: PerformanceEntry[]) {
    if (!entries.length) return
    const deliveredMs = performance.now()
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i] as AnimationEntry
      const rawScripts = entry.scripts
      let scripts = EMPTY_SCRIPTS
      if (rawScripts && rawScripts.length) {
        scripts = new Array(rawScripts.length)
        for (let j = 0; j < rawScripts.length; j++) {
          const script = rawScripts[j]
          scripts[j] = { name: script.sourceFunctionName || script.invoker || 'anonymous script', durationMs: script.duration }
        }
      }
      this.browser[this.browserCount++ & BROWSER_MASK] = {
        type: entry.entryType, startMs: entry.startTime, durationMs: entry.duration,
        deliveredMs, deliveredFrame: this.frame,
        blockingMs: entry.blockingDuration ?? null,
        scripts,
      }
    }
  }

  flush() { for (const observer of this.observers) this.collect(observer.takeRecords()) }

  overlapping(start: number, end: number) {
    const count = this.browserCount
    if (count === 0) return EMPTY_BROWSER
    let result: BrowserEvidence[] | null = null
    const first = count > BROWSER_CAP ? count - BROWSER_CAP : 0
    for (let i = first; i < count; i++) {
      const entry = this.browser[i & BROWSER_MASK]!
      if (entry.startMs < end && entry.startMs + entry.durationMs > start) {
        if (!result) result = []
        result.push(entry)
      }
    }
    return result ?? EMPTY_BROWSER
  }

  probe(queue: Pick<GPUQueue, 'onSubmittedWorkDone'> | undefined, frame: number, startMs: number): QueueProbe | null {
    if (this.disposed || !this.enabled || !queue || this.pending || startMs < this.nextProbe) return null
    this.nextProbe = startMs + 250
    this.pending = true
    const sent = performance.now()
    // Retained rows share this token, so late completion updates its original submission.
    const probe: QueueProbe = { frame, latencyMs: null }
    try {
      void queue.onSubmittedWorkDone().then(() => {
        if (this.disposed) return
        this.pending = false
        probe.latencyMs = performance.now() - sent
      }, () => { if (!this.disposed) this.pending = false })
    } catch { this.pending = false }
    return probe
  }

  coverage() {
    return { enabled: this.enabled, observedTypes: [...this.observedTypes], browserEntriesEvicted: Math.max(0, this.browserCount - this.browser.length) }
  }

  dispose(): void {
    this.disposed = true
    this.pending = false
    this.nextProbe = 0
    for (let i = 0; i < this.observers.length; i++) this.observers[i].disconnect()
    this.observers.length = 0
    this.observedTypes.length = 0
    this.browser.fill(undefined)
    this.browserCount = 0
  }
}
