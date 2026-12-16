import { CARD_CLOSE } from '../cardClose'
import './lobby-spotlight.css'

export interface SpotlightResult {
  kind: 'setting' | 'world' | 'player'
  id: string
  label: string
  detail: string
  keywords?: string
  activate(): void
}

interface SpotlightOptions {
  settings(): readonly SpotlightResult[]
  publicResults(query: string, signal: AbortSignal): Promise<readonly SpotlightResult[]>
  closed?(): void
}

const GROUPS = { setting: 'Settings', world: 'Worlds', player: 'Players' } as const

function spotlightMatches(text: string, query: string): boolean {
  const haystack = text.toLowerCase()
  return query.trim().toLowerCase().split(/\s+/).every(word => haystack.includes(word))
}

export class LobbySpotlight {
  readonly element = document.createElement('dialog')
  private readonly input: HTMLInputElement
  private readonly list: HTMLElement
  private readonly status: HTMLElement
  private settings: readonly SpotlightResult[] = []
  private results: SpotlightResult[] = []
  private buttons: HTMLButtonElement[] = []
  private selected = -1
  private request?: AbortController
  private delay?: ReturnType<typeof setTimeout>
  private opener?: HTMLElement

  constructor(host: HTMLElement, signal: AbortSignal, private readonly options: SpotlightOptions) {
    const dialog = this.element
    dialog.id = 'lobby-spotlight'
    dialog.className = 'modal-card wi-glass lobby-spotlight'
    dialog.setAttribute('aria-labelledby', 'lobby-spotlight-title')
    dialog.innerHTML = `<header data-scroll-header-rule>
      <h2 id="lobby-spotlight-title">Search Mira</h2>
      <button type="button" class="card-close" aria-label="Close search">${CARD_CLOSE}</button>
      <input type="search" role="combobox" aria-label="Search Mira" aria-autocomplete="list" aria-controls="lobby-spotlight-results"
        aria-expanded="false" placeholder="Find a setting, world or player" autocomplete="off" spellcheck="false" maxlength="100" autofocus>
    </header>
    <div class="lobby-spotlight-scroll" data-scroll-header-body>
      <p role="status" class="lobby-spotlight-status"></p>
      <div id="lobby-spotlight-results" role="listbox" aria-label="Search results" hidden></div>
    </div>`
    this.input = dialog.querySelector('input')!
    this.list = dialog.querySelector('[role=listbox]')!
    this.status = dialog.querySelector('[role=status]')!
    dialog.querySelector('.card-close')!.addEventListener('click', () => this.close(), { signal })
    dialog.addEventListener('cancel', event => { event.preventDefault(); this.close() }, { signal })
    dialog.addEventListener('keydown', event => event.stopPropagation(), { signal })
    this.input.addEventListener('input', event => { if (!(event as InputEvent).isComposing) this.search() }, { signal })
    this.input.addEventListener('compositionend', () => this.search(), { signal })
    this.input.addEventListener('keydown', event => {
      if (event.isComposing || !this.results.length) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const count = this.results.length
        this.select((this.selected + (event.key === 'ArrowDown' ? 1 : -1) + count) % count, true)
      } else if (event.key === 'Enter') {
        event.preventDefault()
        this.activate(this.selected)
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
    this.input.value = ''
    this.render([], '')
    this.element.showModal()
    this.input.focus({ preventScroll: true })
  }

  close(restoreFocus = true): void {
    if (!this.open) return
    this.cancelSearch()
    this.settings = []
    this.render([], '')
    this.element.close()
    this.options.closed?.()
    if (restoreFocus) this.opener?.focus({ preventScroll: true })
    this.opener = undefined
  }

  private cancelSearch(): void {
    clearTimeout(this.delay)
    this.request?.abort()
    this.request = undefined
  }

  private search(): void {
    this.cancelSearch()
    const query = this.input.value.trim()
    if (!query) { this.render([], ''); return }
    const matches = this.settings.filter(item => spotlightMatches(`${item.label} ${item.detail} ${item.id} ${item.keywords ?? ''}`, query)).slice(0, 12)
    const request = this.request = new AbortController()
    this.render(matches, 'Searching public worlds…')
    this.delay = setTimeout(async () => {
      try {
        const publicResults = await this.options.publicResults(query, request.signal)
        if (this.request !== request) return
        const items = [...matches, ...publicResults]
        const short = (query.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 3
        const hint = short ? 'Use at least 3 letters or digits to find players.' : ''
        this.render(items, items.length ? hint : hint ? `No matches. ${hint}` : 'No matches.')
      } catch {
        if (this.request === request) this.render(matches, 'Public search is unavailable.')
      }
    }, 160)
  }

  private render(items: readonly SpotlightResult[], message: string): void {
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
        button.onclick = () => this.activate(index)
        this.buttons.push(button)
        this.results.push(item)
        group.append(button)
      }
      if (group.childElementCount > 1) this.list.append(group)
    }
    this.list.hidden = !this.results.length
    this.input.setAttribute('aria-expanded', String(!this.list.hidden))
    this.status.textContent = message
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

  private activate(index: number): void {
    const result = this.results[index]
    if (!result) return
    this.close()
    result.activate()
  }
}
