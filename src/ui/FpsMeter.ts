import { formatDecimal, formatInt } from './formatNumber'
/**
 * A frame rate meter in the lower right corner: the current rate and a strip of the last few
 * seconds of frame times (owner, 30 November 2026: "show the current frame rate and the frame
 * rate history over time in the lower right, regardless of whether or not the primary HUD is
 * open or closed and the cursor is locked"). Switched in Settings > Diagnostics
 * (diag.fpsMeter). It times frames itself with requestAnimationFrame, so it reads what the
 * screen shows whatever the game is doing, and it runs only while it is on. One exception: while
 * a frame-rate cap paces play (gfx.frameCap, 4 December 2026) the game draws on every other
 * animation frame or so and the screen changes only then, so the meter times the game's draws
 * (FrameMetrics.draws) rather than show a 120 Hz display under a 60 cap as 120.
 *
 * Drawn on a small canvas over everything, ignoring the pointer. The strip spans 0 to 50 ms
 * with faint lines at 60 and 30 frames per second; the number is the mean over the last half
 * second, written four times a second so it can be read.
 */
import { phases, type FrameProfiler } from '../core/frameProfiler'
import type { FrameMetrics } from '../core/quality'
import { setLiveText } from './liveText'
import { defineParam } from '../../shared/params'
import { params } from '../../shared/params'

export const fpsMeter = defineParam<boolean>({
  id: 'diag.fpsMeter', label: 'Frame rate meter', group: 'Diagnostics', scope: 'client', default: false,
  // Shown in Performance, Diagnostics, not as a settings row.
  hidden: true,
})

// Bit positions are persisted in client preferences. Append new series at the end.
export const meterSeries = defineParam({ id: 'diag.meterSeries', label: 'Graph properties', group: 'Diagnostics', scope: 'client', hidden: true, default: 1, min: 0, max: 0x7fffffff, step: 1 })
export const traces = [
  { label: 'Frame time', row: 'FPS / median frame', color: '#ffffff', unit: 'ms', read: (dt: number) => dt },
  { label: 'Physics', row: 'Physics', color: '#ffbb79', unit: 'ms', read: (_: number, m?: FrameMetrics) => m?.physicsMs },
  { label: 'Draws', row: 'Draws', color: '#69dfff', unit: '', read: (_: number, m?: FrameMetrics) => m?.drawCalls },
  { label: 'Triangles', row: 'Triangles', color: '#e8a8ff', unit: '', read: (_: number, m?: FrameMetrics) => m?.triangles },
  { label: 'Stalls', row: 'Stalls / frames', color: '#ff8897', unit: '', read: (dt: number) => Number(dt > 50) },
  ...phases.map((label, phase) => ({ label, row: label, unit: 'ms',
    color: ['#ffda70','#84e589','#82b4ff','#ff9fb4','#b59aff','#eed4a5','#77e4cb','#fdb967'][phase],
    read: (_: number, _metrics?: FrameMetrics, profile?: FrameProfiler) => profile?.latest(phase) })),
]
const SAMPLES = 240
const WIDTH = 150, HEIGHT = 40, SCALE_MS = 50
const INV_WIDTH = 1 / WIDTH, INV_HEIGHT = 1 / HEIGHT
const PLOT_BOTTOM = HEIGHT - 1, PLOT_HEIGHT = HEIGHT - 2
const STEP_X = WIDTH / (SAMPLES - 1)
const GUIDE_Y_60 = HEIGHT - Math.min(1, (1000 / 60) / SCALE_MS) * HEIGHT + .5
const GUIDE_Y_30 = HEIGHT - Math.min(1, (1000 / 30) / SCALE_MS) * HEIGHT + .5

/**
 * The interval the meter records for one animation frame: `dt` itself, or while a frame-rate cap
 * paces play (metrics.paced) the time since the previous world draw once a new draw has happened,
 * and 0 (nothing recorded) for the animation frames in between.
 */
export function sampleInterval(state: { pendingMs: number; lastDraws: number }, dt: number, metrics?: Pick<FrameMetrics, 'paced' | 'draws'>): number {
  if (!(dt > 0 && Number.isFinite(dt))) return 0
  const draws = metrics?.draws ?? 0
  if (!metrics?.paced) { state.pendingMs = 0; state.lastDraws = draws; return dt }
  state.pendingMs += dt
  if (draws === state.lastDraws) return 0
  state.lastDraws = draws
  const interval = state.pendingMs
  state.pendingMs = 0
  return interval
}

export class FpsMeter {
  private readonly element = document.createElement('div')
  private readonly canvas = document.createElement('canvas')
  private readonly ctx: CanvasRenderingContext2D | null
  private readonly label = document.createElement('span')
  private readonly legend = document.createElement('div')
  private readonly chips = traces.map(trace => {
    const chip = document.createElement('span')
    chip.style.setProperty('--trace', trace.color)
    chip.hidden = true
    chip.textContent = trace.label
    return chip
  })
  private readonly times = new Float32Array(SAMPLES)
  private readonly series = traces.map(() => new Float32Array(SAMPLES))
  private count = 0
  private head = 0
  private last = 0
  /** Animation-frame time since the last world draw, while a cap paces play. */
  pendingMs = 0
  lastDraws = 0
  private shownAt = 0
  private frame = 0
  private readonly off: () => void
  private readonly onVisibility = (): void => {
    if (document.hidden) this.last = 0
  }

  constructor(parent: HTMLElement = document.body, private readonly metrics?: FrameMetrics, private readonly profiler?: FrameProfiler) {
    this.element.className = 'fps-meter wi-glass'
    this.element.setAttribute('aria-hidden', 'true')
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    this.canvas.width = WIDTH * ratio; this.canvas.height = HEIGHT * ratio
    this.canvas.style.width = `${WIDTH}px`; this.canvas.style.height = `${HEIGHT}px`
    this.ctx = this.canvas.getContext('2d')
    this.label.className = 'fps-reading'
    this.legend.className = 'fps-legend'
    this.legend.append(...this.chips)
    this.element.append(this.label, this.canvas, this.legend)
    parent.append(this.element)
    document.addEventListener('visibilitychange', this.onVisibility)
    const key = 'mira.diag.meterSeries'
    try {
      const saved = localStorage.getItem(key)
      if (saved !== null && /^\d+$/.test(saved)) params.set(meterSeries.def.id, Number(saved))
    } catch { /* Storage is optional. */ }
    this.apply()
    this.off = params.onChange(id => {
      if (id === fpsMeter.def.id) this.apply()
      if (id === meterSeries.def.id) {
        try { localStorage.setItem(key, String(meterSeries.value)) } catch { /* Storage is optional. */ }
      }
    })
  }

  private apply(): void {
    const on = !!fpsMeter.value
    if (this.profiler) this.profiler.meter = on
    this.element.hidden = !on
    this.element.style.display = on ? '' : 'none'
    if (on && !this.frame) {
      this.last = 0; this.count = 0; this.head = 0; this.shownAt = 0; this.pendingMs = 0
      this.label.textContent = 'FPS'
      if (this.ctx) {
        this.ctx.setTransform(1, 0, 0, 1, 0, 0)
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
      }
      this.frame = requestAnimationFrame(this.tick)
    }
    if (!on && this.frame) { cancelAnimationFrame(this.frame); this.frame = 0 }
  }

  private readonly tick = (now: number): void => {
    this.frame = requestAnimationFrame(this.tick)
    if (this.last) {
      const dt = sampleInterval(this, now - this.last, this.metrics)
      if (dt > 0 && dt <= 1000) {
        const head = this.head
        const series = this.series
        const metrics = this.metrics
        const profiler = this.profiler
        this.times[head] = dt
        for (let i = 0; i < traces.length; i++) {
          series[i][head] = traces[i].read(dt, metrics, profiler) ?? NaN
        }
        const nextHead = head + 1
        this.head = nextHead === SAMPLES ? 0 : nextHead
        if (this.count < SAMPLES) this.count++
      }
    }
    this.last = now
    if (now - this.shownAt >= 250) { this.shownAt = now; this.draw() }
  }

  private draw(): void {
    const count = this.count, head = this.head
    const recentCount = count < 30 ? count : 30
    const recentStart = count - recentCount
    let startIdx = head - count
    if (startIdx < 0) startIdx += SAMPLES
    let recentSum = 0
    let worst = 0
    const times = this.times
    for (let i = 0, idx = startIdx; i < count; i++) {
      const ms = times[idx]
      if (ms > worst) worst = ms
      if (i >= recentStart) recentSum += ms
      if (++idx === SAMPLES) idx = 0
    }
    const mean = recentCount ? recentSum / recentCount : 0
    setLiveText(this.label, mean > 0 ? `${formatInt(1000 / mean)} FPS · ${formatDecimal(mean, 1)} ms · worst ${formatInt(worst)} ms` : 'FPS')
    const g = this.ctx
    if (!g) return
    const sx = this.canvas.width * INV_WIDTH, sy = this.canvas.height * INV_HEIGHT
    g.setTransform(sx, 0, 0, sy, 0, 0)
    g.clearRect(0, 0, WIDTH, HEIGHT)
    g.strokeStyle = 'rgb(255 255 255 / .25)'; g.lineWidth = 1
    g.beginPath(); g.moveTo(0, GUIDE_Y_60); g.lineTo(WIDTH, GUIDE_Y_60); g.moveTo(0, GUIDE_Y_30); g.lineTo(WIDTH, GUIDE_Y_30); g.stroke()
    const mask = meterSeries.value
    const startX = WIDTH - (count - 1) * STEP_X
    for (let index = 0; index < traces.length; index++) {
      const trace = traces[index]
      const chip = this.chips[index]
      const selected = !!(mask & (1 << index))
      if (chip.hidden === selected) chip.hidden = !selected
      if (!selected) continue
      const values = this.series[index]
      let scale = SCALE_MS
      if (trace.unit !== 'ms') {
        scale = 1
        for (let i = 0; i < count; i++) {
          const v = values[i]
          if (Number.isFinite(v) && v > scale) scale = v
        }
      }
      const invScale = 1 / scale
      const caption = trace.unit === 'ms' ? trace.label : `${trace.label} ≤${formatInt(scale)}`
      if (chip.textContent !== caption) chip.textContent = caption
      g.strokeStyle = trace.color; g.lineWidth = 1.2; g.beginPath()
      let connected = false
      for (let i = 0, idx = startIdx, x = startX; i < count; i++, x += STEP_X) {
        const value = values[idx]
        if (++idx === SAMPLES) idx = 0
        if (!Number.isFinite(value)) { connected = false; continue }
        const rawNorm = value * invScale
        const norm = rawNorm <= 0 ? 0 : rawNorm >= 1 ? 1 : rawNorm
        const height = PLOT_BOTTOM - norm * PLOT_HEIGHT
        if (connected) g.lineTo(x, height); else g.moveTo(x, height)
        connected = true
      }
      g.stroke()
    }
  }

  dispose(): void { if (this.profiler) this.profiler.meter = false; this.off(); document.removeEventListener('visibilitychange', this.onVisibility); if (this.frame) { cancelAnimationFrame(this.frame); this.frame = 0 } this.element.remove() }
}
