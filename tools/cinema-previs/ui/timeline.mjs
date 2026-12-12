/**
 * The timeline of one scene, drawn on a canvas: the song's waveform and sung lines under the
 * scene's time, the shot's in and out, and every camera, cue, key and axis key as a handle.
 * Dragging a key reports its new time (the page writes the scene file); dragging the in or out
 * reports the new placement; a click anywhere else seeks.
 */
import { KEY_ROWS, cameraLanes, cameraShots, sceneKeys, sceneSpan } from './lib/adapter.mjs'
import { recordedOfSim, scaleAt, shotInOut, songToTimeline, timelineToSong } from './lib/song.mjs'

const ROW = 22, SONG = 52, AXIS = 18, LABEL = 64, LANE = 22
const COLORS = { speed: '#ff8a65', camera: '#f2c14e', cues: '#7fd1b9', input: '#c38ef0', axes: '#6fa8ff', shot: '#ffffff' }

export class Timeline {
  constructor(canvas, { onMoveKey, onMoveInOut, onSeek, onHover }) {
    this.canvas = canvas
    this.cb = { onMoveKey, onMoveInOut, onSeek, onHover }
    this.raw = null; this.p = null; this.peaks = null; this.songSeconds = 0; this.lines = []
    this.playhead = null; this.drag = null
    canvas.addEventListener('pointerdown', (e) => this.down(e))
    canvas.addEventListener('pointermove', (e) => this.move(e))
    canvas.addEventListener('pointerup', (e) => this.up(e))
    canvas.addEventListener('pointerleave', () => { if (!this.drag) this.cb.onHover?.(null) })
    new ResizeObserver(() => this.draw()).observe(canvas)
  }

  set({ raw, placement, peaks, songSeconds, lines }) {
    if (raw !== undefined) this.raw = raw
    if (placement !== undefined) this.p = placement
    if (peaks !== undefined) this.peaks = peaks
    if (songSeconds !== undefined) this.songSeconds = songSeconds
    if (lines !== undefined) this.lines = lines
    this.draw()
  }

  /** Visible timeline seconds: from a little before 0 to a little past the last thing. */
  get range() {
    if (!this.raw) return [0, 10]
    const [tin, tout] = this.p ? shotInOut(this.p) : [0, 0]
    const end = Math.max(sceneSpan(this.raw), tout)
    return [Math.min(0, tin) - 0.5, end + 0.5]
  }
  x(t) { const [a, b] = this.range, w = this.canvas.clientWidth - LABEL; return LABEL + (t - a) / (b - a) * w }
  t(x) { const [a, b] = this.range, w = this.canvas.clientWidth - LABEL; return a + (x - LABEL) / w * (b - a) }
  /** Row heights: the time scale row is taller, to read a ramp. */
  rowH(row) {
    if (row === 'speed') return ROW * 2
    if (row === 'camera') { const lanes = this.raw ? cameraLanes(this.raw) : []; return lanes.some((l) => l !== 'keys') ? lanes.length * LANE + 4 : ROW }
    return ROW
  }
  /** The y of a key's centre: on the time scale curve, in its camera lane, or mid row. */
  keyY(k) {
    if (k.row === 'speed') return this.speedY(k.scale)
    if (k.row === 'camera' && this.rowH('camera') !== ROW) return this.rowY('camera') + 2 + Math.max(0, k.lane) * LANE + 2 + (1 - (k.norm ?? 0.5)) * (LANE - 4)
    return this.rowY(k.row) + ROW / 2
  }
  rowY(row) {
    let y = AXIS + SONG
    for (const r of ['shot', ...KEY_ROWS]) { if (r === row) return y; y += this.rowH(r) }
    return y
  }
  get height() { return this.rowY(null) + 4 }
  /** The y of time scale v in the speed row: log scale, 0.05 to 4. */
  speedY(v) { const y0 = this.rowY('speed'), h = this.rowH('speed'), lo = Math.log(0.05), hi = Math.log(4); return y0 + h - 3 - (Math.log(v) - lo) / (hi - lo) * (h - 6) }

  draw() {
    const c = this.canvas, dpr = devicePixelRatio || 1
    const w = c.clientWidth, h = this.height
    c.style.height = `${h}px`
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
    const g = c.getContext('2d')
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.fillStyle = '#111'; g.fillRect(0, 0, w, h)
    g.font = '11px system-ui, sans-serif'; g.textBaseline = 'middle'
    if (!this.raw) { g.fillStyle = '#888'; g.fillText('No scene', 8, h / 2); return }
    const [a, b] = this.range

    // Seconds along the top.
    g.fillStyle = '#888'; g.strokeStyle = '#2a2a2a'
    const step = (b - a) > 40 ? 5 : (b - a) > 12 ? 1 : 0.5
    for (let s = Math.ceil(a / step) * step; s <= b; s += step) {
      const x = this.x(s)
      g.beginPath(); g.moveTo(x, AXIS); g.lineTo(x, h); g.stroke()
      if (Math.abs(s - Math.round(s)) < 1e-6 && (step >= 1 || s % 1 === 0)) g.fillText(`${Math.round(s)}`, x + 2, AXIS / 2)
    }

    // The song under the scene's time: waveform and sung lines.
    g.fillStyle = '#aaa'; g.fillText('song', 6, AXIS + SONG / 2)
    if (this.p && this.peaks && this.songSeconds > 0) {
      g.fillStyle = '#3d5a73'
      const mid = AXIS + SONG / 2
      for (let x = LABEL; x < w; x++) {
        const s = timelineToSong(this.p, this.t(x))
        if (s < 0 || s >= this.songSeconds) continue
        const v = this.peaks[Math.floor(s / this.songSeconds * this.peaks.length)] ?? 0
        g.fillRect(x, mid - v * SONG / 2, 1, Math.max(1, v * SONG))
      }
      for (const l of this.lines) {
        const x0 = this.x(songToTimeline(this.p, l.start)), x1 = this.x(songToTimeline(this.p, l.end))
        if (x1 < LABEL || x0 > w) continue
        g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(Math.max(LABEL, x0), AXIS + 2, x1 - Math.max(LABEL, x0), 14)
        g.fillStyle = '#ffd54a'; g.fillRect(x0, AXIS, 1, SONG)
        g.save(); g.beginPath(); g.rect(Math.max(LABEL, x0), AXIS, Math.max(0, x1 - Math.max(LABEL, x0)), 18); g.clip()
        g.fillStyle = '#eee'; g.fillText(l.text, Math.max(LABEL, x0) + 3, AXIS + 9); g.restore()
        for (const word of l.words ?? []) { g.fillStyle = 'rgba(255,213,74,0.5)'; g.fillRect(this.x(songToTimeline(this.p, word.start)), AXIS + SONG - 6, 1, 6) }
      }
    }

    // The shot's in and out.
    const ys = this.rowY('shot')
    g.fillStyle = '#aaa'; g.fillText('in / out', 6, ys + ROW / 2)
    if (this.p) {
      const [tin, tout] = shotInOut(this.p)
      g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(this.x(tin), ys + 3, this.x(tout) - this.x(tin), ROW - 6)
      g.fillStyle = 'rgba(0,0,0,0.45)'
      g.fillRect(LABEL, AXIS, this.x(tin) - LABEL, h - AXIS)
      g.fillRect(this.x(tout), AXIS, w - this.x(tout), h - AXIS)
      for (const [t, name] of [[tin, 'in'], [tout, 'out']]) {
        const x = this.x(t)
        g.fillStyle = '#fff'; g.fillRect(x - 1.5, ys + 1, 3, ROW - 2)
        g.fillText(name, x + 4, ys + ROW / 2)
      }
    }

    // Key rows.
    const keys = sceneKeys(this.raw)
    for (const row of KEY_ROWS) {
      const y = this.rowY(row)
      g.fillStyle = '#aaa'; g.fillText(row, 6, y + ROW / 2)
      g.strokeStyle = '#222'; g.beginPath(); g.moveTo(LABEL, y + this.rowH(row)); g.lineTo(w, y + this.rowH(row)); g.stroke()
    }
    // The time scale as a curve on a log axis (0.05 to 4), a faint line at real time.
    if (this.p) {
      const yOf = (v) => this.speedY(v)
      g.fillStyle = 'rgba(255,255,255,0.15)'; g.fillRect(LABEL, yOf(1), w - LABEL, 1)
      g.strokeStyle = COLORS.speed; g.lineWidth = 1.5; g.beginPath()
      for (let x = LABEL; x < w; x += 2) {
        const T = this.t(x), v = T < this.p.lead ? 1 : scaleAt(this.p.keys, recordedOfSim(this.p.keys, T - this.p.lead))
        if (x === LABEL) g.moveTo(x, yOf(v)); else g.lineTo(x, yOf(v))
      }
      g.stroke(); g.lineWidth = 1
    }
    // Rig curves (camera rig shots): a lane each, named, a sketch of a number's course between its
    // keys (straight between keys; the rig's own curve is smooth through them), vectors as a line.
    if (this.rowH('camera') !== ROW) {
      const lanes = cameraLanes(this.raw), y0 = this.rowY('camera') + 2
      g.save(); g.beginPath(); g.rect(LABEL, y0, w - LABEL, lanes.length * LANE); g.clip()
      lanes.forEach((name, i) => { g.fillStyle = '#777'; g.font = '10px system-ui, sans-serif'; g.fillText(name, LABEL + 4, y0 + i * LANE + LANE / 2) })
      for (const shot of cameraShots(this.raw.camera)) for (const c of shot.curves) {
        const lane = lanes.indexOf(c.field), top = y0 + lane * LANE + 2, h = LANE - 4
        const nums = c.keys.map((k) => (typeof k[1] === 'number' ? k[1] : null))
        const scalar = nums.every((v) => v !== null)
        const lo = scalar ? Math.min(...nums) : 0, hi = scalar ? Math.max(...nums) : 0
        g.strokeStyle = 'rgba(242,193,78,0.6)'; g.beginPath()
        c.keys.forEach((k, j) => {
          const x = this.x(shot.at + k[0]), y = scalar && hi > lo ? top + h - (k[1] - lo) / (hi - lo) * h : top + h / 2
          if (j === 0) g.moveTo(x, y); else g.lineTo(x, y)
        })
        g.stroke()
      }
      g.restore()
    }
    for (const k of keys) {
      const t = this.drag?.kind === 'key' && this.drag.id === k.id ? this.drag.t : k.t
      const x = this.x(t), y = this.keyY(k)
      g.fillStyle = COLORS[k.row]
      g.beginPath(); g.moveTo(x, y - 6); g.lineTo(x + 5, y); g.lineTo(x, y + 6); g.lineTo(x - 5, y); g.closePath(); g.fill()
    }

    if (this.playhead !== null && Number.isFinite(this.playhead)) {
      const x = this.x(this.playhead)
      g.fillStyle = '#ff4d4d'; g.fillRect(x - 0.5, AXIS, 1.5, h - AXIS)
    }
    g.fillStyle = '#111'; g.fillRect(0, AXIS, LABEL - 2, h - AXIS)
    g.fillStyle = '#aaa'
    for (const [name, y] of [['song', AXIS + SONG / 2], ['in / out', ys + ROW / 2], ...KEY_ROWS.map((r) => [r, this.rowY(r) + this.rowH(r) / 2])]) g.fillText(name, 6, y)
  }

  hit(e) {
    const r = this.canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top
    if (!this.raw || x < LABEL) return null
    const ys = this.rowY('shot')
    if (this.p && y >= ys && y < ys + ROW) {
      const [tin, tout] = shotInOut(this.p)
      if (Math.abs(this.x(tin) - x) < 7) return { kind: 'inout', which: 'in', t: tin }
      if (Math.abs(this.x(tout) - x) < 7) return { kind: 'inout', which: 'out', t: tout }
    }
    for (const k of sceneKeys(this.raw)) {
      const ky = this.rowY(k.row)
      if (y >= ky && y < ky + this.rowH(k.row) && Math.abs(this.keyY(k) - y) < (k.row === 'camera' ? LANE / 2 + 2 : 99) && Math.abs(this.x(k.t) - x) < 7) return { kind: 'key', id: k.id, t: k.t, key: k }
    }
    return { kind: 'seek', t: this.t(x), x }
  }

  down(e) {
    const h = this.hit(e)
    if (!h) return
    if (h.kind === 'seek') { this.cb.onSeek?.(h.t); return }
    this.canvas.setPointerCapture(e.pointerId)
    this.drag = { ...h, from: h.t }
  }

  move(e) {
    const r = this.canvas.getBoundingClientRect()
    if (this.drag) {
      let t = this.t(e.clientX - r.left)
      if (!e.altKey) t = this.snap(t)
      if (this.drag.kind === 'key') t = Math.max(this.drag.key.min, Math.min(this.drag.key.max, Math.max(0, t)))
      this.drag.t = Math.round(t * 100) / 100
      this.cb.onHover?.(`${this.drag.key?.label ?? this.drag.which}: ${this.drag.t.toFixed(2)} s${this.p ? ` (song ${timelineToSong(this.p, this.drag.t).toFixed(2)} s)` : ''}`)
      if (this.drag.kind === 'inout') this.cb.onMoveInOut?.(this.drag.which, this.drag.t, false)
      this.draw()
      return
    }
    const h = this.hit(e)
    this.canvas.style.cursor = h && h.kind !== 'seek' ? 'ew-resize' : 'crosshair'
    if (h?.kind === 'key') this.cb.onHover?.(`${h.key.label} at ${h.t.toFixed(2)} s`)
    else if (h?.kind === 'seek' && this.p) {
      const s = timelineToSong(this.p, h.t)
      const line = this.lines.find((l) => s >= l.start && s < l.end)
      this.cb.onHover?.(`timeline ${h.t.toFixed(2)} s, song ${s.toFixed(2)} s${line ? `: ${line.text}` : ''}`)
    } else if (h) this.cb.onHover?.(`${h.which} at ${h.t.toFixed(2)} s`)
  }

  up() {
    const d = this.drag
    this.drag = null
    if (!d || d.t === undefined || Math.abs(d.t - d.from) < 0.005) { this.draw(); return }
    if (d.kind === 'key') this.cb.onMoveKey?.(d.id, d.t)
    else this.cb.onMoveInOut?.(d.which, d.t, true)
    this.draw()
  }

  /** Snap to a sung word's start within 6 pixels (hold Alt to place freely). */
  snap(t) {
    if (!this.p) return t
    let best = t, bestPx = 6
    for (const l of this.lines) for (const s of [l.start, ...(l.words ?? []).map((w) => w.start)]) {
      const tt = songToTimeline(this.p, s), px = Math.abs(this.x(tt) - this.x(t))
      if (px < bestPx) { best = tt; bestPx = px }
    }
    return best
  }
}
