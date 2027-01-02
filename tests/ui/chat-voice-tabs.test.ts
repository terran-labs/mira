import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatChannel } from '../../src/net/chat'
import { ChatCard, type ChatHost } from '../../src/ui/chat/ChatCard'
import { MAX_CHAT_LENGTH } from '../../shared/chat'
import { BOT_ID_BASE } from '../../shared/protocol'
import { Scoreboard } from '../../src/ui/Scoreboard'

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

function tokenizeSelectors(selector: string): string[] {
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

class FakeElement {
  tagName: string
  id = ''
  classList = new FakeClassList()
  dataset: Record<string, string> = {}
  attributes = new Map<string, string>()
  parentElement: FakeElement | null = null
  children: FakeElement[] = []
  listeners = new Map<string, Array<{ fn: (e: any) => void; capture: boolean }>>()
  style: Record<string, string> = {}
  tabIndex = 0
  value = ''
  disabled = false
  type = ''
  rows = 1
  clientWidth = 0
  clientHeight = 200
  scrollHeight = 200
  scrollTop = 0
  selectionStart = 0
  private _hidden = false
  private _text = ''
  doc: FakeDocument

  constructor(doc: FakeDocument, tag = 'div') {
    this.doc = doc
    this.tagName = tag.toUpperCase()
  }

  get hidden() { return this._hidden }
  set hidden(v: boolean) {
    this._hidden = Boolean(v)
    if (this._hidden) this.attributes.set('hidden', '')
    else this.attributes.delete('hidden')
  }

  get className() { return [...(this.classList as unknown as { set: Set<string> }).set].join(' ') }
  set className(value: string) {
    this.classList = new FakeClassList()
    this.classList.add(...value.split(/\s+/).filter(Boolean))
  }

  get textContent(): string {
    if (!this.children.length) return this._text
    return this._text + this.children.map(c => c.textContent).join('')
  }
  set textContent(v: string) {
    this._text = v
    this.children = []
  }

  get firstElementChild() { return this.children[0] ?? null }
  get lastElementChild() { return this.children[this.children.length - 1] ?? null }
  get nextSibling(): FakeElement | null {
    const siblings = this.parentElement?.children
    return siblings?.[siblings.indexOf(this) + 1] ?? null
  }
  getContext() { return null }
  cloneNode() {
    const copy = new FakeElement(this.doc, this.tagName)
    for (const [key, value] of this.attributes) copy.setAttribute(key, value)
    return copy
  }
  insertBefore(child: FakeElement, before: FakeElement | null) {
    child.remove()
    child.parentElement = this
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child)
  }
  prepend(...children: FakeElement[]) { for (const child of children.reverse()) this.insertBefore(child, this.firstElementChild) }

  set innerHTML(html: string) {
    this.children = []
    this._text = ''
    parseInto(this.doc, this, html)
  }

  setAttribute(name: string, value: string) {
    const val = String(value)
    this.attributes.set(name, val)
    if (name === 'id') this.id = val
    else if (name === 'class') this.className = val
    else if (name === 'hidden') this._hidden = true
    else if (name === 'tabindex') this.tabIndex = Number(val)
    else if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
      this.dataset[camel] = val
    }
  }

  getAttribute(name: string) {
    if (name === 'id' && this.id) return this.id
    if (name === 'hidden') return this._hidden ? '' : null
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
      if (camel in this.dataset) return this.dataset[camel]!
    }
    return this.attributes.get(name) ?? null
  }

  hasAttribute(name: string) { return this.getAttribute(name) !== null }

  append(...nodes: Array<FakeElement | string | { textContent: string }>) {
    for (const node of nodes) {
      if (typeof node === 'string') { this._text += node; continue }
      if (!(node instanceof FakeElement)) { this._text += node.textContent; continue }
      node.parentElement = this
      this.children.push(node)
    }
  }

  replaceChildren(...nodes: Array<FakeElement | string>) {
    this.children = []
    this._text = ''
    this.append(...nodes)
  }

  replaceWith(next: FakeElement) {
    const parent = this.parentElement
    if (!parent) return
    const idx = parent.children.indexOf(this)
    if (idx < 0) return
    parent.children[idx] = next
    next.parentElement = parent
    this.parentElement = null
  }

  remove() {
    if (!this.parentElement) return
    const idx = this.parentElement.children.indexOf(this)
    if (idx >= 0) this.parentElement.children.splice(idx, 1)
    this.parentElement = null
  }

  focus() { this.doc.activeElement = this }
  blur() { if (this.doc.activeElement === this) this.doc.activeElement = null }
  scrollIntoView() {}
  getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 } }
  requestSubmit() { this.dispatchEvent({ type: 'submit', target: this, bubbles: true, cancelable: true }) }

  addEventListener(type: string, fn: (e: any) => void, opts?: boolean | { capture?: boolean; signal?: AbortSignal }) {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    const signal = typeof opts === 'object' ? opts?.signal : undefined
    if (signal?.aborted) return
    const list = this.listeners.get(type) ?? []
    const entry = { fn, capture }
    list.push(entry)
    this.listeners.set(type, list)
    signal?.addEventListener('abort', () => {
      const i = list.indexOf(entry)
      if (i >= 0) list.splice(i, 1)
    }, { once: true })
  }

  dispatchEvent(event: any) {
    event.target ??= this
    let stopped = false
    let immediateStopped = false
    event.preventDefault ??= () => { event.defaultPrevented = true }
    event.stopPropagation ??= () => { stopped = true }
    event.stopImmediatePropagation ??= () => { stopped = true; immediateStopped = true }
    const chain: FakeElement[] = []
    for (let cur: FakeElement | null = this; cur; cur = cur.parentElement) chain.unshift(cur)
    for (const el of chain) {
      if (stopped) break
      event.currentTarget = el
      for (const entry of [...(el.listeners.get(event.type) ?? [])]) {
        if (entry.capture) { entry.fn(event); if (immediateStopped) return !event.defaultPrevented }
      }
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      if (stopped) break
      const el = chain[i]!
      event.currentTarget = el
      for (const entry of [...(el.listeners.get(event.type) ?? [])]) {
        if (!entry.capture) { entry.fn(event); if (immediateStopped) return !event.defaultPrevented }
      }
    }
    return !event.defaultPrevented
  }

  click() {
    this.dispatchEvent({ type: 'click', target: this, bubbles: true })
  }

  contains(other: FakeElement | null): boolean {
    for (let cur: FakeElement | null = other; cur; cur = cur.parentElement) if (cur === this) return true
    return false
  }

  private matchesSimple(part: string, scope?: FakeElement): boolean {
    const trimmed = part.trim()
    const scoped = trimmed.startsWith(':scope')
    const expr = scoped ? trimmed.slice(':scope'.length).trim() : trimmed
    const tokens = expr.split(/\s+/).filter(Boolean)
    const leaf = tokens.pop()
    if (!leaf || leaf === '>' || !this.matchesCompound(leaf)) return false
    let cur: FakeElement | null = this
    for (let i = tokens.length - 1; i >= 0; i--) {
      const tok = tokens[i]!
      if (tok === '>') {
        cur = cur.parentElement
        if (!cur) return false
        if (i === 0) return scoped && cur === scope
        const parentSel = tokens[--i]!
        if (!cur.matchesCompound(parentSel)) return false
      } else {
        cur = cur.parentElement
        while (cur && !cur.matchesCompound(tok)) cur = cur.parentElement
        if (!cur) return false
      }
    }
    if (!scoped) return true
    return scope ? cur !== scope && scope.contains(cur) : true
  }

  private matchesCompound(compound: string): boolean {
    let rest = compound
    for (const m of [...rest.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)]) {
      const [, attr, expected] = m
      const actual = this.getAttribute(attr!)
      if (actual === null) return false
      if (expected !== undefined && actual !== expected) return false
    }
    rest = rest.replace(/\[[^\]]+\]/g, '')
    for (const m of [...rest.matchAll(/#([A-Za-z0-9_-]+)/g)]) {
      if (this.id !== m[1]) return false
    }
    rest = rest.replace(/#[A-Za-z0-9_-]+/g, '')
    for (const m of [...rest.matchAll(/\.([A-Za-z0-9_-]+)/g)]) {
      if (!this.classList.contains(m[1]!)) return false
    }
    rest = rest.replace(/\.[A-Za-z0-9_-]+/g, '')
    const tag = rest.trim()
    if (tag && this.tagName !== tag.toUpperCase()) return false
    return true
  }

  matches(selector: string, scope?: FakeElement): boolean {
    return tokenizeSelectors(selector).some(part => this.matchesSimple(part, scope))
  }

  closest(selector: string): FakeElement | null {
    for (let cur: FakeElement | null = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur
    return null
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  querySelectorAll(selector: string): FakeElement[] {
    const parts = tokenizeSelectors(selector)
    const result: FakeElement[] = []
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (parts.some(p => child.matchesSimple(p, this))) result.push(child)
        walk(child)
      }
    }
    walk(this)
    return result
  }
}

function parseInto(doc: FakeDocument, root: FakeElement, html: string) {
  const stack: FakeElement[] = [root]
  const token = /<\/?([a-z0-9-]+)([^>]*)>|([^<]+)/gi
  let match: RegExpExecArray | null
  while ((match = token.exec(html))) {
    const [, tag, rawAttrs, text] = match
    if (text !== undefined) {
      if (text.trim()) stack.at(-1)!.append(text)
      continue
    }
    const isClose = match[0].startsWith('</')
    if (isClose) {
      if (stack.length > 1) stack.pop()
      continue
    }
    const el = doc.createElement(tag!)
    for (const attr of (rawAttrs ?? '').matchAll(/([a-z0-9-]+)(?:="([^"]*)")?/gi)) {
      const [, name, val] = attr
      if (name) el.setAttribute(name, val ?? '')
    }
    stack.at(-1)!.append(el)
    if (!rawAttrs?.trim().endsWith('/')) stack.push(el)
  }
}

class FakeDocument {
  activeElement: FakeElement | null = null
  fonts = { ready: Promise.resolve() }
  createElement(tag: string) { return new FakeElement(this, tag) }
  createElementNS(_ns: string, tag: string) { return this.createElement(tag) }
  createTextNode(text: string) { return { textContent: text } }
  querySelector() { return null }
  querySelectorAll() { return [] }
}

describe('ChatCard Messages / Voice tabs', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

  function setup() {
    vi.useFakeTimers()
    const doc = new FakeDocument()
    const mutationObservers: Array<{ cb: () => void; targets: Set<FakeElement> }> = []
    const winListeners = new Map<string, Array<(e: any) => void>>()
    vi.stubGlobal('HTMLElement', FakeElement)
    vi.stubGlobal('Element', FakeElement)
    vi.stubGlobal('HTMLButtonElement', FakeElement)
    vi.stubGlobal('SVGElement', FakeElement)
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener(type: string, fn: (e: any) => void, opts?: { signal?: AbortSignal }) {
        const list = winListeners.get(type) ?? []
        list.push(fn)
        winListeners.set(type, list)
        opts?.signal?.addEventListener('abort', () => {
          const i = list.indexOf(fn)
          if (i >= 0) list.splice(i, 1)
        }, { once: true })
      },
      dispatchEvent(event: { type: string }) {
        for (const fn of [...(winListeners.get(event.type) ?? [])]) fn(event)
        return true
      },
    })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('MutationObserver', class {
      private readonly entry: { cb: () => void; targets: Set<FakeElement> }
      constructor(cb: () => void) {
        this.entry = { cb, targets: new Set() }
        mutationObservers.push(this.entry)
      }
      observe(target: FakeElement) { this.entry.targets.add(target) }
      disconnect() { this.entry.targets.clear() }
    })

    const shell = doc.createElement('div')
    shell.className = 'mira-shell exploration-ui'
    const inspector = doc.createElement('aside')
    inspector.className = 'world-inspector'
    const cards = doc.createElement('div')
    cards.className = 'wi-cards'
    inspector.append(cards)
    shell.append(inspector)

    let panelsShowing = true
    let cardEl!: FakeElement
    let summaryFn!: () => string
    const refits: string[] = []
    const showCalls: string[] = []

    const notifyOpenChange = () => {
      for (const obs of mutationObservers) if (obs.targets.has(cardEl)) obs.cb()
    }

    const setCardOpen = (open: boolean) => {
      cardEl.classList.toggle('is-open', open)
      const body = cardEl.querySelector(':scope > .wi-body')!
      body.hidden = !open
      const toggleBtn = cardEl.querySelector(':scope > .wi-head [data-wi="toggle"]') ?? cardEl.querySelector(':scope > .wi-head')!
      toggleBtn.setAttribute('aria-expanded', String(open))
      notifyOpenChange()
    }

    const muteNotice = vi.fn()
    const host: ChatHost = {
      muteNotice,
      element: shell as unknown as HTMLElement,
      addCard: (id, title, body, summary) => {
        cardEl = doc.createElement('section')
        cardEl.className = 'wi-card wi-glass'
        cardEl.dataset.section = id
        const head = doc.createElement('button')
        head.className = 'wi-head'
        head.dataset.wi = 'toggle'
        head.setAttribute('aria-expanded', 'false')
        head.innerHTML = '<h3></h3><span class="wi-sum"></span><span class="wi-chev"></span>'
        head.querySelector('h3')!.textContent = title
        const b = body as unknown as FakeElement
        b.classList.add('wi-body')
        b.hidden = true
        cardEl.append(head, b)
        cards.append(cardEl)
        summaryFn = summary
        inspector.addEventListener('click', (e: any) => {
          const target = e.target as FakeElement
          const toggle = target.closest('[data-wi="toggle"]')
          if (toggle && toggle.closest('.wi-card') === cardEl) setCardOpen(!cardEl.classList.contains('is-open'))
        })
        return cardEl as unknown as HTMLElement
      },
      showCard: (id) => {
        showCalls.push(id)
        panelsShowing = true
        setCardOpen(true)
      },
      refitCard: (id) => refits.push(id),
      drive: () => { panelsShowing = false },
      panelsOpen: () => panelsShowing,
    }

    let seq = 1
    let isConnected = true
    const sent: string[] = []
    const channel = new ChatChannel({
      selfId: () => 1,
      nameOf: (id) => (id === 1 ? 'You' : 'Ann'),
      colorOf: () => '#ff8800',
      connected: () => isConnected,
      send: (msg) => { sent.push(msg.text) },
    })

    const input = { typing: false }
    const chat = new ChatCard(host, {
      channel,
      input,
      canOpen: () => true,
    })

    const receive = (text: string, from = 2) => {
      channel.receive({ type: 'chat', from, text, t: seq++ })
    }

    return { doc, chat, channel, muteNotice, card: cardEl, shell, input, summaryFn, setCardOpen, receive, sent, setConnected: (ok: boolean) => { isConnected = ok }, refits, showCalls, setPanels: (on: boolean) => { panelsShowing = on; notifyOpenChange() } }
  }

  it('builds a non-nested header toggle + tablist, hides tabs without voice, and exposes search aliases', () => {
    const { chat, card, setCardOpen } = setup()
    expect(card.dataset.aliases).toContain('voice')
    expect(card.dataset.aliases).toContain('mic')
    const head = card.querySelector(':scope > .wi-head')!
    expect(head.tagName).toBe('DIV')
    const toggle = head.querySelector('.wi-head-toggle')!
    const tablist = head.querySelector('.chat-tabs')!
    expect(toggle.querySelector('button')).toBeNull()
    expect(tablist.closest('button')).toBeNull()
    expect(tablist.hidden).toBe(true)

    setCardOpen(true)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(tablist.hidden).toBe(true)
    chat.dispose()
  })

  it('mounts Voice into the Voice tab, morphs header between tabs and collapsed summary, and forwards head clicks', () => {
    const { doc, chat, card, summaryFn, setCardOpen, refits } = setup()
    const voiceBody = doc.createElement('div')
    voiceBody.className = 'voice-body'
    let voiceText = 'Off'
    const notifyVoice = chat.attachVoice(voiceBody as unknown as HTMLElement, () => voiceText)

    expect(card.classList.contains('has-voice')).toBe(true)
    const head = card.querySelector(':scope > .wi-head')!
    const tabs = head.querySelector('.chat-tabs')!
    const msgTab = head.querySelector('#chat-tab-messages')!
    const voiceTab = head.querySelector('#chat-tab-voice')!
    const msgPane = card.querySelector('#chat-panel-messages')!
    const voicePane = card.querySelector('#chat-panel-voice')!

    // Collapsed with voice: tabs hidden, summary names active selection ("Messages").
    expect(tabs.hidden).toBe(true)
    expect(summaryFn()).toBe('Messages')
    expect(head.querySelector('.wi-sum')!.textContent).toBe('Messages')

    // Direct click on div.wi-head opens the card and reveals the tabs.
    head.click()
    expect(card.classList.contains('is-open')).toBe(true)
    expect(tabs.hidden).toBe(false)
    expect(msgTab.getAttribute('aria-selected')).toBe('true')
    expect(voiceTab.getAttribute('aria-selected')).toBe('false')
    expect(msgPane.hidden).toBe(false)
    expect(voicePane.hidden).toBe(true)

    // Clicking Voice tab switches panes without collapsing the card and refits.
    voiceTab.click()
    expect(card.classList.contains('is-open')).toBe(true)
    expect(chat.currentTab).toBe('voice')
    expect(msgTab.getAttribute('aria-selected')).toBe('false')
    expect(voiceTab.getAttribute('aria-selected')).toBe('true')
    expect(msgTab.tabIndex).toBe(-1)
    expect(voiceTab.tabIndex).toBe(0)
    expect(msgPane.hidden).toBe(true)
    expect(voicePane.hidden).toBe(false)
    expect(refits).toContain('chat')

    // Collapsing on Voice tab hides tabs and shows active Voice state on the right edge.
    setCardOpen(false)
    expect(tabs.hidden).toBe(true)
    expect(summaryFn()).toBe('Voice · Off')
    voiceText = 'On · 1 other'
    notifyVoice()
    expect(head.querySelector('.wi-sum')!.textContent).toBe('Voice · On · 1 other')

    // Reopening returns to Voice; detaching returns cleanly to Messages-only.
    setCardOpen(true)
    expect(voicePane.hidden).toBe(false)
    chat.detachVoice()
    expect(card.classList.contains('has-voice')).toBe(false)
    expect(tabs.hidden).toBe(true)
    expect(msgPane.hidden).toBe(false)
    expect(voicePane.hidden).toBe(true)
    expect(summaryFn()).toBe('')
    chat.dispose()
  })

  it('tracks unread messages while on the Voice tab, updates cues, and returns to Messages on openAndFocus', () => {
    const { doc, chat, card, setCardOpen, receive, showCalls } = setup()
    const voiceBody = doc.createElement('div')
    let voiceText = 'Off'
    const notifyVoice = chat.attachVoice(voiceBody as unknown as HTMLElement, () => voiceText)

    setCardOpen(true)
    const head = card.querySelector(':scope > .wi-head')!
    const msgTab = head.querySelector('#chat-tab-messages')!
    const voiceTab = head.querySelector('#chat-tab-voice')!
    const tabCount = msgTab.querySelector('.chat-tab-count')!

    // Switch to Voice tab; incoming chat messages mark unread instead of auto-reading.
    voiceTab.click()
    receive('hello from the crater')
    expect(chat.unreadCount).toBe(1)
    expect(tabCount.hidden).toBe(false)
    expect(tabCount.textContent).toBe('1')
    expect(card.classList.contains('has-unread')).toBe(true)

    setCardOpen(false)
    expect(head.querySelector('.wi-sum')!.textContent).toBe('Voice · Off · 1 unread')

    // openAndFocus switches back to Messages, focuses the field, and clears unread.
    chat.openAndFocus()
    expect(showCalls).toEqual(['chat'])
    expect(chat.currentTab).toBe('messages')
    expect(doc.activeElement).toBe(card.querySelector('.chat-field'))
    expect(chat.unreadCount).toBe(0)
    expect(tabCount.hidden).toBe(true)

    // While Messages tab is active, live voice indicator appears on Voice tab.
    voiceText = 'On · 2 others'
    notifyVoice()
    expect(voiceTab.classList.contains('is-voice-live')).toBe(true)
    expect(voiceTab.dataset.voiceState).toBe('on')

    voiceText = 'Mic muted · 2 others'
    notifyVoice()
    expect(voiceTab.classList.contains('is-voice-live')).toBe(true)
    expect(voiceTab.dataset.voiceState).toBe('muted')

    // Switching to Voice hides the live dot on the active tab.
    voiceTab.click()
    expect(voiceTab.classList.contains('is-voice-live')).toBe(false)
    expect(voiceTab.dataset.voiceState).toBeUndefined()
    chat.dispose()
  })

  it('supports ArrowLeft, ArrowRight, Home, and End keyboard tab switching without leaking driving keys', () => {
    const { doc, chat, card, setCardOpen } = setup()
    chat.attachVoice(doc.createElement('div') as unknown as HTMLElement, () => 'Off')
    setCardOpen(true)

    const head = card.querySelector(':scope > .wi-head')!
    const tabs = head.querySelector('.chat-tabs')!
    const msgTab = head.querySelector('#chat-tab-messages')!
    const voiceTab = head.querySelector('#chat-tab-voice')!

    msgTab.focus()
    let stopped = false
    let prevented = false
    tabs.dispatchEvent({
      type: 'keydown',
      key: 'ArrowRight',
      target: msgTab,
      preventDefault: () => { prevented = true },
      stopPropagation: () => { stopped = true },
    })
    expect(prevented).toBe(true)
    expect(stopped).toBe(true)
    expect(doc.activeElement).toBe(voiceTab)
    expect(chat.currentTab).toBe('voice')

    tabs.dispatchEvent({ type: 'keydown', key: 'ArrowLeft', target: voiceTab })
    expect(doc.activeElement).toBe(msgTab)
    expect(chat.currentTab).toBe('messages')

    tabs.dispatchEvent({ type: 'keydown', key: 'End', target: msgTab })
    expect(doc.activeElement).toBe(voiceTab)
    expect(chat.currentTab).toBe('voice')

    tabs.dispatchEvent({ type: 'keydown', key: 'Home', target: voiceTab })
    expect(doc.activeElement).toBe(msgTab)
    expect(chat.currentTab).toBe('messages')
    chat.dispose()
  })

  const notKept = (card: FakeElement) => card.querySelectorAll('.chat-log .is-system').map(e => e.textContent).filter(t => t.includes('not kept'))

  // Issue #1116. Bug caught: a line failed while the player was typing the next one, and its words were
  // nowhere on screen.
  it('repeats each line the box could not take back, and leaves what is being typed alone (#1116)', () => {
    const { chat, card, setCardOpen, sent } = setup()
    setCardOpen(true)
    const field = card.querySelector('.chat-field')!
    const type = (text: string) => { field.value = text; field.dispatchEvent({ type: 'input' }) }
    const longest = 'x'.repeat(MAX_CHAT_LENGTH)
    for (const line of ['race you to the volcano', longest]) { type(line); card.querySelector('.chat-form')!.requestSubmit() }
    type('and then')
    vi.advanceTimersByTime(10_000)
    expect(notKept(card)).toEqual(['Your line was not kept: "race you to the volcano"', `Your line was not kept: "${longest}"`])
    expect(field.value).toBe('and then'); expect(sent).toHaveLength(2)
    chat.dispose()
  })

  // Issue #989. Bug caught: the room answers after the line went back to the box, and the box still holds
  // a line everyone has read, one press of Enter from being said twice.
  describe('a line that went back to the box and was delivered after all (#989)', () => {
    function unanswered(...lines: string[]) {
      const s = setup()
      s.setCardOpen(true)
      const field = s.card.querySelector('.chat-field')!, send = s.card.querySelector('.chat-send')!
      const type = (text: string) => { field.value = text; field.dispatchEvent({ type: 'input' }) }
      for (const line of lines) { type(line); s.card.querySelector('.chat-form')!.requestSubmit() }
      expect(field.value).toBe('')
      vi.advanceTimersByTime(10_000)
      expect(field.value).toBe(lines.join(' ')); expect(send.disabled).toBe(false)
      expect(notKept(s.card)).toEqual([])
      return { ...s, field, send, type, answer: (text: string) => s.receive(text, 1) }
    }

    it('leaves the box when the late answer comes', () => {
      const { chat, field, send, sent, answer } = unanswered('hello')
      answer('hello')
      expect(field.value).toBe(''); expect(send.disabled).toBe(true); expect(sent).toEqual(['hello'])
      chat.dispose()
    })

    it('leaves only the line that arrived out of the box when two went back', () => {
      const { chat, field, answer } = unanswered('one', 'two')
      answer('one')
      expect(field.value).toBe('two')
      chat.dispose()
    })

    it('leaves alone what the player has typed or edited since', () => {
      const { chat, field, type, answer } = unanswered('hello')
      type('hello again')
      answer('hello')
      expect(field.value).toBe('hello again')
      chat.dispose()
    })
  })

  // Issue #989. Bug caught: the line came back to the box after a drop, the room came back too, and the Send
  // button stayed grey. Pressing Enter during the drop left the box itself switched off for good.
  it('turns Send and the box back on when the room is back after a drop (#989)', () => {
    const { chat, channel, card, setCardOpen, sent, setConnected } = setup()
    setCardOpen(true)
    const field = card.querySelector('.chat-field')!, send = card.querySelector('.chat-send')!, form = card.querySelector('.chat-form')!
    const drop = () => { setConnected(false); channel.connectionLost() }
    const reconnect = () => { setConnected(true); vi.advanceTimersByTime(2000) }
    const line = 'race you to the volcano'
    field.value = line; field.dispatchEvent({ type: 'input' }); form.requestSubmit()

    drop()
    vi.advanceTimersByTime(2000)
    expect(field.value).toBe(line); expect(send.disabled).toBe(true)
    expect(field.disabled, 'someone typing through the drop keeps the box').toBe(false)
    reconnect()
    expect(send.disabled).toBe(false)

    drop()
    form.requestSubmit()
    expect(field.disabled).toBe(true)
    reconnect()
    expect(field.disabled).toBe(false); expect(field.value).toBe(line)
    form.requestSubmit()
    expect(sent).toEqual([line, line])
    chat.dispose()
  })

  it('keeps the Send button disabled until non-whitespace text is entered and resets after sending (#171)', () => {
    const { chat, card, setCardOpen, sent, setConnected } = setup()
    const field = card.querySelector('.chat-field')!
    const send = card.querySelector('.chat-send')!
    const form = card.querySelector('.chat-form')!

    // Disabled initially when empty.
    expect(send.disabled).toBe(true)

    setCardOpen(true)
    expect(send.disabled).toBe(true)

    // Whitespace-only text keeps Send disabled.
    field.value = '   \n\t  '
    field.dispatchEvent({ type: 'input' })
    expect(send.disabled).toBe(true)

    // Non-whitespace text enables Send immediately.
    field.value = 'hello crater'
    field.dispatchEvent({ type: 'input' })
    expect(send.disabled).toBe(false)

    // Clearing back to whitespace disables Send again.
    field.value = '   '
    field.dispatchEvent({ type: 'input' })
    expect(send.disabled).toBe(true)

    // Submitting valid text sends it, clears the field, and resets Send to disabled.
    field.value = 'ready to launch'
    field.dispatchEvent({ type: 'input' })
    expect(send.disabled).toBe(false)
    form.requestSubmit()
    expect(sent).toEqual(['ready to launch'])
    expect(field.value).toBe('')
    expect(send.disabled).toBe(true)

    // Disconnected channel keeps Send disabled even with draft text.
    setConnected(false)
    field.value = 'offline draft'
    field.dispatchEvent({ type: 'input' })
    expect(send.disabled).toBe(true)

    chat.dispose()
  })

  it('clears input.typing and blurs composer when collapsing Chat, hiding panels, or switching to Voice tab', () => {
    const { doc, chat, card, input, setCardOpen, setPanels, setConnected } = setup()
    const field = card.querySelector('.chat-field')!
    chat.attachVoice(doc.createElement('div') as unknown as HTMLElement, () => 'Off')

    // Simulate joining after construction: field was disabled while offline, then socket connects
    // before the very first openAndFocus(). openAndFocus() must enable it synchronously before focus().
    setConnected(false)
    setCardOpen(true)
    expect(field.disabled).toBe(true)
    setCardOpen(false)
    setConnected(true)
    chat.openAndFocus()
    expect(field.disabled).toBe(false)
    expect(doc.activeElement).toBe(field)

    setCardOpen(true)
    field.focus()
    field.dispatchEvent({ type: 'focus' })
    expect(input.typing).toBe(true)

    // Switching to Voice tab hides the composer and must clear input.typing even if blur never fires.
    chat.setTab('voice')
    expect(input.typing).toBe(false)
    expect(doc.activeElement).not.toBe(field)

    // Return to Messages, refocus, then collapse the Chat card.
    chat.setTab('messages')
    field.focus()
    field.dispatchEvent({ type: 'focus' })
    expect(input.typing).toBe(true)
    setCardOpen(false)
    expect(input.typing).toBe(false)

    // Reopen, refocus, then close the sidebar panels directly.
    setCardOpen(true)
    field.focus()
    field.dispatchEvent({ type: 'focus' })
    expect(input.typing).toBe(true)
    setPanels(false)
    expect(input.typing).toBe(false)

    chat.dispose()
  })

  it.each([2, BOT_ID_BASE])('mutes sender %i from Chat and restores their messages with one Players click', id => {
    const { doc, chat, channel, muteNotice, card, shell, receive, setCardOpen } = setup()
    const players = doc.createElement('div')
    const pick = vi.fn()
    const board = new Scoreboard(players as unknown as HTMLElement, vi.fn(), {
      pick, openId: () => null, hoverRow: vi.fn(), leave: vi.fn(), unmute: who => channel.mute(who, false),
    })
    let mutedForAll = false
    const sync = () => board.setStatus([], [{
      id, name: 'Ann', bot: id === BOT_ID_BASE, self: false, host: false, score: 0,
      it: false, king: false, paused: false, muted: channel.muted.has(id), mutedForAll,
    }])
    const off = channel.onChange(sync)
    sync()
    setCardOpen(true)
    receive('hello', id)
    const name = card.querySelector('.chat-log .chat-name')!
    const menu = shell.querySelector('.chat-menu')!
    name.click()
    window.dispatchEvent({ type: 'pointerdown', target: card } as unknown as Event)
    expect(menu.hidden).toBe(true)
    expect(name.getAttribute('aria-expanded')).toBe('false')
    expect(muteNotice).not.toHaveBeenCalled()
    name.click()
    menu.querySelector('button')!.click()
    expect(menu.hidden).toBe(true)
    expect(muteNotice).toHaveBeenCalledExactlyOnceWith(id, expect.stringMatching(/Ann muted.*unmute.*Players/))
    expect(channel.muted.has(id)).toBe(true)
    expect(card.querySelector('.chat-log .chat-text')).toBeNull()
    expect(players.querySelector('.score-unmute')?.textContent).toBe('Unmute')
    mutedForAll = true
    sync()
    players.querySelector('.score-unmute')!.click()
    expect(pick).not.toHaveBeenCalled()
    expect(channel.muted.has(id)).toBe(false)
    expect(card.querySelector('.chat-log .chat-text')?.textContent).toBe('hello')
    expect(players.querySelector('.score-unmute')).toBeNull()
    expect(players.querySelector('.score-muted svg')?.getAttribute('aria-label')).toBe('Muted for everyone')
    off(); board.dispose(); chat.dispose()
  })

  it('clamps the mute menu inside the viewport and closes it on Escape', () => {
    const { doc, chat, card, shell, receive, setCardOpen } = setup()
    setCardOpen(true)
    receive('hello', 2)

    const nameBtn = card.querySelector('.chat-log .chat-name')!
    const menu = shell.querySelector('.chat-menu')!
    ;(globalThis as unknown as { innerWidth: number; innerHeight: number }).innerWidth = 360
    ;(globalThis as unknown as { innerWidth: number; innerHeight: number }).innerHeight = 640
    nameBtn.getBoundingClientRect = () => ({ top: 600, bottom: 620, left: 300, right: 350, width: 50, height: 20 })
    menu.getBoundingClientRect = () => ({ top: 0, bottom: 44, left: 0, right: 240, width: 240, height: 44 })

    nameBtn.dispatchEvent({ type: 'click', bubbles: true })
    expect(menu.hidden).toBe(false)
    const left = parseFloat(menu.style.left)
    const top = parseFloat(menu.style.top)
    expect(left).toBeGreaterThanOrEqual(8)
    expect(left + 240).toBeLessThanOrEqual(360 - 8)
    // Near bottom edge (bottom = 620, menuH = 44 > 640 - 8): flips above anchor.
    expect(top).toBeLessThan(600)
    expect(top).toBeGreaterThanOrEqual(8)

    // Pressing Escape dismisses the mute menu and restores focus to the name button.
    let prevented = false
    ;(nameBtn as unknown as { isConnected: boolean }).isConnected = true
    ;(window as unknown as { dispatchEvent: (e: unknown) => void }).dispatchEvent({
      type: 'keydown',
      key: 'Escape',
      code: 'Escape',
      preventDefault: () => { prevented = true },
      stopImmediatePropagation: () => {},
    })
    expect(prevented).toBe(true)
    expect(menu.hidden).toBe(true)
    expect(doc.activeElement).toBe(nameBtn)

    chat.dispose()
  })
})
