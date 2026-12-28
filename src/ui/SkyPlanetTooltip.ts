import { Vector3, type PerspectiveCamera } from 'three/webgpu'
import { curveDrop } from '../world/curve'
import { planetCardById, type PlanetCard } from '../world/planetFacts'
import {
  CARD_GAP, CARD_MARGIN, FACT_ICONS, placePlanetCard, planetCardTail, tailBorderColor, type CardPlace,
} from './galaxy/PlanetTooltip'
import './sky-planet-tooltip.css'

/** Fast aim dwell before revealing an in-game sky planet tooltip (issue #480), ms. */
export const SKY_TOOLTIP_DWELL_MS = 80
const hex = (c: number) => `#${(c & 0xffffff).toString(16).padStart(6, '0')}`
const SKY_CARD_MARKUP = '<span class="pc-tail" aria-hidden="true"><span class="pc-tail-fill"></span><svg class="pc-tail-rim" viewBox="0 0 10 18" aria-hidden="true"><path d="M9.5 1 1.5 9 9.5 17"/></svg></span><span class="pc-sheen" aria-hidden="true"></span><header class="pc-head"><strong class="pc-name"></strong><span class="pc-type"></span></header><p class="pc-history"></p><dl class="pc-facts"></dl>'

interface SkyBody {
  readonly id?: string
  readonly kind?: string
  readonly direction: readonly [number, number, number]
  readonly radius: number
}
export interface SkyPlanetTooltipFrame {
  camera: PerspectiveCamera
  bodies: readonly SkyBody[]
  submerged: boolean
  limbY: number
  size: number
  heightAt(x: number, z: number): number
}

/** Radius is the drawn angular radius in radians. The picking floor shrinks with scope zoom. */
function closest(frame: SkyPlanetTooltipFrame, ray: Vector3, held: string | undefined) {
  let best: SkyBody | undefined, bestDot = -1
  const aimFloor = .022 * frame.camera.getEffectiveFOV() / 60
  for (const body of frame.bodies) {
    if (!body.id || body.kind === 'moonlet' || body.kind === 'trojan' || !(body.radius > 0)) continue
    const [x, y, z] = body.direction
    if (y <= frame.limbY) continue
    const dot = ray.x * x + ray.y * y + ray.z * z
    const radius = Math.max(body.radius * 1.35, aimFloor)
    if (dot > bestDot && dot >= Math.cos(radius * (body.id === held ? 1.3 : 1))) {
      best = body; bestDot = dot
    }
  }
  return best
}

/** Only a candidate disc pays for a terrain walk. Cover near ridges more densely than distant ones. */
function behindRidge(frame: SkyPlanetTooltipFrame, eye: Vector3, body: SkyBody) {
  if (!(frame.size > 0 && Number.isFinite(frame.size))) return false
  const [dx, dy, dz] = body.direction
  const reach = Math.min(frame.size * .55, 1400)
  if (!(reach > 10)) return false
  const step = (reach / 10) ** (1 / 13)
  for (let i = 0, d = 10; i < 14; i++, d *= step) {
    const x = eye.x + d * dx, z = eye.z + d * dz
    if (Math.max(0, frame.heightAt(x, z)) - curveDrop(x, z) >= eye.y + d * dy) return true
  }
  return false
}

/** Only reconsider the normal Galaxy placement when the Game panel actually covers it. */
function clearRail(at: { x: number; y: number; side: 'left' | 'right' | 'above' | 'below' }, disc: CardPlace, canvas: DOMRect,
  size: { width: number; height: number }, rail: DOMRect): boolean {
  const { width, height } = size
  const left = rail.left - canvas.left, right = rail.right - canvas.left
  const top = rail.top - canvas.top, bottom = rail.bottom - canvas.top
  const clear = (x: number, y: number) => x + width <= left - CARD_MARGIN || x >= right + CARD_MARGIN ||
    y + height <= top - CARD_MARGIN || y >= bottom + CARD_MARGIN
  if (!rail.width || !rail.height || clear(at.x, at.y)) return true
  const maxX = canvas.width - width - CARD_MARGIN, maxY = canvas.height - height - CARD_MARGIN
  const distance = (x: number, y: number, px: number, py: number) =>
    Math.hypot(Math.max(x - px, px - x - width, 0), Math.max(y - py, py - y - height, 0))
  // Prefer the other side of the disc. On compact screens also try above or below the rail.
  const xs: readonly [number, 'left' | 'right' | 'above' | 'below'][] = [
    [disc.x - disc.radius - CARD_GAP - width, 'left'],
    [disc.x + disc.radius + CARD_GAP, 'right'],
    [at.x, at.side],
    [disc.x - width / 2, disc.y > canvas.height / 2 ? 'above' : 'below'],
  ]
  for (const [px, side] of xs) {
    const x = Math.max(CARD_MARGIN, Math.min(maxX, px))
    for (const py of [at.y, canvas.height / 2 - 36 - height, canvas.height / 2 + 36,
      disc.y - disc.radius - CARD_GAP - height, disc.y + disc.radius + CARD_GAP,
      top - CARD_MARGIN - height, bottom + CARD_MARGIN]) {
      const y = Math.max(CARD_MARGIN, Math.min(maxY, py))
      if (x <= maxX && y <= maxY && clear(x, y) && distance(x, y, disc.x, disc.y) >= disc.radius &&
          distance(x, y, canvas.width / 2, canvas.height / 2) >= 36) {
        at.x = x; at.y = y; at.side = side
        return true
      }
    }
  }
  return false
}

export class SkyPlanetTooltip {
  private readonly ray = new Vector3()
  private readonly eye = new Vector3()
  private readonly center = new Vector3()
  private readonly hover = matchMedia('(hover: hover)')
  private readonly place = { x: NaN, y: NaN, radius: NaN, visible: true }
  private readonly boxSize = { width: 0, height: 0 }
  private pointerX = NaN
  private pointerY = NaN
  private pending?: string
  private since = 0
  private shown?: string
  private shownCard?: PlanetCard
  private lastHit = 0
  private element?: HTMLElement
  private nameEl?: HTMLElement
  private typeEl?: HTMLElement
  private historyEl?: HTMLElement
  private factsEl?: HTMLElement
  private left = NaN
  private top = NaN
  private readonly abort = new AbortController()

  constructor(private readonly host: HTMLElement, private readonly canvas: HTMLCanvasElement,
    private readonly nameOf?: (id: string) => string | undefined, private readonly railBounds?: () => DOMRect | undefined) {
    const passive = { signal: this.abort.signal, passive: true }
    canvas.addEventListener('pointermove', e => {
      if (!this.hover.matches || e.pointerType === 'touch' || document.pointerLockElement) return
      this.pointerX = e.clientX; this.pointerY = e.clientY
    }, passive)
    const clearPointer = () => { this.pointerX = NaN; this.hide() }
    canvas.addEventListener('pointerleave', () => { if (!document.pointerLockElement) clearPointer() }, passive)
    canvas.addEventListener('pointercancel', clearPointer, passive)
    document.addEventListener('pointerlockchange', clearPointer, passive)
    if (typeof window !== 'undefined') window.addEventListener('blur', clearPointer, passive)
    document.addEventListener('visibilitychange', () => { if (document.hidden) clearPointer() }, passive)
  }

  /** Shell calls hide directly while disabled or behind a blocking surface. */
  hide(): void {
    this.pending = this.shown = this.shownCard = undefined
    if (this.element && !this.element.hidden) {
      this.element.hidden = true
      this.element.classList.remove('is-visible')
    }
  }

  update(frame: SkyPlanetTooltipFrame, now = performance.now()): void {
    const locked = document.pointerLockElement === this.canvas
    if (frame.submerged || !frame.bodies.length || (!locked &&
        (document.pointerLockElement || !this.hover.matches || !Number.isFinite(this.pointerX)))) {
      this.hide(); return
    }
    const camera = frame.camera
    camera.updateWorldMatrix(true, false)
    this.eye.setFromMatrixPosition(camera.matrixWorld)
    let rect: DOMRect | undefined
    if (locked) this.ray.set(0, 0, -1).transformDirection(camera.matrixWorld)
    else {
      rect = this.canvas.getBoundingClientRect()
      if (!rect.width || !rect.height) { this.hide(); return }
      this.ray.set(2 * (this.pointerX - rect.left) / rect.width - 1,
        1 - 2 * (this.pointerY - rect.top) / rect.height, .5).unproject(camera).sub(this.eye).normalize()
    }
    if (this.ray.y <= frame.limbY) { this.hide(); return }
    const body = closest(frame, this.ray, this.shown)
    if (!body?.id) {
      this.pending = undefined
      if (this.shown && (!frame.bodies.some(b => b.id === this.shown && b.direction[1] > frame.limbY)
          || now - this.lastHit >= 180)) this.dismiss()
      return
    }
    if ((!locked && document.elementFromPoint(this.pointerX, this.pointerY) !== this.canvas)
        || behindRidge(frame, this.eye, body)) { this.hide(); return }
    if (this.pending !== body.id) { this.pending = body.id; this.since = now }
    if (this.shown !== body.id) {
      if (this.shown && now - this.lastHit >= 180) this.dismiss()
      if (now - this.since < SKY_TOOLTIP_DWELL_MS) return
      const recipe = planetCardById(body.id.split('~', 1)[0])
      if (!recipe) { this.hide(); return }
      this.write(body.id, body.kind, recipe)
    }
    this.lastHit = now
    rect ??= this.canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) { this.hide(); return }
    this.center.fromArray(body.direction).transformDirection(camera.matrixWorldInverse)
    if (this.center.z >= 0) { this.hide(); return }
    this.center.applyMatrix4(camera.projectionMatrix)
    const angularRadius = Math.min(Math.PI * 0.45, Math.max(0, Number.isFinite(body.radius) ? body.radius : 0))
    const radius = Math.tan(angularRadius) * rect.height * camera.projectionMatrix.elements[5] / 2
    if (!Number.isFinite(this.center.x + this.center.y + radius) ||
        Math.abs(this.center.x) > 1 + 2 * radius / rect.width || Math.abs(this.center.y) > 1 + 2 * radius / rect.height) {
      this.hide(); return
    }
    const box = this.element!
    const cx = (.5 + .5 * this.center.x) * rect.width, cy = (.5 - .5 * this.center.y) * rect.height
    const clearance = Math.max(36, radius), width = box.offsetWidth, height = box.offsetHeight
    const place = this.place, size = this.boxSize
    place.x = cx; place.y = cy; place.radius = clearance
    size.width = width; size.height = height
    const at = placePlanetCard(place, rect, size)
    const rail = this.railBounds?.()
    if (rail && !clearRail(at, place, rect, size, rail)) { this.hide(); return }
    const x = Math.round(at.x + rect.left), y = Math.round(at.y + rect.top)
    if (x !== this.left || y !== this.top) {
      box.style.transform = `translate3d(${x}px,${y}px,0)`
      this.left = x; this.top = y
    }
    const tail = planetCardTail(place, at, size)
    box.dataset.tail = tail.edge
    box.style.setProperty('--pc-tail', `${tail.offset.toFixed(1)}px`)
    if (this.shownCard) {
      box.style.setProperty('--pc-tail-border', tailBorderColor(tail.edge, tail.offset, size, this.shownCard.swatch[0], this.shownCard.accent))
    }
  }

  private dismiss(): void {
    this.shown = this.shownCard = undefined
    this.element?.classList.remove('is-visible')
  }

  private ensureCard(): HTMLElement {
    if (this.element) return this.element
    const box = document.createElement('aside')
    box.className = 'planet-card sky-planet-tooltip'
    box.setAttribute('role', 'tooltip')
    box.innerHTML = SKY_CARD_MARKUP
    this.nameEl = box.querySelector('.pc-name') as HTMLElement
    this.typeEl = box.querySelector('.pc-type') as HTMLElement
    this.historyEl = box.querySelector('.pc-history') as HTMLElement
    this.factsEl = box.querySelector('.pc-facts') as HTMLElement
    this.element = box
    return box
  }

  private write(id: string, kind: string | undefined, card: PlanetCard): void {
    const box = this.ensureCard()
    box.style.setProperty('--pc-land', hex(card.swatch[0]))
    box.style.setProperty('--pc-sea', hex(card.swatch[1]))
    box.style.setProperty('--pc-hue', hex(card.accent))
    const properName = this.nameOf?.(id)?.trim()
    const heading = properName || card.name
    const role = kind === 'parent' ? 'Parent world' : kind === 'moon' ? 'Moon' : 'Neighbour'
    const typeLabel = heading.toLowerCase() === card.name.toLowerCase()
      ? (role.toLowerCase() === card.name.toLowerCase() ? `${card.name} world` : role)
      : (card.name.toLowerCase() === role.toLowerCase() ? card.name : `${card.name} · ${role}`)
    this.nameEl!.textContent = heading
    this.typeEl!.textContent = typeLabel
    this.historyEl!.textContent = card.history
    const nodes: HTMLElement[] = []
    for (const f of card.facts) {
      const row = document.createElement('div')
      row.className = 'pc-fact'
      row.dataset.fact = f.key
      row.innerHTML = `<svg class="pc-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="${FACT_ICONS[f.key]}"/></svg><dt></dt><dd></dd><small></small>`
      row.querySelector('dt')!.textContent = f.label
      row.querySelector('dd')!.textContent = f.value
      row.querySelector('small')!.textContent = f.detail
      nodes.push(row)
    }
    this.factsEl!.replaceChildren(...nodes)
    if (!box.parentNode) this.host.append(box)
    box.hidden = false
    box.classList.add('is-visible')
    this.shown = id
    this.shownCard = card
  }

  dispose(): void { this.abort.abort(); this.element?.remove() }
}
