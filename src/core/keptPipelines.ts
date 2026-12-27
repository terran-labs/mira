/**
 * Hand the browser a planet's pipeline requests at the tap, while the dive plays (#904).
 *
 * The browser builds pipelines beside the page, but it can only start once it has the shader texts,
 * and writing those texts needs the finished world: so its compilers sat idle for the whole dive and
 * the player waited for them after it. The texts of a planet's last entry are kept on the device
 * (keptPipelineStore.ts), and at the next tap they are handed over before anything is built.
 *
 * Nothing here decides what an entry draws or waits for. The entry asks for its pipelines exactly as
 * it always did; where a request equals one handed over, the caches (shaderModuleCache.ts,
 * renderPipelineCache.ts) answer with the one already building. Where it does not, or where nothing
 * is kept, the entry is today's.
 *
 * The dive must stay as smooth as without this. Its first frames are the busiest of all, and handing
 * requests over in them made the longest one up to 30 ms longer on a phone (25 December 2026). So:
 *  - The ground, which decides how long the entry waits, is read in the lobby and handed over in the tap.
 *  - Nothing else is read, passed to the page or handed over until the dive has run evenly for a moment.
 *  - Then one pipeline a frame, after that frame is drawn, and the rest in short slices under the cloud.
 */
import type * as THREE from 'three/webgpu'
import { canonicalValue } from './renderPipelineCache'
import { shaderModuleFor } from './shaderModuleCache'
import { isGround, type KeptFrom, type KeptReply, type KeptRequest, type KeptRow, type KeptText } from './keptPipelineStore'

interface Stage { module: object; entryPoint?: string; constants?: object; buffers?: Iterable<unknown>; targets?: Iterable<unknown> }
interface Descriptor { label?: string; layout?: 'auto' | object; vertex: Stage; fragment?: Stage; primitive?: object; depthStencil?: object; multisample?: object }
interface DeviceLike {
  adapterInfo?: { vendor?: string; architecture?: string; device?: string; description?: string }
  features?: Iterable<string>
  limits?: { maxSampledTexturesPerShaderStage?: number }
  createShaderModule(desc: { code?: string; label?: string }): object
  createBindGroupLayout(desc: { entries: object[] }): object
  createPipelineLayout(desc: { bindGroupLayouts: Iterable<object | null> }): object
  createRenderPipeline(desc: Descriptor): object
  createRenderPipelineAsync(desc: Descriptor): Promise<object>
}
interface RendererLike {
  backend?: { isWebGPUBackend?: boolean; device?: DeviceLike | null; get?(key: object): { pipeline?: object } }
  _pipelines?: { caches?: Map<unknown, object> } | null
}
export interface KeptWorker {
  postMessage(message: KeptRequest): void
  onmessage: ((event: { data: KeptReply }) => void) | null
  onerror: ((event: { preventDefault?(): void }) => void) | null
}

/** `n` names a text in this visit and never changes; `ref` is what the worker calls it: '#n', or its hash. */
interface Text { n: number; ref: string; code: string; known: boolean }
interface Row { label: string; vs: Text; fs: Text | null; layouts: string; state: string; ms: number; asked: boolean; handed: boolean; done: boolean }

/** One way in, from the tap to the last pipeline. `early`: its ground went ahead of the rest; `asked`: the rest was asked for. */
interface Entry { id: number; at: number; covered: boolean; asked: boolean; early: boolean; seed: string; queue: { row: KeptRow; texts: KeptText[] }[]; report: KeptReport }

/** What one entry did with the kept requests, in window.miraStartup.kept and the diagnostics overlay. */
export interface KeptReport {
  planet: string
  level: string
  /** Where the requests came from: this planet's own last entry, or none kept. */
  from: KeptFrom | 'waiting'
  /** Handed to the browser, how many the entry then asked for, and the ones it did not (their materials). */
  handed: number
  used: number
  wasted: string[]
  /** Pipelines the entry needed in all. */
  asked: number
  /** Milliseconds after the tap: the ground, the first of the others and the last handed over. */
  groundAt?: number
  firstAt?: number
  lastAt?: number
  /** The longest main thread piece of the hand-over, and all of them together, in milliseconds. */
  longestMs: number
  totalMs: number
  /** The worker's own time to read, unpack and check, in milliseconds. */
  readMs?: number
  /** The store after this entry was saved. */
  storeBytes?: number
  storeSets?: number
}

/** After the cover nothing on screen moves: hand over in slices this long. */
const COVERED_SLICE_MS = 8
/** The dive's opening is over once no frame has taken longer than this... */
const LONG_FRAME_MS = 25
/** ...for this long, or this long after the tap on a device that never runs evenly. */
const EVEN_MS = 150
const OPENING_MS = 1000
/** Rows the worker may be ahead of the page while the dive is in view, and once it is covered. */
const AHEAD = 2
const ALL = 1e6
/** Leave the first seconds of play alone before the new texts are sent to the worker. */
const SAVE_AFTER_MS = 6000
/** Then send them in slices this long. A phone busy with every frame is never idle, so a slice waits this long at most. */
const SAVE_SLICE_MS = 2
const SAVE_WAIT_MS = 250

/** Run `work` as soon as the page is free, before the next frame where the browser lets us say so. */
function soon(work: () => void): void {
  const s = (globalThis as { scheduler?: { postTask?(work: () => void, options: { priority: string }): Promise<unknown> } }).scheduler
  if (typeof s?.postTask === 'function') s.postTask(work, { priority: 'user-blocking' }).catch(() => {})
  else setTimeout(work, 0)
}

const deviceLine = (device: DeviceLike): string => {
  const i = device.adapterInfo
  return JSON.stringify([i?.vendor, i?.architecture, i?.device, i?.description, [...device.features ?? []].sort(),
    device.limits?.maxSampledTexturesPerShaderStage, typeof navigator === 'undefined' ? '' : navigator.userAgent])
}

export class KeptPipelines {
  private readonly texts = new WeakMap<object, Text>()
  private readonly modules = new Map<string, object>()
  private readonly entries = new WeakMap<object, unknown[]>()
  private readonly layouts = new WeakMap<object, string>()
  private readonly rows = new Map<string, Row>()
  private readonly built = new WeakMap<object, Row>()
  private worker: KeptWorker | null = null
  private opened = false
  private nextText = 0
  private handing = false
  /** The hand-over in progress. Null outside an entry. */
  private entry: Entry | null = null
  /** Grounds read in the lobby, by level and planet. The tap takes its own and lets the others go. */
  private readonly grounds = new Map<string, { seed: string | null; row: KeptRow; texts: KeptText[] }>()
  private taps = 0
  private pumping = false
  private readonly loaded = new Set<string>()

  /** Null where there is nothing to gain: WebGL, or a device whose requests cannot be made ahead. */
  static install(renderer: THREE.WebGPURenderer, build: string, start: () => KeptWorker | null): KeptPipelines | null {
    const device = (renderer as unknown as RendererLike).backend?.device
    if (!build || (renderer as unknown as RendererLike).backend?.isWebGPUBackend !== true || !device) return null
    if (typeof device.createRenderPipelineAsync !== 'function' || typeof device.createPipelineLayout !== 'function') return null
    return new KeptPipelines(renderer as unknown as RendererLike, device, build, start)
  }

  private constructor(private readonly renderer: RendererLike, private readonly device: DeviceLike, private readonly build: string, private readonly start: () => KeptWorker | null) {
    this.watch()
  }

  /** Remember what each request is made of. Installed over the two caches, so equal parts are one object. */
  private watch(): void {
    const { device } = this
    const module = device.createShaderModule.bind(device), group = device.createBindGroupLayout.bind(device), layout = device.createPipelineLayout.bind(device)
    const now = device.createRenderPipeline.bind(device), later = device.createRenderPipelineAsync.bind(device)
    device.createShaderModule = desc => {
      const made = module(desc)
      if (typeof desc.code === 'string') { const n = this.nextText++; this.texts.set(made, { n, ref: `#${n}`, code: desc.code, known: false }) }
      return made
    }
    device.createBindGroupLayout = desc => {
      const made = group(desc)
      if (!this.entries.has(made)) this.entries.set(made, Array.from(desc.entries, canonicalValue))
      return made
    }
    device.createPipelineLayout = desc => {
      const groups = Array.from(desc.bindGroupLayouts), made = layout(desc)
      if (!this.layouts.has(made) && groups.every(g => g && this.entries.has(g))) this.layouts.set(made, JSON.stringify(groups.map(g => this.entries.get(g!))))
      return made
    }
    device.createRenderPipeline = desc => {
      const row = this.note(desc), start = performance.now(), made = now(desc)
      if (row) this.finish(row, made, start)
      return made
    }
    device.createRenderPipelineAsync = desc => {
      const row = this.note(desc), start = performance.now(), made = later(desc)
      if (row && !row.done) made.then(p => this.finish(row, p, start), () => {})
      return made
    }
  }

  private finish(row: Row, pipeline: object, start: number): void {
    this.built.set(pipeline, row)
    if (row.done) return
    row.done = true
    row.ms = performance.now() - start
  }

  /** The row for a request, made on first sight. three reuses its descriptor, so nothing of it is held. */
  private note(desc: Descriptor): Row | null {
    try {
      const vs = this.texts.get(desc.vertex.module), fs = desc.fragment ? this.texts.get(desc.fragment.module) : null
      const layouts = typeof desc.layout === 'object' ? this.layouts.get(desc.layout) : undefined
      if (!vs || fs === undefined || layouts === undefined) return null
      const { vertex: v, fragment: f } = desc
      const state = JSON.stringify(canonicalValue({
        v: { entryPoint: v.entryPoint, constants: v.constants, buffers: v.buffers && Array.from(v.buffers) },
        f: f && { entryPoint: f.entryPoint, constants: f.constants, targets: f.targets && Array.from(f.targets) },
        primitive: desc.primitive, depthStencil: desc.depthStencil, multisample: desc.multisample,
      }))
      const key = `${vs.n}|${fs?.n ?? ''}|${layouts}|${state}`
      let row = this.rows.get(key)
      if (!row) this.rows.set(key, row = { label: desc.label ?? '', vs, fs, layouts, state, ms: 0, asked: false, handed: false, done: false })
      if (this.handing) row.handed = true
      else row.asked = true
      return row
    } catch { return null }
  }

  /** Start the worker and ask it what is kept. Called when the lobby has settled, or by the first tap. */
  open(level: string): void {
    if (this.opened) return
    this.opened = true
    try {
      const worker = this.worker = this.start()
      if (!worker) return
      worker.onmessage = event => this.hear(event.data)
      worker.onerror = event => { event.preventDefault?.(); this.worker = null; if (this.entry?.report.from === 'waiting') this.entry.report.from = 'none' }
      this.post({ type: 'open', build: this.build, device: deviceLine(this.device) })
      if (!this.entry) this.post({ type: 'grounds', level })
    } catch { this.worker = null }
  }
  private post(message: KeptRequest): void { try { this.worker?.postMessage(message) } catch { this.worker = null } }

  /** The player tapped a planet. `covered` where no dive plays (a direct entry). */
  tap(level: string, planet: string, seed: string, covered = false): KeptReport {
    this.stop()
    for (const row of this.rows.values()) row.asked = row.handed = false
    const report: KeptReport = { planet, level, from: 'none', handed: 0, used: 0, wasted: [], asked: 0, longestMs: 0, totalMs: 0 }
    const entry: Entry = this.entry = { id: ++this.taps, at: performance.now(), covered, asked: false, early: false, seed, queue: [], report }
    this.open(level)
    const ground = this.grounds.get(`${level}/${planet}`)
    this.grounds.clear()
    // Once a visit: after that the browser's own objects are still there.
    if (!this.worker || this.loaded.has(`${level}/${planet}`)) { entry.asked = true; return report }
    report.from = 'waiting'
    entry.early = !!ground && (ground.seed === null || ground.seed === seed)
    // The tap keeps the page busy for two frames whatever we do: the browser reads the ground's text beside them.
    if (ground && entry.early) soon(() => { if (this.entry === entry) this.timed(entry, () => this.hand(ground.row, ground.texts, entry)) })
    if (covered) this.ask(entry)
    else this.whenEven(entry)
    return report
  }

  /** Ask for the rest once the dive's opening frames are over, unless the cover or the end comes first. */
  private whenEven(entry: Entry): void {
    let last = entry.at, even = entry.at
    const frame = () => {
      if (this.entry !== entry || entry.asked) return
      const now = performance.now()
      if (now - last > LONG_FRAME_MS) even = now
      last = now
      if (now - even >= EVEN_MS || now - entry.at >= OPENING_MS) this.ask(entry)
      else requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }

  /** Have the worker read the planet's list. */
  private ask(entry: Entry): void {
    if (entry.asked) return
    entry.asked = true
    this.post({ type: 'load', id: entry.id, level: entry.report.level, planet: entry.report.planet, seed: entry.seed, ground: !entry.early })
    this.post({ type: 'more', id: entry.id, rows: entry.covered ? ALL : AHEAD })
  }

  /** The cloud covers the view: no frame to keep smooth, so hand over the rest. */
  cover(): void {
    const { entry } = this
    if (!entry || entry.covered) return
    entry.covered = true
    if (entry.asked) this.post({ type: 'more', id: entry.id, rows: ALL })
    else this.ask(entry)
    this.pump()
  }

  /** The dive ended without an entry, or the entry is done: the worker need not go on. */
  stop(): void {
    if (this.entry?.asked) this.post({ type: 'more', id: this.entry.id, rows: 0 })
    this.entry = null
  }

  private hear(reply: KeptReply): void {
    const { entry } = this
    if (reply.type === 'saved') { if (this.saving) {
      this.saving.report.storeBytes = reply.bytes; this.saving.report.storeSets = reply.sets.length
      for (const t of this.saving.texts) t.known = true
      this.saving = null
    } return }
    if (reply.type === 'ground') { if (!this.taps) this.grounds.set(`${reply.level}/${reply.planet}`, reply); return }
    if (!entry || reply.id !== entry.id) return
    if (reply.type === 'loaded') {
      entry.report.from = entry.early ? 'own' : reply.from
      entry.report.readMs = reply.ms
      this.loaded.add(`${entry.report.level}/${entry.report.planet}`)
      return
    }
    entry.queue.push(reply)
    this.pump()
  }

  private pump(): void {
    if (this.pumping || !this.entry?.queue.length) return
    this.pumping = true
    const step = () => {
      this.pumping = false
      const { entry } = this
      if (!entry) return
      this.timed(entry, () => {
        const start = performance.now()
        do {
          const next = entry.queue.shift()
          if (!next) break
          this.hand(next.row, next.texts, entry)
          if (!entry.covered) this.post({ type: 'more', id: entry.id, rows: 1 })
        } while (entry.covered && performance.now() - start < COVERED_SLICE_MS)
      })
      this.pump()
    }
    if (this.entry.covered) setTimeout(step, 0)
    // After the frame, not in it: its draws go to the browser first.
    else requestAnimationFrame(() => soon(step))
  }

  private timed(entry: Entry, work: () => void): void {
    const start = performance.now()
    work()
    const ms = performance.now() - start
    entry.report.totalMs += ms
    entry.report.longestMs = Math.max(entry.report.longestMs, ms)
  }

  private hand(row: KeptRow, texts: KeptText[], entry: Entry): void {
    try {
      for (const t of texts) {
        const module = shaderModuleFor(this.device, t.code, t.canon, row.label)
        const text = this.texts.get(module)
        // One this visit wrote itself keeps its own name; the worker knows both by content.
        if (text && !text.known && text.code === t.code) { text.ref = t.hash; text.known = true }
        this.modules.set(t.hash, module)
      }
      const vertex = this.modules.get(row.vs), fragment = row.fs ? this.modules.get(row.fs) : undefined
      if (!vertex || (row.fs && !fragment)) return
      const state = JSON.parse(row.state) as { v: object; f?: object; primitive?: object; depthStencil?: object; multisample?: object }
      const groups = (JSON.parse(row.layouts) as object[][]).map(entries => this.device.createBindGroupLayout({ entries }))
      const { v, f, ...rest } = state
      this.handing = true
      this.device.createRenderPipelineAsync({ label: row.label, layout: this.device.createPipelineLayout({ bindGroupLayouts: groups }), ...rest,
        vertex: { ...v, module: vertex }, ...(f && fragment ? { fragment: { ...f, module: fragment } } : {}) }).catch(() => {})
      const at = performance.now() - entry.at
      if (isGround(row)) entry.report.groundAt ??= at
      else entry.report.firstAt ??= at
      entry.report.lastAt = at
    } catch { /* The entry asks for it itself. */ } finally { this.handing = false }
  }

  private saving: { report: KeptReport; texts: Text[] } | null = null

  /**
   * The covered entry is done: count what was used, and keep what it asked for. Never called on a failed one.
   * `normal` false: this visit draws shaders the next one will not ask for, so what was kept before it stays.
   */
  entered(level: string, planet: string, seed: string, normal = true): void {
    const { entry } = this
    this.stop()
    if (!entry) return
    // On a later world of the same visit three asks only for what it does not have: count what it still holds too.
    const wanted = new Set<Row>()
    for (const row of this.rows.values()) if (row.asked) wanted.add(row)
    const { backend, _pipelines } = this.renderer
    for (const p of _pipelines?.caches?.values() ?? []) { const made = backend?.get?.(p)?.pipeline, row = made && this.built.get(made); if (row) wanted.add(row) }
    const { report } = entry
    report.handed = 0
    report.asked = wanted.size
    for (const row of this.rows.values()) if (row.handed) { report.handed++; if (wanted.has(row)) report.used++; else report.wasted.push(row.label.replace(/^renderPipeline_|_\d+$/g, '')) }
    // Not where the room changed the planet after the tap: that says nothing about either ground.
    const missed = report.planet === planet && [...this.rows.values()].some(row => row.handed && isGround(row) && !wanted.has(row))
    if (this.worker && normal) this.keep(level, planet, seed, missed, [...wanted], report)
  }

  /** Send the new texts a short slice at a time, then the list. One text a slice took minutes on a phone that is never idle. */
  private keep(level: string, planet: string, seed: string, missed: boolean, wanted: Row[], report: KeptReport): void {
    const idle = (work: () => void) => { if (typeof requestIdleCallback === 'function') requestIdleCallback(work, { timeout: SAVE_WAIT_MS }); else setTimeout(work, 50) }
    const texts = [...new Set(wanted.flatMap(r => r.fs ? [r.vs, r.fs] : [r.vs]))].filter(t => !t.known)
    let i = 0
    const next = () => {
      const start = performance.now()
      while (i < texts.length) {
        const text = texts[i++]
        this.post({ type: 'text', ref: text.ref, code: text.code })
        if (performance.now() - start >= SAVE_SLICE_MS) { idle(next); return }
      }
      this.saving = { report, texts }
      this.post({ type: 'save', level, planet, seed, missed, rows: wanted.map(r => ({ label: r.label, vs: r.vs.ref, fs: r.fs?.ref ?? '', layouts: r.layouts, state: r.state, ms: Math.round(r.ms) })) })
    }
    setTimeout(() => idle(next), SAVE_AFTER_MS)
  }
}
