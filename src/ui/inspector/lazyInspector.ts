/**
 * Lightweight on-demand facade for `Inspector` (~350 KiB TS + 68 KiB CSS).
 *
 * Creates the bare `<aside class="world-inspector">` DOM skeleton synchronously so `Shell`,
 * `LobbySettings`, `PerformancePanel`, `WorldGuide`, and sidebar resize attach cleanly in the
 * lobby with zero layout jumps. The full `Inspector` class, parameter model/descriptions, and
 * inspector stylesheets (`inspector.css`, `motion.css`, `me-card.css`) load dynamically on
 * first world entry (under cover before reveal) or first Lobby Settings / Spotlight open.
 */
import type { SpotlightResult } from '../galaxy/LobbySpotlight'
import type { ExtraCardOptions, Inspector, InspectorOptions } from './Inspector'
import type { PropertyDef } from './model'

type InspectorModule = typeof import('./Inspector')

let cachedMod: InspectorModule | null = null
let pendingMod: Promise<InspectorModule> | null = null

export function loadInspectorModule(): Promise<InspectorModule> {
  if (cachedMod) return Promise.resolve(cachedMod)
  if (!pendingMod) {
    pendingMod = import('./Inspector').then(mod => {
      cachedMod = mod
      return mod
    }).finally(() => {
      pendingMod = null
    })
  }
  return pendingMod
}

// Headless Vitest tests exercise Inspector synchronously through Shell and LobbySettings.
// Vite statically replaces `import.meta.env.MODE` with "production" in browser builds, so this
// branch is completely dead-code-eliminated from production chunks.
if (import.meta.env.MODE === 'test') {
  await loadInspectorModule()
}

interface QueuedCard {
  id: string
  title: string
  body: HTMLElement
  summary: () => string
  options?: ExtraCardOptions
  placeholder: HTMLElement
}

export class LazyInspector {
  readonly element: HTMLElement = document.createElement('aside')
  private readonly placeholder = document.createComment('world inspector, closed')
  private real: Inspector | null = null
  private loading: Promise<Inspector | null> | null = null
  private disposed = false
  private wantedOpen: boolean
  private readonly queuedCards: QueuedCard[] = []
  private queuedPlayerName?: string
  private queuedGIStatus?: { message: string; eligible: boolean }
  private queuedStatus?: string
  private queuedRevealCard?: string
  private queuedFilter?: string

  constructor(private readonly parent: HTMLElement, private readonly options: InspectorOptions) {
    this.wantedOpen = !options.startClosed
    this.element.className = 'world-inspector'
    this.element.setAttribute('aria-label', 'World inspector')
    this.element.innerHTML = `<div class="wi-top wi-glass"><input class="wi-search" type="search" placeholder="Find" aria-label="Find actions, places and settings" autocomplete="off" spellcheck="false">
      </div>
      <div class="wi-cards"></div>
      <div class="wi-detail wi-glass" hidden></div>
      <div class="wi-sheet wi-glass" hidden><strong></strong><textarea spellcheck="false" aria-label="World as JSON"></textarea><div class="wi-actions"><button type="button" class="panel-action" data-wi="apply">Paste it in</button><button type="button" class="panel-action" data-wi="close">Close</button></div></div>
      <p class="wi-status" role="status" aria-live="polite"></p>`
    parent.append(this.element)
    if (options.startClosed) {
      this.element.hidden = true
      this.element.inert = true
      this.element.style.pointerEvents = 'none'
      if (parent.classList.contains('mira-shell')) parent.classList.toggle('has-inspector', false)
      if (this.element.isConnected) this.element.replaceWith(this.placeholder)
    }
    if (cachedMod) this.hydrate(cachedMod)
  }

  get loaded(): boolean { return this.real !== null }

  load(): Promise<Inspector | null> {
    if (this.disposed) return Promise.resolve(null)
    if (this.real) return Promise.resolve(this.real)
    if (cachedMod) return Promise.resolve(this.hydrate(cachedMod))
    if (!this.loading) {
      this.loading = loadInspectorModule().then(mod => {
        if (this.disposed) return null
        return this.hydrate(mod)
      }).finally(() => {
        this.loading = null
      })
    }
    return this.loading
  }

  private hydrate(mod: InspectorModule): Inspector {
    if (this.real) return this.real
    const cardsHost = this.element.querySelector('.wi-cards')
    const savedCards = this.queuedCards.splice(0).map(entry => {
      const extraClasses = [...entry.placeholder.classList].filter(c => c !== 'wi-card')
      const heading = entry.placeholder.querySelector('h3')?.textContent ?? entry.title
      entry.placeholder.remove()
      return { ...entry, extraClasses, heading }
    })
    if (cardsHost) cardsHost.innerHTML = ''
    const real = new mod.Inspector(this.parent, {
      ...this.options,
      hostElement: this.element,
      hostPlaceholder: this.placeholder,
    })
    this.real = real
    for (const card of savedCards) {
      const mounted = real.addCard(card.id, card.heading, card.body, card.summary, card.options)
      for (const cls of card.extraClasses) mounted.classList.add(cls)
    }
    if (this.queuedPlayerName !== undefined) real.setPlayerName(this.queuedPlayerName)
    if (this.queuedGIStatus !== undefined) real.setGIStatus(this.queuedGIStatus.message, this.queuedGIStatus.eligible)
    if (this.queuedStatus !== undefined) real.setStatus(this.queuedStatus)
    if (this.wantedOpen !== real.open) real.open = this.wantedOpen
    if (this.queuedFilter !== undefined) {
      real.filterSettings(this.queuedFilter)
      this.queuedFilter = undefined
    }
    if (this.queuedRevealCard !== undefined) {
      real.revealCard(this.queuedRevealCard)
      this.queuedRevealCard = undefined
    }
    return real
  }

  get open(): boolean { return this.real ? this.real.open : this.wantedOpen }
  set open(value: boolean) {
    this.wantedOpen = value
    if (this.real) {
      this.real.open = value
      return
    }
    if (value) void this.load()
  }

  ensureBuilt(): void {
    if (this.real) this.real.ensureBuilt()
    else void this.load().then(real => real?.ensureBuilt())
  }

  update(): void { this.real?.update() }

  addCard(id: string, title: string, body: HTMLElement, summary: () => string, options?: ExtraCardOptions): HTMLElement {
    if (this.real) return this.real.addCard(id, title, body, summary, options)
    const section = document.createElement('section')
    section.className = 'wi-card'
    section.dataset.section = id
    const header = document.createElement('header')
    const h3 = document.createElement('h3')
    h3.textContent = title
    header.append(h3)
    const wrap = document.createElement('div')
    wrap.className = 'wi-body'
    wrap.append(body)
    section.append(header, wrap)
    this.element.querySelector('.wi-cards')?.append(section)
    this.queuedCards.push({ id, title, body, summary, options, placeholder: section })
    return section
  }

  removeCard(id: string): void {
    if (this.real) { this.real.removeCard(id); return }
    const idx = this.queuedCards.findIndex(c => c.id === id)
    if (idx >= 0) {
      this.queuedCards[idx]!.placeholder.remove()
      this.queuedCards.splice(idx, 1)
    }
  }

  sectionFold(cardId: string, group: string): HTMLDetailsElement | null {
    return this.real?.sectionFold(cardId, group) ?? null
  }

  rebuild(): void { this.real?.rebuild() }

  isCardOpen(id: string): boolean { return this.real?.isCardOpen(id) ?? false }

  addSearchSettings(results: SpotlightResult[], show: (card: string, query: string) => void): void {
    this.real?.addSearchSettings(results, show)
  }

  revealCard(id: string): void {
    if (this.real) this.real.revealCard(id)
    else {
      this.queuedRevealCard = id
      void this.load()
    }
  }

  setGIStatus(message: string, eligible: boolean): void {
    if (this.real) this.real.setGIStatus(message, eligible)
    else this.queuedGIStatus = { message, eligible }
  }

  row(def: PropertyDef, options?: Parameters<Inspector['row']>[1]): HTMLElement {
    if (!this.real) throw new Error('LazyInspector.row called before Inspector finished loading')
    return this.real.row(def, options)
  }

  fold(name: string, count: number, open: boolean): HTMLDetailsElement {
    if (!this.real) throw new Error('LazyInspector.fold called before Inspector finished loading')
    return this.real.fold(name, count, open)
  }

  refreshResets(): void { this.real?.refreshResets() }
  hideTooltip(): void { this.real?.hideTooltip() }
  collapseAll(): void { this.real?.collapseAll() }
  refitCard(id: string): void { this.real?.refitCard(id) }

  filterSettings(query: string): void {
    if (this.real) this.real.filterSettings(query)
    else {
      this.queuedFilter = query
      void this.load()
    }
  }

  clearSearch(): void { this.real?.clearSearch() }

  setStatus(message: string): void {
    if (this.real) this.real.setStatus(message)
    else {
      this.queuedStatus = message
      const status = this.element.querySelector('.wi-status')
      if (status) status.textContent = message
    }
  }

  setPlayerName(name: string): void {
    if (this.real) this.real.setPlayerName(name)
    else this.queuedPlayerName = name
  }

  describeDef(def: PropertyDef): string {
    return cachedMod ? cachedMod.describe(def) : ''
  }

  dispose(): void {
    this.disposed = true
    this.real?.dispose()
    this.real = null
    this.placeholder.remove()
    this.element.remove()
  }
}
