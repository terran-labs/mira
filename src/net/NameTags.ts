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
const NEAR_SQ = NEAR * NEAR
const FAR = 220
const FAR_SQ = FAR * FAR
const INV_FADE_SPAN = 1 / (FAR - NEAR)
const HEIGHT = 2.6

interface TagSlot {
  el: HTMLDivElement
  shown: boolean
  it: boolean
  name: string
  note: string
  opacityQ: number
  qx: number
  qy: number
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
    const count = list.length
    if (count === 0 && this.tags.size === 0) return
    const seen = this.seen
    seen.clear()
    if (count > 0) {
      const w = window.innerWidth
      const h = window.innerHeight
      this.camera.getWorldPosition(this.cam)
      for (let i = 0; i < count; i++) {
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
          slot = { el, shown: false, it: false, name: '', note: '', opacityQ: -1, qx: NaN, qy: NaN }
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
        if (slot.name !== t.name || slot.note !== t.note) {
          slot.name = t.name
          slot.note = t.note
          setLiveText(slot.el, t.note ? `${t.name}  ${t.note}` : t.name)
        }
        if (!slot.shown) { slot.el.style.display = 'block'; slot.shown = true }
        if (slot.it !== t.it) {
          slot.el.style.color = t.it ? '#9dff8a' : '#f2efe9'
          slot.it = t.it
        }
        let opQ = 100
        if (distSq > NEAR_SQ) {
          const rawOp = (FAR - Math.sqrt(distSq)) * INV_FADE_SPAN
          opQ = rawOp <= 0 ? 0 : rawOp >= 1 ? 100 : Math.round(rawOp * 100)
        }
        if (slot.opacityQ !== opQ) {
          slot.opacityQ = opQ
          slot.el.style.opacity = opQ === 100 ? '1' : String(opQ * 0.01)
        }
        const qx = Math.round(((this.v.x * 0.5 + 0.5) * w) * 10)
        const qy = Math.round(((-this.v.y * 0.5 + 0.5) * h) * 10)
        if (slot.qx !== qx || slot.qy !== qy) {
          slot.qx = qx
          slot.qy = qy
          slot.el.style.transform = `translate(${(qx * 0.1).toFixed(1)}px, ${(qy * 0.1).toFixed(1)}px) translate(-50%, -100%)`
        }
      }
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
