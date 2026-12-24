import type { PublicRoomPage, PublicRoomRow } from '../../../shared/publicRooms'
import { CARD_CLOSE } from '../cardClose'
import { fetchPublicDirectory } from './publicDirectory'
import './public-planet-list.css'

export class PublicPlanetList {
  private readonly dialog = document.createElement('dialog')
  private readonly search: HTMLInputElement
  private readonly status: HTMLElement
  private readonly list: HTMLElement
  private readonly previous: HTMLButtonElement
  private readonly next: HTMLButtonElement
  private request?: AbortController
  private recipe = ''
  private query = ''
  private cursors = [0]
  private opener?: HTMLElement

  constructor(host: HTMLElement, signal: AbortSignal, private readonly name: (row: PublicRoomRow) => string,
    private readonly join: (row: PublicRoomRow) => void, private readonly onOpen: (open: boolean) => void) {
    const dialog = this.dialog
    dialog.className = 'public-planet-list modal-card wi-glass'
    dialog.tabIndex = -1
    dialog.setAttribute('aria-labelledby', 'public-planet-list-title')
    dialog.innerHTML = `<header data-scroll-header-rule><h2 id="public-planet-list-title"></h2>
      <button type="button" class="card-close" aria-label="Close">${CARD_CLOSE}</button></header>
      <div class="public-planet-list-body" data-scroll-header-body>
        <form role="search"><input type="search" aria-label="Planet name or code" placeholder="Planet name or code" maxlength="64">
          <button type="submit" class="panel-action">Search</button></form>
        <p role="status"></p><ul></ul>
      </div>
      <footer><button type="button" class="panel-action" data-prev>Previous</button>
        <button type="button" class="panel-action" data-next>Next</button></footer>`
    this.search = dialog.querySelector('input')!
    this.status = dialog.querySelector('[role=status]')!
    this.list = dialog.querySelector('ul')!
    this.previous = dialog.querySelector('[data-prev]')!
    this.next = dialog.querySelector('[data-next]')!
    const options = { signal }
    dialog.querySelector('.card-close')!.addEventListener('click', () => this.close(), options)
    dialog.addEventListener('cancel', event => { event.preventDefault(); this.close() }, options)
    dialog.querySelector('form')!.addEventListener('submit', event => {
      event.preventDefault()
      this.query = this.search.value.trim()
      this.cursors = [0]
      void this.load()
    }, options)
    this.previous.addEventListener('click', () => {
      if (this.cursors.length <= 1) return
      this.cursors.pop()
      void this.load()
    }, options)
    signal.addEventListener('abort', () => { this.close(false); dialog.remove() }, { once: true })
    host.append(dialog)
  }

  get open(): boolean { return this.dialog.open }

  show(recipe: string, label: string, opener: HTMLElement): void {
    if (this.open) return
    this.recipe = recipe
    this.opener = opener
    this.query = this.search.value = ''
    this.cursors = [0]
    this.dialog.querySelector('h2')!.textContent = `${label} public planets`
    this.dialog.showModal()
    this.onOpen(true)
    this.dialog.focus?.({ preventScroll: true })
    void this.load()
  }

  close(restoreFocus = true): void {
    if (!this.open) return
    this.request?.abort()
    this.request = undefined
    this.dialog.close()
    this.onOpen(false)
    if (restoreFocus && this.opener && !this.opener.closest('[hidden], [inert]')) this.opener.focus({ preventScroll: true })
    this.opener = undefined
  }

  private async load(): Promise<void> {
    this.request?.abort()
    const request = this.request = new AbortController()
    const moveFocus = document.activeElement === this.next || document.activeElement === this.previous
    if (moveFocus) this.search.focus({ preventScroll: true })
    this.previous.disabled = this.next.disabled = true
    this.next.onclick = null
    this.list.replaceChildren()
    this.status.textContent = 'Finding public planets…'
    const after = this.cursors.at(-1) ?? 0
    const query = new URLSearchParams({ recipe: this.recipe, after: String(after) })
    if (this.query) query.set('q', this.query)
    try {
      const page = await fetchPublicDirectory<PublicRoomPage>(query, request.signal)
      if (request !== this.request) return
      for (const row of page.rows.slice(0, 24)) {
        if (row.recipeId !== this.recipe) continue
        const item = document.createElement('li')
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'panel-action'
        button.textContent = this.name(row)
        const seats = document.createElement('small')
        seats.textContent = row.joinable ? `${row.active} active · ${row.capacity - row.players - row.held} open` : `${row.active} active · Full`
        button.append(seats)
        button.setAttribute('aria-haspopup', 'dialog')
        button.onclick = () => { this.close(false); this.join(row) }
        item.append(button)
        this.list.append(item)
      }
      this.list.closest('.public-planet-list-body')?.scrollTo(0, 0)
      this.status.textContent = this.list.childElementCount ? `Page ${this.cursors.length}` : 'No matching public planets.'
      const next = page.next
      if (Number.isSafeInteger(next) && next !== null && next > after) {
        this.next.disabled = false
        this.next.onclick = () => { this.cursors.push(next); void this.load() }
      }
      if (moveFocus && document.activeElement === this.search) this.list.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    } catch {
      if (request === this.request) this.status.textContent = 'Public planets are unavailable. Try searching again.'
    } finally {
      if (request === this.request) this.previous.disabled = this.cursors.length <= 1
    }
  }
}
