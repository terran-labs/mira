/**
 * Blocking invariants for #460 per-user Saved Color Palette:
 *   - Versioned localStorage persistence (`mira.savedPalettes`), corrupt-storage resilience,
 *     hex validation, label trimming, deduplication/update, removal, and cap (24).
 *   - Smoked-glass modal contract: native `<dialog class="color-palette-dialog modal-card wi-glass">`,
 *     bare upper-right X (`CARD_CLOSE`), scroll-revealed header rule (`data-scroll-header-rule` /
 *     `data-scroll-header-body`, zero static border-bottom under header), blocking-modal right-UX
 *     auto-hide, Escape + backdrop dismissal, live save/apply/remove, and zero banned words.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_PALETTE_LABEL,
  MAX_SAVED_PALETTES,
  PALETTE_SCHEMA_VERSION,
  PALETTE_STORAGE_KEY,
  cleanPaletteLabel,
  loadSavedPalettes,
  normalizeHex,
  paletteDisplayLabel,
  paletteMatches,
  persistSavedPalettes,
  removePalettePair,
  savePalettePair,
  type PaletteStorageLike,
} from '../../src/ui/colorPaletteStore'
import { ColorPaletteModal } from '../../src/ui/ColorPaletteModal'
import { SIGNATURE_TINTS } from '../../src/vehicles/tints'
import { DEFAULT_TRIM } from '../../shared/protocol'
import { CARD_CLOSE } from '../../src/ui/cardClose'
// @ts-expect-error untyped ESM helper in tools/lib
import { bannedWords } from '../../tools/lib/public-words.mjs'

const source = (rel: string) => readFileSync(new URL('../../src/ui/' + rel, import.meta.url), 'utf8')

function memoryStorage(initial?: Record<string, string>): PaletteStorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial ?? {}))
  return {
    data,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value) },
  }
}

class FakeClassList {
  private readonly set = new Set<string>()
  add(...tokens: string[]): void { for (const t of tokens) if (t) this.set.add(t) }
  remove(...tokens: string[]): void { for (const t of tokens) this.set.delete(t) }
  contains(token: string): boolean { return this.set.has(token) }
  toggle(token: string, force?: boolean): boolean {
    const next = force ?? !this.set.has(token)
    if (next) this.set.add(token)
    else this.set.delete(token)
    return next
  }
}

class FakeEl {
  className = ''
  classList = new FakeClassList()
  dataset: Record<string, string> = {}
  attrs = new Map<string, string>()
  style: Record<string, string> = {}
  parentElement: FakeEl | null = null
  children: FakeEl[] = []
  hidden = false
  open = false
  value = ''
  title = ''
  type = ''
  private _text = ''
  private _html = ''
  private listeners = new Map<string, Array<(e: any) => void>>()
  private queryMap = new Map<string, FakeEl>()

  constructor(readonly tagName = 'DIV') {}

  get textContent(): string { return this._text }
  set textContent(v: string) {
    this._text = v
    if (v === '') this.children = []
  }

  get innerHTML(): string { return this._html }
  set innerHTML(html: string) {
    this._html = html
    if (this.tagName === 'DIALOG') {
      const bind = (sel: string, tag: string) => {
        const el = new FakeEl(tag)
        el.parentElement = this
        this.children.push(el)
        this.queryMap.set(sel, el)
        return el
      }
      bind('.card-close', 'BUTTON')
      bind('input[data-cp-tint="body"]', 'INPUT')
      bind('input[data-cp-tint="accent"]', 'INPUT')
      bind('.cp-preview-body', 'SPAN')
      bind('.cp-preview-accent', 'SPAN')
      bind('input[data-cp-tint="trim"]', 'INPUT')
      bind('.cp-preview-trim', 'SPAN')
      bind('.cp-label-input', 'INPUT')
      bind('.cp-status', 'P')
      bind('.cp-count', 'SPAN')
      bind('.cp-empty', 'P')
      bind('.cp-grid', 'UL')
      bind('.cp-signature-grid', 'UL')
      bind('.cp-randomize', 'BUTTON')
      bind('.cp-save-row', 'FORM')
    }
  }

  insertAdjacentHTML(_pos: string, html: string): void { this._html += html }
  setAttribute(name: string, value: string): void { this.attrs.set(name, value); if (name === 'open') this.open = true }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null }
  hasAttribute(name: string): boolean { return this.attrs.has(name) }
  removeAttribute(name: string): void { this.attrs.delete(name); if (name === 'open') this.open = false }
  focus(): void {}

  append(...nodes: FakeEl[]): void {
    for (const node of nodes) {
      node.parentElement = this
      this.children.push(node)
    }
  }

  remove(): void {
    if (!this.parentElement) return
    const idx = this.parentElement.children.indexOf(this)
    if (idx >= 0) this.parentElement.children.splice(idx, 1)
    this.parentElement = null
  }

  showModal(): void {
    this.open = true
    this.attrs.set('open', '')
  }

  close(): void {
    if (!this.open) return
    this.open = false
    this.attrs.delete('open')
    this.dispatchEvent({ type: 'close', target: this })
  }

  addEventListener(type: string, fn: (e: any) => void, opts?: { signal?: AbortSignal }): void {
    if (opts?.signal?.aborted) return
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
    opts?.signal?.addEventListener('abort', () => {
      const i = list.indexOf(fn)
      if (i >= 0) list.splice(i, 1)
    })
  }

  dispatchEvent(event: any): boolean {
    const e = typeof event === 'string' ? { type: event, target: this } : event
    if (!e.preventDefault) e.preventDefault = () => {}
    if (!e.stopPropagation) e.stopPropagation = () => {}
    for (const fn of [...(this.listeners.get(e.type) ?? [])]) fn(e)
    return true
  }

  querySelector(selector: string): FakeEl | null {
    const direct = this.queryMap.get(selector)
    if (direct) return direct
    if (selector.startsWith('.')) {
      const cls = selector.slice(1)
      const walk = (n: FakeEl): FakeEl | null => {
        for (const c of n.children) {
          if (c.className.split(/\s+/).includes(cls) || c.classList.contains(cls)) return c
          const found = walk(c)
          if (found) return found
        }
        return null
      }
      return walk(this)
    }
    return null
  }

  querySelectorAll(selector: string): FakeEl[] {
    if (!selector.startsWith('.')) return []
    const cls = selector.slice(1)
    const out: FakeEl[] = []
    const walk = (n: FakeEl) => {
      for (const c of n.children) {
        if (c.className.split(/\s+/).includes(cls) || c.classList.contains(cls)) out.push(c)
        walk(c)
      }
    }
    walk(this)
    return out
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('colorPaletteStore persistence and list invariants', () => {
  it('validates and normalizes hex colours and labels', () => {
    expect(normalizeHex('#1768B4')).toBe('#1768b4')
    expect(normalizeHex('  #0a0b0c  ')).toBe('#0a0b0c')
    expect(normalizeHex('#fff')).toBeNull()
    expect(normalizeHex('blue')).toBeNull()
    expect(normalizeHex(null)).toBeNull()
    expect(cleanPaletteLabel('   Midnight   Cobalt   ')).toBe('Midnight Cobalt')
    expect(cleanPaletteLabel('x'.repeat(MAX_PALETTE_LABEL + 10)).length).toBe(MAX_PALETTE_LABEL)
  })

  it('persists versioned JSON and survives corrupt, wrong-version, or throwing storage', () => {
    const store = memoryStorage()
    const saved = savePalettePair([], { body: '#0D2B6B', accent: '#111111', label: 'Blue & Black' })
    expect(saved.entry).toMatchObject({ body: '#0d2b6b', accent: '#111111', label: 'Blue & Black' })
    expect(persistSavedPalettes(saved.items, store)).toBe(true)
    const raw = JSON.parse(store.data.get(PALETTE_STORAGE_KEY)!)
    expect(raw.version).toBe(PALETTE_SCHEMA_VERSION)
    expect(loadSavedPalettes(store)).toEqual(saved.items)

    // Corrupt JSON
    expect(loadSavedPalettes(memoryStorage({ [PALETTE_STORAGE_KEY]: '{bad json' }))).toEqual([])
    // Wrong version
    expect(loadSavedPalettes(memoryStorage({ [PALETTE_STORAGE_KEY]: JSON.stringify({ version: 99, items: saved.items }) }))).toEqual([])
    // Malformed entries and duplicates are filtered cleanly
    const messy = memoryStorage({
      [PALETTE_STORAGE_KEY]: JSON.stringify({
        version: PALETTE_SCHEMA_VERSION,
        items: [
          { body: '#123456', accent: '#abcdef', label: 'Good' },
          { body: '#123456', accent: '#ABCDEF', label: 'Duplicate' },
          { body: 'not-a-hex', accent: '#111111', label: 'Invalid' },
          null,
        ],
      }),
    })
    expect(loadSavedPalettes(messy)).toHaveLength(1)
    expect(loadSavedPalettes(messy)[0].label).toBe('Good')

    // Throwing storage never crashes
    const broken: PaletteStorageLike = {
      getItem: () => { throw new Error('denied') },
      setItem: () => { throw new Error('quota') },
    }
    expect(loadSavedPalettes(broken)).toEqual([])
    expect(persistSavedPalettes(saved.items, broken)).toBe(false)
  })

  it('deduplicates pairs, updates labels cleanly, supports blank labels, removes, and caps at 24', () => {
    let list = savePalettePair([], { body: '#0033aa', accent: '#050505', label: '' }).items
    expect(paletteDisplayLabel(list[0])).toBe('#0033AA / #050505')
    expect(paletteMatches(list[0], '#0033AA', '#050505')).toBe(true)

    // Re-saving same pair with a label updates in place without duplicating
    const updated = savePalettePair(list, { body: '#0033aa', accent: '#050505', label: 'Stealth Blue' })
    expect(updated.updated).toBe(true)
    expect(updated.items).toHaveLength(1)
    expect(updated.items[0].label).toBe('Stealth Blue')

    // Re-saving same pair with blank label preserves existing label
    const kept = savePalettePair(updated.items, { body: '#0033aa', accent: '#050505', label: '   ' })
    expect(kept.updated).toBe(true)
    expect(kept.items[0].label).toBe('Stealth Blue')

    // Cap at MAX_SAVED_PALETTES (24)
    list = []
    for (let i = 0; i < MAX_SAVED_PALETTES + 5; i++) {
      const hex = '#' + i.toString(16).padStart(6, '0')
      list = savePalettePair(list, { body: hex, accent: '#000000', label: `P${i}` }).items
    }
    expect(list).toHaveLength(MAX_SAVED_PALETTES)
    expect(list[0].label).toBe(`P${MAX_SAVED_PALETTES + 4}`)

    // Remove by id
    const removed = removePalettePair(list, list[0].id)
    expect(removed).toHaveLength(MAX_SAVED_PALETTES - 1)
  })
})

describe('ColorPaletteModal UX rules and interaction flow', () => {
  function setupModal(initial = { body: '#1768b4', accent: '#49e6ff' }) {
    vi.stubGlobal('document', { createElement: (tag: string) => new FakeEl(tag.toUpperCase()) })
    vi.stubGlobal('Event', class { constructor(readonly type: string) {} })
    const host = new FakeEl('DIV')
    host.className = 'mira-shell exploration-ui'
    const storage = memoryStorage()
    const current = { ...initial }
    const onColor = vi.fn((key: 'body' | 'accent', value: string) => { current[key] = value })
    const onApplyPair = vi.fn((body: string, accent: string, _sig?: string) => { current.body = body; current.accent = accent })
    const onRandomize = vi.fn(() => { current.body = '#cc5500'; current.accent = '#ffd000' })
    const onVisibilityChange = vi.fn()
    const modal = new ColorPaletteModal({
      host: host as unknown as HTMLElement,
      getColors: () => current,
      onColor,
      onApplyPair,
      onRandomize,
      onVisibilityChange,
      storage,
    })
    return { host, storage, current, onColor, onApplyPair, onRandomize, onVisibilityChange, modal }
  }

  it('uses shared smoked-glass chrome, bare CARD_CLOSE X, scroll-header-rule, and hides right UX while open', () => {
    const { modal, host, onVisibilityChange } = setupModal()
    expect(modal.dialog.className).toContain('modal-card')
    expect(modal.dialog.className).toContain('wi-glass')
    expect(modal.dialog.getAttribute('closedby')).toBe('any')
    expect(modal.dialog.innerHTML).toContain('data-scroll-header-rule')
    expect(modal.dialog.innerHTML).toContain('data-scroll-header-body')
    expect(modal.dialog.innerHTML).toContain(CARD_CLOSE)
    expect(modal.dialog.innerHTML).toContain('class="card-close"')

    // Shared CSS contract: native dialog[open] hides inspector, tooltip, and FPS meter with 24px rightward rail fade.
    expect(source('inspector/inspector.css')).toMatch(/:has\(dialog\[open\][^{]+\.world-inspector:not\(\.lobby-settings\), \.wi-tooltip, \.fps-meter\)\s*\{\s*opacity: 0; translate: 24px 0; pointer-events: none;/)
    // No static border-bottom under the modal's fixed scrolling header; uses shared ::after driven by --scroll-rule-opacity.
    expect(source('color-palette.css')).not.toMatch(/header\s*\{[^}]*border-bottom/)
    // Zero banned words in modal copy.
    expect(bannedWords(modal.dialog.innerHTML)).toEqual([])

    modal.open()
    expect(modal.isOpen).toBe(true)
    expect(host.children).toContain(modal.dialog as unknown as FakeEl)
    expect(onVisibilityChange).toHaveBeenLastCalledWith(true)

    // Close via Escape
    ;(modal.dialog as unknown as FakeEl).dispatchEvent({ type: 'keydown', key: 'Escape' })
    expect(modal.isOpen).toBe(false)
    expect(onVisibilityChange).toHaveBeenLastCalledWith(false)

    // Re-open and close via backdrop click
    modal.open()
    expect(modal.isOpen).toBe(true)
    ;(modal.dialog as unknown as FakeEl).dispatchEvent({ type: 'click', target: modal.dialog })
    expect(modal.isOpen).toBe(false)

    // Re-open and close via bare X button
    modal.open()
    ;(modal.dialog as unknown as FakeEl).querySelector('.card-close')!.dispatchEvent('click')
    expect(modal.isOpen).toBe(false)
    modal.dispose()
  })

  it('saves, applies, marks active, persists, and removes custom pairs cleanly', () => {
    const { modal, storage, current, onApplyPair, onRandomize } = setupModal({ body: '#0d3b99', accent: '#101214' })
    const dlg = modal.dialog as unknown as FakeEl
    modal.open()

    // Empty state shown initially
    expect(dlg.querySelector('.cp-empty')!.hidden).toBe(false)
    expect(dlg.querySelector('.cp-grid')!.hidden).toBe(true)

    // Save Blue & Black pair
    dlg.querySelector('.cp-label-input')!.value = 'Blue & Black'
    dlg.querySelector('.cp-save-row')!.dispatchEvent('submit')
    expect(modal.savedCount).toBe(1)
    expect(dlg.querySelector('.cp-empty')!.hidden).toBe(true)
    expect(dlg.querySelector('.cp-grid')!.hidden).toBe(false)
    expect(loadSavedPalettes(storage)).toHaveLength(1)

    // Randomize changes live colours, then save a blank-label pair
    dlg.querySelector('.cp-randomize')!.dispatchEvent('click')
    expect(onRandomize).toHaveBeenCalledOnce()
    expect(current.body).toBe('#cc5500')
    dlg.querySelector('.cp-save-row')!.dispatchEvent('submit')
    expect(modal.savedCount).toBe(2)

    // One-click apply of the Blue & Black entry updates live colours & active state
    const items = dlg.querySelectorAll('.cp-item')
    const blueItem = items.find(el => el.dataset.body === '#0d3b99')!
    blueItem.querySelector('.cp-apply')!.dispatchEvent('click')
    expect(onApplyPair).toHaveBeenCalledWith('#0d3b99', '#101214', undefined, DEFAULT_TRIM)
    expect(blueItem.classList.contains('is-active')).toBe(true)

    // Remove the Blue & Black entry
    blueItem.querySelector('.cp-remove')!.dispatchEvent('click')
    expect(modal.savedCount).toBe(1)
    expect(loadSavedPalettes(storage)).toHaveLength(1)

    // Signature Presets section renders all built-in presets (Omega + Cyber) and applies them in 1 click
    const sigItems = dlg.querySelectorAll('.cp-signature-item')
    expect(sigItems).toHaveLength(Object.keys(SIGNATURE_TINTS).length)
    const omegaPreset = sigItems.find(el => el.dataset.signatureKind === 'omega')!
    omegaPreset.querySelector('.cp-apply')!.dispatchEvent('click')
    expect(onApplyPair).toHaveBeenLastCalledWith(SIGNATURE_TINTS.omega.body, SIGNATURE_TINTS.omega.accent, 'omega')
    expect(omegaPreset.classList.contains('is-active')).toBe(true)

    const cyberPreset = sigItems.find(el => el.dataset.signatureKind === 'cyber')!
    cyberPreset.querySelector('.cp-apply')!.dispatchEvent('click')
    expect(onApplyPair).toHaveBeenLastCalledWith(SIGNATURE_TINTS.cyber.body, SIGNATURE_TINTS.cyber.accent, 'cyber')
    expect(cyberPreset.classList.contains('is-active')).toBe(true)
    expect(omegaPreset.classList.contains('is-active')).toBe(false)
    modal.dispose()
  })
})
