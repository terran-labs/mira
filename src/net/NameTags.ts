/**
 * Name tags over remote vehicles, as the original's `player_nametag` GUI labels.
 * A DOM overlay: one absolutely positioned div per vehicle, moved with a CSS transform each
 * frame. Cheaper than sprites (no texture per name) and crisp at any resolution.
 */
import { setLiveText } from '../ui/liveText'
import * as THREE from 'three/webgpu'
import type { Vehicle } from '../vehicles/Vehicle'

export interface TagInfo {
  vehicle: Vehicle
  name: string
  /** Short state after the name, e.g. "IT" or "paused". */
  note: string
  it: boolean
}

/** Fully visible within this distance, gone beyond FAR. */
const NEAR = 40
const FAR = 220
const FAR_SQ = FAR * FAR
const INV_FADE_SPAN = 1 / (FAR - NEAR)
const HEIGHT = 2.6

interface TagSlot {
  el: HTMLDivElement
  shown: boolean
  it: boolean
  opacity: string
  transform: string
}

export class NameTags {
  private readonly root = document.createElement('div')
  private readonly tags = new Map<Vehicle, TagSlot>()
  private readonly seen = new Set<Vehicle>()
  private readonly v = new THREE.Vector3()
  private readonly cam = new THREE.Vector3()

  constructor(private readonly camera: THREE.PerspectiveCamera) {
    Object.assign(this.root.style, {
      position: 'fixed', inset: '0', pointerEvents: 'none', overflow: 'hidden', zIndex: '5',
    })
    this.root.className = 'mira-nametags'
    document.body.appendChild(this.root)
  }

  update(list: TagInfo[]): void {
    if (list.length === 0 && this.tags.size === 0) return
    const seen = this.seen
    seen.clear()
    const w = window.innerWidth
    const h = window.innerHeight
    this.camera.getWorldPosition(this.cam)
    for (let i = 0; i < list.length; i++) {
      const t = list[i]
      seen.add(t.vehicle)
      let slot = this.tags.get(t.vehicle)
      if (!slot) {
        const el = document.createElement('div')
        Object.assign(el.style, {
          position: 'absolute', left: '0', top: '0', whiteSpace: 'nowrap',
          font: '600 12px ui-monospace, SFMono-Regular, Menlo, monospace',
          padding: '1px 6px', borderRadius: '4px', background: 'rgba(0,0,0,0.35)',
          textShadow: '0 1px 2px #000', willChange: 'transform, opacity',
          color: '#f2efe9', display: 'none',
        })
        this.root.appendChild(el)
        slot = { el, shown: false, it: false, opacity: '', transform: '' }
        this.tags.set(t.vehicle, slot)
      }
      const p = t.vehicle.object.position
      const dx = p.x - this.cam.x
      const dy = p.y + HEIGHT - this.cam.y
      const dz = p.z - this.cam.z
      const distSq = dx * dx + dy * dy + dz * dz
      if (distSq >= FAR_SQ) {
        if (slot.shown) { slot.el.style.display = 'none'; slot.shown = false }
        continue
      }
      this.v.set(p.x, p.y + HEIGHT, p.z).project(this.camera)
      if (!(this.v.z < 1 && Math.abs(this.v.x) < 1.2 && Math.abs(this.v.y) < 1.2)) {
        if (slot.shown) { slot.el.style.display = 'none'; slot.shown = false }
        continue
      }
      const dist = Math.sqrt(distSq)
      const text = t.note ? `${t.name}  ${t.note}` : t.name
      setLiveText(slot.el, text)
      if (!slot.shown) { slot.el.style.display = 'block'; slot.shown = true }
      if (slot.it !== t.it) {
        slot.el.style.color = t.it ? '#9dff8a' : '#f2efe9'
        slot.it = t.it
      }
      const op = String(Math.max(0, Math.min(1, (FAR - dist) * INV_FADE_SPAN)))
      if (slot.opacity !== op) { slot.el.style.opacity = op; slot.opacity = op }
      const x = (this.v.x * 0.5 + 0.5) * w
      const y = (-this.v.y * 0.5 + 0.5) * h
      const tf = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`
      if (slot.transform !== tf) { slot.el.style.transform = tf; slot.transform = tf }
    }
    if (this.tags.size > seen.size) {
      for (const [vehicle, slot] of this.tags) {
        if (seen.has(vehicle)) continue
        slot.el.remove()
        this.tags.delete(vehicle)
      }
    }
  }

  dispose(): void {
    this.root.remove()
    this.tags.clear()
    this.seen.clear()
  }
}
