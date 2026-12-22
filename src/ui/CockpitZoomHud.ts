import { formatDecimal } from './formatNumber'
import { params } from '../../shared/params'
import { camRideFov, opticalFov, opticalZoom } from '../core/ChaseCamera'
import './cockpit-zoom.css'

const octaveWidth = 52
const setZoom = (zoom: number) => params.set(camRideFov.def.id, opticalFov(zoom))

export class CockpitZoomHud {
  readonly element = document.createElement('div')
  private readonly tape = document.createElement('div')
  private readonly readout = document.createElement('span')
  private readonly abort = new AbortController()
  private offset = NaN
  private lastFov = NaN
  private lastLabel = ''
  private shown = false
  private active?: HTMLButtonElement
  private stops: HTMLButtonElement[] = []
  private cancelDrag: () => void = () => {}

  constructor() {
    const root = this.element
    root.className = 'cockpit-zoom'
    root.hidden = true
    this.tape.className = 'zoom-tape'
    root.append(this.readout, this.tape)
    for (let tick = -5; tick <= 15; tick++) {
      const octave = tick / 5
      const major = Number.isInteger(octave)
      const mark = document.createElement(major ? 'button' : 'i')
      mark.style.left = `${octave * octaveWidth}px`
      if (mark instanceof HTMLButtonElement) {
        const zoom = 2 ** octave
        mark.type = 'button'
        mark.textContent = `${zoom}×`
        mark.setAttribute('aria-label', `Zoom to ${zoom} times`)
        mark.onclick = () => setZoom(zoom)
        this.stops.push(mark)
      }
      this.tape.append(mark)
    }
    let drag: { id: number; x: number; zoom: number; moved: boolean } | undefined
    const cancel = () => {
      const current = drag
      drag = undefined
      if (current?.moved && root.hasPointerCapture?.(current.id)) {
        try { root.releasePointerCapture(current.id) } catch { /* Already released. */ }
      }
    }
    this.cancelDrag = cancel
    root.onpointerdown = event => {
      if (!event.isPrimary || event.button !== 0 || document.pointerLockElement || !Number.isFinite(event.clientX)) return
      drag = { id: event.pointerId, x: event.clientX, zoom: opticalZoom(camRideFov.value), moved: false }
      event.stopPropagation()
    }
    root.onpointermove = event => {
      if (drag?.id !== event.pointerId || !drag || !Number.isFinite(event.clientX)) return
      const dx = drag.x - event.clientX
      if (!drag.moved && Math.abs(dx) < 3) return
      if (!drag.moved) {
        try { root.setPointerCapture?.(event.pointerId) } catch { /* Element listeners still follow it. */ }
        drag.moved = true
      }
      setZoom(drag.zoom * 2 ** (dx / octaveWidth))
    }
    root.onpointerup = root.onpointercancel = root.onlostpointercapture = event => {
      if (drag && event.pointerId === drag.id) cancel()
    }
    root.onpointerleave = () => { if (!drag?.moved) drag = undefined }
    const signal = this.abort.signal
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('blur', cancel, { signal })
    }
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => { if (document.hidden) cancel() }, { signal })
    }
  }

  update(playing: boolean, mode: number, fov: number): void {
    const visible = playing && mode === 1
    if (visible !== this.shown) {
      this.shown = visible
      this.element.hidden = !visible
      if (!visible) this.cancelDrag()
    }
    if (!visible || !Number.isFinite(fov) || fov <= 0 || fov === this.lastFov) return
    const zoom = opticalZoom(fov)
    if (!Number.isFinite(zoom) || zoom <= 0) return
    this.lastFov = fov
    const octave = Math.log2(zoom)
    const offset = Math.round(-octave * octaveWidth * 100) * 0.01
    if (offset === this.offset) return
    this.offset = offset
    this.tape.style.transform = `translate3d(${offset}px,0,0)`
    const label = `${formatDecimal(zoom, 1)}×`
    if (this.lastLabel !== label) { this.lastLabel = label; this.readout.textContent = label }
    const stop = Math.round(octave)
    const diff = octave - stop
    const active = (diff < 0 ? -diff : diff) < 0.035 ? this.stops[stop + 1] : undefined
    if (active !== this.active) {
      this.active?.classList.remove('active')
      active?.classList.add('active')
      this.active = active
    }
  }

  dispose(): void {
    this.cancelDrag()
    this.abort.abort()
    this.element.remove?.()
  }
}
