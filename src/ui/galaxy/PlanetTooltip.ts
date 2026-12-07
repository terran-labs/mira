/**
 * The planet card (issue #411): a holographic note beside the planet under the pointer in the
 * lobby, with a short history and six facts (src/world/planetFacts.ts).
 *
 * It never takes the pointer (pointer-events: none), so hovering, dragging and the one tap that
 * enters a planet are exactly as they were. It stands beside the planet, on the side away from
 * the sun at the centre of the system, and inside the view; it never covers the planet it
 * describes. Under a finger there is no hover: while a finger rests on a planet the card shows
 * as a strip at the far edge of the screen from it, and goes when the finger lifts.
 *
 * Motion: opacity only. It follows its planet with no easing of its own, appears and goes by a
 * short fade (none under reduced motion), and is cut at once when a descent begins.
 * Everything is CSS and inline SVG: no image is requested.
 */
import { planetCardById, type PlanetCard, type PlanetFactKey } from '../../world/planetFacts'
import './planet-tooltip.css'

/** Clear space between the planet's disc and the card, and between the card and the view's edge, px. */
export const CARD_GAP = 18, CARD_MARGIN = 12
/** Clear space kept round the sun at the centre of the view, px. */
export const SUN_CLEAR = 46
/** Height of a planet's name under its disc, px: a card under the planet starts below it. */
export const CAPTION_DROP = 28
/**
 * Where the strip stands under a finger, px from the top or the bottom edge. The bottom figure
 * clears the lobby's own buttons, which stand in the lowest 170 px of a phone.
 */
export const STRIP_TOP = 76, STRIP_BOTTOM = 184

export interface CardPlace { x: number; y: number; radius: number; visible: boolean; /** Half the width of the planet's own caption, px: the card starts clear of it. */ caption?: number }
export interface CardState {
  /** lobby.planetCards. */
  enabled: boolean
  /** A card is written for the world pointed at. */
  hasCard: boolean
  /** A descent has begun, or a world has been chosen and the camera is on its way. */
  descending: boolean
  place: CardPlace | undefined
}

/** Whether the card shows: only with the setting on, over a planet that is in view, and never during a descent. */
export function planetCardShown(s: CardState): boolean {
  return s.enabled && s.hasCard && !s.descending && !!s.place && s.place.visible
}

/**
 * Where the card's top left corner goes, in the host's CSS pixels. Beside the planet on the side
 * away from the view's centre (where the sun is), flipped if that side has no room, and always
 * inside the view. If neither side fits (a narrow view), above or below the planet instead.
 * `coarse` (a finger) gives the strip: centred, at the edge farthest from the planet.
 */
export function placePlanetCard(place: CardPlace, host: { width: number; height: number }, box: { width: number; height: number }, coarse = false): { x: number; y: number; side: 'left' | 'right' | 'above' | 'below' } {
  const clampX = (x: number) => Math.max(CARD_MARGIN, Math.min(host.width - box.width - CARD_MARGIN, x))
  const clampY = (y: number) => Math.max(CARD_MARGIN, Math.min(host.height - box.height - CARD_MARGIN, y))
  if (coarse) {
    const below = place.y < host.height / 2
    return { x: clampX((host.width - box.width) / 2), y: clampY(below ? host.height - box.height - STRIP_BOTTOM : STRIP_TOP), side: below ? 'below' : 'above' }
  }
  // Clear of the disc, and of the planet's own name under it.
  const reach = Math.max(place.radius + CARD_GAP, (place.caption ?? 0) + CARD_MARGIN)
  const y = clampY(place.y - box.height / 2)
  const preferRight = place.x >= host.width / 2
  type Spot = { x: number; y: number; side: 'left' | 'right' | 'above' | 'below'; fits: boolean }
  const right: Spot = { x: place.x + reach, y, side: 'right', fits: place.x + reach + box.width <= host.width - CARD_MARGIN }
  const left: Spot = { x: place.x - reach - box.width, y, side: 'left', fits: place.x - reach - box.width >= CARD_MARGIN }
  // Above and below, only the disc and the name under it are in the way, not the name's width.
  const over = place.radius + CARD_GAP, under = over + (place.caption ? CAPTION_DROP : 0)
  const above: Spot = { x: clampX(place.x - box.width / 2), y: place.y - over - box.height, side: 'above', fits: place.y - over - box.height >= CARD_MARGIN }
  const below: Spot = { x: clampX(place.x - box.width / 2), y: place.y + under, side: 'below', fits: place.y + under + box.height <= host.height - CARD_MARGIN }
  // The sun stands at the centre of the view: a card may not lie over it.
  const cx = host.width / 2, cy = host.height / 2
  const overSun = (s: Spot) => cx > s.x - SUN_CLEAR && cx < s.x + box.width + SUN_CLEAR && cy > s.y - SUN_CLEAR && cy < s.y + box.height + SUN_CLEAR
  const order = preferRight ? [right, left, above, below] : [left, right, above, below]
  const pick = order.find(s => s.fits && !overSun(s)) ?? order.find(s => s.fits)
  if (pick) return { x: pick.x, y: pick.y, side: pick.side }
  // Nowhere fits whole (a view barely larger than the card): over or under the planet, whichever has more room.
  const up = place.y > host.height / 2
  return { x: above.x, y: clampY(up ? above.y : below.y), side: up ? 'above' : 'below' }
}

/** One 16 px line icon per fact, as an SVG path. Drawn, not loaded. */
export const FACT_ICONS: Readonly<Record<PlanetFactKey, string>> = {
  day: 'M8 2.5a5.5 5.5 0 1 0 0 11zM8 2.5a5.5 5.5 0 0 1 0 11M8 .8v.9M8 14.3v.9',
  gravity: 'M8 1.5v8.5M4.8 6.9 8 10l3.2-3.1M3 13.5h10',
  temperature: 'M6.5 9.2V3a1.5 1.5 0 0 1 3 0v6.2a2.8 2.8 0 1 1-3 0zM8 6v5',
  weather: 'M4.6 9.5a2.6 2.6 0 0 1 .5-5.1 3.4 3.4 0 0 1 6.5 1 2.1 2.1 0 0 1-.3 4.1zM5.5 12l-.7 1.8M8.3 12l-.7 1.8M11.1 12l-.7 1.8',
  air: 'M2.2 11.5a6.2 6.2 0 0 1 11.6 0M4.4 11.5a3.9 3.9 0 0 1 7.2 0M6.6 11.5a1.6 1.6 0 0 1 2.8 0M1.5 13.5h13',
  surface: 'M1.5 12.5 5.6 5.5l2.3 3.8 1.7-2.4 4.9 5.6zM1.5 14.5c1.2-.9 2.2-.9 3.3 0s2.2.9 3.3 0 2.2-.9 3.3 0 2.1.9 3.1 0',
}

const hex = (c: number) => `#${(c & 0xffffff).toString(16).padStart(6, '0')}`

export interface PlanetTooltipOptions {
  /** lobby.planetCards, read each frame. */
  enabled(): boolean
  /** The recipe a lobby world is made from, or undefined for one with no card (a world still forming). */
  recipeOf(worldId: string): string | undefined
  /** A descent has begun. */
  descending(): boolean
  /** The pointer is a finger. */
  coarse(): boolean
  /** Half the width of a world's caption in the lobby, px, so the card does not sit on the name of the planet it describes. */
  captionHalf?(worldId: string): number
}

export class PlanetTooltip {
  readonly element: HTMLElement
  private readonly eyebrow: HTMLElement
  private readonly name: HTMLElement
  private readonly history: HTMLElement
  private readonly facts: HTMLElement
  private pointed: string | undefined
  private card: PlanetCard | undefined
  private shown = false
  private box = { width: 0, height: 0 }
  private measured = false
  private readonly at: CardPlace = { x: 0, y: 0, radius: 0, visible: true, caption: 0 }

  constructor(private readonly host: HTMLElement, private readonly options: PlanetTooltipOptions) {
    const el = this.element = document.createElement('aside')
    el.className = 'planet-card'
    el.setAttribute('role', 'tooltip')
    el.setAttribute('aria-hidden', 'true')
    el.innerHTML = '<span class="pc-sheen" aria-hidden="true"></span><header class="pc-head"><span class="pc-eyebrow"></span><strong class="pc-name"></strong></header><p class="pc-history"></p><dl class="pc-facts"></dl>'
    this.eyebrow = el.querySelector('.pc-eyebrow')!
    this.name = el.querySelector('.pc-name')!
    this.history = el.querySelector('.pc-history')!
    this.facts = el.querySelector('.pc-facts')!
    host.append(el)
  }

  /** The world under the pointer (Galaxy's onPoint), or undefined when there is none. */
  point(worldId: string | undefined): void {
    if (worldId === this.pointed) return
    this.pointed = worldId
    const card = worldId === undefined ? undefined : planetCardById(this.options.recipeOf(worldId))
    if (card && card !== this.card) this.write(card)
    if (!card) this.show(false, false)
    this.caption = card && worldId !== undefined ? this.options.captionHalf?.(worldId) ?? 0 : 0
    this.card = card ?? this.card
    this.live = !!card
  }
  /** A card is written for the world now pointed at. */
  private live = false
  /** Half the pointed world's caption width, read once when it is pointed at. */
  private caption = 0

  /** Each frame (Galaxy's onLayout): follow the planet, or go. `chosen` is set once a world has been picked. */
  layout(places: readonly (CardPlace & { id: string })[], chosen?: unknown): void {
    const descending = this.options.descending() || (chosen !== undefined && chosen !== null && chosen !== -1)
    let place: (CardPlace & { id: string }) | undefined
    if (this.live && this.pointed !== undefined) for (const p of places) if (p.id === this.pointed) { place = p; break }
    const on = planetCardShown({ enabled: this.options.enabled(), hasCard: this.live, descending, place })
    if (!on || !place) { this.show(false, descending); return }
    const coarse = this.options.coarse()
    this.element.classList.toggle('is-strip', coarse)
    if (!this.measured) { this.box.width = this.element.offsetWidth; this.box.height = this.element.offsetHeight; this.measured = true }
    this.at.x = place.x; this.at.y = place.y; this.at.radius = place.radius; this.at.caption = this.caption
    const at = placePlanetCard(this.at, { width: this.host.clientWidth, height: this.host.clientHeight }, this.box, coarse)
    this.element.style.transform = `translate3d(${Math.round(at.x)}px, ${Math.round(at.y)}px, 0)`
    this.element.dataset.side = at.side
    this.show(true, false)
  }

  private write(card: PlanetCard): void {
    this.eyebrow.textContent = 'Planetary record'
    this.name.textContent = card.name
    this.history.textContent = card.history
    this.facts.replaceChildren(...card.facts.map(fact => {
      const row = document.createElement('div')
      row.className = 'pc-fact'
      row.dataset.fact = fact.key
      row.innerHTML = `<svg class="pc-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="${FACT_ICONS[fact.key]}"/></svg><dt></dt><dd></dd><small></small>`
      row.querySelector('dt')!.textContent = fact.label
      row.querySelector('dd')!.textContent = fact.value
      row.querySelector('small')!.textContent = fact.detail
      return row
    }))
    this.element.style.setProperty('--pc-land', hex(card.swatch[0]))
    this.element.style.setProperty('--pc-sea', hex(card.swatch[1]))
    this.element.dataset.planet = card.id
    this.measured = false
  }

  /** `cut` drops it with no fade: a descent has begun. */
  private show(on: boolean, cut: boolean): void {
    this.element.classList.toggle('is-cut', cut)
    if (on === this.shown) return
    this.shown = on
    this.element.classList.toggle('is-shown', on)
    this.element.setAttribute('aria-hidden', on ? 'false' : 'true')
  }

  get visible(): boolean { return this.shown }

  dispose(): void { this.element.remove() }
}
