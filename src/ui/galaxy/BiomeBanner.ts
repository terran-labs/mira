import type { RecipeId } from '../../../shared/recipes'
import type { PublicRoomRow } from '../../../shared/publicRooms'
import { planetCardById } from '../../world/planetFacts'
import { CARD_CLOSE } from '../cardClose'
import { formatInt } from '../formatNumber'
import { activePlayersLabel } from './presence'
import { fetchRecommendedPublicRooms, mergeRankedPublicRooms, PublicDirectoryCursorExpired, rankedRoomJoinable, type RankedPublicRoom } from './publicDirectory'
import './biome-banner.css'

export interface BiomeBannerOptions {
  name(row: PublicRoomRow): string
  enter(row: PublicRoomRow): void
  newWorld(recipe: RecipeId): void
  close(): void
}

interface RoomControl {
  item: HTMLLIElement
  button: HTMLButtonElement
  name: HTMLElement
  occupancy: HTMLElement
  seats: HTMLElement
}

/** The non-modal world picker. Shell owns the selected biome and both entry actions. */
export class BiomeBanner {
  readonly element = document.createElement('aside')
  private readonly title: HTMLElement
  private readonly facts: HTMLElement
  private readonly story: HTMLElement
  private readonly worldsTitle: HTMLElement
  private readonly newWorld: HTMLButtonElement
  private readonly suggestion: HTMLElement
  private readonly scroller: HTMLElement
  private readonly list: HTMLElement
  private readonly status: HTMLElement
  private readonly entryStatus: HTMLElement
  private readonly dismissEntryStatus: HTMLButtonElement
  private readonly landscapeRail = matchMedia('(orientation: landscape) and (max-height: 480px) and (max-width: 900px), (orientation: landscape) and (max-height: 480px) and (max-width: 1024px) and (pointer: coarse)')
  private entryNotice?: { room: string; message: string }
  private revealEntryNotice = false
  private readonly more: HTMLButtonElement
  private readonly controls = new Map<string, RoomControl>()
  private readonly pointers = new Set<number>()
  private spaceHeld = false
  private frame = 0
  private request?: AbortController
  private refresh?: ReturnType<typeof setTimeout>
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
    banner.className = 'biome-banner modal-card wi-glass'
    banner.hidden = true
    banner.setAttribute('aria-labelledby', 'biome-banner-title')
    banner.innerHTML = `<button type="button" class="card-close" aria-label="Close biome details">${CARD_CLOSE}</button>
      <section class="biome-banner-facts">
        <h2 id="biome-banner-title"></h2>
        <dl></dl>
        <p></p>
      </section>
      <section class="biome-banner-worlds" aria-label="Worlds">
        <button type="button" class="panel-action biome-banner-new"><span aria-hidden="true">+</span><span><strong>New World for Me</strong><small></small></span></button>
        <header data-scroll-header-rule hidden><h3>Worlds</h3></header>
        <div class="biome-banner-scroll" data-scroll-header-body hidden>
          <ul></ul>
          <button type="button" class="panel-action biome-banner-more" hidden>More worlds</button>
        </div>
        <p class="biome-banner-status" role="status"></p>
        <div class="biome-banner-entry-notice">
          <p role="status"></p>
          <button type="button" class="panel-action" aria-label="Dismiss world notice" hidden>Dismiss</button>
        </div>
      </section>`
    this.title = banner.querySelector('#biome-banner-title')!
    this.facts = banner.querySelector('dl')!
    this.story = banner.querySelector('.biome-banner-facts p')!
    this.worldsTitle = banner.querySelector('[data-scroll-header-rule]')!
    this.newWorld = banner.querySelector('.biome-banner-new')!
    this.suggestion = this.newWorld.querySelector('small')!
    this.scroller = banner.querySelector('.biome-banner-scroll')!
    this.list = this.scroller.querySelector('ul')!
    this.status = banner.querySelector('.biome-banner-status')!
    this.entryStatus = banner.querySelector('.biome-banner-entry-notice p')!
    this.dismissEntryStatus = banner.querySelector('.biome-banner-entry-notice button')!
    this.more = banner.querySelector('.biome-banner-more')!
    const listeners = { signal }
    banner.querySelector('.card-close')!.addEventListener('click', () => this.close(), listeners)
    this.dismissEntryStatus.addEventListener('click', () => {
      const button = this.entryNotice && this.controls.get(this.entryNotice.room)?.button
      this.clearEntryNotice()
      const target = button && !button.disabled ? button : this.newWorld
      target.focus()
    }, listeners)
    banner.addEventListener('keydown', event => {
      // Opening with Enter can focus the first action while that same key is still held.
      if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
    }, listeners)
    this.newWorld.addEventListener('click', () => { if (this.recipe) options.newWorld(this.recipe) }, listeners)
    this.more.addEventListener('click', () => {
      if (this.request) return
      void this.load(this.cursor)
    }, listeners)
    banner.addEventListener('pointerdown', event => this.pointers.add(event.pointerId), listeners)
    const release = (event: PointerEvent) => {
      if (this.pointers.delete(event.pointerId)) this.queueRender()
    }
    addEventListener('pointerup', release, { signal, capture: true })
    addEventListener('pointercancel', release, { signal, capture: true })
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
      if (document.hidden) this.clearInput()
      else if (this.open && !this.extended && !this.request) void this.load(null)
    }, listeners)
    signal.addEventListener('abort', () => this.close(false), { once: true })
    host.append(banner)
  }

  get open(): boolean { return !this.element.hidden }

  show(recipe: RecipeId, opener?: HTMLElement, suggestedName?: string): void {
    this.suggestion.textContent = suggestedName ?? ''
    if (this.open && this.recipe === recipe) {
      this.opener = opener ?? this.opener
      return
    }
    this.resetDirectory()
    this.recipe = recipe
    this.opener = opener
    const card = planetCardById(recipe)
    this.title.textContent = card?.name ?? recipe
    this.story.textContent = card?.history ?? ''
    this.facts.replaceChildren()
    for (const key of ['gravity', 'day'] as const) {
      const fact = card?.facts.find(fact => fact.key === key)
      if (!fact) continue
      const item = document.createElement('div')
      const label = document.createElement('dt'), value = document.createElement('dd')
      label.textContent = fact.label
      value.textContent = key === 'gravity'
        ? fact.value.split(' · ').map(measurement => measurement.replaceAll(' ', '\u00a0')).join('\u00a0· ')
        : fact.value
      item.append(label, value)
      this.facts.append(item)
    }
    this.element.hidden = false
    this.newWorld.focus({ preventScroll: true })
    void this.load(null)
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

  close(restoreFocus = true): void {
    if (!this.open) return
    const opener = this.opener
    this.element.hidden = true
    this.recipe = undefined
    this.opener = undefined
    this.resetDirectory()
    this.options.close()
    if (restoreFocus && opener?.isConnected && !opener.closest('[hidden], [inert]')) opener.focus({ preventScroll: true })
  }

  private clearInput(): void {
    this.pointers.clear()
    this.spaceHeld = false
  }

  private resetDirectory(): void {
    this.request?.abort()
    this.request = undefined
    clearTimeout(this.refresh)
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.clearInput()
    this.rows = []
    this.byRoom.clear()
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
    clearTimeout(this.refresh)
    const request = this.request = new AbortController()
    this.failed = false
    this.queueRender()
    let append = cursor !== null
    try {
      const page = await fetchRecommendedPublicRooms(recipe, cursor, request.signal).catch(error => {
        if (cursor === null || !(error instanceof PublicDirectoryCursorExpired)) throw error
        append = false
        return fetchRecommendedPublicRooms(recipe, null, request.signal)
      })
      if (request !== this.request) return
      if (append && document.activeElement === this.more) {
        this.nextFocus = page.rows.find(row => row.players > 0 && rankedRoomJoinable(row) && !this.byRoom.has(row.room))?.room
      }
      this.rows = mergeRankedPublicRooms(append ? this.rows : [], page.rows)
      this.byRoom = new Map(this.rows.map(row => [row.room, row]))
      this.cursor = page.nextCursor
      this.extended = append
      this.hasPage = true
    } catch {
      if (request === this.request) this.failed = true
    } finally {
      if (request === this.request) {
        this.request = undefined
        this.queueRender()
        // Keep the first page current. Continuing a ranked snapshot uses its cursor so
        // background refreshes never replace the worlds a player deliberately paged to.
        if (!this.extended && !document.hidden) this.refresh = setTimeout(() => { void this.load(null) }, 20_000)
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
    button.className = 'panel-action biome-banner-room'
    button.dataset.room = room
    button.innerHTML = '<span><strong></strong><small></small></span><span class="biome-banner-seats"></span>'
    button.onclick = () => {
      // A refresh may arrive between press and release. Resolve the pressed room, never its row index.
      const current = this.byRoom.get(room)
      if (current && rankedRoomJoinable(current)) {
        this.clearEntryNotice()
        this.options.enter(current)
      }
    }
    item.append(button)
    return { item, button, name: button.querySelector('strong')!, occupancy: button.querySelector('small')!, seats: button.querySelector('.biome-banner-seats')! }
  }

  private render(): void {
    const active = document.activeElement
    const focused = active instanceof HTMLButtonElement && this.list.contains(active) ? active : undefined
    const focusedRoom = focused?.dataset.room
    const oldTop = this.scroller.scrollTop
    const visibleAnchor = oldTop > 0 ? [...this.controls.values()].find(control =>
      control.item.offsetTop + control.item.offsetHeight > oldTop) : undefined
    const anchorDelta = visibleAnchor ? visibleAnchor.item.offsetTop - oldTop : 0
    let before = this.list.firstElementChild
    const ordered = new Map<string, RoomControl>()
    for (const room of this.rows) {
      const control = this.controls.get(room.room) ?? this.makeControl(room.room)
      const joinable = rankedRoomJoinable(room)
      control.button.disabled = !joinable
      control.name.textContent = this.options.name(room)
      control.occupancy.textContent = room.active > 0 ? activePlayersLabel(room.active) : `${formatInt(room.players)} paused`
      control.seats.textContent = joinable ? `${formatInt(room.availableSeats)} open` : room.availableSeats < 1 ? 'Full' : 'Unavailable'
      if (control.item !== before) this.list.insertBefore(control.item, before)
      before = control.item.nextElementSibling
      ordered.set(room.room, control)
    }
    for (const [id, control] of this.controls) if (!ordered.has(id)) control.item.remove()
    this.controls.clear()
    for (const [id, control] of ordered) this.controls.set(id, control)
    const hasRows = this.rows.length > 0
    this.worldsTitle.hidden = !hasRows
    this.scroller.hidden = !hasRows && this.cursor === null && !this.failed
    this.more.hidden = this.cursor === null && !this.failed
    this.more.textContent = this.failed ? 'Try again' : this.request ? 'Loading worlds…' : 'More worlds'
    this.more.setAttribute('aria-disabled', String(!!this.request))
    this.status.textContent = this.failed ? 'Could not refresh public worlds.' : !this.hasPage && this.request ? 'Finding public worlds…' : ''
    const scrollAnchor = visibleAnchor?.button.dataset.room
    const replacement = scrollAnchor ? this.controls.get(scrollAnchor) : undefined
    this.scroller.scrollTop = replacement ? replacement.item.offsetTop - anchorDelta : oldTop
    const nextButton = this.nextFocus ? this.controls.get(this.nextFocus)?.button : undefined
    this.nextFocus = undefined
    if (active === this.more && nextButton && !nextButton.disabled) {
      nextButton.focus({ preventScroll: true })
      nextButton.scrollIntoView({ block: 'nearest' })
    } else if (focusedRoom || active === this.more && this.more.hidden) {
      const button = focusedRoom ? this.controls.get(focusedRoom)?.button : undefined
      const focus = button && !button.disabled ? button : this.newWorld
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
