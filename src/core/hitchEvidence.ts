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

export class HitchEvidence {
  private readonly observers: PerformanceObserver[] = []
  private readonly browser = new Array<BrowserEvidence | undefined>(256)
  private browserCount = 0
  private nextProbe = 0
  private pending = false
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
    for (const entry of entries as AnimationEntry[]) {
      this.browser[this.browserCount++ % this.browser.length] = {
        type: entry.entryType, startMs: entry.startTime, durationMs: entry.duration,
        deliveredMs: performance.now(), deliveredFrame: this.frame,
        blockingMs: entry.blockingDuration ?? null,
        scripts: (entry.scripts ?? []).map(script => ({
          name: script.sourceFunctionName || script.invoker || 'anonymous script', durationMs: script.duration,
        })),
      }
    }
  }

  flush() { for (const observer of this.observers) this.collect(observer.takeRecords()) }

  overlapping(start: number, end: number) {
    const result: BrowserEvidence[] = []
    for (let i = Math.max(0, this.browserCount - this.browser.length); i < this.browserCount; i++) {
      const entry = this.browser[i % this.browser.length]!
      if (entry.startMs < end && entry.startMs + entry.durationMs > start) result.push(entry)
    }
    return result
  }

  probe(queue: Pick<GPUQueue, 'onSubmittedWorkDone'> | undefined, frame: number, startMs: number): QueueProbe | null {
    if (!this.enabled || !queue || this.pending || startMs < this.nextProbe) return null
    this.nextProbe = startMs + 250
    this.pending = true
    const sent = performance.now()
    // Retained rows share this token, so late completion updates its original submission.
    const probe: QueueProbe = { frame, latencyMs: null }
    try {
      void queue.onSubmittedWorkDone().then(() => {
        this.pending = false
        probe.latencyMs = performance.now() - sent
      }, () => { this.pending = false })
    } catch { this.pending = false }
    return probe
  }

  coverage() {
    return { enabled: this.enabled, observedTypes: [...this.observedTypes], browserEntriesEvicted: Math.max(0, this.browserCount - this.browser.length) }
  }
}
