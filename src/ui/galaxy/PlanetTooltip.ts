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
 * A tail on the card's edge points at its planet (issue #420), on whichever side the card stands.
 *
 * Motion: it follows its planet with no easing of its own and nothing slides. It appears and
 * goes by a fast simultaneous whole-card holographic dissolve (issues #420, #446, and #468;
 * cardDissolve and cardScan below, drawn by planet-tooltip.css): the entire card materializes or
 * dissolves uniformly in place with a holographic pixel shimmer, scan lines and sparks across the
 * whole card. Under reduced motion there is no dissolve: it is there or it is not. It is cut at
 * once when a descent begins.
 * Everything is CSS and inline SVG: no image is requested.
 *
 * Held open by a finger (issue 444): a first tap on a planet holds its card open beside the
 * planet, tail and all, with an "Enter this world" button at its foot. Only that button takes
 * the pointer; the rest of the card still lets a tap through to the lobby behind it.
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

/** The tail: how far it stands out of the card's edge, and the least it keeps from a corner, px. */
export const TAIL_SIZE = 9, TAIL_INSET = 22
/** How long the card's simultaneous holographic dissolve takes to show it and take it away, ms. */
export const CARD_DISSOLVE_IN_MS = 180, CARD_DISSOLVE_OUT_MS = 140

export type CardSide = 'left' | 'right' | 'above' | 'below'
export type TailEdge = 'left' | 'right' | 'top' | 'bottom'
/**
 * Where the tail goes: on the card's edge that faces the planet, at the point of that edge
 * nearest the planet's centre, kept clear of the corners. `at` is the card's top left corner,
 * `side` where the card stands from the planet (placePlanetCard). `offset` is px along the edge
 * from its top or left end. Under a finger the card is a strip far from the planet: the tail
 * still leaves the edge that faces it.
 */
export function planetCardTail(place: { x: number; y: number }, at: { x: number; y: number; side: CardSide }, box: { width: number; height: number }): { edge: TailEdge; offset: number } {
  const edge: TailEdge = at.side === 'right' ? 'left' : at.side === 'left' ? 'right' : at.side === 'below' ? 'top' : 'bottom'
  const along = edge === 'left' || edge === 'right'
  const length = along ? box.height : box.width
  const want = along ? place.y - at.y : place.x - at.x
  const inset = Math.min(TAIL_INSET, length / 2)
  const offset = Math.max(inset, Math.min(length - inset, Number.isFinite(want) ? want : length / 2))
  return { edge, offset }
}

/**
 * Exact colour of `.planet-card::before`'s 135 deg border gradient at the tail's anchor point on
 * the card edge (issue #468). Mirrors the five sRGB stops in planet-tooltip.css and interpolates
 * in premultiplied sRGB so the 1 px tail stroke matches the card rim seamlessly on every planet
 * and every edge.
 */
export function tailBorderColor(edge: TailEdge, offset: number, box: { width: number; height: number }, land: number, sea: number): string {
  const w = Math.max(1, Number.isFinite(box.width) ? box.width : 1)
  const h = Math.max(1, Number.isFinite(box.height) ? box.height : 1)
  const pos = Number.isFinite(offset) ? offset : (edge === 'left' || edge === 'right' ? h : w) / 2
  const x = edge === 'left' ? 0 : edge === 'right' ? w : Math.min(w, Math.max(0, pos))
  const y = edge === 'top' ? 0 : edge === 'bottom' ? h : Math.min(h, Math.max(0, pos))
  const t = Math.min(1, Math.max(0, (x + y) / (w + h)))
  const lr = (land >> 16) & 255, lg = (land >> 8) & 255, lb = land & 255
  const sr = (sea >> 16) & 255, sg = (sea >> 8) & 255, sb = sea & 255
  const stops: readonly [number, number, number, number, number][] = [
    [0.00, lr * 0.78 + 255 * 0.22, lg * 0.78 + 255 * 0.22, lb * 0.78 + 255 * 0.22, 1],
    [0.26, 255, 255, 255, 0.26],
    [0.52, sr * 0.70 + 255 * 0.30, sg * 0.70 + 255 * 0.30, sb * 0.70 + 255 * 0.30, 1],
    [0.76, 255, 255, 255, 0.16],
    [1.00, lr * 0.60 + sr * 0.40, lg * 0.60 + sg * 0.40, lb * 0.60 + sb * 0.40, 1],
  ]
  let i = 0
  while (i < stops.length - 2 && t > stops[i + 1][0]) i++
  const a = stops[i], b = stops[i + 1]
  const u = (t - a[0]) / (b[0] - a[0])
  const alpha = a[4] * (1 - u) + b[4] * u
  const inv = alpha > 1e-6 ? 1 / alpha : 0
  const r = Math.round((a[1] * a[4] * (1 - u) + b[1] * b[4] * u) * inv)
  const g = Math.round((a[2] * a[4] * (1 - u) + b[2] * b[4] * u) * inv)
  const bl = Math.round((a[3] * a[4] * (1 - u) + b[3] * b[4] * u) * inv)
  return `rgb(${r} ${g} ${bl} / ${alpha.toFixed(3)})`
}

/**
 * The card's dissolve, one step: `wipe` is how much of the card has materialized, 0 none to 1
 * all. It moves toward showing or going at a steady rate, and never past either end. Under
 * reduced motion, or cut, it is at its end at once. Anything not finite reads as no time passed.
 */
export function cardDissolve(wipe: number, show: boolean, elapsedMs: number, reducedMotion: boolean, cut = false): number {
  if (reducedMotion || cut) return show ? 1 : 0
  const from = Math.min(1, Math.max(0, Number.isFinite(wipe) ? wipe : 0))
  const dt = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0
  return show ? Math.min(1, from + dt / CARD_DISSOLVE_IN_MS) : Math.max(0, from - dt / CARD_DISSOLVE_OUT_MS)
}
/**
 * The simultaneous whole-card holographic dissolve (issues #446 and #468): what the card looks
 * like at `wipe`. Nothing slides and nothing sweeps vertically: the entire card materializes or
 * dissolves at once with uniform holographic shimmer, scan lines and sparks.
 *  - `front`: whole-card materialize progress, 0 to 1, eased at both ends (smoothstep of `wipe`);
 *  - `glow`: whole-card holographic shimmer and sparks brightness: nothing at rest at either end,
 *    most half way;
 *  - `lines`: how strongly the scan lines show across the whole card: most as it begins to form,
 *    gone as it settles.
 */
export function cardScan(wipe: number): { front: number; glow: number; lines: number } {
  const w = Math.min(1, Math.max(0, Number.isFinite(wipe) ? wipe : 0))
  return { front: w * w * (3 - 2 * w), glow: 4 * w * (1 - w), lines: w > 0 && w < 1 ? 1 - w * w : 0 }
}
/** The holographic shimmer's brightness at `wipe`: nothing at rest at either end, most half way. */
export const cardScanGlow = (wipe: number): number => { const w = Math.min(1, Math.max(0, Number.isFinite(wipe) ? wipe : 0)); return 4 * w * (1 - w) }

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
 * `avoid` is something else on screen the card should stand clear of when there is room (the
 * lobby's own buttons, for a card a tap holds open): a spot clear of it is taken before one that
 * is not. Where no spot is clear the card goes where it otherwise would, and the caller is told
 * by cardCovers.
 */
export interface Rect { x: number; y: number; width: number; height: number }
/** Whether a card with its top left corner at `at` lies over `other` at all. */
export function cardCovers(at: { x: number; y: number }, box: { width: number; height: number }, other: Rect | undefined): boolean {
  if (!other || !(other.width > 0) || !(other.height > 0)) return false
  return at.x < other.x + other.width && at.x + box.width > other.x && at.y < other.y + other.height && at.y + box.height > other.y
}
export function placePlanetCard(place: CardPlace, host: { width: number; height: number }, box: { width: number; height: number }, coarse = false, avoid?: Rect): { x: number; y: number; side: 'left' | 'right' | 'above' | 'below' } {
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
  // Above or below the planet, a card may also slide along to stand beside what it must avoid, while it still fits.
  if (avoid) for (const spot of [above, below]) {
    const x = avoid.x - box.width - CARD_MARGIN
    if (x >= CARD_MARGIN) order.push({ ...spot, x })
  }
  const clear = (s: Spot) => !cardCovers(s, box, avoid)
  const pick = order.find(s => s.fits && !overSun(s) && clear(s)) ?? order.find(s => s.fits && clear(s)) ?? order.find(s => s.fits && !overSun(s)) ?? order.find(s => s.fits)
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
  /** Proper display name for a lobby world (e.g. "Moririon Prime"), shown above its biome type (issue #469). */
  nameOf?(worldId: string): string | undefined
  /** Called when the world whose card is currently shown changes, or undefined when no card is shown. */
  onShown?(worldId: string | undefined): void
  /** A descent has begun. */
  descending(): boolean
  /** The pointer is a finger. */
  coarse(): boolean
  /** Half the width of a world's caption in the lobby, px, so the card does not sit on the name of the planet it describes. */
  captionHalf?(worldId: string): number
  /** The player asked for reduced motion: no sweep. Read each frame; defaults to the media query. */
  reducedMotion?(): boolean
  /** The time now, ms: for tests. Defaults to performance.now. */
  now?(): number
  /** The world a finger's tap is holding open (Galaxy.pinnedWorld), if any. */
  pinned?(): string | undefined
  /** The "Enter this world" button was pressed for this world. */
  onEnter?(worldId: string): void
  /** Where the lobby's own buttons stand, in the host's CSS pixels: a held card keeps clear of them when it can. */
  avoid?(): Rect | undefined
  /** Told when a held card has to lie over those buttons after all (a tight view), and when it no longer does. */
  onCover?(covering: boolean): void
  /** Told when the shown card's box changes, or undefined when hidden, so overlapping footer chrome can step aside. */
  onCardRect?(rect: Rect | undefined): void
}

export class PlanetTooltip {
  readonly element: HTMLElement
  private readonly name: HTMLElement
  private readonly type: HTMLElement
  private readonly history: HTMLElement
  private readonly facts: HTMLElement
  private readonly enter: HTMLButtonElement
  private readonly holo: HTMLElement
  /** The card is held open by a finger's tap: beside its planet, with the button. */
  private held = false
  private pointed: string | undefined
  private card: PlanetCard | undefined
  private cardTitle: string | undefined
  private shown = false
  private shownWorld: string | undefined
  private box = { width: 0, height: 0 }
  private measured = false
  private readonly at: CardPlace = { x: 0, y: 0, radius: 0, visible: true, caption: 0 }

  constructor(private readonly host: HTMLElement, private readonly options: PlanetTooltipOptions) {
    const el = this.element = document.createElement('aside')
    el.className = 'planet-card'
    el.setAttribute('role', 'tooltip')
    el.setAttribute('aria-hidden', 'true')
    el.innerHTML = '<span class="pc-tail" aria-hidden="true"><span class="pc-tail-fill"></span><svg class="pc-tail-rim" viewBox="0 0 10 18" aria-hidden="true"><path d="M9.5 1 1.5 9 9.5 17"/></svg></span><span class="pc-sheen" aria-hidden="true"></span><span class="pc-scan" aria-hidden="true"></span><header class="pc-head"><strong class="pc-name"></strong><span class="pc-type"></span></header><p class="pc-history"></p><dl class="pc-facts"></dl><button class="pc-enter" type="button" tabindex="-1">Enter this world</button>'
    this.name = el.querySelector('.pc-name')!
    this.type = el.querySelector('.pc-type')!
    this.history = el.querySelector('.pc-history')!
    this.facts = el.querySelector('.pc-facts')!
    this.enter = el.querySelector('.pc-enter')!
    this.enter.addEventListener('click', event => {
      event.stopPropagation()
      if (this.held && this.pointed !== undefined) this.options.onEnter?.(this.pointed)
    })
    host.append(el)
    // The scan's light: the seam and its sparks, drawn outside the card's own cut so the cut cannot hide them.
    const holo = this.holo = document.createElement('div')
    holo.className = 'planet-card-holo'
    holo.setAttribute('aria-hidden', 'true')
    holo.innerHTML = '<span class="pch-seam"></span><span class="pch-sparks"></span>'
    host.append(holo)
    const query = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : undefined
    this.reduced = options.reducedMotion ?? (() => !!query?.matches)
    this.clock = options.now ?? (() => performance.now())
  }
  private readonly reduced: () => boolean
  private readonly clock: () => number
  /** The dissolve: how much of the card is uncovered, and when it was last stepped. */
  private wipe = 0
  private steppedAt = NaN

  /** The world under the pointer (Galaxy's onPoint), or undefined when there is none. */
  point(worldId: string | undefined): void {
    if (worldId === this.pointed) return
    this.pointed = worldId
    const card = worldId === undefined ? undefined : planetCardById(this.options.recipeOf(worldId))
    const title = card && worldId !== undefined ? this.options.nameOf?.(worldId)?.trim() || undefined : undefined
    if (card && (card !== this.card || title !== this.cardTitle)) {
      this.write(card, title)
      this.cardTitle = title
    }
    if (!card) this.show(false, false)
    this.caption = card && worldId !== undefined ? this.options.captionHalf?.(worldId) ?? 0 : 0
    this.card = card ?? this.card
    this.live = !!card
  }
  /** A card is written for the world now pointed at. */
  private live = false
  private strip = false
  /** A held card lies over the lobby's buttons: told once each way. */
  private covering = false
  private cover(now: boolean): void { if (now !== this.covering) { this.covering = now; this.options.onCover?.(now) } }
  private lastRect: Rect | undefined
  private reportCardRect(next: Rect | undefined): void {
    const prev = this.lastRect
    if (prev === next || (prev && next && prev.x === next.x && prev.y === next.y && prev.width === next.width && prev.height === next.height)) return
    this.lastRect = next
    this.options.onCardRect?.(next)
  }
  /** The card is held open with its button showing. */
  get pinnedOpen(): boolean { return this.held && this.shown }
  /** Half the pointed world's caption width, read once when it is pointed at. */
  private caption = 0

  /** Each frame (Galaxy's onLayout): follow the planet, or go. `chosen` is set once a world has been picked. */
  layout(places: readonly (CardPlace & { id: string })[], chosen?: unknown): void {
    const descending = this.options.descending() || (chosen !== undefined && chosen !== null && chosen !== -1)
    let place: (CardPlace & { id: string }) | undefined
    if (this.live && this.pointed !== undefined) for (const p of places) if (p.id === this.pointed) { place = p; break }
    const on = planetCardShown({ enabled: this.options.enabled(), hasCard: this.live, descending, place })
    // Going: it stays where it last stood while the sweep takes it away. Nothing moves.
    if (!on || !place) { this.cover(false); this.reportCardRect(undefined); this.show(false, descending); return }
    // Held open by a tap: the full card beside its planet, with its tail and the button. Under a finger
    // that is still down: the strip, far from the finger. The two are different sizes: measure again.
    const held = this.options.pinned?.() === this.pointed
    const coarse = this.options.coarse() && !held
    if (held !== this.held) { this.held = held; this.element.classList.toggle('is-pinned', held); this.enter.tabIndex = held ? 0 : -1; this.measured = false }
    if (coarse !== this.strip) { this.strip = coarse; this.measured = false }
    this.element.classList.toggle('is-strip', coarse)
    if (!this.measured) { this.box.width = this.element.offsetWidth; this.box.height = this.element.offsetHeight; this.measured = true }
    this.at.x = place.x; this.at.y = place.y; this.at.radius = place.radius; this.at.caption = this.caption
    const avoid = held ? this.options.avoid?.() : undefined
    const at = placePlanetCard(this.at, { width: this.host.clientWidth, height: this.host.clientHeight }, this.box, coarse, avoid)
    this.cover(held && cardCovers(at, this.box, avoid))
    this.reportCardRect({ x: Math.round(at.x), y: Math.round(at.y), width: this.box.width, height: this.box.height })
    // Placed at its anchor and nowhere else: the dissolve never moves it (issue 446).
    this.element.style.transform = this.holo.style.transform = `translate3d(${Math.round(at.x)}px, ${Math.round(at.y)}px, 0)`
    this.holo.style.width = `${this.box.width}px`; this.holo.style.height = `${this.box.height}px`
    this.element.dataset.side = at.side
    const tail = planetCardTail(this.at, at, this.box)
    this.element.dataset.tail = coarse ? 'none' : tail.edge
    this.element.style.setProperty('--pc-tail', `${Math.round(tail.offset)}px`)
    if (!coarse && this.card) {
      this.element.style.setProperty('--pc-tail-border', tailBorderColor(tail.edge, tail.offset, this.box, this.card.swatch[0], this.card.swatch[1]))
    }
    this.show(true, false)
  }

  private write(card: PlanetCard, title: string | undefined): void {
    this.holo.style.setProperty('--pc-land', hex(card.swatch[0])); this.holo.style.setProperty('--pc-sea', hex(card.swatch[1]))
    const hasProper = !!title && title.toLowerCase() !== card.name.toLowerCase()
    this.name.textContent = hasProper ? title : card.name
    this.type.textContent = hasProper ? card.name : ''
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

  private reportShown(worldId: string | undefined): void {
    if (worldId === this.shownWorld) return
    this.shownWorld = worldId
    this.options.onShown?.(worldId)
  }

  /** `cut` drops it with no sweep: a descent has begun. Called every frame, so it also steps the dissolve. */
  private show(on: boolean, cut: boolean): void {
    this.element.classList.toggle('is-cut', cut)
    if (cut) this.holo.classList.toggle('is-scanning', false)
    const now = this.clock()
    const next = cardDissolve(this.wipe, on, Number.isFinite(this.steppedAt) ? now - this.steppedAt : 0, this.reduced(), cut)
    this.steppedAt = now
    if (next !== this.wipe) {
      this.wipe = next
      this.element.style.setProperty('--pc-wipe', next.toFixed(4))
      this.element.style.setProperty('--pc-scan', cardScanGlow(next).toFixed(3))
      // Simultaneous whole-card holographic materialize/dissolve (issue #468): uniform across the card.
      const scan = cardScan(next)
      for (const el of [this.element, this.holo]) {
        el.style.setProperty('--pc-front', scan.front.toFixed(4))
        el.style.setProperty('--pc-glow', scan.glow.toFixed(3))
        el.style.setProperty('--pc-lines', scan.lines.toFixed(3))
      }
      this.holo.classList.toggle('is-scanning', next > 0 && next < 1)
      // Drawn while any of it is visible; at rest (settled or gone) no dissolve filters remain.
      this.element.classList.toggle('is-drawn', next > 0)
      this.element.classList.toggle('is-dissolving', next > 0 && next < 1)
    }
    this.reportShown(on ? this.pointed : undefined)
    if (on === this.shown) return
    this.shown = on
    this.element.classList.toggle('is-shown', on)
    this.element.dataset.dissolve = on ? 'rising' : 'falling'
    this.element.setAttribute('aria-hidden', on ? 'false' : 'true')
  }

  /** The pointer is on a planet with a card and it is meant to be showing (it may still be sweeping in). */
  get visible(): boolean { return this.shown }
  /** How much of the card the dissolve has uncovered now, 0 to 1. */
  get uncovered(): number { return this.wipe }

  dispose(): void { this.reportShown(undefined); this.reportCardRect(undefined); this.cover(false); this.element.remove(); this.holo.remove() }
}
