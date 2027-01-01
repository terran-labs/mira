/**
 * Smoked-glass Saved Color Palette modal (issue 460).
 *
 * Uses Mira's shared blocking-modal chrome (`dialog.modal-card.wi-glass`), bare upper-right X
 * (`CARD_CLOSE`), scroll-revealed header rule (`data-scroll-header-rule` / `data-scroll-header-body`),
 * and per-user `localStorage` persistence (`colorPaletteStore.ts`).
 */
import { DEFAULT_TRIM } from '../../shared/protocol'
import './color-palette.css'
import { CARD_CLOSE } from './cardClose'
import { appearModal, cancelModalDissolve, dissolveModalOut } from './hudScan'
import { SIGNATURE_TINTS } from '../vehicles/tints'
import {
  MAX_PALETTE_LABEL,
  MAX_SAVED_PALETTES,
  loadSavedPalettes,
  normalizeHex,
  paletteDisplayLabel,
  paletteMatches,
  persistSavedPalettes,
  removePalettePair,
  savePalettePair,
  type PaletteStorageLike,
  type SavedColorPalette,
} from './colorPaletteStore'

const DICE_GLYPH = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3" y="3" width="18" height="18" rx="4" fill="none" stroke="currentColor" stroke-width="1.8"/><path fill="currentColor" d="M8.5 8.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Zm10 0a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0ZM13.5 12a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Zm-5 3.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Zm10 0a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z"/></svg>'
const CHECK_GLYPH = '<svg class="cp-check" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 12.5 9.8 17.2 19 8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'
const REMOVE_GLYPH = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7 7L17 17M17 7L7 17"/></svg>'

export interface ColorPaletteModalOptions {
  /** Host shell element (`.mira-shell`) so native `dialog[open]` triggers shared chrome & right-UX hide. */
  host: HTMLElement
  /** Current live vehicle colours (`#rrggbb`). */
  getColors(): { body: string; accent: string; trim?: string }
  /** Live update from a colour picker inside the modal. */
  onColor(key: 'body' | 'accent' | 'trim', value: string): void
  /** Apply a saved or signature `(body, accent, trim)` set immediately (live vehicle + room profile + persisted player choice). */
  onApplyPair(body: string, accent: string, signatureKind?: string, trim?: string): void
  /** Trigger the shared Randomize colour pair flow. */
  onRandomize(): void
  /** Called whenever the modal opens or closes (for throttle block / cursor lock). */
  onVisibilityChange?(open: boolean): void
  /** Optional storage override for tests. */
  storage?: PaletteStorageLike | null
}

export class ColorPaletteModal {
  readonly dialog: HTMLDialogElement
  private readonly bodyInput: HTMLInputElement
  private readonly accentInput: HTMLInputElement
  /** The third colour (issue 529). */
  private readonly trimInput: HTMLInputElement
  private readonly previewTrim: HTMLSpanElement
  private readonly previewBody: HTMLSpanElement
  private readonly previewAccent: HTMLSpanElement
  private readonly labelInput: HTMLInputElement
  private readonly statusEl: HTMLParagraphElement
  private readonly countEl: HTMLSpanElement
  private readonly emptyEl: HTMLParagraphElement
  private readonly gridEl: HTMLUListElement
  private readonly signatureGridEl: HTMLUListElement
  private readonly closeBtn: HTMLButtonElement
  private readonly abort = new AbortController()
  private items: SavedColorPalette[]
  private opener?: HTMLElement

  constructor(private readonly options: ColorPaletteModalOptions) {
    this.items = loadSavedPalettes(options.storage)
    const dialog = document.createElement('dialog')
    dialog.className = 'color-palette-dialog modal-card wi-glass'
    dialog.tabIndex = -1
    dialog.setAttribute('closedby', 'any')
    dialog.setAttribute('aria-labelledby', 'color-palette-title')
    dialog.innerHTML = `
      <header data-scroll-header-rule>
        <h2 id="color-palette-title">Color Palette</h2>
        <button type="button" class="card-close" aria-label="Close" data-tip="Close">${CARD_CLOSE}</button>
      </header>
      <div class="cp-body" data-scroll-header-body>
        <section class="cp-current" aria-label="Current colors">
          <div class="cp-live-row">
            <span class="cp-dual" aria-hidden="true"><span class="cp-preview-body"></span><span class="cp-preview-accent"></span><span class="cp-preview-trim cp-trim"></span></span>
            <label class="cp-swatch" title="Body color">
              <input type="color" data-cp-tint="body" aria-label="Body color">
              <span>Body</span>
            </label>
            <label class="cp-swatch" title="Accent color">
              <input type="color" data-cp-tint="accent" aria-label="Accent color">
              <span>Accent</span>
            </label>
            <label class="cp-swatch" title="Trim color">
              <input type="color" data-cp-tint="trim" aria-label="Trim color">
              <span>Trim</span>
            </label>
            <button type="button" class="cp-randomize" title="Pick a new pair of colors">${DICE_GLYPH}<span>Randomize</span></button>
          </div>
          <form class="cp-save-row" novalidate>
            <div class="cp-label-field wi-pill-field">
              <label class="wi-pill-label" for="cp-label-input">Name</label>
              <input id="cp-label-input" type="text" class="cp-label-input wi-pill-input" maxlength="${MAX_PALETTE_LABEL}" placeholder="Optional" aria-label="Palette name" autocomplete="off" spellcheck="false">
            </div>
            <button type="submit" class="cp-save-btn">+ Save current</button>
          </form>
          <p class="cp-status" role="status" aria-live="polite"></p>
        </section>
        <section class="cp-saved" aria-label="My Palettes">
          <div class="cp-saved-head">
            <h3>My Palettes</h3>
            <span class="cp-count"></span>
          </div>
          <p class="cp-empty">No saved palettes yet. Pick Body, Accent and Trim colors above, then select + Save current.</p>
          <ul class="cp-grid"></ul>
        </section>
        <section class="cp-saved cp-signatures" aria-label="Signature Presets">
          <div class="cp-saved-head">
            <h3>Signature Presets</h3>
          </div>
          <ul class="cp-grid cp-signature-grid"></ul>
        </section>
      </div>
    `
    this.dialog = dialog
    this.closeBtn = dialog.querySelector<HTMLButtonElement>('.card-close')!
    this.bodyInput = dialog.querySelector<HTMLInputElement>('input[data-cp-tint="body"]')!
    this.accentInput = dialog.querySelector<HTMLInputElement>('input[data-cp-tint="accent"]')!
    this.previewBody = dialog.querySelector<HTMLSpanElement>('.cp-preview-body')!
    this.previewAccent = dialog.querySelector<HTMLSpanElement>('.cp-preview-accent')!
    this.trimInput = dialog.querySelector<HTMLInputElement>('input[data-cp-tint="trim"]')!
    this.previewTrim = dialog.querySelector<HTMLSpanElement>('.cp-preview-trim')!
    this.labelInput = dialog.querySelector<HTMLInputElement>('.cp-label-input')!
    this.statusEl = dialog.querySelector<HTMLParagraphElement>('.cp-status')!
    this.countEl = dialog.querySelector<HTMLSpanElement>('.cp-count')!
    this.emptyEl = dialog.querySelector<HTMLParagraphElement>('.cp-empty')!
    this.gridEl = dialog.querySelector<HTMLUListElement>('.cp-grid')!
    this.signatureGridEl = dialog.querySelector<HTMLUListElement>('.cp-signature-grid')!

    const signal = this.abort.signal
    this.closeBtn.addEventListener('click', () => this.close(), { signal })

    // Dismiss on backdrop click (covers browsers without native closedby="any").
    dialog.addEventListener('click', event => {
      if (event.target === dialog) this.close()
    }, { signal })

    dialog.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        this.close()
      }
    }, { signal })

    dialog.addEventListener('close', () => {
      if (dialog.parentElement) dialog.remove()
      const opener = this.opener
      this.opener = undefined
      this.options.onVisibilityChange?.(false)
      if (opener?.isConnected && !opener.closest('[hidden], [inert]')) opener.focus({ preventScroll: true })
    }, { signal })

    this.bodyInput.addEventListener('input', () => {
      this.options.onColor('body', this.bodyInput.value)
      this.syncLiveColors()
    }, { signal })

    this.accentInput.addEventListener('input', () => {
      this.options.onColor('accent', this.accentInput.value)
      this.syncLiveColors()
    }, { signal })

    this.trimInput.addEventListener('input', () => {
      this.options.onColor('trim', this.trimInput.value)
      this.syncLiveColors()
    }, { signal })

    dialog.querySelector<HTMLButtonElement>('.cp-randomize')!.addEventListener('click', () => {
      this.options.onRandomize()
      this.syncLiveColors()
      this.setStatus('')
    }, { signal })

    dialog.querySelector<HTMLFormElement>('.cp-save-row')!.addEventListener('submit', event => {
      event.preventDefault()
      this.saveCurrent()
    }, { signal })

    this.renderSignaturePresets()
  }

  get isOpen(): boolean {
    return this.dialog.open || this.dialog.hasAttribute('open')
  }

  get savedCount(): number {
    return this.items.length
  }

  open(): void {
    if (this.isOpen) return
    this.opener = typeof HTMLElement !== 'undefined' && typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : undefined
    this.items = loadSavedPalettes(this.options.storage)
    this.labelInput.value = ''
    this.setStatus('')
    this.syncLiveColors()
    this.renderList()
    if (this.dialog.parentElement !== this.options.host) this.options.host.append(this.dialog)
    if (typeof this.dialog.showModal === 'function') this.dialog.showModal()
    else this.dialog.setAttribute('open', '')
    this.dialog.focus?.({ preventScroll: true })
    appearModal(this.dialog, { shell: this.options.host, key: 'color-palette' })
    this.options.onVisibilityChange?.(true)
  }

  close(animate = true): void {
    if (!this.isOpen) return
    if (animate) dissolveModalOut(this.dialog, { shell: this.options.host, key: 'color-palette' })
    else cancelModalDissolve(this.dialog, 'color-palette')
    if (typeof this.dialog.close === 'function') {
      try {
        this.dialog.close()
      } catch {
        this.dialog.removeAttribute('open')
        this.dialog.dispatchEvent(new Event('close'))
      }
    } else {
      this.dialog.removeAttribute('open')
      this.dialog.dispatchEvent(new Event('close'))
    }
  }

  /** Keep the live pickers, preview chip, and active swatch ring aligned with current vehicle colours. */
  syncLiveColors(): void {
    const current = this.options.getColors()
    const body = normalizeHex(current.body) ?? '#1768b4'
    const accent = normalizeHex(current.accent) ?? '#49e6ff'
    if (this.bodyInput.value.toLowerCase() !== body) this.bodyInput.value = body
    if (this.accentInput.value.toLowerCase() !== accent) this.accentInput.value = accent
    const trim = normalizeHex(current.trim) ?? DEFAULT_TRIM
    if (this.trimInput.value.toLowerCase() !== trim) this.trimInput.value = trim
    this.previewBody.style.background = body
    this.previewAccent.style.background = accent
    this.previewTrim.style.background = trim
    this.syncActiveState(body, accent, trim)
  }

  private saveCurrent(): void {
    const current = this.options.getColors()
    const body = normalizeHex(this.bodyInput.value) ?? normalizeHex(current.body)
    const accent = normalizeHex(this.accentInput.value) ?? normalizeHex(current.accent)
    if (!body || !accent) return
    const trim = normalizeHex(this.trimInput.value) ?? normalizeHex(current.trim) ?? DEFAULT_TRIM
    const result = savePalettePair(this.items, { body, accent, trim, label: this.labelInput.value })
    if (!result.entry) return
    this.items = result.items
    persistSavedPalettes(this.items, this.options.storage)
    this.labelInput.value = ''
    this.renderList()
    this.setStatus(result.updated ? 'Updated saved pair.' : 'Saved to palette.')
  }

  private applyEntry(entry: SavedColorPalette): void {
    this.options.onApplyPair(entry.body, entry.accent, undefined, entry.trim ?? DEFAULT_TRIM)
    this.syncLiveColors()
    this.setStatus(`Applied ${paletteDisplayLabel(entry)}.`)
  }

  private removeEntry(id: string): void {
    this.items = removePalettePair(this.items, id)
    persistSavedPalettes(this.items, this.options.storage)
    this.renderList()
    this.setStatus('Removed pair.')
  }

  private setStatus(text: string): void {
    if (this.statusEl.textContent !== text) this.statusEl.textContent = text
  }

  private syncActiveState(body: string, accent: string, trim: string = DEFAULT_TRIM): void {
    for (const grid of [this.gridEl, this.signatureGridEl]) {
      for (const li of grid.querySelectorAll<HTMLLIElement>('.cp-item')) {
        const active = li.dataset.body === body && li.dataset.accent === accent && (li.dataset.trim ?? DEFAULT_TRIM) === trim
        li.classList.toggle('is-active', active)
        const btn = li.querySelector<HTMLButtonElement>('.cp-apply')
        if (btn) btn.setAttribute('aria-pressed', String(active))
      }
    }
  }

  private renderSignaturePresets(): void {
    const current = this.options.getColors()
    const curBody = normalizeHex(current.body) ?? ''
    const curAccent = normalizeHex(current.accent) ?? ''
    this.signatureGridEl.textContent = ''
    for (const [kind, preset] of Object.entries(SIGNATURE_TINTS)) {
      const body = preset.body.toLowerCase()
      const accent = preset.accent.toLowerCase()
      const active = body === curBody && accent === curAccent
      const li = document.createElement('li')
      li.className = active ? 'cp-item cp-signature-item is-active' : 'cp-item cp-signature-item'
      li.dataset.signatureKind = kind
      li.dataset.body = body
      li.dataset.accent = accent

      const applyBtn = document.createElement('button')
      applyBtn.type = 'button'
      applyBtn.className = 'cp-apply'
      applyBtn.setAttribute('aria-pressed', String(active))
      applyBtn.title = `Apply ${preset.label}`

      const dual = document.createElement('span')
      dual.className = 'cp-dual'
      dual.setAttribute('aria-hidden', 'true')
      const sBody = document.createElement('span')
      sBody.style.background = body
      const sAccent = document.createElement('span')
      sAccent.style.background = accent
      dual.append(sBody, sAccent)

      const meta = document.createElement('span')
      meta.className = 'cp-meta'
      const nameEl = document.createElement('span')
      nameEl.className = 'cp-name'
      nameEl.textContent = preset.label
      const hexEl = document.createElement('span')
      hexEl.className = 'cp-hex'
      hexEl.textContent = `${body.toUpperCase()} / ${accent.toUpperCase()}`
      meta.append(nameEl, hexEl)

      applyBtn.append(dual, meta)
      applyBtn.insertAdjacentHTML('beforeend', CHECK_GLYPH)
      applyBtn.addEventListener('click', () => {
        this.options.onApplyPair(body, accent, kind)
        this.syncLiveColors()
        this.setStatus(`Applied ${preset.label}.`)
      }, { signal: this.abort.signal })

      li.append(applyBtn)
      this.signatureGridEl.append(li)
    }
  }

  private renderList(): void {
    const current = this.options.getColors()
    const curBody = normalizeHex(current.body) ?? ''
    const curAccent = normalizeHex(current.accent) ?? ''
    this.countEl.textContent = `${this.items.length} / ${MAX_SAVED_PALETTES}`
    this.emptyEl.hidden = this.items.length > 0
    this.gridEl.hidden = this.items.length === 0
    this.gridEl.textContent = ''

    for (const entry of this.items) {
      const li = document.createElement('li')
      const active = paletteMatches(entry, curBody, curAccent, normalizeHex(current.trim) ?? DEFAULT_TRIM)
      li.className = active ? 'cp-item is-active' : 'cp-item'
      li.dataset.paletteId = entry.id
      li.dataset.body = entry.body
      li.dataset.accent = entry.accent
      li.dataset.trim = entry.trim ?? DEFAULT_TRIM

      const applyBtn = document.createElement('button')
      applyBtn.type = 'button'
      applyBtn.className = 'cp-apply'
      applyBtn.setAttribute('aria-pressed', String(active))
      const display = paletteDisplayLabel(entry)
      applyBtn.title = `Apply ${display}`

      const dual = document.createElement('span')
      dual.className = 'cp-dual'
      dual.setAttribute('aria-hidden', 'true')
      const sBody = document.createElement('span')
      sBody.style.background = entry.body
      const sAccent = document.createElement('span')
      sAccent.style.background = entry.accent
      const sTrim = document.createElement('span')
      sTrim.className = 'cp-trim'
      sTrim.style.background = entry.trim ?? DEFAULT_TRIM
      dual.append(sBody, sAccent, sTrim)

      const meta = document.createElement('span')
      meta.className = 'cp-meta'
      const nameEl = document.createElement('span')
      nameEl.className = 'cp-name'
      nameEl.textContent = display
      meta.append(nameEl)
      if (entry.label) {
        const hexEl = document.createElement('span')
        hexEl.className = 'cp-hex'
        hexEl.textContent = `${entry.body.toUpperCase()} / ${entry.accent.toUpperCase()}`
        meta.append(hexEl)
      }

      applyBtn.append(dual, meta)
      applyBtn.insertAdjacentHTML('beforeend', CHECK_GLYPH)
      applyBtn.addEventListener('click', () => this.applyEntry(entry), { signal: this.abort.signal })

      const removeBtn = document.createElement('button')
      removeBtn.type = 'button'
      removeBtn.className = 'cp-remove'
      removeBtn.setAttribute('aria-label', `Remove ${display}`)
      removeBtn.title = 'Remove saved pair'
      removeBtn.innerHTML = REMOVE_GLYPH
      removeBtn.addEventListener('click', () => this.removeEntry(entry.id), { signal: this.abort.signal })

      li.append(applyBtn, removeBtn)
      this.gridEl.append(li)
    }
  }

  dispose(): void {
    this.close(false)
    cancelModalDissolve(this.dialog, 'color-palette')
    this.abort.abort()
    this.dialog.remove()
  }
}
