import { isMergedWorld, worldIdOf } from '../../../shared/recipes'
import { planetById } from '../../world/planets'
import { captionBlocked, discClearance, type ScreenBox, type ScreenDisc } from './labels'
import { savedName, type SavedWorld } from './savedWorlds'
interface Place { id: string; x: number; y: number; radius: number; visible: boolean }
const DEG_TO_RAD = Math.PI / 180
const ATTEMPT_STEP_RAD = Math.PI / 6
/** Small procedural buttons follow the visible recipe orbits. */
export class SavedMoons {
  readonly element = document.createElement('div')
  private entries: SavedWorld[] = []
  private buttons: HTMLButtonElement[] = []
  private buttonHidden: boolean[] = []
  private buttonLeft: number[] = []
  private buttonTop: number[] = []
  private elementHidden = false
  private readonly occupiedX: number[] = []
  private readonly occupiedY: number[] = []
  constructor(host: HTMLElement, private readonly enter: (entry: SavedWorld) => void) {
    this.element.className = 'saved-moons'; this.element.setAttribute('aria-label', 'Saved worlds')
    this.element.style.cssText = 'position:absolute;inset:0;pointer-events:none'
    host.append(this.element)
  }
  set(entries: SavedWorld[]): void {
    this.entries = entries; this.element.replaceChildren()
    this.buttonHidden = new Array(entries.length).fill(true)
    this.buttonLeft = new Array(entries.length).fill(NaN)
    this.buttonTop = new Array(entries.length).fill(NaN)
    this.buttons = entries.map(entry => {
      const button = document.createElement('button'), recipe = planetById(entry.recipeId)!
      const title = `${savedName(entry)} · ${recipe.label} · Saved on this device`
      button.type = 'button'; button.className = 'saved-world-moon'; button.dataset.savedWorld = entry.id
      button.title = title; button.setAttribute('aria-label', `Enter ${title}`)
      button.style.cssText = 'position:absolute;width:44px;height:44px;padding:10px;box-sizing:border-box;border:0;border-radius:50%;background:transparent;pointer-events:auto;cursor:pointer'
      const orb = document.createElement('span')
      const color = `#${recipe.swatch[0].toString(16).padStart(6, '0')}`
      orb.style.cssText = `display:block;margin:auto;width:20px;height:20px;border-radius:50%;border:1px solid #dddddd88;background:radial-gradient(circle at 30% 25%,#d5f5ff 0%,${color} 35%,#07121d 85%);box-shadow:0 0 10px #ffffff33;pointer-events:none`
      button.append(orb); button.hidden = true
      button.addEventListener('click', () => this.enter(entry)); this.element.append(button)
      return button
    })
  }
  layout(places: readonly Place[], bounds: { width: number; top: number; bottom: number }, hidden: boolean,
    blockers: readonly ScreenBox[], captions: readonly { box: ScreenBox }[], sun?: ScreenDisc): void {
    if (this.elementHidden !== hidden) {
      this.elementHidden = hidden
      this.element.hidden = hidden
    }
    const entryCount = this.entries.length
    if (hidden || entryCount === 0) return
    const minY = bounds.top + 24
    const maxY = bounds.bottom - 24
    let occupiedCount = 0
    for (let i = 0; i < entryCount; i++) {
      const entry = this.entries[i]
      const button = this.buttons[i]
      const legacy = isMergedWorld(entry.recipeId)
      // The orbit is a display anchor. The button still opens the original saved record.
      const anchorId = worldIdOf(entry.recipeId)
      const anchor = places.find(place => place.id === anchorId && place.visible)
      const parents = legacy
        ? [...(anchor ? [anchor] : []), ...places.filter(place => place.visible && place !== anchor)]
        : anchor ? [anchor] : []
      const baseAngle = (entry.seed % 360) * DEG_TO_RAD
      let placed = false
      for (const parent of parents) {
        if (this.placeNear(parent, baseAngle, places, occupiedCount, bounds, minY, maxY,
          legacy ? blockers : undefined, captions, sun, i, button)) {
          occupiedCount++
          placed = true
          break
        }
      }
      if (!placed && !this.buttonHidden[i]) {
        this.buttonHidden[i] = true
        button.hidden = true
      }
    }
  }
  private placeNear(parent: Place, baseAngle: number, places: readonly Place[], occupiedCount: number,
    bounds: { width: number }, minY: number, maxY: number, blockers: readonly ScreenBox[] | undefined,
    captions: readonly { box: ScreenBox }[], sun: ScreenDisc | undefined, i: number, button: HTMLButtonElement): boolean {
    const baseRadius = parent.radius + 32
    for (let attempt = 0; attempt < 24; attempt++) {
      const angle = baseAngle + attempt * ATTEMPT_STEP_RAD
      const radius = attempt < 12 ? baseRadius : baseRadius + 48
      const x = parent.x + Math.cos(angle) * radius
      const y = parent.y + Math.sin(angle) * radius
      if (x < 24 || x > bounds.width - 24 || y < minY || y > maxY) continue
      if (blockers) {
        const box = { left: x - 22, right: x + 22, top: y - 22, bottom: y + 22 }
        if (captionBlocked(box, blockers, 4) || (sun && discClearance(box, sun) < 4) ||
          captions.some(caption => captionBlocked(box, [caption.box], 4))) continue
      }
      let blocked = false
      for (let k = 0; k < occupiedCount; k++) {
        const dx = this.occupiedX[k] - x, dy = this.occupiedY[k] - y
        if (dx * dx + dy * dy < 2304) { blocked = true; break }
      }
      if (blocked) continue
      for (const p of places) {
        if (!p.visible) continue
        const dx = p.x - x, dy = p.y - y
        if (p.id !== parent.id) {
          const r = p.radius + 24
          if (dx * dx + dy * dy < r * r) { blocked = true; break }
        }
        // Ordinary moons keep their usual caption clearance. Retired saves use the actual boxes.
        if (!blockers && Math.abs(dx) < 100 && Math.abs(dy) > p.radius && Math.abs(dy) < p.radius + 65) {
          blocked = true; break
        }
      }
      if (blocked) continue
      const left = x - 22, top = y - 22
      if (this.buttonLeft[i] !== left) { this.buttonLeft[i] = left; button.style.left = `${left}px` }
      if (this.buttonTop[i] !== top) { this.buttonTop[i] = top; button.style.top = `${top}px` }
      if (this.buttonHidden[i]) { this.buttonHidden[i] = false; button.hidden = false }
      this.occupiedX[occupiedCount] = x
      this.occupiedY[occupiedCount] = y
      return true
    }
    return false
  }
  dispose(): void { this.element.remove() }
}
