import { planetById } from '../../world/planets'
import { savedName, type SavedWorld } from './savedWorlds'
interface Place { id: string; x: number; y: number; radius: number; visible: boolean }
const DEG_TO_RAD = Math.PI / 180
const ATTEMPT_STEP_RAD = Math.PI / 6
/** Small procedural buttons follow the recipe orbits; the Worlds list remains fully accessible. */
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
  layout(places: readonly Place[], bounds: { width: number; top: number; bottom: number }, hidden: boolean): void {
    if (this.elementHidden !== hidden) {
      this.elementHidden = hidden
      this.element.hidden = hidden
    }
    const entryCount = this.entries.length
    if (hidden || entryCount === 0) return
    const placeCount = places.length
    const maxX = bounds.width - 24
    const minY = bounds.top + 24
    const maxY = bounds.bottom - 24
    const occupiedX = this.occupiedX
    const occupiedY = this.occupiedY
    let occupiedCount = 0
    for (let i = 0; i < entryCount; i++) {
      const entry = this.entries[i]
      const button = this.buttons[i]
      let parent: Place | undefined
      for (let j = 0; j < placeCount; j++) {
        if (places[j].id === entry.recipeId) { parent = places[j]; break }
      }
      if (!parent || !parent.visible) {
        if (!this.buttonHidden[i]) { this.buttonHidden[i] = true; button.hidden = true }
        continue
      }
      const baseAngle = (entry.seed % 360) * DEG_TO_RAD
      const baseRadius = parent.radius + 32
      let placed = false
      for (let attempt = 0; attempt < 24; attempt++) {
        const angle = baseAngle + attempt * ATTEMPT_STEP_RAD
        const radius = attempt < 12 ? baseRadius : baseRadius + 48
        const x = parent.x + Math.cos(angle) * radius
        const y = parent.y + Math.sin(angle) * radius
        if (x < 24 || x > maxX || y < minY || y > maxY) continue
        let blocked = false
        for (let k = 0; k < occupiedCount; k++) {
          const dx = occupiedX[k] - x, dy = occupiedY[k] - y
          if (dx * dx + dy * dy < 2304) { blocked = true; break }
        }
        if (blocked) continue
        for (let j = 0; j < placeCount; j++) {
          const p = places[j]
          if (!p.visible) continue
          const dx = p.x - x, dy = p.y - y
          if (p.id !== parent.id) {
            const r = p.radius + 24
            if (dx * dx + dy * dy < r * r) { blocked = true; break }
          }
          // Recipe captions generally sit above or below the globe. Leave their central band clear.
          const adx = dx < 0 ? -dx : dx
          const ady = dy < 0 ? -dy : dy
          if (adx < 100 && ady > p.radius && ady < p.radius + 65) { blocked = true; break }
        }
        if (blocked) continue
        const left = x - 22, top = y - 22
        if (this.buttonLeft[i] !== left) { this.buttonLeft[i] = left; button.style.left = `${left}px` }
        if (this.buttonTop[i] !== top) { this.buttonTop[i] = top; button.style.top = `${top}px` }
        if (this.buttonHidden[i]) { this.buttonHidden[i] = false; button.hidden = false }
        occupiedX[occupiedCount] = x
        occupiedY[occupiedCount] = y
        occupiedCount++
        placed = true
        break
      }
      if (!placed && !this.buttonHidden[i]) {
        this.buttonHidden[i] = true
        button.hidden = true
      }
    }
  }
  dispose(): void { this.element.remove() }
}
