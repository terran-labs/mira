/**
 * Regression invariants for #1367 (Open Dimensional portal from universal Search via
 * `portal`, `creator`, or `admin` in both Lobby Search and in-world sidebar SEARCH).
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PORTAL_TITLE } from '../../src/ui/creatorKeyRow'
import {
  matchesPortalSearch,
  openPortal,
  PORTAL_SEARCH_DETAIL,
  PORTAL_SEARCH_ID,
  PORTAL_SEARCH_KEYWORDS,
} from '../../src/ui/creatorReveal'
import { LobbySpotlight, rankSpotlightResults, type SpotlightResult } from '../../src/ui/galaxy/LobbySpotlight'
import { callFriends, command } from '../../src/ui/searchVocabulary'
import { phoneHome } from '../../src/world/ufo/phoneHome'
import { Inspector } from '../../src/ui/inspector/Inspector'

class FakeClassList {
  private readonly set = new Set<string>()
  constructor(private readonly owner: FakeElement) {}
  sync(className: string): void {
    this.set.clear()
    for (const token of className.split(/\s+/).filter(Boolean)) this.set.add(token)
  }
  private write(): void {
    this.owner._className = [...this.set].join(' ')
  }
  add(...tokens: string[]): void {
    for (const token of tokens) if (token) this.set.add(token)
    this.write()
  }
  remove(...tokens: string[]): void {
    for (const token of tokens) this.set.delete(token)
    this.write()
  }
  contains(token: string): boolean {
    return this.set.has(token)
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(token) : Boolean(force)
    if (next) this.set.add(token)
    else this.set.delete(token)
    this.write()
    return next
  }
}

class FakeElement extends EventTarget {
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
  readOnly = false
  maxLength = 0
  enterKeyHint = ''
  htmlFor = ''
  tabIndex = 0
  open = false
  hidden = false
  inert = false
  dataset: Record<string, string> = {}
  style: Record<string, string> = {}
  attributes = new Map<string, string>()
  parentElement: FakeElement | null = null
  children: FakeElement[] = []
  onclick: ((event: Event) => void) | null = null
  focus = vi.fn(() => { activeElement = this })
  blur = vi.fn(() => { if (activeElement === this) activeElement = null })
  select = vi.fn()
  scrollIntoView = vi.fn()

  constructor(readonly tagName: string) {
    super()
  }

  get className(): string { return this._className }
  set className(value: string) { this._className = value; this.classList.sync(value) }

  get innerHTML(): string { return this._innerHTML }
  set innerHTML(value: string) {
    this._innerHTML = value
    this.children = []
    if (value.includes('lobby-spotlight-results')) {
      const header = new FakeElement('HEADER')
      const input = new FakeElement('INPUT'); input.className = 'wi-search wi-glass'; input.type = 'search'
      const clear = new FakeElement('BUTTON'); clear.className = 'rail-search-clear'
      const path = new FakeElement('NAV'); path.className = 'spotlight-path'
      const back = new FakeElement('BUTTON'); back.className = 'finder-back'; back.type = 'button'; back.textContent = 'Find'
      path.append(back)
      const close = new FakeElement('BUTTON'); close.className = 'card-close'; close.hidden = true
      header.append(input, clear, path, close)
      const scroll = new FakeElement('DIV'); scroll.className = 'lobby-spotlight-scroll'
      const list = new FakeElement('DIV'); list.id = 'lobby-spotlight-results'; list.setAttribute('role', 'grid'); list.hidden = true
      const status = new FakeElement('P'); status.className = 'lobby-spotlight-status'; status.setAttribute('role', 'status')
      const refresh = new FakeElement('BUTTON'); refresh.className = 'lobby-spotlight-refresh'; refresh.hidden = true
      scroll.append(list, status, refresh)
      this.append(header, scroll)
    } else if (value.includes('wi-cards')) {
      const top = new FakeElement('DIV'); top.className = 'wi-top wi-glass'
      const search = new FakeElement('INPUT'); search.className = 'wi-search'; search.type = 'search'
      top.append(search)
      const cards = new FakeElement('DIV'); cards.className = 'wi-cards'
      const detail = new FakeElement('DIV'); detail.className = 'wi-detail wi-glass'; detail.hidden = true
      const sheet = new FakeElement('DIV'); sheet.className = 'wi-sheet wi-glass'; sheet.hidden = true
      const status = new FakeElement('P'); status.className = 'wi-status'; status.setAttribute('role', 'status')
      this.append(top, cards, detail, sheet, status)
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
    if (name === 'id') this.id = String(value)
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name)
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.remove()
      node.parentElement = this
      this.children.push(node)
    }
  }

  before(...nodes: FakeElement[]): void {
    const parent = this.parentElement
    if (!parent) return
    const idx = parent.children.indexOf(this)
    if (idx < 0) return
    for (const node of nodes) {
      node.remove()
      node.parentElement = parent
    }
    parent.children.splice(idx, 0, ...nodes)
  }

  replaceWith(node: FakeElement): void {
    const parent = this.parentElement
    if (!parent) return
    const idx = parent.children.indexOf(this)
    if (idx < 0) return
    node.remove()
    node.parentElement = parent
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

  click(): void {
    const event = new Event('click', { bubbles: true, cancelable: true })
    this.onclick?.(event)
    this.dispatchEvent(event)
  }

  matches(selector: string): boolean {
    return selector.split(',').map(s => s.trim()).some(part => this.matchesSingle(part))
  }

  private matchesSingle(selector: string): boolean {
    if (selector === 'dialog.creator-portal[open]') {
      return this.tagName === 'DIALOG' && this.classList.contains('creator-portal') && (this.open || this.hasAttribute('open'))
    }
    if (selector === 'input') return this.tagName === 'INPUT'
    if (selector === 'input[type=search]') return this.tagName === 'INPUT' && this.type === 'search'
    if (selector === 'textarea') return this.tagName === 'TEXTAREA'
    if (selector === 'input[type=number]') return this.tagName === 'INPUT' && this.type === 'number'
    if (selector === 'select') return this.tagName === 'SELECT'
    if (selector === '[role=grid]') return this.getAttribute('role') === 'grid'
    if (selector === '[role=status]') return this.getAttribute('role') === 'status'
    if (selector === '[data-directory]') return 'directory' in this.dataset
    if (selector.startsWith('[data-search-action="') && selector.endsWith('"]')) {
      return this.dataset.searchAction === selector.slice(21, -2)
    }
    if (selector.startsWith('.')) {
      const classes = selector.slice(1).split('.')
      return classes.every(cls => this.classList.contains(cls))
    }
    if (selector === 'details.wi-group') return this.tagName === 'DETAILS' && this.classList.contains('wi-group')
    return false
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this
    while (cur) {
      if (cur.matches(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = []
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  showModal(): void {
    this.open = true
    this.setAttribute('open', '')
  }

  close(): void {
    if (!this.open && !this.hasAttribute('open')) return
    this.open = false
    this.removeAttribute('open')
    this.dispatchEvent(new Event('close'))
  }
}

let activeElement: FakeElement | null = null

function stubDom() {
  activeElement = null
  const shell = new FakeElement('DIV')
  shell.className = 'mira-shell exploration-ui'
  const body = new FakeElement('BODY')
  body.append(shell)
  const docTarget = new EventTarget()
  const win = new EventTarget()
  const doc = Object.assign(docTarget, {
    body,
    get activeElement() { return activeElement },
    createElement: (tag: string) => new FakeElement(tag.toUpperCase()),
    createComment: () => new FakeElement('#comment'),
  })
  let rafQueue: FrameRequestCallback[] = []
  const flushRaf = () => {
    const callbacks = rafQueue
    rafQueue = []
    for (const cb of callbacks) cb(0)
  }
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', doc)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { rafQueue.push(cb); return rafQueue.length })
  vi.stubGlobal('cancelAnimationFrame', () => { rafQueue = [] })
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('HTMLDetailsElement', class {})
  return { shell, body, win, doc, flushRaf }
}

afterEach(() => {
  activeElement = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('#1367 portal search matching', () => {
  it.each([
    'portal',
    'PORTAL',
    'Portal',
    'port',
    'por',
    'creator',
    'CREATOR',
    'crea',
    'cre',
    'admin',
    'ADMIN',
    'adm',
    'inter-dimensional',
    'interdimensional',
    'dimensional',
    'dim',
    'creator portal',
    'admin portal',
    'orta',
    'dmin',
    'reator',
  ])('matches %j', query => {
    expect(matchesPortalSearch(query)).toBe(true)
  })

  it.each(['', '   ', 'a', 'p', 'me', 'in', 'po', 'min', 'audio', 'camera', 'volcano', 'fps', 'settings'])(
    'does not false-match %j',
    query => {
      expect(matchesPortalSearch(query)).toBe(false)
    },
  )

  it('ranks the portal action ahead for portal, creator, and admin while ignoring short fragments', () => {
    const portalItem: SpotlightResult = {
      kind: 'setting',
      id: PORTAL_SEARCH_ID,
      label: PORTAL_TITLE,
      detail: PORTAL_SEARCH_DETAIL,
      keywords: PORTAL_SEARCH_KEYWORDS,
      match: matchesPortalSearch,
      activate: () => {},
    }
    const items: SpotlightResult[] = [
      { kind: 'setting', id: 'audio.master', label: 'Master volume', detail: 'Sound', activate: () => {} },
      portalItem,
    ]
    for (const term of ['portal', 'creator', 'admin', 'PORTAL', 'CREATOR', 'ADMIN', 'inter-dimensional']) {
      expect(rankSpotlightResults(items, term).map(item => item.id)).toEqual([PORTAL_SEARCH_ID])
    }
    expect(rankSpotlightResults(items, 'min').map(item => item.id)).not.toContain(PORTAL_SEARCH_ID)
    expect(rankSpotlightResults(items, 'me').map(item => item.id)).not.toContain(PORTAL_SEARCH_ID)
  })
})

describe('#1367 Lobby & universal Spotlight search opens Dimensional portal', () => {
  it.each(['portal', 'creator', 'admin'])('finds and opens dialog.creator-portal on Enter for %j', query => {
    const { shell } = stubDom()
    const abort = new AbortController()
    const opener = new FakeElement('BUTTON')
    const onBeforeOpen = vi.fn()
    const onClose = vi.fn()
    const spotlight = new LobbySpotlight(shell as unknown as HTMLElement, abort.signal, {
      settings: () => [
        { kind: 'setting', id: 'audio.master', label: 'Master volume', detail: 'Sound', activate: () => {} },
        {
          kind: 'setting',
          id: PORTAL_SEARCH_ID,
          label: PORTAL_TITLE,
          detail: PORTAL_SEARCH_DETAIL,
          keywords: PORTAL_SEARCH_KEYWORDS,
          match: matchesPortalSearch,
          activate: () => { openPortal(shell as unknown as HTMLElement, abort.signal, { onBeforeOpen, onClose }) },
        },
      ],
      savedWorlds: () => [],
      publicResults: async () => [],
    })

    spotlight.show(opener as unknown as HTMLElement)
    const dialogEl = spotlight.element as unknown as FakeElement
    const input = dialogEl.querySelector('input')!
    // Empty query shows Quick settings only, never the portal action.
    expect(dialogEl.querySelector('.spotlight-destination')?.textContent ?? '').not.toContain(PORTAL_TITLE)

    input.value = query
    input.dispatchEvent(new Event('input'))
    const button = dialogEl.querySelector('.spotlight-destination')
    expect(button).not.toBeNull()
    expect(button!.children[0]?.textContent).toBe(PORTAL_TITLE)

    input.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' }))
    expect(spotlight.open).toBe(false)
    expect(onBeforeOpen).toHaveBeenCalledTimes(1)

    const portal = shell.querySelector('dialog.creator-portal[open]')
    expect(portal).not.toBeNull()
    expect(portal!.children[0]?.children[0]?.textContent).toBe(PORTAL_TITLE)

    // Escape closes the portal cleanly.
    const esc = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' })
    portal!.dispatchEvent(esc)
    expect(shell.querySelector('dialog.creator-portal[open]')).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
    abort.abort()
  })

  it('opens dialog.creator-portal when clicking the Spotlight result button', () => {
    const { shell } = stubDom()
    const abort = new AbortController()
    const spotlight = new LobbySpotlight(shell as unknown as HTMLElement, abort.signal, {
      settings: () => [{
        kind: 'setting',
        id: PORTAL_SEARCH_ID,
        label: PORTAL_TITLE,
        detail: PORTAL_SEARCH_DETAIL,
        keywords: PORTAL_SEARCH_KEYWORDS,
        match: matchesPortalSearch,
        activate: () => { openPortal(shell as unknown as HTMLElement, abort.signal) },
      }],
      savedWorlds: () => [],
      publicResults: async () => [],
    })
    spotlight.show(new FakeElement('BUTTON') as unknown as HTMLElement)
    const dialogEl = spotlight.element as unknown as FakeElement
    const input = dialogEl.querySelector('input')!
    input.value = 'ADMIN'
    input.dispatchEvent(new Event('input'))

    const button = dialogEl.querySelector('.spotlight-destination')!
    button.click()

    expect(spotlight.open).toBe(false)
    expect(shell.querySelector('dialog.creator-portal[open]')).not.toBeNull()
    abort.abort()
  })
})

describe('#1367 in-world sidebar Inspector SEARCH opens Dimensional portal', () => {
  function createInspector(shell: FakeElement, signal: AbortSignal, onBeforeOpen = vi.fn()) {
    const inspector = new Inspector(shell as unknown as HTMLElement, {
      summary: () => '',
      vehicles: () => ({ options: [], current: '' }),
      onVehicle() {},
      sections: [],
      deferBuild: true,
      searchActions: [{
        id: PORTAL_SEARCH_ID,
        label: PORTAL_TITLE,
        detail: PORTAL_SEARCH_DETAIL,
        match: matchesPortalSearch,
        activate: () => { openPortal(shell as unknown as HTMLElement, signal, { onBeforeOpen }) },
      }],
    })
    const el = inspector.element as unknown as FakeElement
    const searchInput = el.querySelector('.wi-search')!
    return { inspector, el, searchInput, onBeforeOpen }
  }

  it.each(['portal', 'creator', 'admin'])('shows and opens Dimensional portal on click for %j', query => {
    const { shell } = stubDom()
    const abort = new AbortController()
    const { inspector, el, searchInput, onBeforeOpen } = createInspector(shell, abort.signal)

    searchInput.value = query
    searchInput.dispatchEvent(new Event('input'))

    const actionsBox = el.querySelector('.wi-search-actions')
    expect(actionsBox).not.toBeNull()
    expect(actionsBox!.hidden).toBe(false)
    const actionBtn = actionsBox!.querySelector(`[data-search-action="${PORTAL_SEARCH_ID}"]`)
    expect(actionBtn).not.toBeNull()
    expect(actionBtn!.children[0]?.textContent).toBe(PORTAL_TITLE)
    expect(el.querySelector('.wi-status')?.textContent).toBe('1 action found')

    actionBtn!.click()

    expect(searchInput.value).toBe('')
    expect(el.classList.contains('is-searching')).toBe(false)
    expect(actionsBox!.hidden).toBe(true)
    expect(onBeforeOpen).toHaveBeenCalledTimes(1)
    expect(shell.querySelector('dialog.creator-portal[open]')).not.toBeNull()

    inspector.dispose()
    abort.abort()
  })

  it.each(['portal', 'creator', 'admin'])('opens Dimensional portal on Enter in sidebar SEARCH for %j', query => {
    const { shell } = stubDom()
    const abort = new AbortController()
    const { inspector, el, searchInput } = createInspector(shell, abort.signal)

    searchInput.value = query
    searchInput.dispatchEvent(new Event('input'))
    const enter = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' })
    searchInput.dispatchEvent(enter)

    expect(enter.defaultPrevented).toBe(true)
    expect(searchInput.value).toBe('')
    expect(el.classList.contains('is-searching')).toBe(false)
    expect(el.querySelector('.wi-search-actions')?.hidden).toBe(true)
    expect(shell.querySelector('dialog.creator-portal[open]')).not.toBeNull()

    inspector.dispose()
    abort.abort()
  })

  it('keeps sidebar search actions hidden when empty or searching unrelated terms', () => {
    const { shell, flushRaf } = stubDom()
    const abort = new AbortController()
    const { inspector, el, searchInput } = createInspector(shell, abort.signal)

    searchInput.value = 'audio'
    searchInput.dispatchEvent(new Event('input'))
    flushRaf()
    expect(el.querySelector('.wi-search-actions')).toBeNull()

    searchInput.value = 'portal'
    searchInput.dispatchEvent(new Event('input'))
    flushRaf()
    expect(el.querySelector('.wi-search-actions')?.hidden).toBe(false)

    searchInput.value = ''
    searchInput.dispatchEvent(new Event('input'))
    flushRaf()
    expect(el.querySelector('.wi-search-actions')?.hidden).toBe(true)

    inspector.dispose()
    abort.abort()
  })
})

describe('Phone Home from Search', () => {
  it.each(['ufo', 'alien', 'saucer', 'phone home', 'friends'])('calls once and reflects the live visit for %s', query => {
    const { shell, flushRaf } = stubDom()
    const load = vi.fn(async () => ({}))
    const session = phoneHome.mount({ playable: () => true, load, hold: vi.fn() })
    const hover = vi.fn()
    const inspector = new Inspector(shell as unknown as HTMLElement, {
      summary: () => '', vehicles: () => ({ options: [], current: '' }), onVehicle() {}, sections: [], deferBuild: true,
      searchActions: () => [callFriends, command('hovercraft', 'Hovercraft', hover)],
    })
    try {
      const el = inspector.element as unknown as FakeElement
      const input = el.querySelector('.wi-search')!
      const search = (value: string) => { input.value = value; input.dispatchEvent(new Event('input')) }
      const enter = () => input.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' }))
      search('hovercraft')
      search(query)
      if (query === 'saucer') { flushRaf(); el.querySelector('.wi-search-action')!.click() }
      else enter()
      expect(hover).not.toHaveBeenCalled()
      expect(load).toHaveBeenCalledOnce()
      expect(input.value).toBe('')
      search(query)
      flushRaf()
      const pending = el.querySelector('.wi-search-action')!
      expect(pending.children[0].textContent).toBe('Friends are on their way.')
      expect(pending).toHaveProperty('disabled', true)
      enter()
      expect(load).toHaveBeenCalledOnce()
      expect(input.value).toBe(query)
      session.cancel()
      expect(pending).toHaveProperty('disabled', false)
      expect(pending.children[0].textContent).toBe('Phone Home')
    } finally { inspector.dispose(); session.dispose() }
  })

  it('offers the same action in the in-world shortcut and updates a mounted result', () => {
    const { shell } = stubDom()
    const abort = new AbortController()
    const load = vi.fn(async () => ({}))
    const session = phoneHome.mount({ playable: () => true, load, hold: vi.fn() })
    try {
      const spotlight = new LobbySpotlight(shell as unknown as HTMLElement, abort.signal, {
        actions: () => [callFriends], settings: () => [], savedWorlds: () => [], publicResults: async () => [],
      })
      spotlight.show(shell as unknown as HTMLElement)
      const input = spotlight.element.querySelector('input')!
      input.value = 'alien'
      input.dispatchEvent(new Event('input'))
      const button = spotlight.element.querySelector<HTMLButtonElement>('.spotlight-destination')!
      phoneHome.call()
      expect(button.disabled).toBe(true)
      session.cancel()
      expect(button.disabled).toBe(false)
      button.click()
      expect(load).toHaveBeenCalledTimes(2)
      expect(spotlight.open).toBe(false)
    } finally { abort.abort(); session.dispose() }
  })
})

describe('#1367 Shell wiring contract', () => {
  it('wires portal search into both LobbySpotlight and in-world Inspector while keeping 5-tap heading triggers', () => {
    const shellSrc = readFileSync('src/ui/Shell.ts', 'utf8')
    const lobbySettingsSrc = readFileSync('src/ui/LobbySettings.ts', 'utf8')
    expect(shellSrc).toContain('actions: () => this.searchCommands()')
    expect(shellSrc).toContain('searchActions: () => this.searchCommands()')
    expect(shellSrc).toContain('match: matchesPortalSearch')
    expect(shellSrc).toContain('this.lobbySpotlight?.close(false)')
    expect(shellSrc).toContain('this.inspector.clearSearch()')
    expect(shellSrc).toContain('bindPortalHeading(aboutHeading')
    expect(lobbySettingsSrc).toContain('bindPortalHeading(portalHeading')
  })
})
