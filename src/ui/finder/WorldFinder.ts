/**
 * "In this world" (#1155, #1706): browse stylized category rows with procedural SVG silhouettes
 * in place of the sidebar cards, or embed the exact same browser below Help & Controls in Search
 * Mira. Typing switches to live world matches alongside filtered settings. Picking a row guides
 * the player there.
 */
import { FIND_CHIPS, asksCreature, asksWayOut, isBelow, offsetTo, toGo, whereWord, type FindGroup, type WorldFind } from '../../world/guide/worldIndex'
import { ACCORDION_ARROW } from '../accordionArrow'
import { setLiveText } from '../liveText'
import { botMark } from '../playerMarks'
import { distanceText } from '../units'
import { CATEGORY_ART, FIND_ROW_ICONS, GUIDE_DART, finderGlyph } from './worldFinderArt'
import './world-finder.css'

export { GUIDE_DART }

export interface FinderSource {
  /** What answers to `query`, or a whole category, nearest first. */
  find(query: string, groups?: readonly FindGroup[]): WorldFind[]
  /** Where the player is, or null outside a world. */
  from(): { x: number; y: number; z: number } | null
  size(): number
  /** The camera's heading, which the rows' arrows turn against. */
  heading(): number
  pinned(): WorldFind | null
  isPinned(find: WorldFind): boolean
  pick(find: WorldFind): void
  /** Bring a listed animal's place up to date. */
  follow(find: WorldFind): void
}

/** Screen turn, in degrees, of an arrow toward a world offset for a camera facing `heading`. */
export function dartTurn(dx: number, dz: number, heading: number): number {
  const turn = Math.atan2(dx, -dz) + heading
  return Math.round(Math.atan2(Math.sin(turn), Math.cos(turn)) * 180 / Math.PI)
}

/** The same, or straight down the screen for a place below. */
export const guideTurn = (below: boolean, dx: number, dz: number, heading: number): number => below ? 180 : dartTurn(dx, dz, heading)

/** Seconds between the rows' distance updates. */
const REFRESH = 0.25

interface Row {
  find: WorldFind
  activity?: HTMLElement
  button: HTMLButtonElement
  where: HTMLElement
  dart: HTMLElement
  turn: number
  below: boolean
}

interface CategorySlot {
  readonly id: string
  readonly label: string
  readonly groups: readonly FindGroup[]
  readonly item: HTMLElement
  readonly button: HTMLButtonElement
  readonly sub: HTMLElement
  readonly count: HTMLElement
  readonly results: HTMLElement
  readonly note: HTMLParagraphElement
  readonly list: HTMLElement
}

export interface BrowserOptions {
  /** Called whenever a place row is picked (rail blurs; Search Mira closes). */
  onPick?(find: WorldFind): void
  /** Called on ArrowUp from the first row so focus can return to the search input. */
  onFocusInput?(): void
  /** Called when the active category changes or total counts refresh. */
  onStateChange?(summary: string): void
}

/**
 * Shared "In this world" browser (#1706): renders stylized full-width SVG silhouette category
 * rows with inline expandable result trays, an optional pinned waypoint strip, and direct query
 * results. Mounted in both the right rail (`WorldFinder`) and `Search Mira` (`LobbySpotlight`).
 */
export class WorldFinderBrowser {
  readonly element = document.createElement('div')
  private readonly pinnedWrap = document.createElement('div')
  private readonly categories = document.createElement('div')
  private readonly list = document.createElement('div')
  private readonly note = document.createElement('p')
  private readonly slots: CategorySlot[] = []
  private rows: Row[] = []
  private pinnedRow: Row | null = null
  private chip = ''
  private query = ''
  private wayOutShown = false
  private since = 0

  constructor(
    private readonly source: FinderSource,
    private readonly options: BrowserOptions,
    signal: AbortSignal,
  ) {
    this.element.className = 'finder-browser'
    this.pinnedWrap.className = 'finder-pinned'
    this.pinnedWrap.hidden = true

    this.categories.className = 'finder-categories'
    this.categories.setAttribute('role', 'group')
    this.categories.setAttribute('aria-label', 'Find by kind')

    for (const { id, label, groups } of FIND_CHIPS) {
      const art = CATEGORY_ART[id] ?? CATEGORY_ART.peaks
      const item = document.createElement('div')
      item.className = 'finder-cat-item'
      item.dataset.category = id
      item.style.setProperty('--cat-accent', art.accent)

      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'finder-cat'
      button.dataset.chip = id
      button.setAttribute('aria-label', label)
      button.setAttribute('aria-pressed', 'false')
      button.setAttribute('aria-expanded', 'false')
      button.innerHTML = `<span class="finder-art" aria-hidden="true">${art.svg}</span>`
        + `<span class="finder-cat-copy" aria-hidden="true"><span class="finder-cat-title"></span><small class="finder-cat-sub"></small></span>`
        + `<span class="finder-cat-end" aria-hidden="true"><span class="finder-cat-count"></span>${ACCORDION_ARROW}</span>`
      button.querySelector('.finder-cat-title')!.textContent = label

      const results = document.createElement('div')
      results.className = 'finder-cat-results'
      results.hidden = true
      const list = document.createElement('div')
      list.className = 'finder-list'
      const note = document.createElement('p')
      note.className = 'finder-note'
      note.setAttribute('role', 'status')
      note.hidden = true
      results.append(list, note)

      button.addEventListener('click', () => {
        this.chip = this.chip === id ? '' : id
        this.refresh(this.query)
      }, { signal })

      item.append(button, results)
      this.categories.append(item)
      this.slots.push({
        id,
        label,
        groups,
        item,
        button,
        sub: button.querySelector<HTMLElement>('.finder-cat-sub')!,
        count: button.querySelector<HTMLElement>('.finder-cat-count')!,
        results,
        note,
        list,
      })
    }

    this.list.className = 'finder-list finder-query-list'
    this.list.hidden = true
    this.note.className = 'finder-note'
    this.note.setAttribute('role', 'status')
    this.note.hidden = true

    this.element.append(this.pinnedWrap, this.categories, this.list, this.note)

    this.element.addEventListener('keydown', event => {
      const at = this.rows.findIndex(row => row.button === document.activeElement)
      if (at < 0 || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'ArrowUp' && at === 0) this.options.onFocusInput?.()
      else this.rows[Math.min(this.rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1))].button.focus()
    }, { signal })
  }

  get rowCount(): number { return this.rows.length }
  get activeCategory(): string { return this.chip }

  focusFirstRow(): void { this.rows[0]?.button.focus() }
  pickFirstRow(): void { if (this.rows[0]) this.pick(this.rows[0].find) }
  clearCategory(): void { this.chip = '' }

  private pick(find: WorldFind): void {
    this.source.pick(find)
    const active = document.activeElement
    if (active instanceof HTMLElement && this.element.contains(active)) active.blur()
    this.options.onPick?.(find)
    this.sync()
  }

  /** Recompute categories, nearest highlights, and visible result rows. Returns true if anything should be shown. */
  refresh(query = ''): { hasContent: boolean; summary: string } {
    this.query = query
    if (query) this.chip = ''
    const from = this.source.from()
    if (!from) {
      this.rows = []
      this.pinnedRow = null
      this.pinnedWrap.hidden = true
      this.pinnedWrap.replaceChildren()
      this.categories.hidden = true
      this.list.hidden = true
      this.list.replaceChildren()
      this.note.hidden = true
      this.options.onStateChange?.('')
      return { hasContent: false, summary: '' }
    }

    const size = this.source.size()
    const browsing = query === ''
    const exitFinds = this.source.find('', ['exit'])
    this.wayOutShown = exitFinds.length > 0

    if (browsing) {
      this.list.hidden = true
      this.list.replaceChildren()
      this.note.hidden = true
      setLiveText(this.note, '')
      this.categories.hidden = false

      const pinned = this.source.pinned()
      if (pinned) {
        this.pinnedRow = this.makeRow(pinned, true)
        this.pinnedWrap.replaceChildren(this.pinnedRow.button)
        this.pinnedWrap.hidden = false
      } else {
        this.pinnedRow = null
        this.pinnedWrap.replaceChildren()
        this.pinnedWrap.hidden = true
      }

      const held = this.rows.find(row => row.button === document.activeElement)?.find.id
      let activeRows: Row[] = []
      let total = 0
      let activeSummary = ''

      for (const slot of this.slots) {
        const finds = slot.id === 'exit' ? exitFinds : this.source.find('', slot.groups)
        const hidden = slot.id === 'exit' && !this.wayOutShown
        slot.item.hidden = hidden
        if (hidden && this.chip === slot.id) this.chip = ''
        const selected = !hidden && this.chip === slot.id
        slot.item.classList.toggle('is-open', selected)
        slot.item.classList.toggle('is-empty', finds.length === 0)
        slot.button.setAttribute('aria-pressed', String(selected))
        slot.button.setAttribute('aria-expanded', String(selected))
        setLiveText(slot.count, finds.length ? String(finds.length) : '0')
        if (!hidden) total += finds.length

        const art = CATEGORY_ART[slot.id] ?? CATEGORY_ART.peaks
        if (finds.length > 0) {
          const nearest = finds[0]
          const to = offsetTo(from, nearest, size)
          const rise = nearest.y - from.y
          const dist = distanceText(toGo(nearest, to.distance, rise))
          const dir = whereWord(isBelow(nearest, to.distance, rise), to.x, to.z)
          setLiveText(slot.sub, `${nearest.name} · ${dist} ${dir}`)
        } else {
          setLiveText(slot.sub, art.emptySubtitle)
        }

        if (selected) {
          slot.results.hidden = false
          activeRows = finds.map(find => this.makeRow(find, false))
          slot.list.replaceChildren(...activeRows.map(row => row.button))
          slot.list.hidden = activeRows.length === 0
          const emptyNote = activeRows.length === 0 ? `No ${slot.label.toLowerCase()} here right now.` : ''
          slot.note.hidden = !emptyNote
          setLiveText(slot.note, emptyNote)
          activeSummary = `${finds.length} ${slot.label.toLowerCase()}`
        } else {
          slot.results.hidden = true
          slot.list.replaceChildren()
          slot.note.hidden = true
        }
      }

      this.rows = activeRows
      this.sync()
      if (held) this.rows.find(row => row.find.id === held)?.button.focus()
      const summary = activeSummary || (total ? `${total} nearby` : '')
      this.options.onStateChange?.(summary)
      return { hasContent: true, summary }
    }

    // Direct text query mode
    this.categories.hidden = true
    this.pinnedWrap.hidden = true
    this.pinnedWrap.replaceChildren()
    this.pinnedRow = null
    for (const slot of this.slots) {
      slot.results.hidden = true
      slot.list.replaceChildren()
      slot.button.setAttribute('aria-pressed', 'false')
      slot.button.setAttribute('aria-expanded', 'false')
    }

    const finds = this.source.find(query)
    const noteText = !this.wayOutShown && asksWayOut(query) ? 'You are out in the open already.'
      : !finds.length && asksCreature(query) ? 'None of those here right now.' : ''
    const held = this.rows.find(row => row.button === document.activeElement)?.find.id
    this.rows = finds.map(find => this.makeRow(find, false))
    this.list.replaceChildren(...this.rows.map(row => row.button))
    this.list.hidden = this.rows.length === 0
    this.note.hidden = !noteText
    setLiveText(this.note, noteText)
    this.sync()
    if (held) this.rows.find(row => row.find.id === held)?.button.focus()
    const summary = finds.length ? `${finds.length} ${finds.length === 1 ? 'match' : 'matches'}` : ''
    this.options.onStateChange?.(summary)
    return { hasContent: finds.length > 0 || noteText !== '', summary }
  }

  private makeRow(find: WorldFind, isPinnedBanner: boolean): Row {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = isPinnedBanner ? 'finder-row finder-pinned-row' : 'finder-row'
    button.innerHTML = `${find.group === 'driver' ? '' : finderGlyph(FIND_ROW_ICONS[find.group], 'finder-icon')}<span class="finder-name"></span><span class="finder-where"></span>${finderGlyph(GUIDE_DART, 'finder-dart')}`
    if (find.group === 'driver') {
      const mark = botMark()
      mark.classList.add('finder-icon')
      button.prepend(mark)
    }
    const name = button.querySelector<HTMLElement>('.finder-name')!
    name.textContent = find.name
    const activity = find.activity ? document.createElement('small') : undefined
    if (isPinnedBanner) {
      const tag = document.createElement('small')
      tag.textContent = 'Guiding now · tap to clear'
      name.append(tag)
    } else if (activity) {
      name.append(activity)
    } else if (find.kind !== find.name && find.group !== 'creature') {
      const kind = document.createElement('small')
      kind.textContent = find.kind
      name.append(kind)
    }
    button.addEventListener('click', () => this.pick(find))
    return {
      find,
      button,
      activity: isPinnedBanner ? undefined : activity,
      where: button.querySelector<HTMLElement>('.finder-where')!,
      dart: button.querySelector<HTMLElement>('.finder-dart')!,
      turn: NaN,
      below: false,
    }
  }

  /** Distances, bearings and which row is being guided to. The order stays until the next search. */
  sync(): void {
    const from = this.source.from()
    if (!from) return
    const size = this.source.size()
    const heading = this.source.heading()
    const all = this.pinnedRow ? [this.pinnedRow, ...this.rows] : this.rows
    for (const row of all) {
      const { find } = row
      this.source.follow(find)
      if (row.activity && find.activity) setLiveText(row.activity, find.activity())
      const to = offsetTo(from, find, size)
      const rise = find.y - from.y
      row.below = isBelow(find, to.distance, rise, row.below)
      setLiveText(row.where, `${distanceText(toGo(find, to.distance, rise))} ${whereWord(row.below, to.x, to.z)}`)
      const turn = guideTurn(row.below, to.x, to.z, heading)
      if (turn !== row.turn) { row.turn = turn; row.dart.style.rotate = `${turn}deg` }
      const pressed = String(this.source.isPinned(find))
      if (row.button.getAttribute('aria-pressed') !== pressed) row.button.setAttribute('aria-pressed', pressed)
    }
  }

  tick(dt: number): void {
    this.since += dt
    if (this.since < REFRESH) return
    this.since = 0
    this.sync()
  }
}

export class WorldFinder {
  readonly element = document.createElement('section')
  readonly scroller = document.createElement('div')
  private readonly summary = document.createElement('span')
  private readonly browser: WorldFinderBrowser
  private query = ''
  private focused = false
  private pressed = false
  private touchActive = false
  private touchClearTimer: ReturnType<typeof setTimeout> | null = null
  private shown = false

  constructor(private readonly input: HTMLInputElement, private readonly source: FinderSource, signal: AbortSignal) {
    this.element.className = 'world-finder wi-glass'
    this.element.hidden = true
    this.element.setAttribute('aria-label', 'In this world')

    const head = document.createElement('header')
    head.className = 'finder-head'
    head.dataset.scrollHeaderRule = ''
    const title = document.createElement('h3')
    title.textContent = 'In this world'
    this.summary.className = 'finder-summary wi-sum'
    head.append(title, this.summary)

    this.scroller.className = 'finder-scroll'
    this.scroller.dataset.scrollHeaderBody = ''
    this.scroller.dataset.cardScroll = ''

    this.browser = new WorldFinderBrowser(
      source,
      {
        onFocusInput: () => input.focus(),
        onStateChange: text => setLiveText(this.summary, text),
      },
      signal,
    )
    this.scroller.append(this.browser.element)
    this.element.append(head, this.scroller)

    // Mouse press inside the card keeps the search field focused so the card does not close under it.
    // Touch presses are left un-prevented so native vertical scrolling works immediately.
    this.element.addEventListener('pointerdown', event => { if (event.pointerType !== 'touch') event.preventDefault() }, { signal })

    const clearTouchSoon = () => {
      if (this.touchClearTimer !== null) clearTimeout(this.touchClearTimer)
      this.touchClearTimer = setTimeout(() => {
        this.touchClearTimer = null
        this.touchActive = false
        this.pressed = false
      }, 120)
    }
    const holdTouch = () => {
      if (this.touchClearTimer !== null) { clearTimeout(this.touchClearTimer); this.touchClearTimer = null }
      this.touchActive = true
    }
    this.element.addEventListener('touchstart', holdTouch, { passive: true, signal })
    this.element.addEventListener('touchmove', holdTouch, { passive: true, signal })
    window.addEventListener('touchend', () => { if (this.touchActive) clearTouchSoon() }, { capture: true, passive: true, signal })
    window.addEventListener('touchcancel', () => { if (this.touchActive) clearTouchSoon() }, { capture: true, passive: true, signal })
    signal.addEventListener('abort', () => { if (this.touchClearTimer !== null) clearTimeout(this.touchClearTimer) }, { once: true })

    const within = (node: EventTarget | null) => node instanceof Node && (node === input || this.element.contains(node))
    const enter = () => { if (!this.focused) { this.focused = true; this.refresh() } }
    const leave = (event: FocusEvent) => {
      // Touch scrolling inside the card cancels the pointer and may blur the search field on mobile
      // browsers; keep the card open while the touch gesture is active inside it (#1706).
      if (within(event.relatedTarget) || (!event.relatedTarget && (this.pressed || this.touchActive))) return
      this.blur()
    }
    input.addEventListener('focus', enter, { signal })
    this.element.addEventListener('focusin', enter, { signal })
    input.addEventListener('blur', leave, { signal })
    this.element.addEventListener('focusout', leave, { signal })

    window.addEventListener('pointerdown', event => {
      const inside = within(event.target)
      this.pressed = inside
      if (event.pointerType === 'touch' && inside) holdTouch()
      if (!inside && this.focused) {
        this.touchActive = false
        this.blur()
      }
    }, { capture: true, signal })

    const release = () => { this.pressed = false }
    window.addEventListener('pointerup', event => { if (event.pointerType !== 'touch') release() }, { capture: true, signal })
    // Never drop `pressed` on a touch `pointercancel`: mobile browsers fire `pointercancel` the
    // moment native vertical scrolling claims the finger (#1706).
    window.addEventListener('pointercancel', event => { if (event.pointerType !== 'touch') release() }, { capture: true, signal })
    window.addEventListener('click', release, { capture: true, signal })

    input.addEventListener('input', () => this.search(input.value), { signal })
    input.addEventListener('search', () => this.search(input.value), { signal })
    input.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || this.element.hidden || !this.browser.rowCount) return
      if (event.key === 'ArrowDown') { event.preventDefault(); this.browser.focusFirstRow() }
      else if (event.key === 'Enter' && !event.repeat) { event.preventDefault(); this.browser.pickFirstRow() }
    }, { signal })
  }

  /** True while the player is looking for something: the deep sea is surveyed then. */
  get active(): boolean { return this.shown && !this.element.hidden }

  search(query: string): void {
    const next = query.trim()
    if (next === this.query) return
    this.query = next
    if (next) this.browser.clearCategory()
    this.refresh()
  }

  /** Escape empties the field without an input event (Inspector), so its text is read again here. */
  private blur(): void {
    this.focused = false
    this.browser.clearCategory()
    this.query = this.input.value.trim()
    this.refresh()
  }

  /** Look again: the query or the category changed, or more of the world is known. */
  refresh(): void {
    const from = this.source.from()
    const open = !!from && (this.query !== '' || this.focused)
    this.element.classList.toggle('is-browsing', open && !this.query)
    if (!open) {
      this.show(false)
      return
    }
    const { hasContent } = this.browser.refresh(this.query)
    // Nothing here by that name: the settings below may still answer, so the card steps aside.
    this.show(!this.query || hasContent)
  }

  private show(on: boolean): void { if (this.element.hidden === on) this.element.hidden = !on }

  /** `shown`: the sidebar is open. Opened again with a query still in the field, it looks afresh. */
  update(dt: number, shown: boolean): void {
    const opened = shown && !this.shown
    this.shown = shown
    if (!shown || this.element.hidden) return
    if (opened) { this.refresh(); return }
    this.browser.tick(dt)
  }
}
