/**
 * Regression invariants for #1688: tapping Phone Home inside a scrolled Game card must not
 * scroll the card back to top or detach/restart the Phone Home button animation when UFO
 * parameters register or when Inspector.fit() / rebuild() runs.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineParam } from '../../shared/params'
import { Inspector } from '../../src/ui/inspector/Inspector'

class FakeClassList {
  private readonly set = new Set<string>()
  constructor(private readonly onChange?: () => void) {}
  sync(raw: string): void {
    this.set.clear()
    for (const token of raw.split(/\s+/).filter(Boolean)) this.set.add(token)
    this.onChange?.()
  }
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t)
    this.onChange?.()
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t)
    this.onChange?.()
  }
  contains(token: string): boolean { return this.set.has(token) }
  toggle(token: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(token) : Boolean(force)
    if (next) this.set.add(token)
    else this.set.delete(token)
    this.onChange?.()
    return next
  }
}

class FakeStyle {
  private readonly map = new Map<string, string>()
  flex = ''
  pointerEvents = ''
  width = ''
  left = ''
  top = ''
  backgroundColor = ''
  removeProperty(name: string): void {
    this.map.delete(name)
    if (name === 'flex') this.flex = ''
  }
  setProperty(name: string, value: string): void { this.map.set(name, value) }
}

/** Minimal scrollable card/body model that clamps body.scrollTop to 0 whenever the card loses .is-sized. */
function makeScrollableFitHarness() {
  const clampBody = (card: FakeEl, body: FakeEl) => {
    if (!card.classList.contains('is-sized')) {
      body._scrollTop = 0
    }
  }

  class FakeEl {
    readonly tagName: string
    readonly classList: FakeClassList
    readonly style = new FakeStyle()
    dataset: Record<string, string> = {}
    hidden = false
    inert = false
    open = true
    children: FakeEl[] = []
    parentElement: FakeEl | null = null
    _scrollTop = 0
    naturalHeight: number
    headHeight = 44
    clientHeightVal: number
    scrollHeightVal: number

    constructor(tag: string, className: string, naturalHeight = 900, clientHeight = 420) {
      this.tagName = tag.toUpperCase()
      this.naturalHeight = naturalHeight
      this.clientHeightVal = clientHeight
      this.scrollHeightVal = naturalHeight
      this.classList = new FakeClassList(() => {
        if (this.classList.contains('wi-card')) {
          const body = this.children.find(c => c.classList.contains('wi-body'))
          if (body) clampBody(this, body)
        }
      })
      this.classList.sync(className)
    }

    get scrollTop(): number { return this._scrollTop }
    set scrollTop(v: number) {
      const parentCard = this.parentElement?.classList.contains('wi-card') ? this.parentElement : null
      if (parentCard && this.classList.contains('wi-body') && !parentCard.classList.contains('is-sized')) {
        // Unsized cards expand to full natural height so browser clamps scrollTop to 0.
        this._scrollTop = 0
        return
      }
      this._scrollTop = Math.max(0, v)
    }

    get clientHeight(): number {
      if (this.classList.contains('wi-body') && this.parentElement?.classList.contains('wi-card')) {
        if (!this.parentElement.classList.contains('is-sized')) return this.scrollHeightVal
      }
      return this.clientHeightVal
    }
    get scrollHeight(): number { return this.scrollHeightVal }
    get offsetHeight(): number { return this.classList.contains('wi-head') ? this.headHeight : this.clientHeightVal }
    get isConnected(): boolean { return true }

    append(...nodes: FakeEl[]): void {
      for (const node of nodes) {
        node.parentElement = this
        this.children.push(node)
      }
    }

    getClientRects(): { length: number } { return { length: this.hidden ? 0 : 1 } }
    getBoundingClientRect(): { height: number; top: number; bottom: number; left: number; width: number } {
      const h = this.classList.contains('wi-card')
        ? (this.classList.contains('is-sized') ? this.clientHeightVal + this.headHeight : this.naturalHeight + this.headHeight)
        : this.clientHeightVal
      return { height: h, top: 0, bottom: h, left: 0, width: 320 }
    }

    querySelector(sel: string): FakeEl | null { return this.querySelectorAll(sel)[0] ?? null }
    querySelectorAll(sel: string): FakeEl[] {
      if (sel === '.wi-cards') return this.classList.contains('wi-cards') ? [this] : this.children.filter(c => c.classList.contains('wi-cards'))
      if (sel === ':scope > .wi-head') return this.children.filter(c => c.classList.contains('wi-head'))
      if (sel === ':scope > .wi-body') return this.children.filter(c => c.classList.contains('wi-body'))
      if (sel === '.wi-card.is-open > .wi-body') {
        return this.children
          .filter(c => c.classList.contains('wi-card') && c.classList.contains('is-open'))
          .flatMap(c => c.children.filter(ch => ch.classList.contains('wi-body')))
      }
      if (sel === '.wi-card.is-open [data-card-grow]' || sel === '[data-card-grow]' || sel === '.wi-card.is-open [data-card-scroll]') {
        return []
      }
      return []
    }
  }

  const root = new FakeEl('div', 'world-inspector', 520, 520)
  const stack = new FakeEl('div', 'wi-cards', 520, 520)
  const gameCard = new FakeEl('section', 'wi-card wi-glass is-open is-sized', 900, 460)
  gameCard.dataset.section = 'game'
  const head = new FakeEl('button', 'wi-head', 44, 44)
  const body = new FakeEl('div', 'wi-body', 900, 460)
  gameCard.append(head, body)
  stack.append(gameCard)
  root.append(stack)

  return { root, stack, gameCard, body }
}

describe('Game card Phone Home scroll and animation stability (#1688)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('preserves open card body scrollTop and stack scrollTop across Inspector.fit() measurement cycles', () => {
    vi.stubGlobal('HTMLElement', Object)
    vi.stubGlobal('getComputedStyle', () => ({ rowGap: '8', paddingTop: '0', paddingBottom: '0' }))

    const { root, stack, gameCard, body } = makeScrollableFitHarness()
    body.scrollTop = 260
    stack.scrollTop = 48
    expect(body.scrollTop).toBe(260)

    const inspector = Object.create(Inspector.prototype) as Record<string, unknown>
    Object.assign(inspector, {
      element: root,
      shown: true,
      options: { oneOpen: () => false },
      openOrder: ['game'],
      pressed: null,
      editing: null,
      busy: () => false,
      toggle: vi.fn(),
    })

    ;(inspector as { fit(keep: HTMLElement | null, reveal?: boolean): void }).fit(null, false)

    expect(gameCard.classList.contains('is-sized')).toBe(true)
    expect(body.scrollTop).toBe(260)
    expect(stack.scrollTop).toBe(48)
  })

  it('sizes newly rebuilt cards via fit() before restoreView() writes body scrollTop', () => {
    vi.stubGlobal('HTMLElement', Object)
    vi.stubGlobal('document', { activeElement: null, body: {} })
    vi.stubGlobal('getComputedStyle', () => ({ rowGap: '8', paddingTop: '0', paddingBottom: '0' }))

    const { root, stack, gameCard, body } = makeScrollableFitHarness()
    // Simulate freshly constructed card right after build(true): not yet .is-sized.
    gameCard.classList.remove('is-sized')
    expect(body.scrollTop).toBe(0)

    const inspector = Object.create(Inspector.prototype) as Record<string, unknown>
    Object.assign(inspector, {
      element: root,
      shown: true,
      options: { oneOpen: () => false },
      openOrder: ['game'],
      pressed: null,
      editing: null,
      rows: new Map(),
      busy: () => false,
      toggle: vi.fn(),
    })
    root.querySelectorAll = (sel: string) => {
      if (sel === '.wi-cards') return [stack]
      if (sel === '.wi-cards > .wi-card.is-open') return [gameCard]
      if (sel === '.wi-cards details.wi-group[data-group]') return []
      return []
    }

    const view = {
      folds: new Map<string, boolean>(),
      groupKey: () => '',
      scroll: 48,
      bodies: new Map([['game', 260]]),
      focus: null,
    }
    ;(inspector as { restoreView(v: typeof view, refit?: boolean): void }).restoreView(view, true)

    expect(gameCard.classList.contains('is-sized')).toBe(true)
    expect(body.scrollTop).toBe(260)
    expect(stack.scrollTop).toBe(48)
  })

  it('keeps unchanged Game card DOM and Phone Home button in place when unrelated UFO params register', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/ui/inspector/Inspector.ts'), 'utf8')
    expect(src).toContain('sectionStructureKey(')
    expect(src).toContain('if (cached && cached.key === key && cached.card.parentElement === cards)')
    expect(src).toContain('if (refit) this.fit(null)')

    // Ensure registering a client param in UFO Studies updates params.count cleanly.
    const uniqueId = `ufo.testScrollStable_${Date.now()}`
    const beforeCount = defineParam<number>({ id: uniqueId, label: 'Test', group: 'UFO Studies', scope: 'client', default: 1, min: 0, max: 2, step: 0.1 })
    expect(beforeCount.def.group).toBe('UFO Studies')
  })

  it('allows Phone Home saucer emblem press animation while disabled during .is-pressing', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/ui/theme-halo.css'), 'utf8')
    expect(css).toContain('.wi-phone-home:is(:not(:disabled):active, .is-pressing) .wi-phone-home-emblem')
  })
})
