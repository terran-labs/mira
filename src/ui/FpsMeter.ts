/**
 * A frame rate meter in the lower right corner: the current rate and a strip of the last few
 * seconds of frame times (owner, 30 November 2026: "show the current frame rate and the frame
 * rate history over time in the lower right, regardless of whether or not the primary HUD is
 * open or closed and the cursor is locked"). Switched in Settings > Diagnostics
 * (diag.fpsMeter). It times frames itself with requestAnimationFrame, so it reads what the
 * screen shows whatever the game is doing, and it runs only while it is on.
 *
 * Drawn on a small canvas over everything, ignoring the pointer. The strip spans 0 to 50 ms
 * with faint lines at 60 and 30 frames per second; the number is the mean over the last half
 * second, written four times a second so it can be read.
 */
import { setLiveText } from './liveText'
import { defineParam } from '../../shared/params'
import { params } from '../../shared/params'

export const fpsMeter = defineParam<boolean>({
  id: 'diag.fpsMeter', label: 'Frame rate meter', group: 'Diagnostics', scope: 'client', default: false,
  // Shown in Performance, Diagnostics, not as a settings row.
  hidden: true,
})

const SAMPLES = 240
const WIDTH = 150, HEIGHT = 40, SCALE_MS = 50

export class FpsMeter {
  private readonly element = document.createElement('div')
  private readonly canvas = document.createElement('canvas')
  private readonly ctx: CanvasRenderingContext2D | null
  private readonly label = document.createElement('span')
  private readonly times = new Float32Array(SAMPLES)
  private count = 0
  private head = 0
  private last = 0
  private shownAt = 0
  private frame = 0
  private readonly off: () => void
  private readonly onVisibility = (): void => {
    if (document.hidden) this.last = 0
  }

  constructor(parent: HTMLElement = document.body) {
    this.element.className = 'fps-meter'
    this.element.setAttribute('aria-hidden', 'true')
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    this.canvas.width = WIDTH * ratio; this.canvas.height = HEIGHT * ratio
    this.canvas.style.width = `${WIDTH}px`; this.canvas.style.height = `${HEIGHT}px`
    this.ctx = this.canvas.getContext('2d')
    this.label.style.display = 'block'; this.label.style.marginBottom = '3px'
    this.element.append(this.label, this.canvas)
    parent.append(this.element)
    document.addEventListener('visibilitychange', this.onVisibility)
    this.apply()
    this.off = params.onChange(id => { if (id === fpsMeter.def.id) this.apply() })
  }

  private apply(): void {
    const on = !!fpsMeter.value
    this.element.hidden = !on
    this.element.style.display = on ? '' : 'none'
    if (on && !this.frame) {
      this.last = 0; this.count = 0; this.head = 0; this.shownAt = 0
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
      const dt = now - this.last
      if (dt > 0 && dt <= 1000) {
        this.times[this.head] = dt
        this.head = (this.head + 1) % SAMPLES
        this.count = Math.min(SAMPLES, this.count + 1)
      }
    }
    this.last = now
    if (now - this.shownAt >= 250) { this.shownAt = now; this.draw() }
  }

  private draw(): void {
    const recentCount = Math.min(this.count, 30)
    let recentSum = 0
    for (let i = 0; i < recentCount; i++) {
      recentSum += this.times[(this.head - recentCount + i + SAMPLES * 2) % SAMPLES]
    }
    const mean = recentCount ? recentSum / recentCount : 0
    let worst = 0
    for (let i = 0; i < this.count; i++) {
      const ms = this.times[(this.head - this.count + i + SAMPLES * 2) % SAMPLES]
      if (ms > worst) worst = ms
    }
    setLiveText(this.label, mean > 0 ? `${Math.round(1000 / mean)} FPS · ${mean.toFixed(1)} ms · worst ${worst.toFixed(0)} ms` : 'FPS')
    const g = this.ctx
    if (!g) return
    const sx = this.canvas.width / WIDTH, sy = this.canvas.height / HEIGHT
    g.setTransform(sx, 0, 0, sy, 0, 0)
    g.clearRect(0, 0, WIDTH, HEIGHT)
    const y = (ms: number) => HEIGHT - Math.min(1, ms / SCALE_MS) * HEIGHT
    g.strokeStyle = 'rgb(255 255 255 / .25)'; g.lineWidth = 1
    for (const ms of [1000 / 60, 1000 / 30]) { g.beginPath(); g.moveTo(0, y(ms) + .5); g.lineTo(WIDTH, y(ms) + .5); g.stroke() }
    g.strokeStyle = '#fff'; g.lineWidth = 1.2; g.beginPath()
    for (let i = 0; i < this.count; i++) {
      const ms = this.times[(this.head - this.count + i + SAMPLES * 2) % SAMPLES]
      const x = WIDTH - (this.count - 1 - i) * (WIDTH / (SAMPLES - 1))
      if (i) g.lineTo(x, y(ms)); else g.moveTo(x, y(ms))
    }
    g.stroke()
  }

  dispose(): void { this.off(); document.removeEventListener('visibilitychange', this.onVisibility); if (this.frame) cancelAnimationFrame(this.frame); this.element.remove() }
}
