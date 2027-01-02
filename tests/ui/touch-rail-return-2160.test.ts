/**
 * Regression invariants for #2160 (Touch right rail: closing an open card returns to the card
 * list instead of collapsing Controls).
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CARD_CLOSE } from '../../src/ui/cardClose'
import { Inspector } from '../../src/ui/inspector/Inspector'
import { Shell } from '../../src/ui/Shell'

interface ListenerEntry {
  fn: EventListenerOrEventListenerObject
  capture: boolean
}

class FakeClassList {
  private readonly set = new Set<string>()
  constructor(private readonly owner: FakeElement) {}
  sync(className: string): void {
    this.set.clear()
    for (const token of className.split(/\s+/).filter(Boolean)) this.set.add(token)
  }
  private write(): void { this.owner._className = [...this.set].join(' ') }
  add(...tokens: string[]): void { for (const token of tokens) if (token) this.set.add(token); this.write() }
  remove(...tokens: string[]): void { for (const token of tokens) this.set.delete(token); this.write() }
  contains(token: string): boolean { return this.set.has(token) }
  toggle(token: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(token) : Boolean(force)
    if (next) this.set.add(token); else this.set.delete(token)
    this.write()
    return next
  }
}

interface FakeAnimation {
  playState: 'running' | 'finished' | 'idle'
  currentTime: number
  onfinish: (() => void) | null
  finished: Promise<void>
  cancel: () => void
  complete: () => void
}

function createFakeAnimation(): FakeAnimation {
  let resolveFinished!: () => void
  const finished = new Promise<void>(resolve => { resolveFinished = resolve })
  const anim: FakeAnimation = {
    playState: 'running',
    currentTime: 0,
    onfinish: null,
    finished,
    cancel() {
      anim.playState = 'idle'
      resolveFinished()
    },
    complete() {
      if (anim.playState !== 'running') return
      anim.playState = 'finished'
      anim.onfinish?.()
      resolveFinished()
    },
  }
  return anim
}

let activeRoot: FakeElement | null = null
let activeAnimations: FakeAnimation[] = []

class FakeElement {
  _className = ''
  readonly classList = new FakeClassList(this)
  id = ''
  textContent = ''
  private _innerHTML = ''
  type = ''
  value = ''
  name = ''
  placeholder = ''
  autocomplete = ''
  spellcheck = false
  tabIndex = 0
  open = false
  hidden = false
  inert = false
  scrollTop = 0
  clientHeight = 200
  scrollHeight = 200
  offsetHeight = 48
  clientWidth = 320
  scrollWidth = 320
  dataset: Record<string, string> = {}
  style: Record<string, unknown> = {
    removeProperty(prop: string) { delete this[prop] },
    setProperty(prop: string, val: string) { this[prop] = val },
  }
  attributes = new Map<string, string>()
  parentElement: FakeElement | null = null
  children: FakeElement[] = []
  private readonly listeners = new Map<string, ListenerEntry[]>()

  constructor(readonly tagName: string) {}

  get isConnected(): boolean {
    let cur: FakeElement | null = this
    while (cur) {
      if (cur === activeRoot) return true
      cur = cur.parentElement
    }
    return false
  }

  get lastElementChild(): FakeElement | null { return this.children.at(-1) ?? null }
  get nextElementSibling(): FakeElement | null {
    if (!this.parentElement) return null
    const i = this.parentElement.children.indexOf(this)
    return i >= 0 ? (this.parentElement.children[i + 1] ?? null) : null
  }

  get className(): string { return this._className }
  set className(value: string) { this._className = value; this.classList.sync(value) }

  get innerHTML(): string { return this._innerHTML }
  set innerHTML(value: string) {
    this._innerHTML = value
    this.children = []
    if (value.includes('wi-cards')) {
      const top = new FakeElement('DIV'); top.className = 'wi-top wi-glass'
      const search = new FakeElement('INPUT'); search.className = 'wi-search'; search.type = 'search'
      top.append(search)
      const cards = new FakeElement('DIV'); cards.className = 'wi-cards'
      const detail = new FakeElement('DIV'); detail.className = 'wi-detail wi-glass'; detail.hidden = true
      const sheet = new FakeElement('DIV'); sheet.className = 'wi-sheet wi-glass'; sheet.hidden = true
      const status = new FakeElement('P'); status.className = 'wi-status'; status.setAttribute('role', 'status')
      this.append(top, cards, detail, sheet, status)
    } else if (value.includes('wi-sum')) {
      const h3 = new FakeElement('H3')
      const sum = new FakeElement('SPAN'); sum.className = 'wi-sum'
      const chev = new FakeElement('SPAN'); chev.className = 'wi-chev'
      this.append(h3, sum, chev)
    }
  }

  addEventListener(type: string, fn: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const signal = typeof options === 'object' ? options?.signal : undefined
    if (signal?.aborted) return
    const list = this.listeners.get(type) ?? []
    const entry: ListenerEntry = { fn, capture }
    list.push(entry)
    this.listeners.set(type, list)
    signal?.addEventListener('abort', () => {
      const cur = this.listeners.get(type)
      if (!cur) return
      const idx = cur.indexOf(entry)
      if (idx >= 0) cur.splice(idx, 1)
    }, { once: true })
  }

  dispatchEvent(event: Event): boolean {
    const path: FakeElement[] = []
    for (let cur: FakeElement | null = this; cur; cur = cur.parentElement) path.push(cur)
    let stopped = false
    let immediateStopped = false
    const origStop = event.stopPropagation.bind(event)
    const origStopImmediate = event.stopImmediatePropagation.bind(event)
    event.stopPropagation = () => { stopped = true; origStop() }
    event.stopImmediatePropagation = () => { stopped = true; immediateStopped = true; origStopImmediate() }
    Object.defineProperty(event, 'target', { value: this, configurable: true })

    const invoke = (node: FakeElement, capture: boolean) => {
      Object.defineProperty(event, 'currentTarget', { value: node, configurable: true })
      for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
        if (entry.capture !== capture) continue
        if (typeof entry.fn === 'function') entry.fn.call(node, event)
        else entry.fn.handleEvent(event)
        if (immediateStopped) return
      }
    }
    for (let i = path.length - 1; i >= 0 && !stopped; i--) invoke(path[i]!, true)
    for (let i = 0; i < path.length && !stopped; i++) {
      if (i > 0 && !event.bubbles) break
      invoke(path[i]!, false)
    }
    return !event.defaultPrevented
  }

  click(): void {
    this.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }))
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
    if (name === 'id') this.id = String(value)
  }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null }
  removeAttribute(name: string): void { this.attributes.delete(name) }
  hasAttribute(name: string): boolean { return this.attributes.has(name) }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.remove()
      node.parentElement = this
      this.children.push(node)
    }
  }
  insertBefore(node: FakeElement, ref: FakeElement | null): FakeElement {
    node.remove()
    node.parentElement = this
    const idx = ref ? this.children.indexOf(ref) : -1
    if (idx < 0) this.children.push(node)
    else this.children.splice(idx, 0, node)
    return node
  }
  before(...nodes: FakeElement[]): void {
    const parent = this.parentElement; if (!parent) return
    const idx = parent.children.indexOf(this); if (idx < 0) return
    for (const node of nodes) { node.remove(); node.parentElement = parent }
    parent.children.splice(idx, 0, ...nodes)
  }
  after(...nodes: FakeElement[]): void {
    const parent = this.parentElement; if (!parent) return
    const idx = parent.children.indexOf(this); if (idx < 0) return
    for (const node of nodes) { node.remove(); node.parentElement = parent }
    parent.children.splice(idx + 1, 0, ...nodes)
  }
  replaceWith(node: FakeElement): void {
    const parent = this.parentElement; if (!parent) return
    const idx = parent.children.indexOf(this); if (idx < 0) return
    node.remove(); node.parentElement = parent
    parent.children.splice(idx, 1, node)
    this.parentElement = null
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parentElement = null
    this.children = []
    this.append(...nodes)
  }
  remove(): void {
    if (!this.parentElement) return
    const idx = this.parentElement.children.indexOf(this)
    if (idx >= 0) this.parentElement.children.splice(idx, 1)
    this.parentElement = null
  }
  cloneNode(deep = false): FakeElement {
    const copy = new FakeElement(this.tagName)
    copy.className = this.className
    copy.textContent = this.textContent
    copy.dataset = { ...this.dataset }
    if (deep) for (const child of this.children) copy.append(child.cloneNode(true))
    return copy
  }

  getBoundingClientRect(): DOMRect {
    return { x: 0, y: 0, left: 0, top: 0, right: 320, bottom: 200, width: 320, height: 200, toJSON() { return {} } }
  }
  getClientRects(): DOMRect[] { return [this.getBoundingClientRect()] }
  animate(): FakeAnimation {
    const anim = createFakeAnimation()
    activeAnimations.push(anim)
    return anim
  }
  focus(): void {}
  blur(): void {}

  matches(selector: string, scope?: FakeElement): boolean {
    return selector.split(',').map(s => s.trim()).filter(Boolean).some(part => this.matchesChain(part, scope))
  }

  private matchesChain(selector: string, scope?: FakeElement): boolean {
    const tokens = selector.replace(/\s*>\s*/g, ' > ').trim().split(/\s+/)
    let idx = tokens.length - 1
    let node: FakeElement | null = this
    if (!node.matchesSimple(tokens[idx]!)) return false
    idx--
    while (idx >= 0) {
      if (tokens[idx] === '>') {
        idx--
        const parentSel = tokens[idx]!
        node = node.parentElement
        if (!node) return false
        if (parentSel === ':scope') {
          if (node !== scope) return false
        } else if (!node.matchesSimple(parentSel)) {
          return false
        }
        idx--
      } else {
        const ancestorSel = tokens[idx]!
        let found: FakeElement | null = null
        for (let cur: FakeElement | null = node.parentElement; cur; cur = cur.parentElement) {
          if (ancestorSel === ':scope' ? cur === scope : cur.matchesSimple(ancestorSel)) {
            found = cur
            break
          }
        }
        if (!found) return false
        node = found
        idx--
      }
    }
    return true
  }

  private matchesSimple(sel: string): boolean {
    if (sel === '*') return true
    let rest = sel
    const notMatches = [...rest.matchAll(/:not\(([^)]+)\)/g)]
    for (const m of notMatches) {
      if (this.matchesSimple(m[1]!)) return false
    }
    rest = rest.replace(/:not\([^)]+\)/g, '')
    const tagMatch = rest.match(/^[a-zA-Z][\w-]*/)
    if (tagMatch) {
      if (this.tagName !== tagMatch[0].toUpperCase()) return false
      rest = rest.slice(tagMatch[0].length)
    }
    for (const m of rest.matchAll(/\[([^\]=]+)(?:=["']?([^"'\]]*)["']?)?\]/g)) {
      const attr = m[1]!
      const val = m[2]
      if (attr === 'hidden') {
        if (!this.hidden) return false
      } else if (attr.startsWith('data-')) {
        const key = attr.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
        if (!(key in this.dataset)) return false
        if (val !== undefined && this.dataset[key] !== val) return false
      } else if (val === undefined) {
        if (!this.hasAttribute(attr)) return false
      } else if (this.getAttribute(attr) !== val) {
        return false
      }
    }
    rest = rest.replace(/\[[^\]]+\]/g, '')
    for (const m of rest.matchAll(/\.([\w-]+)/g)) {
      if (!this.classList.contains(m[1]!)) return false
    }
    return true
  }

  closest(selector: string): FakeElement | null {
    for (let cur: FakeElement | null = this; cur; cur = cur.parentElement) {
      if (cur.matches(selector)) return cur
    }
    return null
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = []
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.matches(selector, this)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  contains(target: FakeElement | null): boolean {
    for (let cur: FakeElement | null = target; cur; cur = cur.parentElement) {
      if (cur === this) return true
    }
    return false
  }

  getElementsByClassName(names: string): ArrayLike<FakeElement> & Iterable<FakeElement> {
    const classes = names.trim().split(/\s+/).filter(Boolean)
    const snapshot = () => {
      if (!classes.length) return [] as FakeElement[]
      const out: FakeElement[] = []
      const walk = (node: FakeElement) => {
        for (const child of node.children) {
          if (classes.every(cls => child.classList.contains(cls))) out.push(child)
          walk(child)
        }
      }
      walk(this)
      return out
    }
    return new Proxy([] as FakeElement[], {
      get(_target, prop) {
        const list = snapshot()
        if (prop === 'length') return list.length
        if (prop === Symbol.iterator) return () => list[Symbol.iterator]()
        if (typeof prop === 'string' && /^\d+$/.test(prop)) return list[Number(prop)]
        return Reflect.get(list, prop)
      },
    })
  }
}

function setupHarness(options: { touch: boolean; reducedMotion?: boolean }) {
  activeAnimations = []
  const body = new FakeElement('BODY')
  activeRoot = body
  const shellEl = new FakeElement('DIV')
  shellEl.className = options.touch ? 'mira-shell exploration-ui has-touch is-playing' : 'mira-shell exploration-ui is-playing'
  const controlsBtn = new FakeElement('BUTTON')
  controlsBtn.className = 'shell-menu-button inspector-toggle'
  controlsBtn.setAttribute('aria-pressed', 'false')
  shellEl.append(controlsBtn)
  body.append(shellEl)

  const win = new EventTarget()
  const docTarget = new EventTarget()
  const doc = Object.assign(docTarget, {
    body,
    activeElement: null as FakeElement | null,
    pointerLockElement: null as object | null,
    exitPointerLock: () => { doc.pointerLockElement = null },
    createElement: (tag: string) => new FakeElement(tag.toUpperCase()),
    createComment: () => new FakeElement('#comment'),
  })

  vi.stubGlobal('window', win)
  vi.stubGlobal('document', doc)
  vi.stubGlobal('Element', FakeElement)
  vi.stubGlobal('HTMLElement', FakeElement)
  vi.stubGlobal('CSS', { escape: (s: string) => s })
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion') ? (options.reducedMotion ?? true) : false,
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.stubGlobal('getComputedStyle', () => ({ borderTopLeftRadius: '24px' }))
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('HTMLDetailsElement', class {})

  const inspector = new Inspector(shellEl as unknown as HTMLElement, {
    summary: () => '',
    vehicles: () => ({ options: [], current: '' }),
    onVehicle() {},
    sections: [],
    oneOpen: () => options.touch,
    singlePanel: () => options.touch,
    phonePanels: () => options.touch,
    startOpen: [],
    startClosed: true,
  })

  const addSampleCard = (id: string, title: string) => {
    const bodyEl = new FakeElement('DIV')
    return inspector.addCard(id, title, bodyEl as unknown as HTMLElement, () => '') as unknown as FakeElement
  }
  const gameCard = addSampleCard('game', 'Game')
  const playersCard = addSampleCard('players', 'Players')
  const worldCard = addSampleCard('world', 'World')
  const settingsCard = addSampleCard('performance', 'Settings')
  const chatCard = addSampleCard('chat', 'Chat')

  const canvas = {
    setPointerCapture() {},
    addEventListener() {},
    requestPointerLock: () => Promise.resolve(),
  }
  const gearEl = new FakeElement('DIV')
  const shell = Object.assign(Object.create(Shell.prototype), {
    started: true,
    menuVisible: false,
    userPaused: false,
    _livePhotoOpen: false,
    portalInPlay: false,
    touchPanels: false,
    cursorPending: false,
    cursorRefused: false,
    cursorRequest: 0,
    modeBeforeCard: null,
    daydreamScenicUnlocked: false,
    daydreamLockGraceUntil: 0,
    touch: { layout: options.touch, inUse: options.touch, available: options.touch },
    inspector,
    abort: new AbortController(),
    game: { canvas, input: { suspended: false } },
    gearSelector: { element: gearEl },
    interfaceVeil: { update() {} },
    element: shellEl,
  }) as unknown as {
    panelsOpen: boolean
    touchPanels: boolean
    showPanels(): void
    syncPanels(): boolean
    returnToDriving(): void
  }

  // Wire the exact CONTROLS toggle and Close controls button handlers from Shell.ts.
  controlsBtn.addEventListener('click', () => {
    if (inspector.open) { shell.touchPanels = false; shell.syncPanels() }
    else shell.showPanels()
  })
  const closeAll = new FakeElement('BUTTON')
  closeAll.className = 'panels-close'
  closeAll.addEventListener('click', () => shell.returnToDriving())
  ;(inspector.element as unknown as FakeElement).append(closeAll)

  return {
    shell,
    shellEl,
    inspector,
    inspectorEl: inspector.element as unknown as FakeElement,
    controlsBtn,
    closeAll,
    cards: { game: gameCard, players: playersCard, world: worldCard, performance: settingsCard, chat: chatCard },
  }
}

afterEach(() => {
  activeRoot = null
  activeAnimations = []
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('#2160 touch right rail: closing an open card returns to the card list', () => {
  it('keeps the card list open when closing cards via X or header, and dismisses cleanly via Close controls or Controls toggle', () => {
    const { shell, shellEl, inspector, inspectorEl, controlsBtn, closeAll, cards } = setupHarness({ touch: true })

    // 1. Tap CONTROLS to open the right-rail card list.
    expect(shell.panelsOpen).toBe(false)
    controlsBtn.click()
    expect(shell.panelsOpen).toBe(true)
    expect(inspector.open).toBe(true)
    expect(shellEl.classList.contains('is-panels')).toBe(true)
    expect(inspectorEl.classList.contains('is-single')).toBe(false)
    expect(inspectorEl.querySelectorAll('.wi-cards > .wi-card.is-open')).toHaveLength(0)

    // 2. Open the World card: enters single-panel mode with its own CARD_CLOSE X button.
    cards.world.querySelector('.wi-head')!.click()
    expect(inspectorEl.classList.contains('is-single')).toBe(true)
    expect(cards.world.classList.contains('is-open')).toBe(true)
    const worldClose = cards.world.querySelector('.wi-card-close')!
    expect(worldClose.classList.contains('card-close')).toBe(true)
    expect(worldClose.innerHTML).toBe(CARD_CLOSE)
    expect(worldClose.getAttribute('aria-label')).toBe('Close World')

    // 3. Tap the World card's X: returns directly to the open card list without collapsing Controls.
    worldClose.click()
    expect(inspector.open).toBe(true)
    expect(shell.panelsOpen).toBe(true)
    expect(shellEl.classList.contains('is-panels')).toBe(true)
    expect(inspectorEl.classList.contains('is-single')).toBe(false)
    expect(cards.world.classList.contains('is-open')).toBe(false)
    expect(inspectorEl.querySelectorAll('.wi-cards > .wi-card.is-open')).toHaveLength(0)
    expect(inspectorEl.querySelectorAll('.wi-cards > .wi-card')).toHaveLength(5)

    // 4. Open a second card (Chat) directly from the list, then close via X.
    cards.chat.querySelector('.wi-head')!.click()
    expect(inspectorEl.classList.contains('is-single')).toBe(true)
    expect(cards.chat.classList.contains('is-open')).toBe(true)
    cards.chat.querySelector('.wi-card-close')!.click()
    expect(inspector.open).toBe(true)
    expect(inspectorEl.classList.contains('is-single')).toBe(false)
    expect(cards.chat.classList.contains('is-open')).toBe(false)

    // 5. Open Settings (performance) and close via X, then open Players and close via header tap.
    cards.performance.querySelector('.wi-head')!.click()
    expect(inspectorEl.classList.contains('is-single')).toBe(true)
    expect(cards.performance.classList.contains('is-open')).toBe(true)
    cards.performance.querySelector('.wi-card-close')!.click()
    expect(inspector.open).toBe(true)
    expect(inspectorEl.classList.contains('is-single')).toBe(false)
    expect(cards.performance.classList.contains('is-open')).toBe(false)

    cards.players.querySelector('.wi-head')!.click()
    expect(inspectorEl.classList.contains('is-single')).toBe(true)
    cards.players.querySelector('.wi-head')!.click()
    expect(inspector.open).toBe(true)
    expect(inspectorEl.classList.contains('is-single')).toBe(false)
    expect(cards.players.classList.contains('is-open')).toBe(false)

    // 6. Explicit dismissal via Close controls collapses the drawer cleanly.
    closeAll.click()
    expect(inspector.open).toBe(false)
    expect(shell.panelsOpen).toBe(false)
    expect(shellEl.classList.contains('is-panels')).toBe(false)

    // 7. Reopen CONTROLS -> toggle CONTROLS button while open collapses the drawer cleanly.
    controlsBtn.click()
    expect(inspector.open).toBe(true)
    controlsBtn.click()
    expect(inspector.open).toBe(false)
    expect(shell.panelsOpen).toBe(false)

    // 8. Reopen CONTROLS -> explicit canvas/outside dismissal (returnToDriving) collapses cleanly.
    controlsBtn.click()
    expect(inspector.open).toBe(true)
    shell.returnToDriving()
    expect(inspector.open).toBe(false)
    expect(shell.panelsOpen).toBe(false)

    inspector.dispose()
  })

  it('handles rapid double-taps on the card X during animated close without reopening or collapsing Controls', () => {
    const { inspector, inspectorEl, controlsBtn, cards } = setupHarness({ touch: true, reducedMotion: false })

    controlsBtn.click()
    for (const anim of activeAnimations) anim.complete()
    activeAnimations = []

    cards.world.querySelector('.wi-head')!.click()
    for (const anim of activeAnimations) anim.complete()
    activeAnimations = []
    expect(inspectorEl.classList.contains('is-single')).toBe(true)
    expect(cards.world.classList.contains('is-open')).toBe(true)

    const worldClose = cards.world.querySelector('.wi-card-close')!
    // First tap starts the fold animation; second tap fires mid-fold before onfinish.
    worldClose.click()
    worldClose.click()
    for (const anim of activeAnimations) anim.complete()

    expect(inspector.open).toBe(true)
    expect(inspectorEl.classList.contains('is-single')).toBe(false)
    expect(cards.world.classList.contains('is-open')).toBe(false)

    inspector.dispose()
  })

  it('preserves desktop multi-card right-rail behavior without single-panel mode', () => {
    const { inspector, inspectorEl, cards } = setupHarness({ touch: false })

    inspector.open = true
    cards.game.querySelector('.wi-head')!.click()
    cards.world.querySelector('.wi-head')!.click()

    expect(inspectorEl.classList.contains('is-single')).toBe(false)
    expect(cards.game.classList.contains('is-open')).toBe(true)
    expect(cards.world.classList.contains('is-open')).toBe(true)

    // Closing one desktop card leaves the other open card and the rail intact.
    cards.game.querySelector('.wi-head')!.click()
    expect(inspector.open).toBe(true)
    expect(cards.game.classList.contains('is-open')).toBe(false)
    expect(cards.world.classList.contains('is-open')).toBe(true)

    inspector.dispose()
  })

  it('keeps touch card close X scoped to touch single-card state and preserves Close controls in the card list', () => {
    const phoneCss = readFileSync(new URL('../../src/ui/phone-panels.css', import.meta.url), 'utf8')
    const chromeCss = readFileSync(new URL('../../src/ui/card-chrome.css', import.meta.url), 'utf8')

    expect(chromeCss).toMatch(/\.world-inspector\s+\.wi-card\s*>\s*button\.wi-card-close\s*\{\s*display:\s*none;\s*\}/)
    expect(phoneCss).toMatch(/\.has-touch\s+\.world-inspector\.is-single\s+\.wi-card\.is-open\s*>\s*\.wi-card-close\s*\{[^}]*display:\s*inline-flex/)
    expect(phoneCss).toMatch(/\.has-touch\s+\.world-inspector\.is-single\s*>\s*\.panels-close\s*\{\s*display:\s*none;\s*\}/)
  })
})
