import { bindSearchState, rankedActions, settingWords, type SearchAction } from '../searchVocabulary'
import { spatialGuide } from '../help/spatialGuide'
import '../help/spatialGuide.css'
import { CARD_CLOSE } from '../cardClose'
import { appearModal, cancelModalDissolve, dissolveModalOut } from '../hudScan'
import { SEARCH_TOOLS, bindSearchClear } from '../searchField'
import { foldPublicSearch, PUBLIC_SEARCH_QUERY_MAX, publicPlayerQuery } from '../../../shared/publicSearch'
import { WorldFinderBrowser, type FinderSource } from '../finder/WorldFinder'
import './lobby-spotlight.css'

export interface SpotlightResult {
  action?: SearchAction
  kind: 'action' | 'place' | 'setting' | 'saved' | 'world' | 'player'
  id: string
  label: string
  detail: string
  keywords?: string
  match?(query: string): boolean
  control?: HTMLElement
  activate(query?: string): void
  confirm?(signal: AbortSignal): Promise<(() => void) | undefined>
}

interface SpotlightOptions {
  touch?(): boolean
  leftHanded?(): boolean
  actions?(): readonly SearchAction[]
  settings(): readonly SpotlightResult[]
  controlsMounted?(): void
  savedWorlds(): readonly SpotlightResult[]
  /** In a world: its animals and places that answer to the query, already in order (#1155). */
  places?(query: string): readonly SpotlightResult[]
  /** In a world: live finder source for the stylized "In this world" section below Help & Controls (#1706). */
  worldFinder?(): FinderSource | null
  publicResults(query: string, signal: AbortSignal): Promise<readonly SpotlightResult[]>
  closed?(): void
}

const GROUPS = { action: 'Actions', place: 'In this world', setting: 'Settings', saved: 'Saved worlds', world: 'Worlds', player: 'Players' } as const

/** Found on this device, so a public search's answer never redraws them. */
const local = (kind: SpotlightResult['kind']) => kind === 'action' || kind === 'place' || kind === 'setting'

export function rankSpotlightResults<T extends Pick<SpotlightResult, 'label' | 'detail' | 'keywords' | 'match'> & { id?: string }>(
  items: readonly T[], query: string,
): T[] {
  const phrase = foldPublicSearch(query)
  const words = phrase.match(/[\p{L}\p{N}]+/gu)
  if (!words) return []
  const ranked = items.flatMap(item => {
    if (item.match && !item.match(query)) return []
    const label = foldPublicSearch(item.label)
    const labelWords: string[] = label.match(/[\p{L}\p{N}]+/gu) ?? []
    const text = foldPublicSearch(`${item.label} ${item.detail} ${item.keywords ?? ''} ${settingWords(item.id ?? '')}`)
    if (phrase === label) return [{ item, rank: 0 }]
    if (phrase.length < 3) return []
    if (label.startsWith(phrase)) return [{ item, rank: 0.5 }]
    if (words.every(word => labelWords.includes(word))) return [{ item, rank: 1 }]
    if (words.every(word => label.includes(word))) return [{ item, rank: 2 }]
    if (words.every(word => text.includes(word))) return [{ item, rank: 3 }]
    return []
  })
  return ranked.sort((a, b) => a.rank - b.rank).slice(0, 12).map(entry => entry.item)
}

function actionResult(action: SearchAction): SpotlightResult {
  return { kind: 'action', action, id: action.id, label: action.label, detail: action.detail ?? '', activate: action.activate }
}

export class LobbySpotlight {
  readonly element = document.createElement('dialog')
  private readonly input: HTMLInputElement
  private readonly list: HTMLElement
  private readonly breadcrumb: HTMLButtonElement
  private readonly scroller: HTMLElement
  private overviewScroll = 0
  private readonly worldSection: HTMLElement | null
  private readonly status: HTMLElement
  private readonly refresh: HTMLButtonElement
  private readonly signal: AbortSignal
  private worldBrowser: WorldFinderBrowser | null = null
  private worldBrowserSource: FinderSource | null = null
  private savedWorlds: readonly SpotlightResult[] = []
  private settings: readonly SpotlightResult[] = []
  private results: SpotlightResult[] = []
  private rows: HTMLElement[] = []
  private readonly borrowed = new Map<HTMLElement, Comment>()
  private selected = -1
  private actionBindings?: AbortController
  private request?: AbortController
  private validation?: AbortController
  private delay?: ReturnType<typeof setTimeout>
  private opener?: HTMLElement
  private composing = false

  constructor(host: HTMLElement, signal: AbortSignal, private readonly options: SpotlightOptions) {
    const dialog = this.element
    dialog.id = 'lobby-spotlight'
    dialog.className = 'modal-card lobby-spotlight'
    dialog.setAttribute('aria-labelledby', 'lobby-spotlight-title')
    dialog.innerHTML = `<header data-scroll-header-rule>
      <div class="world-inspector spotlight-inspector"><div class="rail-command">
        <input class="wi-search wi-glass" type="search" role="combobox" aria-label="Find" aria-autocomplete="list"
          aria-controls="lobby-spotlight-results" aria-haspopup="grid" aria-expanded="false" placeholder="Find friends, places, settings"
          autocomplete="off" spellcheck="false" maxlength="${PUBLIC_SEARCH_QUERY_MAX}" autofocus>
        ${SEARCH_TOOLS}
      </div></div>
      <nav class="spotlight-path" aria-label="Breadcrumb">
        <button type="button" class="finder-back">Find</button>
        <span aria-hidden="true">/</span>
        <span class="spotlight-category" aria-current="page"></span>
      </nav>
      <h2 id="lobby-spotlight-title" hidden>Find</h2>
      <button type="button" class="spotlight-back"><span aria-hidden="true">‹</span>Find</button>
      <button type="button" class="card-close" hidden>${CARD_CLOSE}</button>
    </header>
    <div class="lobby-spotlight-scroll" data-scroll-header-body>
      <div class="spotlight-guide" role="region" aria-label="Playing Mira"></div>
      <div id="lobby-spotlight-results" role="grid" aria-label="Search results" hidden></div>
      <section class="spotlight-world-finder" aria-label="In this world" hidden></section>
      <p role="status" class="lobby-spotlight-status"></p>
      <button type="button" class="panel-action lobby-spotlight-refresh" hidden>Refresh results</button>
    </div>`
    this.signal = signal
    this.input = dialog.querySelector('input')!
    bindSearchClear(dialog, this.input, signal)
    this.list = dialog.querySelector('[role=grid]')!
    this.scroller = dialog.querySelector('.lobby-spotlight-scroll')!
    this.breadcrumb = dialog.querySelector('.finder-back')!
    this.breadcrumb.addEventListener('click', () => this.worldBrowser?.exitCategory(true), { signal })
    this.breadcrumb.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown') { event.preventDefault(); this.worldBrowser?.focusFirstRow() }
      if (event.key === 'ArrowLeft') { event.preventDefault(); this.worldBrowser?.exitCategory(true) }
    }, { signal })
    this.worldSection = dialog.querySelector('.spotlight-world-finder')
    this.status = dialog.querySelector('[role=status]')!
    this.refresh = dialog.querySelector('.lobby-spotlight-refresh')!
    this.refresh.addEventListener('click', () => { this.input.focus(); this.search() }, { signal })
    dialog.querySelector('.card-close')!.addEventListener('click', () => this.close(), { signal })
    // Capture before the result button opens Help, so its opening tap cannot also close it.
    dialog.addEventListener('click', event => {
      if (dialog.dataset.guide) {
        if (!(event.target as Element).closest('button')) this.close()
      } else if (event.target === dialog) {
        // Backdrop clicks target the dialog itself, as do clicks on its inner padding.
        const { left, right, top, bottom } = dialog.getBoundingClientRect()
        if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) this.close()
      }
    }, { signal, capture: true })
    dialog.addEventListener('wheel', event => {
      if (event.ctrlKey) event.preventDefault()
    }, { passive: false, signal })
    dialog.addEventListener('gesturestart', event => event.preventDefault(), { passive: false, signal })
    dialog.addEventListener('cancel', event => {
      event.preventDefault()
      if (!this.composing) this.close()
    }, { signal })
    dialog.addEventListener('keydown', event => {
      event.stopPropagation()
      if (event.key !== 'Escape' || event.defaultPrevented || this.isComposing(event)) return
      // A search input with text consumes native Escape to clear itself before dialog cancel.
      event.preventDefault()
      this.close()
    }, { signal })
    this.input.addEventListener('input', event => {
      if (!this.composing && !(event as InputEvent).isComposing) this.search()
    }, { signal })
    this.input.addEventListener('compositionstart', () => { this.composing = true }, { signal })
    this.input.addEventListener('compositionend', () => {
      this.composing = false
      if (this.open) this.search()
    }, { signal })
    this.input.addEventListener('keydown', event => {
      if (this.isComposing(event) || !this.results.length) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const count = this.results.length
        this.select((this.selected + (event.key === 'ArrowDown' ? 1 : -1) + count) % count, true)
      } else if (event.key === 'Enter') {
        event.preventDefault()
        if (!event.repeat) void this.activate(this.selected)
      }
    }, { signal })
    signal.addEventListener('abort', () => { this.close(false); dialog.remove() }, { once: true })
    host.append(dialog)
  }

  get open(): boolean { return this.element.open }

  show(opener: HTMLElement): void {
    if (this.open) return
    this.opener = opener
    this.savedWorlds = this.options.savedWorlds()
    // Take one snapshot per opening. Building the entire in-world settings index
    // on every keystroke would also re-read controls temporarily lent to this dialog.
    this.settings = this.options.settings()
    this.input.value = ''
    this.scroller.scrollTop = 0
    this.element.showModal()
    appearModal(this.element, { shell: this.element.closest?.<HTMLElement>('.mira-shell') ?? null, key: 'lobby-spotlight' })
    this.search()
    this.input.focus({ preventScroll: true })
  }

  /** Search keeps its live results underneath Help. Direct entry never focuses a search field. */
  showHelp(source: 'search' | 'pause' | 'welcome' | 'rail' = 'search', opener?: HTMLElement): void {
    const dialog = this.element
    if (this.open !== (source === 'search') || dialog.dataset.guide) return
    const welcome = source === 'welcome'
    const touch = welcome || !!this.options.touch?.()
    dialog.querySelector<HTMLElement>('.spotlight-guide')!.innerHTML = spatialGuide(touch, !!this.options.leftHanded?.(), welcome)
    dialog.dataset.guide = source
    const title = dialog.querySelector('h2')!
    title.hidden = false
    title.textContent = welcome ? 'Welcome to Mira' : 'Help & Controls'
    const close = dialog.querySelector<HTMLButtonElement>('.card-close')!
    close.hidden = false
    close.setAttribute('aria-label', welcome ? 'Close welcome' : 'Close help')
    this.scroller.scrollTop = 0
    if (source !== 'search') {
      this.opener = opener
      dialog.showModal()
      appearModal(dialog, { shell: dialog.closest?.<HTMLElement>('.mira-shell') ?? null, key: 'lobby-spotlight' })
      close.focus({ preventScroll: true })
      return
    }
    const back = dialog.querySelector<HTMLButtonElement>('.spotlight-back')!
    back.onclick = () => {
      this.leaveGuide()
      this.input.focus({ preventScroll: true })
    }
    back.focus({ preventScroll: true })
  }

  private leaveGuide(): void {
    const dialog = this.element
    delete dialog.dataset.guide
    const title = dialog.querySelector('h2')!
    title.hidden = true
    title.textContent = 'Find'
    dialog.querySelector<HTMLButtonElement>('.card-close')!.hidden = true
    this.scroller.scrollTop = 0
  }

  close(restoreFocus = true): void {
    if (!this.open) return
    this.cancelSearch()
    this.composing = false
    this.savedWorlds = []
    this.settings = []
    const shell = this.element.closest?.<HTMLElement>('.mira-shell') ?? null
    if (restoreFocus) dissolveModalOut(this.element, { shell, key: 'lobby-spotlight' })
    else cancelModalDissolve(this.element, 'lobby-spotlight')
    this.element.close()
    if (this.element.dataset.guide) this.leaveGuide()
    this.restoreControls()
    this.worldBrowser?.clearCategory()
    if (this.element.dataset.category) this.leaveCategory()
    if (this.worldSection) this.worldSection.hidden = true
    this.render([], '')
    this.options.closed?.()
    if (restoreFocus && this.opener && this.opener.isConnected !== false && !this.opener.closest?.('[hidden], [inert]')) {
      this.opener.focus({ preventScroll: true })
    }
    this.opener = undefined
  }

  private isComposing(event: KeyboardEvent): boolean {
    return this.composing || event.isComposing || event.keyCode === 229
  }

  private cancelSearch(): void {
    clearTimeout(this.delay)
    this.request?.abort()
    this.request = undefined
    this.validation?.abort()
    this.validation = undefined
  }

  private search(): void {
    this.cancelSearch()
    const query = this.input.value.trim()
    this.restoreControls()
    const settings = this.settings
    const commands = this.options.actions?.() ?? []
    if (!query) {
      // Quick settings stay focused on volume; Frame rate cap remains searchable by name (#1706).
      const quick = ['audio.master', 'audio.music'].flatMap(id => settings.filter(item => item.id === id))
      const help = commands.find(action => action.id === 'help')
      if (help) quick.push(actionResult(help))
      this.render(quick, '')
      this.syncWorldFinder(true)
      return
    }
    this.syncWorldFinder(false)
    const actions = rankedActions(commands, query).map(actionResult)
    const matches = [...actions, ...(this.options.places?.(query) ?? []), ...rankSpotlightResults(settings, query), ...rankSpotlightResults(this.savedWorlds, query)]
    const request = this.request = new AbortController()
    this.render(matches, 'Searching public worlds…')
    this.delay = setTimeout(async () => {
      try {
        const publicResults = await this.options.publicResults(query, request.signal)
        if (this.request !== request) return
        const items = [...matches, ...publicResults]
        const hint = publicPlayerQuery(query) ? '' : 'Use at least 3 letters or digits to find players.'
        this.render(items, items.length ? hint : hint ? `No matches. ${hint}` : 'No matches.', false, true)
      } catch {
        if (this.request === request) this.render(matches, 'Public search is unavailable.', true, true)
      }
    }, 160)
  }

  private leaveCategory(): void {
    delete this.element.dataset.category
    this.element.style.removeProperty('height')
    this.scroller.scrollTop = this.overviewScroll
  }

  private syncWorldFinder(show: boolean): void {
    const worldSection = this.worldSection
    if (!worldSection) return
    const source = show ? (this.options.worldFinder?.() ?? null) : null
    if (!source || !source.from()) {
      worldSection.hidden = true
      return
    }
    if (!this.worldBrowser || this.worldBrowserSource !== source) {
      this.worldBrowserSource = source
      const heading = document.createElement('h3')
      heading.textContent = 'In this world'
      this.worldBrowser = new WorldFinderBrowser(
        source,
        {
          onPick: () => this.close(),
          modal: true,
          onFocusHeader: () => this.breadcrumb.focus(),
          onEnterCategory: () => {
            this.overviewScroll = this.scroller.scrollTop
            // Keep the same card even when a category has only one destination.
            this.element.style.height = `${this.element.offsetHeight}px`
          },
          onStateChange: ({ category }) => {
            heading.hidden = !!category
            if (category) {
              this.element.dataset.category = category.id
              this.element.querySelector('.spotlight-category')!.textContent = category.label
              this.scroller.scrollTop = 0
              this.breadcrumb.focus({ preventScroll: true })
            } else if (this.element.dataset.category) this.leaveCategory()
          },
        },
        this.signal,
      )
      worldSection.replaceChildren(heading, this.worldBrowser.element)
    }
    this.worldBrowser.refresh('')
    worldSection.hidden = false
  }

  /** Keep live distances and compass arrows fresh while Search Mira is open in play. */
  update(dt: number): void {
    if (!this.open || !this.worldSection || this.worldSection.hidden) return
    this.worldBrowser?.tick(dt)
  }

  private restoreControls(): void {
    for (const [control, slot] of this.borrowed) slot.replaceWith(control)
    this.borrowed.clear()
  }

  private render(items: readonly SpotlightResult[], message: string, canRefresh = false, keepSettings = false): void {
    const active = this.results[this.selected]
    // A directory response can arrive mid-drag. Never detach a live editor, move its
    // pointer target or change its focus while updating the sections below it.
    if (keepSettings) {
      const count = this.results.filter(item => local(item.kind)).length
      this.results = this.results.slice(0, count)
      this.rows.length = count
      for (const group of this.list.querySelectorAll('[data-directory]')) group.remove()
    } else {
      this.actionBindings?.abort()
      this.actionBindings = new AbortController()
      this.results = []
      this.rows = []
      this.list.replaceChildren()
    }
    const empty = !this.input.value.trim()
    const groups = empty ? { setting: 'Quick settings', action: 'Help' } : GROUPS
    for (const [kind, title] of Object.entries(groups)) {
      if (keepSettings && local(kind as SpotlightResult['kind'])) continue
      const matches = items.filter(item => item.kind === kind)
      if (!matches.length) continue
      const group = document.createElement('div')
      group.className = 'lobby-spotlight-group'
      group.setAttribute('role', 'rowgroup')
      group.setAttribute('aria-label', title)
      if (!local(kind as SpotlightResult['kind'])) group.dataset.directory = ''
      const heading = document.createElement('h3')
      if (kind === 'setting' && !empty && this.options.actions) {
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = title
        button.onclick = () => {
          const settings = this.options.actions?.().find(action => action.id === 'settings')
          if (settings) this.navigate(settings)
        }
        heading.append(button)
      } else {
        heading.textContent = title
        heading.setAttribute('aria-hidden', 'true')
      }
      if (!empty || kind !== 'action') group.append(heading)
      for (const item of matches) {
        const index = this.rows.length
        const row = document.createElement('div')
        row.id = `lobby-spotlight-result-${index}`
        row.setAttribute('role', 'row')
        const cell = document.createElement('div')
        cell.setAttribute('role', 'gridcell')
        row.append(cell)
        if (item.control) {
          const control = item.control
          const slot = document.createComment('Search Mira')
          control.replaceWith(slot)
          this.borrowed.set(control, slot)
          cell.className = 'world-inspector spotlight-inspector'
          const wrap = document.createElement('div')
          wrap.className = 'wi-cards spotlight-setting'
          if (control.matches('select, input')) {
            // Laid out as the inspector's own rows (the sliders beside it): its label, and the
            // control where their slider and number stand, at the same height (#747).
            const label = document.createElement('label')
            label.className = 'spotlight-field wi-row'
            const text = document.createElement('span'); text.className = 'wi-label'; text.textContent = item.label
            label.append(text, control)
            wrap.append(label)
          } else wrap.append(control)
          cell.append(wrap)
        } else {
          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'spotlight-destination'
          if (item.action) button.dataset.searchAction = item.action.id
          const label = document.createElement('span')
          if (item.action) bindSearchState(item.action, button, label, this.actionBindings!.signal)
          else label.textContent = item.label
          const detail = document.createElement('small')
          detail.textContent = item.detail
          button.append(label, detail)
          button.onclick = () => { void this.activate(index) }
          cell.append(button)
        }
        row.addEventListener('focusin', () => this.select(index))
        this.rows.push(row)
        this.results.push(item)
        group.append(row)
      }
      this.list.append(group)
    }
    if (!keepSettings && this.borrowed.size) this.options.controlsMounted?.()
    this.list.hidden = !this.results.length
    this.input.setAttribute('aria-expanded', String(!this.list.hidden))
    this.status.textContent = message
    this.refresh.hidden = !canRefresh
    const index = active ? this.results.findIndex(item => item.kind === active.kind && item.id === active.id) : -1
    this.select(index >= 0 ? index : this.results.length ? 0 : -1)
  }

  private select(index: number, scroll = false): void {
    this.selected = index
    this.rows.forEach((row, i) => row.setAttribute('aria-selected', String(i === index)))
    const button = this.rows[index]
    if (!button) { this.input.removeAttribute('aria-activedescendant'); return }
    this.input.setAttribute('aria-activedescendant', button.id)
    if (scroll) button.scrollIntoView({ block: 'nearest' })
  }

  private async activate(index: number): Promise<void> {
    const result = this.results[index]
    if (!result || result.action?.disabled?.()) return
    if (result.action?.id === 'help' || result.action?.id === 'scope') { result.activate(); return }
    if (result.control) { result.activate(); return }
    if (result.confirm) {
      if (this.validation) return
      this.cancelSearch()
      const validation = this.validation = new AbortController()
      this.status.textContent = 'Checking that player’s room…'
      this.refresh.hidden = true
      try {
        const activate = await result.confirm(validation.signal)
        if (this.validation !== validation) return
        if (!activate) {
          this.render(this.results.filter(item => item !== result), 'This player could not be found in that room.', true, true)
          this.input.focus({ preventScroll: true })
          return
        }
        this.close()
        activate()
      } catch {
        if (this.validation === validation) {
          this.render(this.results, 'Could not verify the player’s room.', true, true)
          this.input.focus({ preventScroll: true })
        }
      } finally {
        if (this.validation === validation) this.validation = undefined
      }
      return
    }
    this.navigate(result)
  }

  private navigate(result: Pick<SpotlightResult, 'activate'>): void {
    const query = this.input.value.trim()
    this.close()
    result.activate(query)
  }
}
