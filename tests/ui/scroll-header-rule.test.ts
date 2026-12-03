import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountScrollBoundaryFades, SCROLL_RULE_EDGE_PX, SCROLL_RULE_RAMP_PX, scrollHeaderRuleOpacity } from '../../src/ui/scrollBoundaryFade'

function tokenizeSelectorList(selector: string): string[] {
  const parts: string[] = []
  let depth = 0, current = ''
  for (const ch of selector) {
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) { parts.push(current.trim()); current = '' }
    else current += ch
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

class FakeClassList {
  private readonly set = new Set<string>()
  add(...tokens: string[]) { for (const t of tokens) if (t) this.set.add(t) }
  remove(...tokens: string[]) { for (const t of tokens) this.set.delete(t) }
  contains(token: string) { return this.set.has(token) }
  toggle(token: string, force?: boolean) {
    const next = force ?? !this.set.has(token)
    if (next) this.set.add(token)
    else this.set.delete(token)
    return next
  }
}

class FakeElement {
  tagName: string
  classList = new FakeClassList()
  dataset: Record<string, string> = {}
  attributes = new Map<string, string>()
  parentElement: FakeElement | null = null
  children: FakeElement[] = []
  listeners = new Map<string, Array<(e: any) => void>>()
  hidden = false
  scrollTop = 0
  scrollLeft = 0
  scrollWidth = 200
  scrollHeight = 200
  clientWidth = 200
  clientHeight = 200
  clientLeft = 0
  clientTop = 0
  offsetWidth = 200
  offsetHeight = 200
  computedStyle = { overflowX: 'visible', overflowY: 'auto', direction: 'ltr', position: 'relative' }
  rect = { top: 0, bottom: 0, left: 0, right: 200, width: 200, height: 0 }
  style = {
    props: new Map<string, string>(),
    setProperty(k: string, v: string) { this.props.set(k, v) },
    removeProperty(k: string) { this.props.delete(k) },
    getPropertyValue(k: string) { return this.props.get(k) ?? '' },
  }

  constructor(tag = 'div', classes: string[] = []) {
    this.tagName = tag.toUpperCase()
    this.classList.add(...classes)
  }

  set className(value: string) {
    this.classList = new FakeClassList()
    this.classList.add(...value.split(/\s+/).filter(Boolean))
  }

  setAttribute(name: string, value: string) { this.attributes.set(name, value) }
  getAttribute(name: string) { return this.attributes.get(name) ?? null }
  hasAttribute(name: string) { return this.attributes.has(name) }

  append(...nodes: FakeElement[]) {
    for (const node of nodes) {
      node.parentElement = this
      this.children.push(node)
    }
  }

  get nextElementSibling(): FakeElement | null {
    if (!this.parentElement) return null
    const idx = this.parentElement.children.indexOf(this)
    return idx >= 0 ? this.parentElement.children[idx + 1] ?? null : null
  }

  get previousElementSibling(): FakeElement | null {
    if (!this.parentElement) return null
    const idx = this.parentElement.children.indexOf(this)
    return idx > 0 ? this.parentElement.children[idx - 1] ?? null : null
  }

  contains(other: FakeElement | null): boolean {
    let cur: FakeElement | null = other
    while (cur) { if (cur === this) return true; cur = cur.parentElement }
    return false
  }

  addEventListener(type: string, fn: (e: any) => void, opts?: { signal?: AbortSignal }) {
    if (opts?.signal?.aborted) return
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
    opts?.signal?.addEventListener('abort', () => {
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    }, { once: true })
  }

  dispatchEvent(event: any) {
    let cur: FakeElement | null = this
    const chain: FakeElement[] = []
    while (cur) { chain.unshift(cur); cur = cur.parentElement }
    for (const el of chain) {
      for (const fn of [...(el.listeners.get(event.type) ?? [])]) fn({ ...event, target: this })
    }
  }

  getBoundingClientRect() { return this.rect }

  private matchesSimple(part: string): boolean {
    if (part.startsWith(':scope > ')) {
      return !!this.parentElement && this.matchesSimple(part.slice(':scope > '.length))
    }
    const segs = part.split('>').map(s => s.trim())
    const leaf = segs.pop()!
    if (!this.matchesCompound(leaf)) return false
    let cur: FakeElement | null = this
    for (let i = segs.length - 1; i >= 0; i--) {
      cur = cur?.parentElement ?? null
      if (!cur || !cur.matchesCompound(segs[i]!)) return false
    }
    return true
  }

  private matchesCompound(compound: string): boolean {
    const notMatch = compound.match(/:not\(([^)]+)\)/)
    let rest = compound
    if (notMatch) {
      if (this.matchesCompound(notMatch[1]!)) return false
      rest = compound.replace(notMatch[0], '')
    }
    const attrMatches = [...rest.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)]
    rest = rest.replace(/\[[^\]]+\]/g, '')
    for (const [, attr] of attrMatches) {
      if (attr.startsWith('data-')) {
        const camel = attr.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
        if (!(camel in this.dataset) && !this.hasAttribute(attr)) return false
      } else if (!this.hasAttribute(attr)) return false
    }
    const classMatches = [...rest.matchAll(/\.([A-Za-z0-9_-]+)/g)]
    rest = rest.replace(/\.[A-Za-z0-9_-]+/g, '')
    for (const [, cls] of classMatches) if (!this.classList.contains(cls)) return false
    const tag = rest.trim()
    if (tag && this.tagName !== tag.toUpperCase()) return false
    return true
  }

  matches(selector: string): boolean {
    return tokenizeSelectorList(selector).some(part => this.matchesSimple(part))
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this
    while (cur) { if (cur.matches(selector)) return cur; cur = cur.parentElement }
    return null
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  querySelectorAll(selector: string): FakeElement[] {
    const parts = tokenizeSelectorList(selector)
    const result: FakeElement[] = []
    const walk = (node: FakeElement, directOnly: boolean) => {
      for (const child of node.children) {
        for (const p of parts) {
          if (p.startsWith(':scope > ')) {
            if (directOnly && child.matchesSimple(p.slice(':scope > '.length))) { result.push(child); break }
          } else if (child.matchesSimple(p)) { result.push(child); break }
        }
        walk(child, false)
      }
    }
    walk(this, true)
    return result
  }
}

describe('scrollHeaderRuleOpacity', () => {
  it('hides at top and ramps linearly to full opacity across the scroll ramp', () => {
    expect(SCROLL_RULE_EDGE_PX).toBe(0.5)
    expect(SCROLL_RULE_RAMP_PX).toBe(16)
    expect(scrollHeaderRuleOpacity(-5)).toBe(0)
    expect(scrollHeaderRuleOpacity(0)).toBe(0)
    expect(scrollHeaderRuleOpacity(0.5)).toBe(0)
    expect(scrollHeaderRuleOpacity(4)).toBeCloseTo(0.25)
    expect(scrollHeaderRuleOpacity(8)).toBeCloseTo(0.5)
    expect(scrollHeaderRuleOpacity(16)).toBe(1)
    expect(scrollHeaderRuleOpacity(120)).toBe(1)
    expect(scrollHeaderRuleOpacity(Number.NaN)).toBe(0)
    expect(scrollHeaderRuleOpacity(Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('mountScrollBoundaryFades header rule sync', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  function installDom() {
    const rafQueue: Array<() => void> = []
    const windowListeners = new Map<string, Array<() => void>>()
    const sizeCallbacks: Array<() => void> = []
    const mutationCallbacks: Array<(records: any[]) => void> = []
    vi.stubGlobal('HTMLElement', FakeElement)
    vi.stubGlobal('Element', FakeElement)
    vi.stubGlobal('getComputedStyle', (el: FakeElement) => ({
      ...el.computedStyle,
      getPropertyValue: () => '',
    }))
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { rafQueue.push(cb); return rafQueue.length })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) { sizeCallbacks.push(cb) }
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    vi.stubGlobal('MutationObserver', class {
      constructor(cb: (records: any[]) => void) { mutationCallbacks.push(cb) }
      observe() {}
      disconnect() {}
    })
    vi.stubGlobal('window', {
      addEventListener(type: string, fn: () => void, opts?: { signal?: AbortSignal }) {
        const list = windowListeners.get(type) ?? []
        list.push(fn)
        windowListeners.set(type, list)
        opts?.signal?.addEventListener('abort', () => {
          const i = list.indexOf(fn)
          if (i >= 0) list.splice(i, 1)
        }, { once: true })
      },
      triggerResize() {
        for (const fn of [...(windowListeners.get('resize') ?? [])]) fn()
      },
    })
    const flush = () => {
      while (rafQueue.length) {
        const batch = rafQueue.splice(0, rafQueue.length)
        for (const cb of batch) cb()
      }
    }
    return { flush, mutationCallbacks }
  }

  it('tracks sidebar cards, chat logs, lobby settings, report dialogs, and custom rule containers', () => {
    const { flush, mutationCallbacks } = installDom()
    const root = new FakeElement('div', ['mira-shell', 'exploration-ui'])

    // 1. In-game sidebar cards (World and Chat)
    const inspector = new FakeElement('div', ['world-inspector'])
    const wiCards = new FakeElement('div', ['wi-cards'])

    const worldCard = new FakeElement('section', ['wi-card', 'is-open'])
    const worldHead = new FakeElement('button', ['wi-head'])
    const worldBody = new FakeElement('div', ['wi-body'])
    worldBody.scrollHeight = 500
    worldCard.append(worldHead, worldBody)

    const chatCard = new FakeElement('section', ['wi-card', 'is-open'])
    const chatHead = new FakeElement('div', ['wi-head', 'chat-head'])
    const chatBody = new FakeElement('div', ['wi-body', 'chat-body'])
    const messagesPane = new FakeElement('div', ['chat-pane', 'chat-pane-messages'])
    const chatLog = new FakeElement('ol', ['chat-log'])
    chatLog.scrollHeight = 420
    messagesPane.append(chatLog)
    const voicePane = new FakeElement('div', ['chat-pane', 'chat-pane-voice'])
    voicePane.dataset.scrollHeaderBody = ''
    voicePane.scrollHeight = 420
    voicePane.hidden = true
    voicePane.setAttribute('hidden', '')
    chatBody.append(messagesPane, voicePane)
    chatCard.append(chatHead, chatBody)

    wiCards.append(worldCard, chatCard)
    inspector.append(wiCards)

    // 2. Lobby Settings
    const lobbySettings = new FakeElement('div', ['world-inspector', 'lobby-settings'])
    const lobbyHead = new FakeElement('header', ['lobby-settings-head'])
    lobbyHead.dataset.scrollHeaderRule = ''
    const lobbyCards = new FakeElement('div', ['wi-cards'])
    lobbyCards.scrollHeight = 600
    lobbySettings.append(lobbyHead, lobbyCards)

    // 3. Report a bug dialog
    const reportSheet = new FakeElement('dialog', ['report-sheet'])
    const reportHead = new FakeElement('header')
    reportHead.dataset.scrollHeaderRule = ''
    const reportBody = new FakeElement('div', ['report-body'])
    reportBody.scrollHeight = 450
    reportSheet.append(reportHead, reportBody)

    // 4. Future custom panel using explicit data attributes across an intervening toolbar
    const customPanel = new FakeElement('section', ['future-panel'])
    const customHead = new FakeElement('header')
    customHead.dataset.scrollHeaderRule = ''
    const customSpacer = new FakeElement('div', ['future-note'])
    const customBody = new FakeElement('div', ['future-scroll'])
    customBody.dataset.scrollHeaderBody = ''
    customBody.scrollHeight = 400
    customPanel.append(customHead, customSpacer, customBody)

    root.append(inspector, lobbySettings, reportSheet, customPanel)
    const controller = new AbortController()
    mountScrollBoundaryFades(root as unknown as HTMLElement, controller.signal)
    flush()

    // Every header rule starts hidden at top
    expect(worldHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('')
    expect(chatHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('')
    expect(lobbyHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('')
    expect(reportHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('')
    expect(customHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('')

    // Smooth intermediate fade and full opacity on World card scroll + collapse reset
    worldBody.scrollTop = 8
    worldBody.dispatchEvent({ type: 'scroll' })
    flush()
    expect(worldHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('0.500')

    worldBody.scrollTop = 28
    worldBody.dispatchEvent({ type: 'scroll' })
    flush()
    expect(worldHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('1')

    worldCard.classList.remove('is-open')
    worldBody.hidden = true
    for (const cb of mutationCallbacks) cb([{ type: 'attributes', target: worldCard, addedNodes: [], removedNodes: [] }])
    flush()
    expect(worldHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('')

    // Hidden inactive Voice tab scrollTop does not light the header hairline; Messages log scroll does.
    voicePane.scrollTop = 40
    chatLog.scrollTop = 20
    chatLog.dispatchEvent({ type: 'scroll' })
    flush()
    expect(chatHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('1')

    // Switching to Voice tab when Voice is at top resets the hairline despite Messages scrollTop.
    voicePane.scrollTop = 0
    messagesPane.hidden = true
    messagesPane.setAttribute('hidden', '')
    voicePane.hidden = false
    voicePane.attributes.delete('hidden')
    for (const cb of mutationCallbacks) {
      cb([
        { type: 'attributes', target: messagesPane, addedNodes: [], removedNodes: [] },
        { type: 'attributes', target: voicePane, addedNodes: [], removedNodes: [] },
      ])
    }
    flush()
    expect(chatHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('')

    // Scrolling Voice pane ramps the hairline and returns to hidden at top.
    voicePane.scrollTop = 8
    voicePane.dispatchEvent({ type: 'scroll' })
    flush()
    expect(chatHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('0.500')

    voicePane.scrollTop = 24
    voicePane.dispatchEvent({ type: 'scroll' })
    flush()
    expect(chatHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('1')

    voicePane.scrollTop = 0
    voicePane.dispatchEvent({ type: 'scroll' })
    flush()
    expect(chatHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('')

    // Switching back to Messages restores the hairline from the still-scrolled chat log.
    voicePane.hidden = true
    voicePane.setAttribute('hidden', '')
    messagesPane.hidden = false
    messagesPane.attributes.delete('hidden')
    for (const cb of mutationCallbacks) {
      cb([
        { type: 'attributes', target: voicePane, addedNodes: [], removedNodes: [] },
        { type: 'attributes', target: messagesPane, addedNodes: [], removedNodes: [] },
      ])
    }
    flush()
    expect(chatHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('1')

    // Lobby Settings scroll
    lobbyCards.scrollTop = 4
    lobbyCards.dispatchEvent({ type: 'scroll' })
    flush()
    expect(lobbyHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('0.250')

    lobbyCards.scrollTop = 24
    lobbyCards.dispatchEvent({ type: 'scroll' })
    flush()
    expect(lobbyHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('1')

    lobbyCards.scrollTop = 0
    lobbyCards.dispatchEvent({ type: 'scroll' })
    flush()
    expect(lobbyHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('')

    // Report sheet scroll
    reportBody.scrollTop = 18
    reportBody.dispatchEvent({ type: 'scroll' })
    flush()
    expect(reportHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('1')

    // Future panel scroll & clean abort teardown
    customBody.scrollTop = 20
    customBody.dispatchEvent({ type: 'scroll' })
    flush()
    expect(customHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('1')

    controller.abort()
    expect(chatHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('')
    expect(reportHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('')
    expect(customHead.style.getPropertyValue('--scroll-rule-opacity')).toBe('')
  })

  it('cleans up detached scroll-header-rule panels without re-dirtying headers', () => {
    const { flush, mutationCallbacks } = installDom()
    const root = new FakeElement('div', ['mira-shell', 'exploration-ui'])
    const panel = new FakeElement('section', ['detached-panel'])
    const head = new FakeElement('header')
    head.dataset.scrollHeaderRule = ''
    const body = new FakeElement('div', ['wi-body'])
    body.scrollHeight = 400
    body.scrollTop = 24
    panel.append(head, body)
    root.append(panel)

    const controller = new AbortController()
    mountScrollBoundaryFades(root as unknown as HTMLElement, controller.signal)
    flush()
    expect(head.style.getPropertyValue('--scroll-rule-opacity')).toBe('1')

    root.children.splice(root.children.indexOf(panel), 1)
    panel.parentElement = null
    for (const cb of mutationCallbacks) cb([{ type: 'childList', target: root, addedNodes: [], removedNodes: [panel] }])
    expect(head.style.getPropertyValue('--scroll-rule-opacity')).toBe('')

    flush()
    expect(head.style.getPropertyValue('--scroll-rule-opacity')).toBe('')
    controller.abort()
  })
})
