/**
 * "In this world" (#1155, #1706): browse stylized category rows with procedural SVG silhouettes
 * in place of the sidebar cards, or embed the exact same browser below Help & Controls in Find.
 * Selecting a category opens a crisp full-card drill-down view sorted by distance from the player.
 * Typing switches to live world matches ordered nearest-first alongside filtered settings.
 */
import { FIND_CHIPS, asksCreature, asksWayOut, isBelow, nearestFirst, offsetTo, toGo, whereWord, type FindGroup, type WorldFind } from '../../world/guide/worldIndex'
import { ACCORDION_ARROW } from '../accordionArrow'
import { setLiveText } from '../liveText'
import { botMark } from '../playerMarks'
import { distanceText } from '../units'
import { CATEGORY_ART, FIND_ROW_ICONS, GUIDE_DART, finderGlyph } from './worldFinderArt'
import './world-finder.css'

export { GUIDE_DART }

const BACK_ARROW = '<svg class="finder-back-arrow" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M10 3.5 5.5 8 10 12.5"/></svg>'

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
  readonly accent: string
  readonly groups: readonly FindGroup[]
  readonly item: HTMLElement
  readonly button: HTMLButtonElement
  readonly sub: HTMLElement
  readonly count: HTMLElement
}

export interface BrowserCategoryState {
  readonly id: string
  readonly label: string
  readonly accent: string
}

export interface BrowserState {
  readonly summary: string
  readonly category: BrowserCategoryState | null
}

export interface BrowserOptions {
  /** Called whenever a place row is picked (rail blurs; Find modal closes). */
  onPick?(find: WorldFind): void
  /** Called on ArrowUp from the first row so focus can return to the Find input. */
  onFocusInput?(): void
  /** Called when the active category changes or total counts refresh. */
  onStateChange?(state: BrowserState): void
  /** True when the host supplies its own pinned back-bar header (right-rail WorldFinder). */
  externalHeader?: boolean
}

/**
 * Shared "In this world" browser (#1706): renders stylized full-width SVG silhouette category
 * rows, a crisp full-card drill-down view when a category is selected, an optional pinned
 * waypoint strip, and direct nearest-first query results. Mounted in both the right rail
 * (`WorldFinder`) and the Find modal (`LobbySpotlight`).
 */
export class WorldFinderBrowser {
  readonly element = document.createElement('div')
  private readonly pinnedWrap = document.createElement('div')
  private readonly categories = document.createElement('div')
  private readonly drillView = document.createElement('div')
  private readonly drillBar: HTMLElement | null = null
  private readonly drillBack: HTMLButtonElement | null = null
  private readonly drillTitle: HTMLElement | null = null
  private readonly drillCount: HTMLElement | null = null
  private readonly drillList = document.createElement('div')
  private readonly drillNote = document.createElement('p')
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
      button.innerHTML = `<span class="finder-art" aria-hidden="true">${art.svg}</span>`
        + `<span class="finder-cat-copy" aria-hidden="true"><span class="finder-cat-title"></span><small class="finder-cat-sub"></small></span>`
        + `<span class="finder-cat-end" aria-hidden="true"><span class="finder-cat-count"></span>${ACCORDION_ARROW}</span>`
      button.querySelector('.finder-cat-title')!.textContent = label

      button.addEventListener('click', () => {
        this.enterCategory(id)
      }, { signal })

      item.append(button)
      this.categories.append(item)
      this.slots.push({
        id,
        label,
        accent: art.accent,
        groups,
        item,
        button,
        sub: button.querySelector<HTMLElement>('.finder-cat-sub')!,
        count: button.querySelector<HTMLElement>('.finder-cat-count')!,
      })
    }

    this.drillView.className = 'finder-drill'
    this.drillView.hidden = true
    if (!options.externalHeader) {
      const bar = document.createElement('div')
      bar.className = 'finder-drill-bar'
      const back = document.createElement('button')
      back.type = 'button'
      back.className = 'finder-back'
      back.setAttribute('aria-label', 'Back to In this world')
      back.innerHTML = `${BACK_ARROW}<span class="finder-back-dot" aria-hidden="true"></span><span class="finder-back-title"></span>`
      back.addEventListener('click', () => this.exitCategory(true), { signal })
      const count = document.createElement('span')
      count.className = 'finder-cat-count'
      bar.append(back, count)
      this.drillBar = bar
      this.drillBack = back
      this.drillTitle = back.querySelector<HTMLElement>('.finder-back-title')!
      this.drillCount = count
      this.drillView.append(bar)
    }

    this.drillList.className = 'finder-list finder-drill-list'
    this.drillNote.className = 'finder-note'
    this.drillNote.setAttribute('role', 'status')
    this.drillNote.hidden = true
    this.drillView.append(this.drillList, this.drillNote)

    this.list.className = 'finder-list finder-query-list'
    this.list.hidden = true
    this.note.className = 'finder-note'
    this.note.setAttribute('role', 'status')
    this.note.hidden = true

    this.element.append(this.pinnedWrap, this.categories, this.drillView, this.list, this.note)

    this.element.addEventListener('keydown', event => {
      if (this.chip && (event.key === 'Escape' || event.key === 'ArrowLeft')) {
        event.preventDefault()
        event.stopPropagation()
        this.exitCategory(true)
        return
      }
      const at = this.rows.findIndex(row => row.button === document.activeElement)
      if (at < 0 || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'ArrowUp' && at === 0) {
        if (this.drillBack && !this.drillView.hidden) this.drillBack.focus()
        else this.options.onFocusInput?.()
      } else {
        this.rows[Math.min(this.rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1))].button.focus()
      }
    }, { signal })
  }

  get rowCount(): number { return this.rows.length }
  get activeCategory(): string { return this.chip }

  focusFirstRow(): void { this.rows[0]?.button.focus() }
  pickFirstRow(): void { if (this.rows[0]) this.pick(this.rows[0].find) }
  clearCategory(): void { this.chip = '' }

  enterCategory(id: string): void {
    this.chip = id
    this.refresh(this.query)
  }

  exitCategory(restoreFocus = false): boolean {
    if (!this.chip) return false
    const prev = this.chip
    this.chip = ''
    this.refresh(this.query)
    if (restoreFocus) {
      this.slots.find(slot => slot.id === prev)?.button.focus()
    }
    return true
  }

  private pick(find: WorldFind): void {
    this.source.pick(find)
    const active = document.activeElement
    if (active instanceof HTMLElement && this.element.contains(active)) active.blur()
    this.options.onPick?.(find)
    this.sync()
  }

  /** Recompute categories, nearest highlights, and visible result rows. Returns true if anything should be shown. */
  refresh(query = ''): { hasContent: boolean; summary: string; category: BrowserCategoryState | null } {
    this.query = query
    if (query) this.chip = ''
    const from = this.source.from()
    if (!from) {
      this.rows = []
      this.pinnedRow = null
      this.pinnedWrap.hidden = true
      this.pinnedWrap.replaceChildren()
      this.categories.hidden = true
      this.drillView.hidden = true
      this.drillList.replaceChildren()
      this.drillNote.hidden = true
      this.list.hidden = true
      this.list.replaceChildren()
      this.note.hidden = true
      this.options.onStateChange?.({ summary: '', category: null })
      return { hasContent: false, summary: '', category: null }
    }

    const size = this.source.size()
    const browsing = query === ''
    const exitFinds = nearestFirst(this.source.find('', ['exit']), from, size)
    this.wayOutShown = exitFinds.length > 0

    if (browsing) {
      this.list.hidden = true
      this.list.replaceChildren()
      this.note.hidden = true
      setLiveText(this.note, '')

      const held = this.rows.find(row => row.button === document.activeElement)?.find.id
      let activeSlot: CategorySlot | null = null
      let activeFinds: WorldFind[] = []
      const nearby = new Set<string>()

      // Both rows use the same wildlife snapshot and count each destination once.
      const creatures = nearestFirst(this.source.find('', ['creature']), from, size)
      const friends = creatures.filter(f => f.friend)
      for (const slot of this.slots) {
        if (slot.id === 'friends' && !friends.length) {
          slot.item.hidden = true
          if (this.chip === slot.id) this.chip = ''
          continue
        }
        const finds = slot.id === 'friends' ? friends
          : slot.id === 'creatures' ? creatures
          : slot.id === 'exit' ? exitFinds
          : nearestFirst(this.source.find('', slot.groups), from, size)
        const hidden = slot.id === 'exit' && !this.wayOutShown
        slot.item.hidden = hidden
        if (hidden && this.chip === slot.id) this.chip = ''
        slot.item.classList.toggle('is-empty', finds.length === 0)
        setLiveText(slot.count, finds.length ? String(finds.length) : '0')
        if (!hidden) for (const find of finds) nearby.add(find.id)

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

        if (!hidden && this.chip === slot.id) {
          activeSlot = slot
          activeFinds = finds
        }
      }

      if (activeSlot) {
        // Full-card drill-down view: hide category overview and show only this category's distance-sorted list.
        this.categories.hidden = true
        this.pinnedWrap.hidden = true
        this.pinnedWrap.replaceChildren()
        this.pinnedRow = null

        this.drillView.hidden = false
        this.drillView.dataset.category = activeSlot.id
        this.drillView.style.setProperty('--cat-accent', activeSlot.accent)
        if (this.drillTitle) setLiveText(this.drillTitle, activeSlot.label)
        if (this.drillCount) setLiveText(this.drillCount, String(activeFinds.length))
        if (this.drillBar) this.drillBar.hidden = false

        this.rows = activeFinds.map(find => this.makeRow(find, false))
        this.drillList.replaceChildren(...this.rows.map(row => row.button))
        this.drillList.hidden = this.rows.length === 0
        const emptyNote = this.rows.length === 0 ? `No ${activeSlot.label.toLowerCase()} here right now.` : ''
        this.drillNote.hidden = !emptyNote
        setLiveText(this.drillNote, emptyNote)

        this.sync()
        if (held) this.rows.find(row => row.find.id === held)?.button.focus()
        const summary = `${activeFinds.length} ${activeSlot.label.toLowerCase()}`
        const category: BrowserCategoryState = { id: activeSlot.id, label: activeSlot.label, accent: activeSlot.accent }
        this.options.onStateChange?.({ summary, category })
        return { hasContent: true, summary, category }
      }

      // Overview mode: show stylized category rows + optional pinned waypoint banner.
      this.drillView.hidden = true
      this.drillList.replaceChildren()
      this.drillNote.hidden = true
      this.categories.hidden = false
      this.rows = []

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

      this.sync()
      const summary = nearby.size ? `${nearby.size} nearby` : ''
      this.options.onStateChange?.({ summary, category: null })
      return { hasContent: true, summary, category: null }
    }

    // Direct text query mode (ordered nearest-first from player)
    this.categories.hidden = true
    this.drillView.hidden = true
    this.drillList.replaceChildren()
    this.drillNote.hidden = true
    this.pinnedWrap.hidden = true
    this.pinnedWrap.replaceChildren()
    this.pinnedRow = null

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
    this.options.onStateChange?.({ summary, category: null })
    return { hasContent: finds.length > 0 || noteText !== '', summary, category: null }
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
  private readonly head = document.createElement('header')
  private readonly titleEl = document.createElement('h3')
  private readonly backBtn = document.createElement('button')
  private readonly backTitle: HTMLElement
  private readonly summary = document.createElement('span')
  private readonly browser: WorldFinderBrowser
  private lastCategoryId = ''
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

    this.head.className = 'finder-head'
    this.head.dataset.scrollHeaderRule = ''
    this.titleEl.textContent = 'In this world'

    this.backBtn.type = 'button'
    this.backBtn.className = 'finder-back'
    this.backBtn.hidden = true
    this.backBtn.setAttribute('aria-label', 'Back to In this world')
    this.backBtn.innerHTML = `${BACK_ARROW}<span class="finder-back-dot" aria-hidden="true"></span><span class="finder-back-title"></span>`
    this.backTitle = this.backBtn.querySelector<HTMLElement>('.finder-back-title')!
    this.backBtn.addEventListener('click', () => {
      this.browser.exitCategory(true)
    }, { signal })

    this.summary.className = 'finder-summary wi-sum'
    this.head.append(this.titleEl, this.backBtn, this.summary)

    this.scroller.className = 'finder-scroll'
    this.scroller.dataset.scrollHeaderBody = ''
    this.scroller.dataset.cardScroll = ''

    this.browser = new WorldFinderBrowser(
      source,
      {
        externalHeader: true,
        onFocusInput: () => input.focus(),
        onStateChange: state => this.applyHeaderState(state),
      },
      signal,
    )
    this.scroller.append(this.browser.element)
    this.element.append(this.head, this.scroller)

    // Mouse press inside the card keeps the Find field focused so the card does not close under it.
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
      // Touch scrolling inside the card cancels the pointer and may blur the Find field on mobile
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
      if (event.defaultPrevented || event.isComposing || this.element.hidden) return
      if (event.key === 'Escape' && this.browser.activeCategory) {
        event.preventDefault()
        event.stopPropagation()
        this.browser.exitCategory(false)
        return
      }
      if (!this.browser.rowCount) return
      if (event.key === 'ArrowDown') { event.preventDefault(); this.browser.focusFirstRow() }
      else if (event.key === 'Enter' && !event.repeat) { event.preventDefault(); this.browser.pickFirstRow() }
    }, { signal })
  }

  private applyHeaderState(state: BrowserState): void {
    setLiveText(this.summary, state.summary)
    const nextId = state.category?.id ?? ''
    const changed = nextId !== this.lastCategoryId
    this.lastCategoryId = nextId
    if (state.category) {
      this.titleEl.hidden = true
      this.backBtn.hidden = false
      setLiveText(this.backTitle, state.category.label)
      this.element.classList.add('is-drilled')
      this.element.style.setProperty('--cat-accent', state.category.accent)
    } else {
      this.titleEl.hidden = false
      this.backBtn.hidden = true
      this.element.classList.remove('is-drilled')
      this.element.style.removeProperty('--cat-accent')
    }
    if (changed) {
      this.scroller.scrollTop = 0
      this.scroller.dispatchEvent(new Event('scroll'))
    }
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
