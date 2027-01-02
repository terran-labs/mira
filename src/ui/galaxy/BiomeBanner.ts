import { cleanRecipeId, type RecipeId } from '../../../shared/recipes'
import { noticeIcon } from '../../core/noticeAction'
import { exactPublicRoom, PUBLIC_ROOM_AVAILABILITY_TTL_MS, PUBLIC_ROOM_PAGE_SIZE, type PublicRoomRow } from '../../../shared/publicRooms'
import { lobbyLook } from '../../world/lobbyLook'
import { planetCardById } from '../../world/planetFacts'
import { levelNumber, qualityLevel } from '../../core/quality'
import {
  dissolveElement, hudDissolveAllowed, hudDissolveStrip, prepareHudDissolve,
  VERTICAL_DISSOLVE_CLOSE_MS, VERTICAL_DISSOLVE_OPEN_MS, type DissolveHandle,
} from '../hudScan'
import { CARD_CLOSE } from '../cardClose'
import { formatInt } from '../formatNumber'
import { FACT_ICONS } from './PlanetTooltip'
import { biomeGlyph } from './biomeGlyphs'
import { calibrateBiomeCta } from './ctaContrast'
import './biome-glyphs.css'
import { activePlayersLabel } from './presence'
import {
  applyPublicRoomAvailability, fetchPublicRoomAvailability, fetchRecommendedPublicRooms, mergeRankedPublicRooms,
  PublicDirectoryCursorExpired, publicRoomRefreshTargets, rankedRoomJoinable, type RankedPublicRoom,
} from './publicDirectory'
import './biome-banner.css'

export interface BiomeBannerDestination {
  /** Unique destination identifier (biome recipe id, `saved:<id>`, spotlight address, or `<id>:private`). */
  id: string
  recipe: string
  /** Optional named world subtitle when inspecting a specific world or saved destination. */
  name?: string
  /** Optional detail line inside the primary Enter button. */
  detail?: string
  /** Optional inline note shown above the primary action (e.g., private invite guidance). */
  notice?: string
  /** Primary button label (defaults to 'Enter World'). */
  enterLabel?: string
  /** Primary entry callback; when omitted, no entry button is shown. */
  enter?: () => void
  /** Optional quiet delete action (e.g. saved worlds); asks once in place before deleting. */
  remove?: () => boolean | void
  /** Accessible name for the delete button (defaults to 'Delete saved world'). */
  removeLabel?: string
  opener?: HTMLElement
  holdReveal?: (release: () => void) => boolean
}

export interface BiomeBannerOptions {
  name(row: PublicRoomRow): string
  enter(row: PublicRoomRow): void
  newWorld(recipe: RecipeId): void
  close(): void
  /** One line about who is there, under the name: the visitor's link asked for them (`?meet=`, world/linkStart.ts). */
  guest?(recipe: RecipeId): string | undefined
  /** Optional custom CTA label for the primary arrival button (defaults to `'Start Beside Them'`). */
  meetLabel?(recipe: RecipeId): string | undefined
  meetOnly?(): boolean
  /** The button to them, shown with that line: into the planet's own public world, whichever of its rooms has a seat. */
  meet?(recipe: RecipeId): void
  /** The name of that world, by the rooms the card knows to be full. */
  meetName?(recipe: RecipeId, rows: readonly RankedPublicRoom[]): string
  /** The world of this biome the player last built in (#542), by name. None: nothing to go back to. */
  villageName?(recipe: RecipeId): string | undefined
  /** The button back to it, by the rooms the card knows. */
  village?(recipe: RecipeId, rows: readonly RankedPublicRoom[]): void
  /** The lobby logo's height on screen in CSS px, so the card's hologram grain matches it (#747). */
  markHeight?(): number | undefined
  /** Skip eager hologram worker baking during straight-in world entry until the lobby opens (#1553). */
  deferHologram?: boolean
}

interface RoomControl {
  item: HTMLLIElement
  button: HTMLButtonElement
  name: HTMLElement
  occupancy: HTMLElement
  seats: HTMLElement
}

const REFRESH_MS = 20_000
/** A paw print: the button to the animals a visitor's link names. */
const PAW = 'M8 8c2.2 0 4.2 2 4.2 3.9 0 1.4-1.1 2-2.2 1.8-.7-.1-1.3-.3-2-.3s-1.3.2-2 .3c-1.1.2-2.2-.4-2.2-1.8C3.8 10 5.8 8 8 8ZM2.8 5.6a1.4 1.7 0 1 0 .01 0ZM6 2.2a1.4 1.8 0 1 0 .01 0ZM10 2.2a1.4 1.8 0 1 0 .01 0ZM13.2 5.6a1.4 1.7 0 1 0 .01 0Z'
/** A dome on its deck: the button back to what the player built. */
const DOME = 'M8 2.6a5.4 5.4 0 0 1 5.4 5.4v2H2.6V8A5.4 5.4 0 0 1 8 2.6ZM1 11.2h14v1.6H1zM3 13.8h2.4v1.4H3zM10.6 13.8H13v1.4h-2.4z'
const MIN_SCROLL_REFRESH_MS = 1000

/** The non-modal world picker. Shell owns the selected biome and both entry actions. */
/** A world's atmosphere colour for its card, as CSS, or undefined for an airless world. */
export function atmosphereTint(recipe: string): string | undefined {
  const look = lobbyLook(recipe)
  if (!(look.airDepth > 0)) return undefined
  return `rgb(${look.air.map(c => Math.round(Math.min(1, Math.max(0, c)) * 255)).join(' ')})`
}

export class BiomeBanner {
  readonly element = document.createElement('aside')
  private readonly title: HTMLElement
  private readonly facts: HTMLElement
  private readonly story: HTMLElement
  private readonly guest: HTMLElement
  private readonly scrollBody: HTMLElement
  private fade?: DissolveHandle
  private retiring?: HTMLElement
  private retireFade?: DissolveHandle
  private readonly reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  private readonly worldsTitle: HTMLElement
  private readonly meet: HTMLButtonElement
  private readonly village: HTMLButtonElement
  private readonly newWorld: HTMLButtonElement
  private readonly destinationActions: HTMLElement
  private readonly destinationEnter: HTMLButtonElement
  private readonly destinationEnterLabel: HTMLElement
  private readonly destinationEnterDetail: HTMLElement
  private readonly destinationDelete: HTMLButtonElement
  private readonly destinationDeleteConfirm: HTMLElement
  private readonly destinationDeleteText: HTMLElement
  private readonly destinationDeleteCancel: HTMLButtonElement
  private readonly destinationDeleteGo: HTMLButtonElement
  private readonly destinationNote: HTMLElement
  private confirmingDelete = false
  private readonly suggestion: HTMLElement
  private readonly emptyHint: HTMLElement
  private readonly scroller: HTMLElement
  private readonly list: HTMLElement
  private readonly status: HTMLElement
  private readonly entryStatus: HTMLElement
  private readonly dismissEntryStatus: HTMLButtonElement
  private readonly landscapeRail = matchMedia('(orientation: landscape) and (max-height: 480px) and (max-width: 900px), (orientation: landscape) and (max-height: 480px) and (max-width: 1024px) and (pointer: coarse)')
  private entryNotice?: { room: string; message: string }
  private revealEntryNotice = false
  /** A first reveal held while the selected globe crosses the card (#747): its token. */
  private heldReveal?: object
  private readonly more: HTMLButtonElement
  private readonly retry: HTMLButtonElement
  private readonly controls = new Map<string, RoomControl>()
  private readonly pointers = new Set<number>()
  private openingClickPending = false
  private spaceHeld = false
  private frame = 0
  private request?: AbortController
  private refresh?: ReturnType<typeof setTimeout>
  private emptyUntil = 0
  private emptyExpiry?: ReturnType<typeof setTimeout>
  private availabilityRequest?: AbortController
  private visibleRefresh?: ReturnType<typeof setTimeout>
  private lastAvailabilityRequest = -Infinity
  private readonly availableUntil = new Map<string, number>()
  private readonly visibleRooms = new Set<string>()
  private readonly roomObserver: IntersectionObserver
  private mode: 'directory' | 'destination' = 'directory'
  private destination?: BiomeBannerDestination
  private recipe?: RecipeId
  private opener?: HTMLElement
  private rows: RankedPublicRoom[] = []
  private byRoom = new Map<string, RankedPublicRoom>()
  private cursor: string | null = null
  private extended = false
  private hasPage = false
  private failed = false
  private nextFocus?: string

  constructor(host: HTMLElement, signal: AbortSignal, private readonly options: BiomeBannerOptions) {
    const banner = this.element
    banner.className = 'biome-banner biome-pane planet-card is-pinned is-drawn'
    banner.hidden = true
    banner.setAttribute('aria-labelledby', 'biome-banner-title')
    banner.innerHTML = `<span class="pc-sheen" aria-hidden="true"></span>
      <div class="biome-pane-content">
        <button type="button" class="card-close" aria-label="Close biome details">${CARD_CLOSE}</button>
        <section class="biome-banner-facts">
          <div class="biome-banner-title biome-heading">
            <span class="biome-heading-glyph" aria-hidden="true"></span>
            <h2 id="biome-banner-title" class="pc-name"></h2>
          </div>
          <p class="biome-banner-guest" hidden></p>
          <p class="pc-history"></p>
          <dl class="pc-facts"></dl>
        </section>
        <section class="biome-banner-worlds" aria-label="Worlds">
          <p class="biome-banner-note" hidden></p>
          <div class="biome-banner-actions" hidden>
            <button type="button" class="pc-enter biome-banner-enter" hidden><span><strong>Enter World</strong><small></small></span></button>
            <button type="button" class="panel-action biome-banner-delete" hidden>Delete</button>
          </div>
          <div class="biome-banner-delete-confirm" role="group" aria-label="Confirm delete saved world" hidden>
            <p></p>
            <div class="biome-banner-delete-confirm-actions">
              <button type="button" class="panel-action biome-banner-delete-cancel">Cancel</button>
              <button type="button" class="panel-action biome-banner-delete-go is-danger">Delete</button>
            </div>
          </div>
          <button type="button" class="pc-enter biome-banner-meet" hidden><svg viewBox="0 0 16 16" aria-hidden="true"><path d="${PAW}"/></svg><span><strong>Start Beside Them</strong><small></small></span></button>
          <button type="button" class="pc-enter biome-banner-village" hidden><svg viewBox="0 0 16 16" aria-hidden="true"><path d="${DOME}"/></svg><span><strong>Return to Your Village</strong><small></small></span></button>
          <button type="button" class="pc-enter biome-banner-new"><span aria-hidden="true">+</span><span><strong>New World for Me</strong><small></small></span></button>
          <p class="biome-banner-empty" hidden>Be the first to explore. Other players’ public worlds will appear here.</p>
          <header data-scroll-header-rule hidden><h3>Worlds</h3></header>
          <div class="biome-banner-scroll" data-scroll-header-body hidden>
            <ul></ul>
            <button type="button" class="panel-action biome-banner-more" hidden>More worlds</button>
          </div>
          <p class="biome-banner-status" role="status"></p>
          <button type="button" class="panel-action biome-banner-retry" hidden>${noticeIcon('reload')}Try again</button>
          <div class="biome-banner-entry-notice">
            <p role="status"></p>
            <button type="button" class="panel-action" aria-label="Dismiss world notice" hidden>${noticeIcon('cancel')}Dismiss</button>
          </div>
        </section>
      </div>`
    this.scrollBody = banner.querySelector('.biome-pane-content')!
    this.title = banner.querySelector('#biome-banner-title')!
    this.facts = banner.querySelector('dl')!
    this.story = banner.querySelector('.pc-history')!
    this.guest = banner.querySelector('.biome-banner-guest')!
    this.worldsTitle = banner.querySelector('[data-scroll-header-rule]')!
    this.meet = banner.querySelector('.biome-banner-meet')!
    this.village = banner.querySelector('.biome-banner-village')!
    this.newWorld = banner.querySelector('.biome-banner-new')!
    this.destinationActions = banner.querySelector('.biome-banner-actions')!
    this.destinationEnter = banner.querySelector('.biome-banner-enter')!
    this.destinationEnterLabel = this.destinationEnter.querySelector('strong')!
    this.destinationEnterDetail = this.destinationEnter.querySelector('small')!
    this.destinationDelete = banner.querySelector('.biome-banner-delete')!
    this.destinationDeleteConfirm = banner.querySelector('.biome-banner-delete-confirm')!
    this.destinationDeleteText = this.destinationDeleteConfirm.querySelector('p')!
    this.destinationDeleteCancel = this.destinationDeleteConfirm.querySelector('.biome-banner-delete-cancel')!
    this.destinationDeleteGo = this.destinationDeleteConfirm.querySelector('.biome-banner-delete-go')!
    this.destinationNote = banner.querySelector('.biome-banner-note')!
    this.suggestion = this.newWorld.querySelector('small')!
    this.emptyHint = banner.querySelector('.biome-banner-empty')!
    this.scroller = banner.querySelector('.biome-banner-scroll')!
    this.list = this.scroller.querySelector('ul')!
    this.status = banner.querySelector('.biome-banner-status')!
    this.entryStatus = banner.querySelector('.biome-banner-entry-notice p')!
    this.dismissEntryStatus = banner.querySelector('.biome-banner-entry-notice button')!
    this.more = banner.querySelector('.biome-banner-more')!
    this.retry = banner.querySelector('.biome-banner-retry')!
    // The viewport root also clips against the inner scroller or the landscape rail.
    this.roomObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const button = entry.target as HTMLButtonElement
        const room = button.dataset.room
        if (!room || this.controls.get(room)?.button !== button) continue
        if (entry.isIntersecting) this.visibleRooms.add(room)
        else this.visibleRooms.delete(room)
      }
      this.queueVisibleRefresh()
    })
    const listeners = { signal }
    banner.querySelector('.card-close')!.addEventListener('click', () => this.close(), listeners)
    this.dismissEntryStatus.addEventListener('click', () => {
      const button = this.entryNotice && this.controls.get(this.entryNotice.room)?.button
      this.clearEntryNotice()
      const target = button && !button.disabled ? button : this.newWorld.hidden ? this.meet : this.newWorld
      target.focus()
    }, listeners)
    banner.addEventListener('keydown', event => {
      // Opening with Enter can focus the first action while that same key is still held.
      if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
    }, listeners)
    this.destinationEnter.addEventListener('click', () => {
      const action = this.destination?.enter
      if (!action) return
      this.close(true, false)
      action()
    }, listeners)
    this.destinationDelete.addEventListener('click', () => {
      if (!this.destination?.remove) return
      if (this.confirmingDelete) {
        this.cancelDeleteConfirm()
        return
      }
      this.openDeleteConfirm()
    }, listeners)
    this.destinationDeleteCancel.addEventListener('click', () => {
      this.cancelDeleteConfirm()
    }, listeners)
    this.destinationDeleteGo.addEventListener('click', () => {
      const remove = this.destination?.remove
      if (!this.confirmingDelete || !remove) return
      this.resetDeleteConfirm()
      if (remove() !== false) this.close(false, true)
    }, listeners)
    this.meet.addEventListener('click', () => { if (this.recipe) options.meet?.(this.recipe) }, listeners)
    this.village.addEventListener('click', () => { if (this.recipe) options.village?.(this.recipe, this.rows) }, listeners)
    this.newWorld.addEventListener('click', () => { if (this.recipe) options.newWorld(this.recipe) }, listeners)
    const loadPage = () => { void this.load(this.cursor) }
    this.more.addEventListener('click', loadPage, listeners)
    this.retry.addEventListener('click', loadPage, listeners)
    this.bindCardClicks(signal)
    const release = (event: PointerEvent) => {
      if (this.pointers.delete(event.pointerId)) this.queueRender()
    }
    addEventListener('pointerup', release, { signal, capture: true })
    addEventListener('pointercancel', release, { signal, capture: true })
    banner.addEventListener('focusin', () => this.queueVisibleRefresh(), listeners)
    banner.addEventListener('keydown', event => { if (event.key === ' ') this.spaceHeld = true }, listeners)
    addEventListener('keyup', event => {
      if (event.key === ' ' && this.spaceHeld) {
        this.spaceHeld = false
        this.queueRender()
      }
    }, { signal, capture: true })
    addEventListener('blur', () => { this.clearInput(); this.queueRender() }, listeners)
    document.addEventListener('visibilitychange', () => {
      clearTimeout(this.refresh)
      this.refresh = undefined
      if (document.hidden) {
        this.clearInput()
        this.cancelAvailability()
      } else if (this.open && this.mode !== 'destination' && !this.request) {
        if (!this.extended) void this.load(null)
        else {
          void this.refreshAvailability()
          this.scheduleRefresh()
        }
      }
    }, listeners)
    // Generate the original hologram's frames in idle time for the pane this screen will show, so the
    // first reveal already moves (#747). Reduced motion never plays them; straight-in entry defers until lobby open (#1553).
    if (!options.deferHologram) this.prepareHologram()
    // A held card is laid out and focused but not yet drawn (#747), and takes no pointer input
    // (.is-reveal-held). Keyboard or assistive input on it shows it whole at once; an activating key
    // or click is withheld so nothing unseen is acted on. Other keys (Tab, Escape) keep their meaning.
    // Programmatic focus does not count.
    banner.addEventListener('keydown', event => this.heldInput(event, event.key === 'Enter' || event.key === ' '), { ...listeners, capture: true })
    this.reducedMotion.addEventListener('change', () => {
      if (this.reducedMotion.matches) this.clearFade()
    }, listeners)
    signal.addEventListener('abort', () => { this.close(false); this.clearFade(); this.roomObserver.disconnect(); banner.remove() }, { once: true })
    host.append(banner)
  }

  get open(): boolean { return !this.element.hidden }
  get isDirectory(): boolean { return this.mode !== 'destination' }
  get destinationId(): string | undefined { return this.mode === 'destination' ? this.destination?.id : undefined }
  get selectedRecipe(): RecipeId | undefined { return this.recipe }

  /** Prepare the vertical-wipe holographic dissolve strip for the lobby banner (#1697). */
  prepareHologram(): void {
    if (!this.canDissolve()) return
    prepareHudDissolve(this.shell(), 'vertical')
  }

  private shell(): HTMLElement | null {
    return this.element.closest?.<HTMLElement>('.mira-shell') ?? null
  }

  private canDissolve(): boolean {
    const shell = this.shell()
    const root = typeof document !== 'undefined' ? document.documentElement : undefined
    if (typeof root?.classList?.contains === 'function' && root.classList.contains('glass-lite')) return false
    if (typeof shell?.classList?.contains === 'function' && shell.classList.contains('glass-lite')) return false
    return hudDissolveAllowed(
      root?.dataset ?? {},
      shell?.dataset ?? {},
      this.reducedMotion.matches,
      levelNumber(qualityLevel.value),
    )
  }

  private populateBiome(recipeKey: string, subtitle?: string): void {
    const card = planetCardById(recipeKey)
    this.title.textContent = card?.name ?? recipeKey
    const titleGlyph = this.title.previousElementSibling
    const glyphRecipe = cleanRecipeId(recipeKey)
    if (titleGlyph) titleGlyph.innerHTML = glyphRecipe ? biomeGlyph(glyphRecipe) : ''
    this.story.textContent = card?.history ?? ''
    const subtitleText = subtitle && subtitle.toLowerCase() !== (card?.name ?? recipeKey).toLowerCase() ? subtitle : ''
    this.guest.textContent = subtitleText
    this.guest.hidden = !subtitleText
    if (card) {
      const [land, sea] = card.swatch
      this.element.style.setProperty('--pc-land', `#${land.toString(16).padStart(6, '0')}`)
      this.element.style.setProperty('--pc-sea', `#${sea.toString(16).padStart(6, '0')}`)
      this.element.style.setProperty('--pc-hue', `#${card.accent.toString(16).padStart(6, '0')}`)
      const cta = calibrateBiomeCta(land, sea, card.accent)
      if (this.element.dataset) this.element.dataset.ctaTone = cta.mode
      this.element.style.setProperty('--pc-cta-0', cta.stops[0])
      this.element.style.setProperty('--pc-cta-1', cta.stops[1])
      this.element.style.setProperty('--pc-cta-2', cta.stops[2])
      this.element.style.setProperty('--pc-cta-ink', cta.ink)
      this.element.style.setProperty('--pc-cta-sub-ink', cta.subInk)
      this.element.style.setProperty('--pc-cta-shadow', cta.textShadow)
      this.element.style.setProperty('--pc-cta-icon-filter', cta.iconFilter)
    }
    // The world's atmosphere, as its limb shows from space (lobbyLook): it tints the divider, nothing
    // else (#747). An airless world has none and it stays neutral. The heading takes the biome's
    // colour, as the row icons do (#1031).
    const air = atmosphereTint(recipeKey)
    if (air) this.element.style.setProperty('--pc-air', air)
    else this.element.style.removeProperty('--pc-air')
    this.facts.replaceChildren()
    for (const fact of card?.facts ?? []) {
      const item = document.createElement('div')
      item.className = 'pc-fact'
      item.innerHTML = `<svg class="pc-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="${FACT_ICONS[fact.key]}"/></svg><dt></dt><dd><span></span><small></small></dd>`
      const label = item.querySelector('dt')!, value = item.querySelector('dd span')!
      label.textContent = fact.label
      value.textContent = fact.key === 'gravity'
        ? fact.value.split(' · ').map(measurement => measurement.replaceAll(' ', '\u00a0')).join('\u00a0· ')
        : fact.value
      item.querySelector('small')!.textContent = fact.detail
      this.facts.append(item)
    }
  }

  private bindCardClicks(signal: AbortSignal): void {
    this.element.addEventListener('pointerdown', event => {
      this.openingClickPending = false
      this.pointers.add(event.pointerId)
    }, { capture: true, signal })
    this.element.addEventListener('click', event => {
      // A globe's pointerup can put Close or Enter under the same finger (#1843).
      // A fresh press on the card clears the guard. Keyboard clicks have zero detail.
      if (this.openingClickPending && event.detail > 0) {
        this.openingClickPending = false
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }
      this.heldInput(event, true)
    }, { capture: true, signal })
  }

  private revealOpen(first: boolean, holdReveal?: (release: () => void) => boolean): void {
    // Only a globe pointer tap supplies holdReveal, even when reduced motion skips the hold.
    this.openingClickPending = first && !!holdReveal
    this.element.hidden = false
    this.element.classList?.add('is-shown')
    this.scrollBody.scrollTop = 0
    this.facts.parentElement!.scrollTop = 0
    if (this.canDissolve()) {
      // Held: undrawn (no mask frame shows, not even the first) until released; else revealed now.
      if (!(first && holdReveal && this.holdReveal(holdReveal))) this.revealPane()
    }
  }

  /**
   * `holdReveal`, for a first opening only: asks the galaxy to hold the reveal while the selected globe
   * crosses the card (#747). It returns whether it holds, and calls the release it is given once.
   */
  show(recipe: RecipeId, opener?: HTMLElement, suggestedName?: string, holdReveal?: (release: () => void) => boolean, invite?: BiomeBannerDestination): void {
    const first = !this.open
    if (this.open && this.mode === 'directory' && this.recipe === recipe) {
      this.suggestion.textContent = suggestedName ?? ''
      this.opener = opener ?? this.opener
      return
    }
    this.retirePane()
    this.mode = 'directory'
    this.destination = invite
    this.resetDeleteConfirm()
    this.element.classList?.remove('is-destination')
    if (this.destinationActions) this.destinationActions.hidden = !invite
    if (this.destinationEnter) {
      this.destinationEnter.hidden = !invite
      this.destinationEnter.classList.toggle('pc-enter', !!invite)
      this.destinationEnterLabel.textContent = invite?.enterLabel ?? ''
      this.destinationEnterDetail.textContent = invite?.detail ?? ''
    }
    if (this.destinationDelete) this.destinationDelete.hidden = true
    if (this.destinationNote) {
      this.destinationNote.hidden = true
      this.destinationNote.textContent = ''
    }
    this.meet.classList?.add('pc-enter')
    this.village.classList?.add('pc-enter')
    this.newWorld.classList?.add('pc-enter')
    this.suggestion.textContent = suggestedName ?? ''
    this.resetDirectory()
    this.recipe = recipe
    this.opener = opener
    const guest = this.options.guest?.(recipe)
    this.populateBiome(recipe, guest)
    this.meet.hidden = !guest
    this.newWorld.hidden = !!guest && !!this.options.meetOnly?.()
    if (guest) {
      const label = this.meet.querySelector('strong')
      if (label) label.textContent = this.options.meetLabel?.(recipe) ?? 'Start Beside Them'
    }
    this.nameMeet()
    const village = this.newWorld.hidden ? undefined : this.options.villageName?.(recipe)
    this.village.hidden = !village
    if (village) this.village.querySelector('small')!.textContent = village
    this.revealOpen(first, holdReveal)
    const firstAction = invite ? this.destinationEnter : [this.meet, this.village, this.newWorld].find(button => !button.hidden)!
    firstAction.focus({ preventScroll: true })
    void this.load(null)
  }

  /**
   * Open the full BiomeBanner in single-destination mode for private/named rooms, saved worlds,
   * Spotlight rooms, or private twins (#1668). Never opens a compressed tooltip popover.
   */
  showDestination(destination: BiomeBannerDestination): void {
    const first = !this.open
    if (this.open && this.mode === 'destination' && this.destination?.id === destination.id) {
      this.destination = destination
      this.opener = destination.opener ?? this.opener
      return
    }
    this.retirePane()
    this.mode = 'destination'
    this.destination = destination
    this.resetDeleteConfirm()
    this.element.classList.add('is-destination')
    this.resetDirectory()
    this.recipe = cleanRecipeId(destination.recipe) ?? undefined
    this.opener = destination.opener
    this.populateBiome(destination.recipe, destination.name)
    this.meet.hidden = true
    this.meet.classList.remove('pc-enter')
    this.village.hidden = true
    this.village.classList.remove('pc-enter')
    this.newWorld.hidden = true
    this.newWorld.classList.remove('pc-enter')
    this.emptyHint.hidden = true
    this.worldsTitle.hidden = true
    this.scroller.hidden = true
    this.more.hidden = true
    this.retry.hidden = true
    this.status.textContent = ''
    const note = destination.notice?.trim() ?? ''
    this.destinationNote.textContent = note
    this.destinationNote.hidden = !note
    const hasEnter = typeof destination.enter === 'function'
    const hasRemove = typeof destination.remove === 'function'
    if (this.destinationActions) this.destinationActions.hidden = !hasEnter && !hasRemove
    this.destinationEnter.hidden = !hasEnter
    this.destinationEnter.classList.toggle('pc-enter', hasEnter)
    this.destinationEnterLabel.textContent = destination.enterLabel ?? 'Enter World'
    this.destinationEnterDetail.textContent = destination.detail ?? ''
    if (this.destinationDelete) {
      this.destinationDelete.hidden = !hasRemove
      this.destinationDelete.setAttribute('aria-label', destination.removeLabel ?? 'Delete saved world')
      this.destinationDelete.setAttribute('aria-expanded', 'false')
    }
    this.revealOpen(first, destination.holdReveal)
    const focusTarget = hasEnter ? this.destinationEnter : hasRemove && this.destinationDelete ? this.destinationDelete : this.element.querySelector<HTMLButtonElement>('.card-close')!
    focusTarget.focus({ preventScroll: true })
  }

  private openDeleteConfirm(): void {
    const name = this.destination?.name?.trim()
    this.confirmingDelete = true
    if (this.destinationDelete) {
      this.destinationDelete.setAttribute('aria-expanded', 'true')
      this.destinationDelete.classList?.add('is-armed')
    }
    if (this.destinationDeleteText) {
      this.destinationDeleteText.textContent = name
        ? `Delete ${name} from this device? This cannot be undone.`
        : 'Delete this saved world from this device? This cannot be undone.'
    }
    if (this.destinationDeleteGo) {
      this.destinationDeleteGo.setAttribute('aria-label', name ? `Confirm delete ${name}` : 'Confirm delete saved world')
    }
    if (this.destinationDeleteConfirm) {
      this.destinationDeleteConfirm.hidden = false
      this.destinationDeleteConfirm.scrollIntoView?.({ block: 'nearest' })
    }
    this.destinationDeleteCancel?.focus({ preventScroll: true })
  }

  private resetDeleteConfirm(): void {
    this.confirmingDelete = false
    if (this.destinationDelete) {
      this.destinationDelete.setAttribute('aria-expanded', 'false')
      this.destinationDelete.classList?.remove('is-armed')
    }
    if (this.destinationDeleteConfirm) this.destinationDeleteConfirm.hidden = true
  }

  /** Cancel an open inline delete confirmation and return focus to Delete. Returns true if one was open. */
  cancelDeleteConfirm(): boolean {
    if (!this.confirmingDelete) return false
    this.resetDeleteConfirm()
    if (this.destinationDelete && !this.destinationDelete.hidden) {
      this.destinationDelete.focus({ preventScroll: true })
    }
    return true
  }

  private revealPane(): void {
    const pane = this.element
    if (typeof pane.animate !== 'function') return
    this.clearReveal()
    const strip = hudDissolveStrip(this.shell(), 'vertical')
    const handle = dissolveElement(pane, {
      mode: 'vertical',
      show: true,
      strip,
      duration: VERTICAL_DISSOLVE_OPEN_MS,
      onFinish: () => {
        if (this.fade === handle) this.fade = undefined
      },
    })
    this.fade = handle
  }

  private clearReveal(): void {
    this.fade?.cancel()
    this.fade = undefined
  }

  /** Hold the first reveal undrawn while `holdReveal` (the galaxy) says the selected globe is in the way. */
  private holdReveal(holdReveal: (release: () => void) => boolean): boolean {
    const token = {}
    this.heldReveal = token
    this.element.style.setProperty('opacity', '0')
    this.element.classList.add('is-reveal-held')
    if (holdReveal(() => this.releaseHeldReveal(token))) return true
    this.endHold()
    return false
  }
  private endHold(): void {
    this.heldReveal = undefined
    this.element.style.removeProperty('opacity')
    this.element.classList.remove('is-reveal-held')
  }
  /** The galaxy's release: the normal reveal starts now. A stale token (closed, switched) does nothing. */
  private releaseHeldReveal(token: object): void {
    if (this.heldReveal !== token) return
    this.endHold()
    if (this.open && this.canDissolve()) this.revealPane()
  }
  /** Keyboard or assistive input on a held card: show it whole now; withhold an activation it could not see. */
  private heldInput(event: Pick<Event, 'preventDefault' | 'stopPropagation'>, activates: boolean): void {
    if (!this.heldReveal) return
    if (activates) { event.preventDefault(); event.stopPropagation() }
    this.endHold()
  }

  private clearFade(): void {
    if (this.heldReveal) this.endHold()
    this.clearReveal()
    this.retireFade?.cancel()
    this.retireFade = undefined
    this.retiring?.remove()
    this.retiring = undefined
  }

  private retirePane(): void {
    const canAnimate = this.open && this.canDissolve()
    const style = canAnimate && typeof getComputedStyle === 'function' ? getComputedStyle(this.element) : undefined
    const opacity = style ? Number(style.opacity) : (canAnimate ? 1 : 0)
    const midProgress = this.fade ? this.fade.progress() : 0
    const wasMidOpen = Boolean(this.fade && midProgress > 0.02 && midProgress < 0.96)
    this.clearFade()
    if (!canAnimate || !(opacity > 0) || typeof this.element.cloneNode !== 'function') return
    // Keep the outgoing pane at its old anchor with its scroll position and palette, dissolving out vertically (#1697).
    const pane = this.element.cloneNode(true) as HTMLElement
    pane.querySelectorAll?.('.hud-dissolve-sparks').forEach(node => node.remove?.())
    pane.classList.remove('biome-banner')
    pane.classList.add('is-retiring')
    if (pane.dataset) delete pane.dataset.hudDissolve
    pane.inert = true
    pane.setAttribute('aria-hidden', 'true')
    pane.removeAttribute('aria-labelledby')
    for (const item of pane.querySelectorAll('[id]')) item.removeAttribute('id')
    this.element.before(pane)
    const scroll = [
      ['.biome-pane-content', this.scrollBody],
      ['.biome-banner-facts', this.facts.parentElement!],
      ['.biome-banner-scroll', this.scroller],
    ] as const
    for (const [selector, source] of scroll) {
      const copy = pane.querySelector<HTMLElement>(selector)
      if (copy) copy.scrollTop = source.scrollTop
    }
    this.retiring = pane
    const strip = hudDissolveStrip(this.shell(), 'vertical')
    const handle = dissolveElement(pane, {
      mode: 'vertical',
      show: false,
      strip,
      duration: VERTICAL_DISSOLVE_CLOSE_MS,
      fromProgress: wasMidOpen ? Math.max(0, Math.min(1, 1 - midProgress)) : undefined,
      onFinish: () => {
        if (this.retiring !== pane) return
        pane.remove()
        this.retiring = undefined
        this.retireFade = undefined
      },
    })
    this.retireFade = handle
  }

  showEntryNotice(room: string, message: string): boolean {
    if (!this.open || !this.landscapeRail.matches) return false
    this.entryNotice = { room, message }
    this.revealEntryNotice = true
    this.queueRender()
    return true
  }

  private clearEntryNotice(): void {
    this.entryNotice = undefined
    this.revealEntryNotice = false
    this.entryStatus.textContent = ''
    this.dismissEntryStatus.hidden = true
  }

  close(restoreFocus = true, animateClose = restoreFocus): void {
    if (!this.open) return
    const opener = this.opener
    if (animateClose) this.retirePane()
    else this.clearFade()
    this.element.hidden = true
    this.element.classList?.remove('is-shown')
    this.element.classList?.remove('is-destination')
    this.mode = 'directory'
    this.destination = undefined
    this.recipe = undefined
    this.opener = undefined
    this.resetDeleteConfirm()
    if (this.destinationActions) this.destinationActions.hidden = true
    if (this.destinationEnter) {
      this.destinationEnter.hidden = true
      this.destinationEnter.classList?.remove('pc-enter')
    }
    if (this.destinationDelete) this.destinationDelete.hidden = true
    if (this.destinationNote) {
      this.destinationNote.hidden = true
      this.destinationNote.textContent = ''
    }
    this.resetDirectory()
    this.options.close()
    if (restoreFocus && opener?.isConnected && !opener.closest('[hidden], [inert]')) opener.focus({ preventScroll: true })
  }

  private clearInput(): void {
    this.pointers.clear()
    this.spaceHeld = false
  }

  private clearEmptyHint(): void {
    clearTimeout(this.emptyExpiry)
    this.emptyExpiry = undefined
    this.emptyUntil = 0
    this.emptyHint.hidden = true
  }

  private resetDirectory(): void {
    this.request?.abort()
    this.request = undefined
    this.clearEmptyHint()
    this.cancelAvailability()
    clearTimeout(this.refresh)
    this.refresh = undefined
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.clearInput()
    this.rows = []
    this.byRoom.clear()
    this.availableUntil.clear()
    this.visibleRooms.clear()
    this.roomObserver.disconnect()
    this.controls.clear()
    this.cursor = null
    this.extended = this.hasPage = this.failed = false
    this.nextFocus = undefined
    this.list.replaceChildren()
    this.clearEntryNotice()
    this.scroller.scrollTop = 0
    this.render()
  }

  private async load(cursor: string | null): Promise<void> {
    const recipe = this.recipe
    if (!recipe || this.request || document.hidden) return
    this.clearEmptyHint()
    clearTimeout(this.refresh)
    this.refresh = undefined
    this.cancelAvailability()
    const request = this.request = new AbortController()
    this.failed = false
    this.queueRender()
    let append = cursor !== null
    let priorRooms: string[] = []
    try {
      const page = await fetchRecommendedPublicRooms(recipe, cursor, request.signal).catch(error => {
        if (cursor === null || !(error instanceof PublicDirectoryCursorExpired)) throw error
        append = false
        return fetchRecommendedPublicRooms(recipe, null, request.signal)
      })
      if (request !== this.request) return
      if (append && this.rows.length <= PUBLIC_ROOM_PAGE_SIZE) priorRooms = this.rows.map(row => row.room)
      else this.availableUntil.clear()
      if (append && (document.activeElement === this.more || document.activeElement === this.retry)) {
        this.nextFocus = page.rows.find(row => row.players > 0 && rankedRoomJoinable(row) && !this.byRoom.has(row.room))?.room
      }
      this.rows = mergeRankedPublicRooms(append ? this.rows : [], page.rows)
      this.byRoom = new Map(this.rows.map(row => [row.room, row]))
      for (const row of page.rows) this.availableUntil.set(row.room, page.generatedAt + PUBLIC_ROOM_AVAILABILITY_TTL_MS)
      this.cursor = page.nextCursor
      this.extended = append
      this.hasPage = true
      // Only a complete first page can establish a biome-wide empty directory.
      if (!append && page.total === 0 && page.rows.length === 0 && page.nextCursor === null) {
        this.emptyUntil = page.generatedAt + page.ttlMs
        this.emptyExpiry = setTimeout(() => this.clearEmptyHint(), Math.max(0, this.emptyUntil - Date.now()))
      }
    } catch {
      if (request === this.request) this.failed = true
    } finally {
      if (request === this.request) {
        this.request = undefined
        this.queueRender()
        if (append && this.hasPage) void this.refreshAvailability(priorRooms)
        this.scheduleRefresh()
      }
    }
  }

  private cancelAvailability(): void {
    this.availabilityRequest?.abort()
    this.availabilityRequest = undefined
    clearTimeout(this.visibleRefresh)
    this.visibleRefresh = undefined
  }

  private scheduleRefresh(): void {
    if (this.refresh !== undefined || !this.open || document.hidden) return
    this.refresh = setTimeout(() => {
      this.refresh = undefined
      // Keep the cursor and loaded rows while the player reads the extended list.
      if (this.extended) {
        void this.refreshAvailability()
        this.scheduleRefresh()
      } else void this.load(null)
    }, REFRESH_MS)
  }

  private focusedRoom(): string | undefined {
    const button = document.activeElement
    return button instanceof HTMLButtonElement && this.list.contains(button) ? button.dataset.room : undefined
  }

  private roomFresh(room: string): boolean {
    return (this.availableUntil.get(room) ?? 0) > Date.now()
  }

  private queueVisibleRefresh(): void {
    this.queueRender()
    if (this.visibleRefresh !== undefined || this.request || this.availabilityRequest || !this.open || document.hidden) return
    const focused = this.focusedRoom()
    if ((!focused || this.roomFresh(focused)) && ![...this.visibleRooms].some(room => !this.roomFresh(room))) return
    this.visibleRefresh = setTimeout(() => {
      this.visibleRefresh = undefined
      void this.refreshAvailability()
    }, Math.max(0, MIN_SCROLL_REFRESH_MS - (Date.now() - this.lastAvailabilityRequest)))
  }

  private async refreshAvailability(previous: string[] = []): Promise<void> {
    const recipe = this.recipe
    if (!recipe || !this.open || document.hidden || this.request || this.availabilityRequest) return
    const rooms = publicRoomRefreshTargets(this.focusedRoom(), this.visibleRooms, previous).filter(room => this.byRoom.has(room))
    if (!rooms.length) return
    const request = this.availabilityRequest = new AbortController()
    this.lastAvailabilityRequest = Date.now()
    let applied = false
    try {
      const batch = await fetchPublicRoomAvailability(recipe, rooms, request.signal)
      if (this.availabilityRequest !== request) return
      this.rows = applyPublicRoomAvailability(this.rows, batch)
      this.byRoom = new Map(this.rows.map(row => [row.room, row]))
      for (const address of batch.addresses) {
        const room = exactPublicRoom(address)
        if (room && !this.byRoom.has(room)) this.availableUntil.delete(room)
      }
      for (const row of batch.rows) this.availableUntil.set(row.room, batch.generatedAt + batch.ttlMs)
      applied = true
    } catch {
      // Preserve the last known rows. Expired rows cannot be entered on this snapshot.
    } finally {
      if (this.availabilityRequest === request) {
        this.availabilityRequest = undefined
        this.queueRender()
        if (applied) this.queueVisibleRefresh()
      }
    }
  }

  private queueRender(): void {
    if (this.frame || !this.open) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      if (!this.pointers.size && !this.spaceHeld) this.render()
    })
  }

  private makeControl(room: string): RoomControl {
    const item = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'pc-enter biome-banner-room'
    button.dataset.room = room
    button.innerHTML = '<span><strong></strong><small></small></span><span class="biome-banner-seats"></span>'
    button.onclick = () => {
      // A refresh may arrive between press and release. Resolve the pressed room, never its row index.
      const current = this.byRoom.get(room)
      if (current && rankedRoomJoinable(current)) {
        if (!this.roomFresh(room)) {
          this.queueVisibleRefresh()
          return
        }
        this.clearEntryNotice()
        this.options.enter(current)
      }
    }
    item.append(button)
    return { item, button, name: button.querySelector('strong')!, occupancy: button.querySelector('small')!, seats: button.querySelector('.biome-banner-seats')! }
  }

  nameMeet(): void {
    if (this.recipe && !this.meet.hidden) this.meet.querySelector('small')!.textContent = this.options.meetName?.(this.recipe, this.rows) ?? ''
  }

  private render(): void {
    if (this.mode === 'destination') return
    this.nameMeet()
    const active = document.activeElement
    const focused = active instanceof HTMLButtonElement && this.list.contains(active) ? active : undefined
    const focusedRoom = focused?.dataset.room
    const scrollBox = this.landscapeRail.matches ? this.scrollBody : this.scroller
    const oldTop = scrollBox.scrollTop
    const boxTop = scrollBox.getBoundingClientRect().top
    const anchors: { id: string; delta: number }[] = []
    if (oldTop > 0) {
      for (const id of this.visibleRooms) {
        const control = this.controls.get(id)
        const row = this.byRoom.get(id)
        if (!control || !row) continue
        const wasJoinable = !control.button.disabled
        if (wasJoinable !== rankedRoomJoinable(row)) continue
        const bounds = control.item.getBoundingClientRect()
        if (bounds.bottom > boxTop) anchors.push({ id, delta: bounds.top - boxTop })
      }
    }
    const anchor = anchors.sort((a, b) => a.delta - b.delta)[0]
    let before = this.list.firstElementChild
    const ordered = new Map<string, RoomControl>()
    for (const room of this.rows) {
      const control = this.controls.get(room.room) ?? this.makeControl(room.room)
      const joinable = rankedRoomJoinable(room)
      control.button.disabled = !joinable
      const fresh = this.roomFresh(room.room)
      control.button.setAttribute('aria-disabled', String(!joinable || !fresh))
      control.name.textContent = this.options.name(room)
      control.occupancy.textContent = room.active > 0 ? activePlayersLabel(room.active) : `${formatInt(room.players)} paused`
      control.seats.textContent = !fresh ? 'Checking seats' : joinable ? `${formatInt(room.availableSeats)} open` : room.availableSeats < 1 ? 'Full' : 'Unavailable'
      if (control.item !== before) this.list.insertBefore(control.item, before)
      if (!this.controls.has(room.room)) this.roomObserver.observe(control.button)
      before = control.item.nextElementSibling
      ordered.set(room.room, control)
    }
    for (const [id, control] of this.controls) {
      if (ordered.has(id)) continue
      this.roomObserver.unobserve(control.button)
      this.visibleRooms.delete(id)
      control.item.remove()
    }
    this.controls.clear()
    for (const [id, control] of ordered) this.controls.set(id, control)
    const hasRows = this.rows.length > 0
    this.emptyHint.hidden = hasRows || Date.now() >= this.emptyUntil
    this.worldsTitle.hidden = !hasRows
    this.more.hidden = this.cursor === null || this.failed
    this.scroller.hidden = !hasRows && this.more.hidden
    this.more.textContent = this.request ? 'Loading worlds…' : 'More worlds'
    this.more.setAttribute('aria-disabled', String(!!this.request))
    this.status.textContent = this.failed ? 'Offline · solo play available' : !this.hasPage && this.request ? 'Finding public worlds…' : ''
    this.retry.hidden = !this.failed
    const anchorItem = anchor && this.controls.get(anchor.id)?.item
    if (anchor && anchorItem) {
      scrollBox.scrollTop += anchorItem.getBoundingClientRect().top - scrollBox.getBoundingClientRect().top - anchor.delta
    } else scrollBox.scrollTop = oldTop
    const nextButton = this.nextFocus ? this.controls.get(this.nextFocus)?.button : undefined
    this.nextFocus = undefined
    if (active === this.more || active === this.retry) {
      if (nextButton && !nextButton.disabled) {
        nextButton.focus({ preventScroll: true })
        nextButton.scrollIntoView({ block: 'nearest' })
      } else {
        const fallback = this.newWorld.hidden ? this.meet : this.newWorld
        const action = this.failed ? this.retry : this.more.hidden ? fallback : this.more
        if (action !== active) action.focus({ preventScroll: action === fallback })
      }
    } else if (focusedRoom) {
      const button = this.controls.get(focusedRoom)?.button
      const focus = button && !button.disabled ? button : this.newWorld.hidden ? this.meet : this.newWorld
      if (focus !== document.activeElement) focus.focus({ preventScroll: true })
    }
    if (this.revealEntryNotice && this.entryNotice) {
      this.revealEntryNotice = false
      const { message } = this.entryNotice
      if (this.entryStatus.textContent !== message) this.entryStatus.textContent = message
      this.dismissEntryStatus.hidden = false
      if (this.landscapeRail.matches) this.entryStatus.parentElement?.scrollIntoView({ block: 'nearest' })
    }
  }
}
