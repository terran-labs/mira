import { HitchEvidence, type QueueProbe } from './hitchEvidence'
import { flashSwitches } from './flashSwitches'

/** Start-to-start game-frame intervals. Spans are synchronous and inclusive: a pipeline
 * creation inside a render call appears in both rows. Neither measures GPU execution. */
const CAPACITY = 512
const CAPACITY_MASK = CAPACITY - 1
const PLAY_CAPACITY = 32768
const PLAY_MASK = PLAY_CAPACITY - 1
const TRAIL = 5
const SPIKE_MS = 100
const EVENTS = 12
const THRESHOLD_MS = 1000 / 30

function context() {
  return { frame: 0, startMs: 0, intervalMs: 0, focus: 'foreground', view: '',
    probe: null as QueueProbe | null, captures: null as number | null, pixelRatio: null as number | null, postKey: null as string | null,
    pipelinesFresh: null as number | null, heapBytes: null as number | null }
}

function crumb() {
  return { ...context(), eventCount: 0, spanCount: 0, events: [] as string[], ids: [] as number[], ms: [] as number[], calls: [] as number[] }
}

function copyContext(to: ReturnType<typeof context>, from: ReturnType<typeof context>) {
  to.frame = from.frame; to.startMs = from.startMs; to.intervalMs = from.intervalMs
  to.focus = from.focus; to.view = from.view; to.captures = from.captures; to.pixelRatio = from.pixelRatio
  to.probe = from.probe; to.postKey = from.postKey; to.pipelinesFresh = from.pipelinesFresh; to.heapBytes = from.heapBytes
}

function copyValues<T>(to: T[], from: T[], length = from.length) {
  for (let i = 0; i < length; i++) to[i] = from[i]
}

function sample(labels: number) {
  return {
    ...context(), callbackMs: 0, trail: [] as ReturnType<typeof crumb>[], trailCount: 0,
    accountedMs: 0, partialCoverage: false, backend: '', quality: -1, vehicle: '', warmVehicle: '', lastEvent: '', lastEventMs: 0,
    counts: new Uint32Array(labels), ms: new Float64Array(labels),
    events: new Array<string>(EVENTS).fill(''), eventCount: 0, eventsTruncated: false,
  }
}

export class LongFrames {
  private readonly evidence: HitchEvidence
  constructor(trace = false) {
    const labels = trace ? 256 : 64
    this.ring = Array.from({ length: CAPACITY }, () => sample(labels))
    this.current = sample(labels)
    this.evidence = new HitchEvidence(trace)
  }
  get tracing() { return this.evidence.enabled }
  private readonly recent = Array.from({ length: TRAIL }, crumb)
  private recentCount = 0
  private freezes = 0
  lastIntervalForeground = false
  private readonly playFrames = new Float64Array(PLAY_CAPACITY)
  private readonly playStarts = new Float64Array(PLAY_CAPACITY)
  private readonly ring: ReturnType<typeof sample>[]
  private readonly current: ReturnType<typeof sample>
  private readonly labels = ['Other instrumented work']
  private readonly ids = new Map<string, number>()
  private active = false
  private sequence = 0
  private lastEvent = ''
  private lastEventMs = 0

  // Sample end times let a copy request expire gameplay samples even while a menu is open.
  private readonly playEnds = new Float64Array(PLAY_CAPACITY)
  private readonly playDurations = new Float32Array(PLAY_CAPACITY)
  private played = 0
  private readonly top = [this.makeTop(), this.makeTop()]
  private readonly longCounts = [0, 0]
  private excluded = 0
  private foreground = true
  private settlingUntil = 0
  private finishedCallback = false
  // Timed handlers between callbacks sometimes nest. Their end times arrive in order.
  private readonly starts = new Float64Array(128)
  private readonly ends = new Float64Array(this.starts.length)
  private regions = 0
  private maxTouchedLabel = -1

  private makeTop() {
    return Array.from({ length: 10 }, () => ({
      duration: 0, frame: 0, trigger: '', span: '', spanMs: 0, accounted: 0, partial: false,
    }))
  }

  focusChanged(foreground: boolean, now: number) {
    if (this.foreground === foreground) return
    this.foreground = foreground
    this.settlingUntil = now + 1000
    // A transition between callbacks also disqualifies the interval crossing it.
    if (this.active) this.current.focus = foreground ? 'returning to foreground' : 'background'
  }

  private coverOutsideCallback(start: number, end: number) {
    if (!this.finishedCallback) return
    start = Math.max(start, this.current.startMs + this.current.callbackMs)
    if (end <= start) return
    while (this.regions && this.ends[this.regions - 1] >= start) {
      start = Math.min(start, this.starts[--this.regions])
    }
    if (this.regions === this.starts.length) {
      this.current.partialCoverage = true
      return
    }
    this.starts[this.regions] = start
    this.ends[this.regions++] = end
  }

  start() { return performance.now() }
  end(name: string, start: number) {
    if (!this.active) return
    this.recordSpan(name, start, performance.now())
  }

  recordSpan(name: string, start: number, end: number) {
    if (!this.active) return
    const duration = end - start
    if (!Number.isFinite(duration)) return
    let id = this.ids.get(name)
    if (id === undefined) {
      if (this.labels.length >= this.current.ms.length) id = 0
      else { id = this.labels.length; this.labels.push(name); this.ids.set(name, id) }
    }
    const row = this.current
    row.ms[id] += Math.max(0, duration)
    if (this.finishedCallback) this.coverOutsideCallback(start, end)
    row.counts[id]++
    if (id > this.maxTouchedLabel) this.maxTouchedLabel = id
  }

  event(name: string) {
    if (!this.active) return
    this.lastEvent = name
    this.lastEventMs = performance.now()
    const row = this.current
    for (let i = 0; i < row.eventCount; i++) if (row.events[i] === name) return
    if (row.eventCount < EVENTS) row.events[row.eventCount++] = name
    else row.eventsTruncated = true
  }

  /** Called before this callback does any work. Seal the preceding interval, including
   * input and network handlers that ran between the two callbacks. */
  begin(now: number, frame: number, backend: string, quality: number, vehicle: string) {
    if (!Number.isFinite(now)) return
    const row = this.current
    this.lastIntervalForeground = this.active && row.focus === 'foreground'
    if (this.active) {
      const intervalMs = Math.max(0, now - row.startMs)
      row.intervalMs = intervalMs
      if (row.focus === 'foreground' && row.view === 'playing') {
        const at = this.played++ & PLAY_MASK
        this.playFrames[at] = row.frame
        this.playStarts[at] = row.startMs
        if (intervalMs > 1000) this.freezes++
        this.playEnds[at] = now
        this.playDurations[at] = intervalMs
      }
      if (intervalMs > THRESHOLD_MS) {
        const saved = this.ring[this.sequence++ & CAPACITY_MASK]
        copyContext(saved, row)
        saved.trailCount = 0
        if (intervalMs >= SPIKE_MS) {
          for (let i = Math.max(0, this.recentCount - TRAIL); i < this.recentCount; i++) {
            const previous = this.recent[i % TRAIL]
            const index = saved.trailCount++
            const copy = saved.trail[index] ?? (saved.trail[index] = crumb())
            copyContext(copy, previous)
            copy.spanCount = previous.spanCount; copy.eventCount = previous.eventCount
            copyValues(copy.events, previous.events, copy.eventCount); copyValues(copy.ids, previous.ids, copy.spanCount)
            copyValues(copy.ms, previous.ms, copy.spanCount); copyValues(copy.calls, previous.calls, copy.spanCount)
          }
        }
        saved.frame = row.frame; saved.callbackMs = row.callbackMs
        saved.backend = row.backend; saved.quality = row.quality; saved.vehicle = row.vehicle; saved.view = row.view; saved.warmVehicle = row.warmVehicle
        saved.focus = row.focus
        saved.partialCoverage = row.partialCoverage
        let accounted = row.callbackMs
        for (let i = 0; i < this.regions; i++) accounted += this.ends[i] - this.starts[i]
        saved.accountedMs = Math.min(intervalMs, accounted)
        const labelCount = this.labels.length
        if (row.focus !== 'foreground') this.excluded++
        else {
          const group = row.view === 'playing' ? 0 : 1
          this.longCounts[group]++
          const list = this.top[group]
          let lowest = list[0]
          for (let i = 1; i < list.length; i++) if (list[i].duration < lowest.duration) lowest = list[i]
          if (intervalMs > lowest.duration) {
            lowest.duration = intervalMs
            lowest.frame = row.frame
            lowest.trigger = row.eventCount ? row.events[0] : 'unknown'
            lowest.span = 'unattributed'
            lowest.spanMs = 0
            lowest.accounted = saved.accountedMs
            lowest.partial = row.partialCoverage
            for (let i = 0; i < labelCount; i++) {
              if (row.ms[i] > lowest.spanMs) {
                lowest.spanMs = row.ms[i]
                lowest.span = this.labels[i]
              }
            }
          }
        }
        for (let i = 0; i < labelCount; i++) {
          saved.ms[i] = row.ms[i]
          saved.counts[i] = row.counts[i]
        }
        saved.lastEvent = this.lastEvent; saved.lastEventMs = this.lastEventMs
        saved.eventCount = row.eventCount; saved.eventsTruncated = row.eventsTruncated
        for (let i = 0; i < row.eventCount; i++) saved.events[i] = row.events[i]
      }
      const slot = this.recent[this.recentCount++ % TRAIL]
      copyContext(slot, row)
      copyValues(slot.events, row.events, row.eventCount)
      slot.spanCount = 0; slot.eventCount = row.eventCount
      const spanEnd = this.maxTouchedLabel + 1
      for (let i = 0; i < spanEnd; i++) {
        if (row.ms[i] > 2) {
          const j = slot.spanCount++
          slot.ids[j] = i; slot.ms[j] = row.ms[i]; slot.calls[j] = row.counts[i]
        }
      }
    }
    this.evidence.begin(frame)
    row.captures = row.heapBytes = row.pipelinesFresh = row.pixelRatio = null
    row.probe = null; row.postKey = null
    this.finishedCallback = false
    this.regions = 0
    row.partialCoverage = false
    row.focus = !this.foreground ? 'background' : now < this.settlingUntil ? 'returning to foreground' : 'foreground'
    row.frame = frame; row.startMs = now; row.callbackMs = 0
    row.backend = backend; row.quality = quality; row.vehicle = vehicle; row.view = 'unknown'; row.warmVehicle = ''
    if (this.maxTouchedLabel >= 0) {
      const clearEnd = this.maxTouchedLabel + 1
      row.ms.fill(0, 0, clearEnd); row.counts.fill(0, 0, clearEnd)
      this.maxTouchedLabel = -1
    }
    row.eventCount = 0; row.eventsTruncated = false
    this.active = true
  }

  renderContext(view: string, warmVehicle?: string) {
    this.current.view = view
    this.current.warmVehicle = warmVehicle ?? ''
  }

  resources(captures: number | null, pixelRatio: number, postKey: string | null, pipelinesFresh: number | null, heapBytes: number | null) {
    const row = this.current
    row.captures = captures; row.pixelRatio = pixelRatio; row.postKey = postKey
    row.pipelinesFresh = pipelinesFresh; row.heapBytes = heapBytes
  }

  probeQueue(queue: GPUQueue | undefined) {
    if (this.current.focus === 'foreground' && this.current.view === 'playing') {
      this.current.probe = this.evidence.probe(queue, this.current.frame, this.current.startMs)
    }
  }

  readHitchIntervals(after = 0) {
    const first = Math.max(0, this.played - PLAY_CAPACITY)
    const cursor = Number.isFinite(after) ? Math.max(0, Math.trunc(after)) : 0
    const frames = []
    for (let i = Math.max(first, cursor); i < this.played; i++) {
      const at = i & PLAY_MASK
      frames.push({ sequence: i + 1, frame: this.playFrames[at], startMs: this.playStarts[at], intervalMs: this.playDurations[at] })
    }
    return { cursor: this.played, lost: Math.max(0, first - cursor), frames }
  }

  private resourceReport(s: ReturnType<typeof context>) {
    const gpuQueueMs = s.probe?.latencyMs ?? null
    return { captures: s.captures, pixelRatio: s.pixelRatio, postKey: s.postKey, pipelinesFresh: s.pipelinesFresh,
      heapBytes: s.heapBytes, gpuQueueMs, gpuQueueFrame: s.probe?.frame ?? null }
  }

  finish(now: number) {
    if (!this.active || !Number.isFinite(now)) return
    this.current.callbackMs = Math.max(0, now - this.current.startMs)
    this.finishedCallback = true
  }
  pause() { this.active = false; this.recentCount = 0; this.lastEvent = '' }
  dispose() { this.pause(); this.evidence.dispose() }

  /** Allocate report objects only when a probe requests them. Poll by cursor on long runs. */
  read(after = 0) {
    this.evidence.flush()
    const first = Math.max(0, this.sequence - CAPACITY)
    const cursor = Number.isFinite(after) ? Math.max(0, Math.trunc(after)) : 0
    const frames = []
    for (let i = Math.max(first, cursor); i < this.sequence; i++) {
      const s = this.ring[i & CAPACITY_MASK]
      const spans = []
      for (let j = 0; j < this.labels.length; j++) {
        if (s.counts[j]) spans.push({ name: this.labels[j], calls: s.counts[j], ms: s.ms[j] })
      }
      frames.push({ sequence: i + 1, frame: s.frame, startMs: s.startMs, intervalMs: s.intervalMs,
        callbackMs: s.callbackMs, accountedMs: s.accountedMs, unaccountedMs: s.intervalMs - s.accountedMs,
        focus: s.focus, partialCoverage: s.partialCoverage, backend: s.backend, quality: s.quality, vehicle: s.vehicle, view: s.view, warmVehicle: s.warmVehicle || null,
        lastObservedEvent: s.lastEvent || null, lastObservedEventMs: s.lastEvent ? s.lastEventMs : null,
        events: s.events.slice(0, s.eventCount), eventsTruncated: s.eventsTruncated, spans,
        ...this.resourceReport(s), browserEntries: this.evidence.overlapping(s.startMs, s.startMs + s.intervalMs),
        breadcrumbs: s.trail.slice(0, s.trailCount).map(b => ({
          frame: b.frame, startMs: b.startMs, intervalMs: b.intervalMs, focus: b.focus, view: b.view,
          events: b.events.slice(0, b.eventCount), spans: b.ids.slice(0, b.spanCount).map((id, j) => ({ name: this.labels[id], calls: b.calls[j], ms: b.ms[j] })),
          ...this.resourceReport(b), browserEntries: this.evidence.overlapping(b.startMs, b.startMs + b.intervalMs),
        })) })
    }
    return { cursor: this.sequence, lost: Math.max(0, first - cursor), thresholdMs: THRESHOLD_MS, frames }
  }

  hitchReport() {
    const { frames, cursor, lost } = this.read()
    const spikes = frames.filter(f => f.intervalMs >= SPIKE_MS && f.focus === 'foreground' && f.view === 'playing')
    const evidence = new Map<string, { name: string; relation: string; spikes: number; maxMs: number }>()
    for (const spike of spikes) {
      const counted = new Set<string>()
      function note(name: string, relation: string, ms = 0) {
        const key = relation + ':' + name
        const item = evidence.get(key) ?? { name, relation, spikes: 0, maxMs: 0 }
        if (!counted.has(key)) { item.spikes++; counted.add(key) }
        item.maxMs = Math.max(item.maxMs, ms)
        evidence.set(key, item)
      }
      let previous: (typeof spike.breadcrumbs)[number] | undefined
      for (const f of [...spike.breadcrumbs, spike]) {
        const relation = f === spike ? 'during interval' : 'preceding frame'
        for (const entry of f.browserEntries) note(entry.type, relation + ' (browser overlap)', entry.durationMs)
        for (const event of f.events) note(event, relation)
        for (const span of f.spans) if (span.ms > 2) note(span.name, relation, span.ms)
        if (f.pipelinesFresh) note('New pipelines', relation)
        if (f.gpuQueueMs !== null) note('GPU queue completion latency', relation, f.gpuQueueMs)
        if (previous) {
          if (previous.captures !== null && f.captures !== null && f.captures > previous.captures) note('Sky environment capture', relation)
          if (previous.pixelRatio !== null && f.pixelRatio !== null && f.pixelRatio !== previous.pixelRatio) note('Pixel ratio change', relation)
          if (previous.postKey !== null && f.postKey !== null && f.postKey !== previous.postKey) note('Post graph change', relation)
          if (previous.heapBytes !== null && f.heapBytes !== null && f.heapBytes < previous.heapBytes) note('Observed heap decrease', relation)
        }
        previous = f
      }
    }
    const ranked = [...evidence.values()].sort((a, b) => b.spikes - a.spikes || b.maxMs - a.maxMs)
    return { cursor, lost, foregroundGameplayFreezesOver1000Ms: this.freezes, coverage: this.evidence.coverage(), ranked, spikes }
  }

  playReportLines(now = performance.now()) {
    const intervals: number[] = []
    const first = Math.max(0, this.played - this.playEnds.length)
    let total = 0
    const cutoff = now - 60000
    for (let i = this.played - 1; i >= first; i--) {
      const at = i & PLAY_MASK
      if (this.playEnds[at] <= cutoff) break
      intervals.push(this.playDurations[at])
      total += this.playDurations[at]
    }
    let recent = 'Last 60 s: no gameplay frames'
    if (intervals.length) {
      intervals.sort((a, b) => b - a)
      const count = Math.ceil(intervals.length / 100)
      let tail = 0
      for (let i = 0; i < count; i++) tail += intervals[i]
      recent = `Last 60 s: ${intervals.length} gameplay frames, mean ${(total / intervals.length).toFixed(1)} ms, slowest 1% mean ${(tail / count).toFixed(1)} ms`
      if (intervals.length === this.playEnds.length) recent += ' (sample capacity reached)'
    }
    const lines = [recent, 'Accounted = game callback plus nonoverlapping timed handlers. Unaccounted includes waits.']
    for (let i = 0; i < this.top.length; i++) {
      const rows = [...this.top[i]].sort((a, b) => b.duration - a.duration)
      const group = i === 0 ? 'In play' : 'Lobby or entry overlay'
      lines.push(`${group}: ${this.longCounts[i]} frames over 33.3 ms, longest ${rows[0].duration.toFixed(1)} ms`)
      // Keep the two lists short enough to paste on a phone.
      for (const w of rows.slice(0, i === 0 ? 10 : 3)) {
        if (w.duration) lines.push(`  #${w.frame} ${w.duration.toFixed(1)} ms, accounted ${w.accounted.toFixed(1)}, unaccounted ${(w.duration-w.accounted).toFixed(1)}${w.partial ? ' (coverage capped)' : ''}; ${w.trigger}, ${w.span} ${w.spanMs.toFixed(1)} ms`)
      }
    }
    lines.push(`Excluded background or focus-return long frames: ${this.excluded}`)
    const report = this.hitchReport()
    lines.push(`Foreground gameplay freezes over 1000 ms: ${this.freezes}`)
    if (report.spikes.length) {
      lines.push('Hitch evidence ranked by affected spikes. Preceding work is correlation; inclusive spans can overlap.')
      for (const e of report.ranked.slice(0, 8)) lines.push(`  ${e.name} (${e.relation}): ${e.spikes} spikes${e.maxMs ? `, max ${e.maxMs.toFixed(1)} ms` : ''}`)
      for (const spike of report.spikes.slice(-3)) {
        lines.push(`  #${spike.frame} ${spike.intervalMs.toFixed(1)} ms, preceding frames: ${spike.breadcrumbs.map(b =>
          '#' + b.frame + ' ' + b.intervalMs.toFixed(1) + ' ms ' + [...b.events, ...b.spans.map(s => s.name)].join(', ')).join(' | ')}`)
      }
    }
    return lines
  }

  summary() {
    if (!this.sequence) return 'No game-frame intervals over 33.3 ms recorded.'
    const last = this.ring[(this.sequence - 1) & CAPACITY_MASK]
    const name = last.eventCount ? last.events.slice(0, last.eventCount).join(', ') : 'trigger unknown'
    let largest = -1
    for (let i = 0; i < this.labels.length; i++) {
      if (last.counts[i] && (largest < 0 || last.ms[i] > last.ms[largest])) largest = i
    }
    const span = largest < 0 ? 'no timed spans' : this.labels[largest] + ' ' + last.ms[largest].toFixed(1) + ' ms inclusive'
    return this.sequence + ' intervals over 33.3 ms. Latest ' + last.intervalMs.toFixed(1) + ' ms, ' +
      last.callbackMs.toFixed(1) + ' ms in the game callback, ' + name + ' (' + last.backend +
      ', level ' + last.quality + ', ' + last.vehicle + '). Largest span: ' + span + '.'
  }
}
export const longFrames = new LongFrames(flashSwitches.hitchTrace)

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const syncFocus = () => longFrames.focusChanged(!document.hidden && document.hasFocus(), performance.now())
  document.addEventListener('visibilitychange', syncFocus)
  window.addEventListener('blur', () => longFrames.focusChanged(false, performance.now()))
  window.addEventListener('focus', syncFocus)
  syncFocus()
}
