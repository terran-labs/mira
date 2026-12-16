import { CARD_CLOSE } from '../cardClose'
import { foldPublicSearch, PUBLIC_SEARCH_QUERY_MAX, publicPlayerQuery } from '../../../shared/publicSearch'
import './lobby-spotlight.css'

export interface SpotlightResult {
  kind: 'setting' | 'saved' | 'world' | 'player'
  id: string
  label: string
  detail: string
  keywords?: string
  activate(): void
  confirm?(signal: AbortSignal): Promise<(() => void) | undefined>
}

interface SpotlightOptions {
  settings(): readonly SpotlightResult[]
  savedWorlds(): readonly SpotlightResult[]
  publicResults(query: string, signal: AbortSignal): Promise<readonly SpotlightResult[]>
  closed?(): void
}

const GROUPS = { setting: 'Settings', saved: 'Saved worlds', world: 'Worlds', player: 'Players' } as const

export function rankSpotlightResults<T extends Pick<SpotlightResult, 'label' | 'detail' | 'keywords'>>(
  items: readonly T[], query: string,
): T[] {
  const phrase = foldPublicSearch(query)
  const words = phrase.match(/[\p{L}\p{N}]+/gu)
  if (!words) return []
  const ranked = items.flatMap(item => {
    const label = foldPublicSearch(item.label)
    const labelWords: string[] = label.match(/[\p{L}\p{N}]+/gu) ?? []
    const text = foldPublicSearch(`${item.label} ${item.detail} ${item.keywords ?? ''}`)
    if (phrase === label) return [{ item, rank: 0 }]
    if (words.every(word => labelWords.includes(word))) return [{ item, rank: 1 }]
    if (words.every(word => label.includes(word))) return [{ item, rank: 2 }]
    if (words.every(word => text.includes(word))) return [{ item, rank: 3 }]
    return []
  })
  return ranked.sort((a, b) => a.rank - b.rank).slice(0, 12).map(entry => entry.item)
}

export class LobbySpotlight {
  readonly element = document.createElement('dialog')
  private readonly input: HTMLInputElement
  private readonly list: HTMLElement
  private readonly status: HTMLElement
  private readonly refresh: HTMLButtonElement
  private settings: readonly SpotlightResult[] = []
  private savedWorlds: readonly SpotlightResult[] = []
  private results: SpotlightResult[] = []
  private buttons: HTMLButtonElement[] = []
  private selected = -1
  private request?: AbortController
  private validation?: AbortController
  private delay?: ReturnType<typeof setTimeout>
  private opener?: HTMLElement
  private composing = false

  constructor(host: HTMLElement, signal: AbortSignal, private readonly options: SpotlightOptions) {
    const dialog = this.element
    dialog.id = 'lobby-spotlight'
    dialog.className = 'modal-card wi-glass lobby-spotlight'
    dialog.setAttribute('aria-labelledby', 'lobby-spotlight-title')
    dialog.innerHTML = `<header data-scroll-header-rule>
      <h2 id="lobby-spotlight-title">Search Mira</h2>
      <button type="button" class="card-close" aria-label="Close search">${CARD_CLOSE}</button>
      <input type="search" role="combobox" aria-label="Search Mira" aria-autocomplete="list" aria-controls="lobby-spotlight-results"
        aria-expanded="false" placeholder="Find a setting, world or player" autocomplete="off" spellcheck="false" maxlength="${PUBLIC_SEARCH_QUERY_MAX}" autofocus>
    </header>
    <div class="lobby-spotlight-scroll" data-scroll-header-body>
      <p role="status" class="lobby-spotlight-status"></p>
      <button type="button" class="panel-action lobby-spotlight-refresh" hidden>Refresh results</button>
      <div id="lobby-spotlight-results" role="listbox" aria-label="Search results" hidden></div>
    </div>`
    this.input = dialog.querySelector('input')!
    this.list = dialog.querySelector('[role=listbox]')!
    this.status = dialog.querySelector('[role=status]')!
    this.refresh = dialog.querySelector('.lobby-spotlight-refresh')!
    this.refresh.addEventListener('click', () => { this.input.focus(); this.search() }, { signal })
    dialog.querySelector('.card-close')!.addEventListener('click', () => this.close(), { signal })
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
    this.settings = this.options.settings()
    this.savedWorlds = this.options.savedWorlds()
    this.input.value = ''
    this.render([], '')
    this.element.showModal()
    this.input.focus({ preventScroll: true })
  }

  close(restoreFocus = true): void {
    if (!this.open) return
    this.cancelSearch()
    this.composing = false
    this.settings = []
    this.savedWorlds = []
    this.render([], '')
    this.element.close()
    this.options.closed?.()
    if (restoreFocus) this.opener?.focus({ preventScroll: true })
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
    if (!query) { this.render([], ''); return }
    const matches = [...rankSpotlightResults(this.settings, query), ...rankSpotlightResults(this.savedWorlds, query)]
    const request = this.request = new AbortController()
    this.render(matches, 'Searching public worlds…')
    this.delay = setTimeout(async () => {
      try {
        const publicResults = await this.options.publicResults(query, request.signal)
        if (this.request !== request) return
        const items = [...matches, ...publicResults]
        const hint = publicPlayerQuery(query) ? '' : 'Use at least 3 letters or digits to find players.'
        this.render(items, items.length ? hint : hint ? `No matches. ${hint}` : 'No matches.')
      } catch {
        if (this.request === request) this.render(matches, 'Public search is unavailable.', true)
      }
    }, 160)
  }

  private render(items: readonly SpotlightResult[], message: string, canRefresh = false): void {
    const active = this.results[this.selected]
    this.results = []
    this.buttons = []
    this.list.replaceChildren()
    for (const [kind, title] of Object.entries(GROUPS)) {
      const group = document.createElement('div')
      group.className = 'lobby-spotlight-group'
      group.setAttribute('role', 'group'); group.setAttribute('aria-label', title)
      const heading = document.createElement('h3')
      heading.textContent = title; heading.setAttribute('aria-hidden', 'true')
      group.append(heading)
      for (const item of items) {
        if (item.kind !== kind) continue
        const index = this.buttons.length
        const button = document.createElement('button')
        button.type = 'button'; button.tabIndex = -1; button.id = `lobby-spotlight-result-${index}`
        button.setAttribute('role', 'option')
        const label = document.createElement('span')
        label.textContent = item.label
        const detail = document.createElement('small')
        detail.textContent = item.detail
        button.append(label, detail)
        button.onclick = () => { void this.activate(index) }
        this.buttons.push(button)
        this.results.push(item)
        group.append(button)
      }
      if (group.childElementCount > 1) this.list.append(group)
    }
    this.list.hidden = !this.results.length
    this.input.setAttribute('aria-expanded', String(!this.list.hidden))
    this.status.textContent = message
    this.refresh.hidden = !canRefresh
    const index = active ? this.results.findIndex(item => item.kind === active.kind && item.id === active.id) : -1
    this.select(index >= 0 ? index : this.results.length ? 0 : -1)
  }

  private select(index: number, scroll = false): void {
    this.selected = index
    this.buttons.forEach((button, i) => button.setAttribute('aria-selected', String(i === index)))
    const button = this.buttons[index]
    if (!button) { this.input.removeAttribute('aria-activedescendant'); return }
    this.input.setAttribute('aria-activedescendant', button.id)
    if (scroll) button.scrollIntoView({ block: 'nearest' })
  }

  private async activate(index: number): Promise<void> {
    const result = this.results[index]
    if (!result) return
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
          this.render(this.results.filter(item => item !== result), 'This player could not be found in that room.', true)
          this.input.focus({ preventScroll: true })
          return
        }
        this.close()
        activate()
      } catch {
        if (this.validation === validation) {
          this.render(this.results, 'Could not verify the player’s room.', true)
          this.input.focus({ preventScroll: true })
        }
      } finally {
        if (this.validation === validation) this.validation = undefined
      }
      return
    }
    this.close()
    result.activate()
  }
}
