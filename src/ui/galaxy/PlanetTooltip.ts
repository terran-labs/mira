/**
 * The planet card (issue #411): a holographic note beside the planet under the pointer in the
 * lobby, with a short history and six facts (src/world/planetFacts.ts).
 *
 * Hover is a noninteractive preview. Selecting a planet holds the card beside its globe and
 * gives it Enter World and Close buttons. Destinations without a visible globe use the same
 * card at the center of the view.
 *
 * A tail on the card's edge points at its planet (issue #420), on whichever side the card stands.
 *
 * Motion: it follows minor orbital motion smoothly and nothing slides. It appears and goes by a
 * calm, gentle opacity fade (cardDissolve and cardScan below, drawn by planet-tooltip.css).
 * Switching planets, flipping card side, or jumping more than CROSSFADE_JUMP_PX runs a
 * simultaneous two-slot crossfade: the outgoing card stays anchored in place and fades out while
 * the new card fades in at its new anchor. Under reduced motion there is no fade: it is there or
 * it is not. It is cut at once when a descent begins.
 * Everything is CSS and inline SVG: no image is requested.
 *
 */
import { CARD_CLOSE } from '../cardClose'
import { planetCardById, type PlanetCard, type PlanetFactKey } from '../../world/planetFacts'
import './planet-tooltip.css'
import { biomeGlyph } from './biomeGlyphs'
import './biome-glyphs.css'
import type { RecipeId } from '../../../shared/recipes'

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
/** How long the card's gentle opacity fade takes to show it and take it away, ms. */
export const CARD_DISSOLVE_IN_MS = 200, CARD_DISSOLVE_OUT_MS = 180
/** Single-step card displacement threshold (px) above which the card crossfades instead of jumping. */
export const CROSSFADE_JUMP_PX = 48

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
export function tailBorderColor(edge: TailEdge, offset: number, box: { width: number; height: number }, land: number, accent: number): string {
  const w = Math.max(1, Number.isFinite(box.width) ? box.width : 1)
  const h = Math.max(1, Number.isFinite(box.height) ? box.height : 1)
  const pos = Number.isFinite(offset) ? offset : (edge === 'left' || edge === 'right' ? h : w) / 2
  const x = edge === 'left' ? 0 : edge === 'right' ? w : Math.min(w, Math.max(0, pos))
  const y = edge === 'top' ? 0 : edge === 'bottom' ? h : Math.min(h, Math.max(0, pos))
  const t = Math.min(1, Math.max(0, (x + y) / (w + h)))
  const lr = (land >> 16) & 255, lg = (land >> 8) & 255, lb = land & 255
  const sr = (accent >> 16) & 255, sg = (accent >> 8) & 255, sb = accent & 255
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
 * Gentle opacity fade envelope at `wipe` (0 hidden to 1 settled).
 *  - `front`: smoothstep opacity progress, 0 to 1, eased softly at both ends;
 *  - `glow`: symmetric mid-transition bell (4 * w * (1 - w)), kept for callers/tests;
 *  - `lines`: decaying curve during transition, kept for callers/tests.
 */
export function cardScan(wipe: number): { front: number; glow: number; lines: number } {
  const w = Math.min(1, Math.max(0, Number.isFinite(wipe) ? wipe : 0))
  return { front: w * w * (3 - 2 * w), glow: 4 * w * (1 - w), lines: w > 0 && w < 1 ? 1 - w * w : 0 }
}
/** Symmetric mid-transition bell at `wipe`: nothing at rest at either end, most half way. */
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
export function placePlanetCard(place: CardPlace, host: { width: number; height: number }, box: { width: number; height: number }, coarse = false, avoid?: Rect, topMargin: number = CARD_MARGIN): { x: number; y: number; side: 'left' | 'right' | 'above' | 'below' } {
  const minY = Math.max(CARD_MARGIN, topMargin)
  const clampX = (x: number) => Math.max(CARD_MARGIN, Math.min(host.width - box.width - CARD_MARGIN, x))
  const clampY = (y: number) => Math.max(minY, Math.min(host.height - box.height - CARD_MARGIN, y))
  if (coarse) {
    const below = place.y < host.height / 2
    return { x: clampX((host.width - box.width) / 2), y: clampY(below ? host.height - box.height - STRIP_BOTTOM : Math.max(STRIP_TOP, minY)), side: below ? 'below' : 'above' }
  }
  // Clear of the disc, and of the planet's own name under it.
  const reach = Math.max(place.radius + CARD_GAP, (place.caption ?? 0) + CARD_MARGIN)
  const y = clampY(place.y - box.height / 2)
  const preferRight = place.x >= host.width / 2
  const fitsY = box.height <= host.height - minY - CARD_MARGIN
  type Spot = { x: number; y: number; side: 'left' | 'right' | 'above' | 'below'; fits: boolean }
  const right: Spot = { x: place.x + reach, y, side: 'right', fits: fitsY && place.x + reach + box.width <= host.width - CARD_MARGIN }
  const left: Spot = { x: place.x - reach - box.width, y, side: 'left', fits: fitsY && place.x - reach - box.width >= CARD_MARGIN }
  // Above and below, only the disc and the name under it are in the way, not the name's width.
  const over = place.radius + CARD_GAP, under = over + (place.caption ? CAPTION_DROP : 0)
  const above: Spot = { x: clampX(place.x - box.width / 2), y: place.y - over - box.height, side: 'above', fits: place.y - over - box.height >= minY }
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

/**
 * The least height a held card is fitted to, px: its name, a little of its body and Enter World.
 * Below this it goes where placePlanetCard puts it, as before.
 */
export const PINNED_MIN_HEIGHT = 168
/** How far a fitted card's body fades at an edge with more to scroll beyond it, px. */
export const PINNED_BODY_FADE = 20
/** Room kept at the right of a held card's heading for its bare X in the upper right corner, px. */
export const PINNED_HEAD_CLEAR = 40
/**
 * The mask over a fitted card's body: `top` and `end` px of fade at the top and the bottom, each 0
 * where nothing lies beyond that edge. Undefined when neither edge fades: no mask at all.
 */
export function pinnedBodyMask(top: number, end: number): string | undefined {
  const t = top > 0.5 ? Math.round(top) : 0, e = end > 0.5 ? Math.round(end) : 0
  if (!t && !e) return undefined
  return `linear-gradient(to bottom, ${t ? 'transparent' : '#000'} 0, #000 ${t}px, #000 calc(100% - ${e}px), ${e ? 'transparent' : '#000'} 100%)`
}
/**
 * Where a held card (one a tap pinned open) stands, and how tall it may be. Where placePlanetCard
 * finds a spot whole that leaves the planet's disc and the name under it uncovered, that spot, at
 * full height. Otherwise (a phone upright: too narrow beside the planet, too short above or below
 * it) placePlanetCard would lay the card over the planet, and the finger that pinned it, still
 * there, would land on the card, on Enter World itself (#747). The card goes instead into the
 * larger of the spaces above and below the planet and its name, fitted to it (its body scrolls),
 * so a second tap on the planet still reaches the planet. `height` is below box.height only then.
 */
export function placePinnedCard(place: CardPlace, host: { width: number; height: number }, box: { width: number; height: number }, avoid?: Rect, topMargin: number = CARD_MARGIN): { x: number; y: number; side: CardSide; height: number } {
  const minY = Math.max(CARD_MARGIN, topMargin)
  const maxHeight = Math.max(PINNED_MIN_HEIGHT, host.height - minY - CARD_MARGIN)
  const at = placePlanetCard(place, host, box, false, avoid, minY)
  const over = place.radius + CARD_GAP, under = over + (place.caption ? CAPTION_DROP : 0)
  // The planet's disc with its gap, and its name below it, across the disc's width.
  const planet: Rect = { x: place.x - place.radius, y: place.y - over, width: place.radius * 2, height: over + under }
  if (!cardCovers(at, box, planet)) {
    const height = Math.min(box.height, maxHeight)
    const y = Math.max(minY, Math.min(host.height - height - CARD_MARGIN, at.y))
    return { ...at, y, height }
  }
  const x = Math.max(CARD_MARGIN, Math.min(host.width - box.width - CARD_MARGIN, place.x - box.width / 2))
  // Stop short of the lobby's own buttons below when they stand in the card's columns.
  const blocks = avoid && avoid.width > 0 && avoid.height > 0 && avoid.x < x + box.width && avoid.x + avoid.width > x && avoid.y >= place.y + under
  const floor = blocks ? Math.min(host.height, avoid.y) - CARD_MARGIN : host.height - CARD_MARGIN
  const roomAbove = place.y - over - minY, roomBelow = floor - (place.y + under)
  const room = Math.max(roomAbove, roomBelow)
  if (room < PINNED_MIN_HEIGHT) {
    const height = Math.min(box.height, maxHeight)
    const y = Math.max(minY, Math.min(host.height - height - CARD_MARGIN, at.y))
    return { ...at, y, height }
  }
  const height = Math.min(box.height, room)
  return roomAbove >= roomBelow
    ? { x, y: place.y - over - height, side: 'above', height }
    : { x, y: place.y + under, side: 'below', height }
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
  /**
   * The name of the one world a pinned card was opened for (from its row, with Enter World on it):
   * the small line under the biome heading. Undefined for a plain hover over a planet, which shows
   * the biome and its icon only (the owner, 24 December 2026, #1031).
   */
  pinnedNameOf?(worldId: string): string | undefined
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
  /** The selected world, if any. */
  pinned?(): string | undefined
  /** The Enter World button was pressed for this world. */
  onEnter?(worldId: string): void
  onNewWorld?(worldId: string): void
  onClose?(): void
  /** Where the lobby's own buttons stand, in the host's CSS pixels: a held card keeps clear of them when it can. */
  avoid?(): Rect | undefined
  /** Top clearance in the host's CSS pixels for top banners (home screen prompt, update notice, safe area, #1069). */
  topInset?(): number
  /** Told when a held card has to lie over those buttons after all (a tight view), and when it no longer does. */
  onCover?(covering: boolean): void
  /** Told when the shown card's box changes, or undefined when hidden, so overlapping footer chrome can step aside. */
  onCardRect?(rect: Rect | undefined): void
}

interface CardSlot {
  readonly el: HTMLElement
  readonly header: HTMLElement
  /** The biome's icon and its name: the card's heading (#1031). */
  readonly glyph: HTMLElement
  readonly name: HTMLElement
  /** The small line under the heading: a named world's own name, on its pinned card only. */
  readonly type: HTMLElement
  readonly history: HTMLElement
  readonly facts: HTMLElement
  /** The history and facts: what scrolls in a fitted held card. */
  readonly body: HTMLElement
  readonly enter: HTMLButtonElement
  readonly newWorld: HTMLButtonElement
  readonly close: HTMLButtonElement
}

const CARD_MARKUP = `<span class="pc-tail" aria-hidden="true"><span class="pc-tail-fill"></span><svg class="pc-tail-rim" viewBox="0 0 10 18" aria-hidden="true"><path d="M9.5 1 1.5 9 9.5 17"/></svg></span><span class="pc-sheen" aria-hidden="true"></span><header class="pc-head"><span class="biome-heading"><span class="biome-heading-glyph" aria-hidden="true"></span><strong class="pc-name"></strong></span><span class="pc-type"></span></header><button class="card-close" type="button" aria-label="Close planet details" hidden>${CARD_CLOSE}</button><div class="pc-body"><p class="pc-history"></p><dl class="pc-facts"></dl></div><button class="pc-enter" type="button" tabindex="-1">Enter World</button><button class="panel-action pc-new-world" type="button" hidden>New World for Me</button>`

export class PlanetTooltip {
  readonly element: HTMLElement
  readonly retiringElement: HTMLElement
  private readonly active: CardSlot
  private readonly retiring: CardSlot
  /** The selected card is held open with its buttons. */
  private held = false
  private pointed: string | undefined
  private pendingCard: PlanetCard | undefined
  private pendingTitle: string | undefined
  private renderedWorld: string | undefined
  private renderedCard: PlanetCard | undefined
  private renderedTitle: string | undefined
  private renderedSide: CardSide | undefined
  private renderedTail: TailEdge | 'none' = 'none'
  private renderedTailOffset = 0
  private renderedTailBorder = ''
  private renderedX = NaN
  private renderedY = NaN
  private renderedHeld = false
  private renderedStrip = false
  private focusPending = false
  private shown = false
  private shownWorld: string | undefined
  private box = { width: 0, height: 0 }
  private measured = false
  private pinnedTopInset: number | undefined
  private pinnedHostW = 0
  private pinnedHostH = 0
  private readonly at: CardPlace = { x: 0, y: 0, radius: 0, visible: true, caption: 0 }

  constructor(private readonly host: HTMLElement, private readonly options: PlanetTooltipOptions) {
    this.active = this.makeSlot(false)
    this.element = this.active.el
    const choose = (event: MouseEvent, action?: (id: string) => void) => {
      event.stopPropagation()
      const id = this.options.pinned?.()
      if (this.shown && this.held && id !== undefined && id === this.renderedWorld && id === this.pointed) action?.(id)
    }
    this.active.enter.addEventListener('click', event => choose(event, this.options.onEnter))
    this.active.newWorld.addEventListener('click', event => {
      if (!this.active.newWorld.hidden) choose(event, this.options.onNewWorld)
    })
    this.active.enter.addEventListener('keydown', event => {
      if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
    })
    this.active.close.addEventListener('click', event => {
      event.stopPropagation()
      if (this.pinnedOpen) this.options.onClose?.()
    })
    host.append(this.element)
    // Dedicated outgoing slot for simultaneous two-slot crossfade on planet switch, side flip or jump.
    this.retiring = this.makeSlot(true)
    this.retiringElement = this.retiring.el
    host.append(this.retiringElement)
    const query = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : undefined
    this.reduced = options.reducedMotion ?? (() => !!query?.matches)
    this.clock = options.now ?? (() => performance.now())
  }
  private makeSlot(retiring: boolean): CardSlot {
    const el = document.createElement('aside')
    el.className = retiring ? 'planet-card is-retiring' : 'planet-card'
    el.setAttribute('role', 'tooltip')
    el.setAttribute('aria-hidden', 'true')
    el.innerHTML = CARD_MARKUP
    const body = el.querySelector<HTMLElement>('.pc-body')!
    body.addEventListener('scroll', () => this.fadeBody(body), { passive: true })
    return {
      el,
      header: el.querySelector('.pc-head')!,
      glyph: el.querySelector('.biome-heading-glyph')!,
      name: el.querySelector('.pc-name')!,
      type: el.querySelector('.pc-type')!,
      history: el.querySelector('.pc-history')!,
      facts: el.querySelector('.pc-facts')!,
      body,
      enter: el.querySelector('.pc-enter')!,
      newWorld: el.querySelector('.pc-new-world')!,
      close: el.querySelector('.card-close')!,
    }
  }
  private readonly reduced: () => boolean
  private readonly clock: () => number

  setNewWorldAvailable(available: boolean): void {
    if (this.active.newWorld.hidden === !available) return
    const restoreFocus = !available && this.active.newWorld === document.activeElement
    this.active.newWorld.hidden = !available
    if (restoreFocus && this.pinnedOpen) this.active.enter.focus({ preventScroll: true })
    this.measured = false
  }
  /** Fade progress for active and outgoing slots, 0 hidden to 1 settled, and last clock timestamp. */
  private wipe = 0
  private retiringWipe = 0
  private steppedAt = NaN

  /** The world under the pointer (Galaxy's onPoint), or undefined when there is none. */
  point(worldId: string | undefined): void {
    if (worldId === this.pointed) return
    this.pointed = worldId
    const card = worldId === undefined ? undefined : planetCardById(this.options.recipeOf(worldId))
    this.pendingCard = card
    this.pendingTitle = card && worldId !== undefined ? this.options.pinnedNameOf?.(worldId)?.trim() || undefined : undefined
    if (!card) this.show(false, false)
    this.caption = card && worldId !== undefined ? this.options.captionHalf?.(worldId) ?? 0 : 0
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

  /** Snapshot the currently visible active card into the retiring slot so it fades out anchored in place. */
  private retireActive(): void {
    if (!this.renderedCard || this.wipe <= 0) return
    const scrolled = this.active.body.scrollTop
    this.writeSlot(this.retiring, this.renderedCard, this.renderedTitle)
    this.retiring.el.style.transform = this.element.style.transform
    this.retiring.el.dataset.side = this.renderedSide ?? ''
    this.retiring.el.dataset.tail = this.renderedTail
    this.retiring.el.style.setProperty('--pc-tail', `${Math.round(this.renderedTailOffset)}px`)
    if (this.renderedTailBorder) this.retiring.el.style.setProperty('--pc-tail-border', this.renderedTailBorder)
    this.retiring.el.classList.toggle('is-pinned', this.renderedHeld)
    this.retiring.el.classList.toggle('is-strip', this.renderedStrip)
    this.fit(this.retiring.el, this.renderedFit, false)
    // The outgoing card fades out as it was, scrolled where the player left it.
    this.retiring.body.scrollTop = scrolled
    this.fadeBody(this.retiring.body)
    this.retiring.el.classList.toggle('is-cut', false)
    this.retiringWipe = this.wipe
    this.applyFade(this.retiring.el, this.retiringWipe)
    this.wipe = 0
    this.applyFade(this.element, 0)
  }

  /** The height a held card is fitted to (placePinnedCard), or undefined for its whole height. */
  private renderedFit: number | undefined
  private fit(el: HTMLElement, height: number | undefined, fade = true): void {
    if (el === this.element) this.renderedFit = height
    const max = height === undefined ? '' : `${height}px`
    if (el.style.maxHeight === max && el.classList.contains('is-fitted') === (height !== undefined)) return
    el.style.maxHeight = max
    el.classList.toggle('is-fitted', height !== undefined)
    if (fade) this.fadeBody(el === this.element ? this.active.body : this.retiring.body)
  }
  private resetBody(): void {
    if (this.active.body.scrollTop !== 0) this.active.body.scrollTop = 0
    this.fadeBody(this.active.body)
  }
  /**
   * A fitted card's body fades only at an edge with more beyond it: none at the top until it is
   * scrolled, none at the bottom once the last fact is in view. Read on scroll and when the fit or
   * the card changes, never each frame.
   */
  private fadeBody(body: HTMLElement): void {
    const range = body.scrollHeight - body.clientHeight
    const fitted = body.parentElement?.classList.contains('is-fitted') === true && range > 0.5
    const top = fitted ? Math.min(PINNED_BODY_FADE, body.scrollTop) : 0
    const end = fitted ? Math.min(PINNED_BODY_FADE, range - body.scrollTop) : 0
    const mask = pinnedBodyMask(top, end) ?? 'none'
    if (this.bodyMasks.get(body) === mask) return
    this.bodyMasks.set(body, mask)
    body.style.setProperty('--pc-body-mask', mask)
  }
  private readonly bodyMasks = new WeakMap<HTMLElement, string>()

  private applyFade(el: HTMLElement, w: number): void {
    const scan = cardScan(w)
    el.style.setProperty('--pc-wipe', w.toFixed(4))
    el.style.setProperty('--pc-front', scan.front.toFixed(4))
    el.classList.toggle('is-drawn', w > 0)
    el.classList.toggle('is-dissolving', w > 0 && w < 1)
  }

  /** Each frame (Galaxy's onLayout): follow the planet, crossfade on switch/flip/jump, or fade out. */
  layout(places: readonly (CardPlace & { id: string })[], chosen?: unknown): void {
    const descending = this.options.descending() || (chosen !== undefined && chosen !== null && chosen !== -1)
    const held = this.pointed !== undefined && this.options.pinned?.() === this.pointed
    let place: (CardPlace & { id: string }) | undefined
    if (this.live && this.pointed !== undefined) for (const p of places) if (p.id === this.pointed) { place = p; break }
    const anchored = !!place?.visible
    if (held && !anchored) place = { id: this.pointed!, x: this.host.clientWidth / 2, y: this.host.clientHeight / 2, radius: 0, visible: true }
    const on = planetCardShown({ enabled: held || this.options.enabled(), hasCard: this.live, descending, place })
    // Going: stay anchored where it last stood while gently fading out. Nothing moves.
    if (!on || !place || !this.pendingCard) { this.pinnedTopInset = undefined; this.cover(false); this.reportCardRect(undefined); this.show(false, descending); return }

    const coarse = this.options.coarse() && !held
    const switchingWorld = this.renderedWorld !== undefined && this.pointed !== this.renderedWorld
    const opening = held && (!this.shown || !this.held || switchingWorld)
    if (opening) this.focusPending = true
    if (!held) this.focusPending = false
    let crossfaded = false
    if (this.wipe > 0 && !this.reduced() && switchingWorld) {
      this.retireActive()
      crossfaded = true
    }
    // A card opened or switched starts at the top of its body, never where another left off.
    if (opening || switchingWorld) this.resetBody()

    if (this.pendingCard !== this.renderedCard || this.pendingTitle !== this.renderedTitle) {
      this.writeSlot(this.active, this.pendingCard, this.pendingTitle)
      this.resetBody()
      this.renderedCard = this.pendingCard
      this.renderedTitle = this.pendingTitle
      this.measured = false
    }
    if (held !== this.held) {
      this.held = held
      this.element.classList.toggle('is-pinned', held)
      this.active.enter.tabIndex = held ? 0 : -1
      this.active.close.hidden = !held
      this.element.style.pointerEvents = held ? 'auto' : ''
      // Clear of the bare X in the upper right corner (planet-tooltip.css).
      this.active.header.style.paddingRight = held ? `${PINNED_HEAD_CLEAR}px` : ''
      this.element.setAttribute('role', held ? 'dialog' : 'tooltip')
      this.measured = false
    }
    if (held) this.element.setAttribute('aria-label', this.active.name.textContent ?? '')
    if (coarse !== this.strip) { this.strip = coarse; this.measured = false }
    this.element.classList.toggle('is-strip', coarse)

    this.at.x = place.x; this.at.y = place.y; this.at.radius = place.radius; this.at.caption = this.caption
    const avoid = held ? this.options.avoid?.() : undefined
    const hostSize = { width: this.host.clientWidth, height: this.host.clientHeight }
    if (hostSize.width !== this.pinnedHostW || hostSize.height !== this.pinnedHostH) {
      this.pinnedHostW = hostSize.width
      this.pinnedHostH = hostSize.height
      this.pinnedTopInset = undefined
      this.measured = false
    }
    const rawTop = Math.max(CARD_MARGIN, this.options.topInset?.() ?? CARD_MARGIN)
    let topMargin = rawTop
    if (held) {
      // Latch the pinned card's top clearance while it stays open so dismissing or revealing a
      // top prompt never jumps an already-open card (#1069).
      if (opening || switchingWorld || this.pinnedTopInset === undefined) this.pinnedTopInset = rawTop
      else if (rawTop > this.pinnedTopInset) this.pinnedTopInset = rawTop
      topMargin = this.pinnedTopInset
    } else {
      this.pinnedTopInset = undefined
    }
    if (!this.measured) {
      const kept = this.renderedFit
      this.fit(this.element, undefined, false)
      this.box.width = this.element.offsetWidth; this.box.height = this.element.offsetHeight; this.measured = true
      this.fit(this.element, kept, false)
    }
    const unanchoredMax = Math.max(PINNED_MIN_HEIGHT, hostSize.height - topMargin - CARD_MARGIN)
    const unanchoredH = Math.min(this.box.height, unanchoredMax)
    const at = !anchored
      ? { x: Math.max(CARD_MARGIN, place.x - this.box.width / 2), y: Math.max(topMargin, Math.min(hostSize.height - unanchoredH - CARD_MARGIN, place.y - unanchoredH / 2)), side: 'below' as const, height: unanchoredH }
      : held ? placePinnedCard(this.at, hostSize, this.box, avoid, topMargin)
        : { ...placePlanetCard(this.at, hostSize, this.box, coarse, avoid, topMargin), height: this.box.height }
    const fitted = at.height < this.box.height ? Math.floor(at.height) : undefined
    const box = fitted === undefined ? this.box : { width: this.box.width, height: fitted }
    const nextX = Math.round(at.x), nextY = Math.round(at.y)

    if (!crossfaded && this.wipe > 0 && !this.reduced()) {
      const sideFlipped = this.renderedSide !== undefined && at.side !== this.renderedSide
      const modeChanged = this.renderedStrip !== coarse || this.renderedHeld !== held
      const jumped = Number.isFinite(this.renderedX) && Math.hypot(nextX - this.renderedX, nextY - this.renderedY) > CROSSFADE_JUMP_PX
      if (sideFlipped || modeChanged || jumped) {
        this.retireActive()
        crossfaded = true
      }
    }

    this.fit(this.element, fitted)
    this.cover(held && cardCovers(at, box, avoid))
    this.reportCardRect({ x: nextX, y: nextY, width: box.width, height: box.height })
    this.element.style.transform = `translate3d(${nextX}px, ${nextY}px, 0)`
    this.element.dataset.side = at.side
    const tail = planetCardTail(this.at, at, box)
    const tailEdge: TailEdge | 'none' = coarse || !anchored ? 'none' : tail.edge
    this.element.dataset.tail = tailEdge
    this.element.style.setProperty('--pc-tail', `${Math.round(tail.offset)}px`)
    const tailBorder = tailEdge === 'none' ? '' : tailBorderColor(tail.edge, tail.offset, box, this.pendingCard.swatch[0], this.pendingCard.accent)
    if (tailBorder) this.element.style.setProperty('--pc-tail-border', tailBorder)

    this.renderedWorld = this.pointed
    this.renderedSide = at.side
    this.renderedTail = tailEdge
    this.renderedTailOffset = tail.offset
    this.renderedTailBorder = tailBorder
    this.renderedX = nextX
    this.renderedY = nextY
    this.renderedHeld = held
    this.renderedStrip = coarse
    this.show(true, false)
    if (this.focusPending && this.wipe > 0) {
      this.focusPending = false
      this.active.enter.focus({ preventScroll: true })
    }
  }

  /**
   * The heading is the biome's type with its icon, as on the larger card (the owner, 24 December
   * 2026, #1031: "It's wrong that you're showing the planet names here. You should instead show the
   * biome type with the custom icon for it."). `pinnedName` is the one named world a pinned card was
   * opened for: his decision the same day, "Small name on the pinned card only".
   */
  private writeSlot(slot: CardSlot, card: PlanetCard, pinnedName: string | undefined): void {
    slot.glyph.innerHTML = biomeGlyph(card.id as RecipeId)
    slot.name.textContent = card.name
    slot.type.textContent = pinnedName && pinnedName.toLowerCase() !== card.name.toLowerCase() ? pinnedName : ''
    slot.history.textContent = card.history
    slot.facts.replaceChildren(...card.facts.map(fact => {
      const row = document.createElement('div')
      row.className = 'pc-fact'
      row.dataset.fact = fact.key
      row.innerHTML = `<svg class="pc-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="${FACT_ICONS[fact.key]}"/></svg><dt></dt><dd></dd><small></small>`
      row.querySelector('dt')!.textContent = fact.label
      row.querySelector('dd')!.textContent = fact.value
      row.querySelector('small')!.textContent = fact.detail
      return row
    }))
    slot.el.style.setProperty('--pc-land', hex(card.swatch[0]))
    slot.el.style.setProperty('--pc-sea', hex(card.swatch[1]))
    slot.el.style.setProperty('--pc-hue', hex(card.accent))
    slot.el.dataset.planet = card.id
  }

  private reportShown(worldId: string | undefined): void {
    if (worldId === this.shownWorld) return
    this.shownWorld = worldId
    this.options.onShown?.(worldId)
  }

  /** `cut` drops both slots immediately: a descent has begun. Called every frame to step both fades. */
  private show(on: boolean, cut: boolean): void {
    const reduced = this.reduced()
    this.element.classList.toggle('is-cut', cut)
    this.retiring.el.classList.toggle('is-cut', cut)
    const now = this.clock()
    const dt = Number.isFinite(this.steppedAt) ? now - this.steppedAt : 0
    this.steppedAt = now
    const next = cardDissolve(this.wipe, on, dt, reduced, cut)
    if (next !== this.wipe) {
      this.wipe = next
      this.applyFade(this.element, next)
    }
    if (this.retiringWipe > 0) {
      const nextRetiring = cardDissolve(this.retiringWipe, false, dt, reduced, cut)
      if (nextRetiring !== this.retiringWipe) {
        this.retiringWipe = nextRetiring
        this.applyFade(this.retiring.el, nextRetiring)
      }
    }
    this.reportShown(on ? this.pointed : undefined)
    if (on === this.shown) return
    this.shown = on
    this.element.inert = !on
    this.element.classList.toggle('is-shown', on)
    this.element.dataset.dissolve = on ? 'rising' : 'falling'
    this.element.setAttribute('aria-hidden', on ? 'false' : 'true')
  }

  /** The pointer is on a planet with a card and it is meant to be showing (it may still be fading in). */
  get visible(): boolean { return this.shown }
  /** Active card fade progress, 0 hidden to 1 settled. */
  get uncovered(): number { return this.wipe }
  /** Outgoing crossfade card fade progress, 0 hidden to 1 fading out. */
  get fadingOut(): number { return this.retiringWipe }

  dispose(): void { this.reportShown(undefined); this.reportCardRect(undefined); this.cover(false); this.element.remove(); this.retiringElement.remove() }
}
