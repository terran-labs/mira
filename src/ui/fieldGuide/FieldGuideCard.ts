/**
 * The Field guide card (issue #885): a journal of the animals this player has met.
 *
 * Mira's shared blocking-modal chrome (`dialog.modal-card.wi-glass`, as the Color Palette
 * uses), the bare upper-right X (`CARD_CLOSE`) and the scroll-revealed header rule
 * (`data-scroll-header-rule` / `data-scroll-header-body`, driven by `mountScrollBoundaryFades`
 * on the shell). Being a native `dialog[open]` in the shell, it hides the inspector rail,
 * tooltip and FPS meter the way every blocking modal does (inspector.css).
 *
 * The card is drawn once each time it opens and does not change while open, so nothing in it
 * moves. Met animals are pages: outline, name, what it was doing, one true fact. Animals not
 * yet met are soft outlines with no name, so the card also says there is more to find.
 */
import './field-guide.css'
import { CARD_CLOSE } from '../cardClose'
import { GUIDE_GROUPS, GUIDE_PAGE_COUNT, UNWRITTEN_PREFIX, pageFor, type GuidePage } from './pages'
import { silhouetteSvg } from './silhouettes'
import type { FieldGuideStore } from './store'

export interface FieldGuideCardOptions {
  /** The shell element (`.mira-shell`), so the open dialog gets the shared chrome and hides the rail. */
  host: HTMLElement
  store: FieldGuideStore
  /** Called when the card opens or closes. */
  onVisibilityChange?(open: boolean): void
}

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

function pageHtml(page: GuidePage): string {
  return `<li class="fg-page"><span class="fg-art">${silhouetteSvg(page.shape)}</span><div class="fg-text">`
    + `<h4>${escapeHtml(page.name)}</h4><p class="fg-doing">${escapeHtml(page.doing)}</p><p class="fg-fact">${escapeHtml(page.fact)}</p></div></li>`
}

/** The card's body for the current guide. Exported for tests; plain markup, no listeners. */
export function fieldGuideBodyHtml(store: FieldGuideStore): { html: string; met: number; total: number } {
  let html = ''
  let met = 0
  for (const group of GUIDE_GROUPS) {
    let pages = ''
    let unmet = ''
    let waiting = 0
    for (const page of group.pages) {
      if (store.has(page.key)) { pages += pageHtml(page); met++ } else { unmet += `<li class="fg-tile">${silhouetteSvg(page.shape)}</li>`; waiting++ }
    }
    html += `<section class="fg-group"><h3>${escapeHtml(group.title)}</h3>`
      + (pages ? `<ul class="fg-pages">${pages}</ul>` : '')
      + (unmet ? `<ul class="fg-unmet" role="img" aria-label="${waiting} not yet met">${unmet}</ul>` : '')
      + '</section>'
  }
  // Animals a family registered that nobody has written a page for: met all the same.
  let others = ''
  for (const key of store.keys()) {
    if (key.startsWith(UNWRITTEN_PREFIX)) others += pageHtml(pageFor(key, store.get(key)?.label))
  }
  if (others) html += `<section class="fg-group"><h3>Also met</h3><ul class="fg-pages">${others}</ul></section>`
  return { html, met, total: GUIDE_PAGE_COUNT }
}

export class FieldGuideCard {
  readonly dialog: HTMLDialogElement
  private readonly body: HTMLElement
  private readonly count: HTMLElement
  private readonly intro: HTMLElement
  private readonly abort = new AbortController()
  private opener?: HTMLElement

  constructor(private readonly options: FieldGuideCardOptions) {
    const dialog = document.createElement('dialog')
    dialog.className = 'field-guide-dialog modal-card wi-glass'
    dialog.tabIndex = -1
    dialog.setAttribute('closedby', 'any')
    dialog.setAttribute('aria-labelledby', 'field-guide-title')
    dialog.innerHTML = `
      <header data-scroll-header-rule>
        <div class="fg-head"><h2 id="field-guide-title">Field guide</h2><span class="fg-count"></span></div>
        <button type="button" class="card-close" aria-label="Close" data-tip="Close">${CARD_CLOSE}</button>
      </header>
      <div class="fg-body" data-scroll-header-body>
        <p class="fg-intro">Come close to an animal, gently, and its page opens here. The soft outlines are the ones still to meet.</p>
        <div class="fg-groups"></div>
      </div>
    `
    this.dialog = dialog
    this.body = dialog.querySelector<HTMLElement>('.fg-groups')!
    this.count = dialog.querySelector<HTMLElement>('.fg-count')!
    this.intro = dialog.querySelector<HTMLElement>('.fg-intro')!

    const signal = this.abort.signal
    dialog.querySelector<HTMLButtonElement>('.card-close')!.addEventListener('click', () => this.close(), { signal })
    // Dismiss on a click outside the card (covers browsers without native closedby="any").
    dialog.addEventListener('click', event => { if (event.target === dialog) this.close() }, { signal })
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      this.close()
    }, { signal })
    dialog.addEventListener('close', () => {
      if (dialog.parentElement) dialog.remove()
      const opener = this.opener
      this.opener = undefined
      this.options.onVisibilityChange?.(false)
      if (opener?.isConnected && !opener.closest('[hidden], [inert]')) opener.focus({ preventScroll: true })
    }, { signal })
  }

  get isOpen(): boolean {
    return this.dialog.open || this.dialog.hasAttribute('open')
  }

  open(): void {
    if (this.isOpen) return
    this.opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : undefined
    const { html, met, total } = fieldGuideBodyHtml(this.options.store)
    this.body.innerHTML = html
    this.count.textContent = `${met} of ${total} met`
    this.intro.hidden = met > 0
    if (this.dialog.parentElement !== this.options.host) this.options.host.append(this.dialog)
    if (typeof this.dialog.showModal === 'function') this.dialog.showModal()
    else this.dialog.setAttribute('open', '')
    this.dialog.focus?.({ preventScroll: true })
    this.options.onVisibilityChange?.(true)
  }

  close(): void {
    if (!this.isOpen) return
    if (typeof this.dialog.close === 'function') {
      try { this.dialog.close(); return } catch { /* fall through to the attribute */ }
    }
    this.dialog.removeAttribute('open')
    this.dialog.dispatchEvent(new Event('close'))
  }

  dispose(): void {
    this.close()
    this.abort.abort()
    this.dialog.remove()
  }
}
