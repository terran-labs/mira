/**
 * PlayerPanel report UI gating and 2-tap flow (#249 Part 2):
 * - Hidden with zero added DOM nodes when `canReport()` is false (production / unconfigured beta)
 * - Never shown for yourself or bots even when `canReport()` is true
 * - 2-tap flow for another person: Tap 1 opens inline picker with disclosure copy, Tap 2 sends
 * - Supports selecting a different preset reason + optional short note, and shows rate/error copy
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlayerPanel, type PlayerPanelActions } from '../../src/ui/players/PlayerPanel'
import type { SessionPlayer } from '../../src/ui/Scoreboard'
import type { ReportReasonId, ReportResult } from '../../shared/report'

class FakeText {
  constructor(public textContent: string) {}
  cloneNode(): FakeText { return new FakeText(this.textContent) }
}

class FakeClassList {
  private readonly set = new Set<string>()
  constructor(private readonly sync: (value: string) => void) {}
  load(value: string) {
    this.set.clear()
    for (const part of value.split(/\s+/)) if (part) this.set.add(part)
  }
  add(...tokens: string[]) { for (const t of tokens) if (t) this.set.add(t); this.flush() }
  remove(...tokens: string[]) { for (const t of tokens) this.set.delete(t); this.flush() }
  contains(token: string) { return this.set.has(token) }
  toggle(token: string, force?: boolean) {
    const next = force === undefined ? !this.set.has(token) : Boolean(force)
    if (next) this.set.add(token); else this.set.delete(token)
    this.flush()
    return next
  }
  toString() { return [...this.set].join(' ') }
  private flush() { this.sync(this.toString()) }
}

class FakeElement {
  id = ''
  hidden = false
  disabled = false
  type = ''
  value = ''
  maxLength = 0
  placeholder = ''
  tabIndex = 0
  offsetHeight = 200
  isConnected = true
  parentElement: FakeElement | null = null
  children: FakeElement[] = []
  nodes: Array<FakeElement | FakeText> = []
  dataset: Record<string, string> = {}
  readonly attrs = new Map<string, string>()
  readonly listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>()
  readonly style: Record<string, unknown> = {
    setProperty: (k: string, v: string) => { this.style[k] = v },
  }
  readonly classList: FakeClassList
  private _className = ''
  private _text = ''
  private _html = ''

  constructor(public readonly doc: FakeDocument, public readonly tagName: string) {
    this.classList = new FakeClassList(v => { this._className = v })
  }

  get className(): string { return this._className }
  set className(v: string) { this._className = v; this.classList.load(v) }

  get textContent(): string {
    if (this.nodes.length) return this.nodes.map(n => n.textContent).join('')
    return this._text
  }
  set textContent(v: string) {
    this.nodes = []
    this.children = []
    this._text = String(v ?? '')
  }

  get innerHTML(): string { return this._html }
  set innerHTML(v: string) {
    this._html = v
    this.children = []
    this.nodes = []
    // Support EjectDialog's simple track markup (`<span class="banish-track">...`)
    if (v.includes('banish-track')) {
      const track = this.doc.createElement('span')
      track.className = 'banish-track'
      this.append(track)
    }
  }

  setAttribute(name: string, value: string) {
    if (name === 'class') this.className = value
    else this.attrs.set(name, value)
  }
  getAttribute(name: string): string | null {
    if (name === 'class') return this.className
    return this.attrs.get(name) ?? null
  }
  removeAttribute(name: string) { this.attrs.delete(name) }

  append(...items: Array<FakeElement | FakeText | string>) {
    for (const item of items) {
      if (typeof item === 'string') { this.nodes.push(new FakeText(item)); continue }
      this.nodes.push(item)
      if (item instanceof FakeElement) {
        item.parentElement = this
        this.children.push(item)
      }
    }
  }
  replaceChildren(...items: Array<FakeElement | FakeText | string>) {
    this.children = []
    this.nodes = []
    this._text = ''
    this.append(...items)
  }
  contains(other: FakeElement | null): boolean {
    for (let cur: FakeElement | null = other; cur; cur = cur.parentElement) if (cur === this) return true
    return false
  }
  getBoundingClientRect() { return { left: 960, top: 80, right: 1260, bottom: 720, width: 300, height: 640 } }
  focus() { this.doc.activeElement = this }
  addEventListener(type: string, fn: (event: Record<string, unknown>) => void) {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }
  dispatch(type: string, event: Record<string, unknown> = {}) {
    for (const fn of this.listeners.get(type) ?? []) fn({ target: this, preventDefault() {}, stopPropagation() {}, ...event })
  }
  click() { this.dispatch('click') }
  cloneNode(deep = false): FakeElement {
    const copy = this instanceof FakeSvgElement ? new FakeSvgElement(this.doc, this.tagName) : new FakeElement(this.doc, this.tagName)
    copy.className = this.className
    for (const [k, v] of this.attrs) copy.attrs.set(k, v)
    if (deep) for (const n of this.nodes) copy.append(n.cloneNode(true))
    return copy
  }

  private matchesSimple(sel: string): boolean {
    if (sel.includes(':not([hidden])')) {
      const base = sel.replace(':not([hidden])', '')
      return !this.hidden && this.matchesSimple(base)
    }
    const parts = sel.match(/(\.[A-Za-z0-9_-]+|\[[^\]]+\]|[A-Za-z0-9_-]+)/g) ?? []
    for (const part of parts) {
      if (part.startsWith('.')) {
        if (!this.classList.contains(part.slice(1))) return false
      } else if (part.startsWith('[')) {
        const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part)
        if (!m) return false
        const [, attr, expected] = m
        const actual = attr.startsWith('data-') ? this.dataset[attr.slice(5)] : this.getAttribute(attr)
        if (expected === undefined ? actual === null || actual === undefined : actual !== expected) return false
      } else if (this.tagName.toLowerCase() !== part.toLowerCase()) {
        return false
      }
    }
    return parts.length > 0
  }

  closest(sel: string): FakeElement | null {
    for (let cur: FakeElement | null = this; cur; cur = cur.parentElement) if (cur.matchesSimple(sel)) return cur
    return null
  }
  querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = []
    const last = sel.trim().split(/\s+/).at(-1)!
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.matchesSimple(last)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }
  querySelector(sel: string): FakeElement | null { return this.querySelectorAll(sel)[0] ?? null }
}

class FakeSvgElement extends FakeElement {}

class FakeDocument {
  activeElement: FakeElement | null = null
  createElement(tag: string) { return new FakeElement(this, tag) }
  createElementNS(_ns: string, tag: string) { return new FakeSvgElement(this, tag) }
  createTextNode(text: string) { return new FakeText(text) }
  addEventListener() {}
}

function setupPanel(opts: {
  canReport: boolean
  onReport?: (id: number, reason: ReportReasonId, note?: string) => Promise<ReportResult>
}) {
  const doc = new FakeDocument()
  const win = {
    addEventListener() {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  }
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', win)
  vi.stubGlobal('SVGElement', FakeSvgElement)
  vi.stubGlobal('HTMLElement', FakeElement)
  vi.stubGlobal('Element', FakeElement)
  vi.stubGlobal('innerWidth', 1280)
  vi.stubGlobal('innerHeight', 800)
  vi.stubGlobal('getComputedStyle', () => ({ visibility: 'visible' }))
  vi.stubGlobal('matchMedia', () => ({ matches: false }))

  const host = doc.createElement('div')
  const sidebar = doc.createElement('aside')
  const anchor = doc.createElement('button')
  const roster: SessionPlayer[] = [
    { id: 1, name: 'Me', score: 0, self: true, bot: false, host: true, it: false, king: false, paused: false, color: '#ff4466', kind: 'buggy', muted: false },
    { id: 2, name: 'OtherPlayer', score: 0, self: false, bot: false, host: false, it: false, king: false, paused: false, color: '#44aaff', kind: 'omega', muted: false },
    { id: 0xff00, name: 'BotOne', score: 0, self: false, bot: true, host: false, it: false, king: false, paused: false, color: '#44ff88', kind: 'buggy', muted: false },
  ]
  const actions: PlayerPanelActions = {
    muteForMe: () => {},
    muteForAll: () => {},
    moderation: () => ({ ok: false, reason: 'public-world' }),
    eject: () => {},
    botTraits: () => null,
    setBotTrait: () => {},
    resetBotTraits: () => {},
    canReport: () => opts.canReport,
    report: opts.onReport,
    sharesLocation: () => true,
    phone: () => false,
    changed: () => {},
  }
  const panel = new PlayerPanel(host as never, () => sidebar as never, actions)
  panel.setRoster(() => roster)
  return { panel, anchor, roster, actions }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([2, 0xff00])('offers personal Unmute for player %i without host privileges', id => {
  const { panel, anchor, roster, actions } = setupPanel({ canReport: false })
  const player = roster.find(p => p.id === id)!
  player.muted = true
  actions.muteForMe = vi.fn()
  actions.muteForAll = vi.fn()
  panel.pick(id, anchor as never)
  const root = panel.element as unknown as FakeElement
  const button = root.querySelector('[data-mute="me"]')!
  expect(button.textContent).toBe('Unmute')
  button.click()
  expect(actions.muteForMe).toHaveBeenCalledWith(id, false)
  expect(actions.muteForAll).not.toHaveBeenCalled()
  player.muted = false
  panel.update(roster, () => anchor as never)
  expect(button.getAttribute('aria-pressed')).toBe('false')
  expect(button.textContent).not.toBe('Unmute')
  panel.close(false)
})

describe('PlayerPanel dark-gated Report UI (#249 Part 2)', () => {
  it('renders zero report elements when canReport is false', () => {
    const { panel, anchor } = setupPanel({ canReport: false })
    panel.pick(2, anchor as never)
    const root = panel.element as unknown as FakeElement
    expect(root.querySelector('.pp-report')).toBeNull()
    expect(root.querySelector('.pp-report-go')).toBeNull()
  })

  it('never renders Report on your own panel or a bot panel even when canReport is true', () => {
    const { panel, anchor } = setupPanel({ canReport: true })
    const root = panel.element as unknown as FakeElement

    panel.pick(1, anchor as never)
    expect(root.querySelector('.pp-report')).toBeNull()

    panel.pick(0xff00, anchor as never)
    expect(root.querySelector('.pp-report')).toBeNull()
  })

  it('completes a 2-tap report for another human player and shows sent confirmation', async () => {
    const submitted: Array<{ id: number; reason: ReportReasonId; note?: string }> = []
    const { panel, anchor } = setupPanel({
      canReport: true,
      onReport: async (id, reason, note) => {
        submitted.push({ id, reason, note })
        return { ok: true, status: 'sent' }
      },
    })
    panel.pick(2, anchor as never)
    const root = panel.element as unknown as FakeElement

    const trigger = root.querySelector('.pp-report-go')!
    const form = root.querySelector('.pp-report-form')!
    const reasonsGroup = root.querySelector('.pp-report-reasons')!
    const firstReason = root.querySelector('.pp-report-reason')!
    const disclosure = root.querySelector('.pp-report-disclosure')!
    const send = root.querySelector('.pp-report-send')!
    const status = root.querySelector('.pp-report-status')!

    expect(trigger).not.toBeNull()
    expect(form.hidden).toBe(true)
    // WAI-ARIA 1.2: toggle buttons in a role="group" with aria-pressed (not role="radio" + aria-pressed).
    expect(reasonsGroup.getAttribute('role')).toBe('group')
    expect(firstReason.getAttribute('role')).toBeNull()
    expect(firstReason.getAttribute('aria-checked')).toBeNull()
    expect(firstReason.getAttribute('aria-pressed')).toBe('true')
    expect(disclosure.textContent).toContain('Emailed to the people who run Mira')
    expect(disclosure.textContent).toContain('no chat transcript')

    // Tap 1: open inline picker (first reason pre-selected).
    trigger.click()
    expect(form.hidden).toBe(false)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    // Tap 2: send report immediately.
    send.click()
    await Promise.resolve()
    await Promise.resolve()

    expect(submitted).toEqual([{ id: 2, reason: 'name', note: '' }])
    expect(form.hidden).toBe(true)
    expect(status.hidden).toBe(false)
    expect(status.textContent).toBe('Report sent. Thank you.')
  })

  it('passes selected reason and optional note, and surfaces rate-limit and error feedback cleanly', async () => {
    const submitted: Array<{ id: number; reason: ReportReasonId; note?: string }> = []
    let nextResult: ReportResult = { ok: false, status: 'rate', wait: 42 }
    const { panel, anchor } = setupPanel({
      canReport: true,
      onReport: async (id, reason, note) => {
        submitted.push({ id, reason, note })
        return nextResult
      },
    })
    panel.pick(2, anchor as never)
    const root = panel.element as unknown as FakeElement

    root.querySelector('.pp-report-go')!.click()
    const griefBtn = root.querySelector('[data-reason="grief"]')!
    const note = root.querySelector('.pp-report-note')!
    const send = root.querySelector('.pp-report-send')!
    const status = root.querySelector('.pp-report-status')!
    const form = root.querySelector('.pp-report-form')!

    griefBtn.click()
    note.value = 'Pushing players into lava at spawn'
    send.click()
    await Promise.resolve()
    await Promise.resolve()

    expect(submitted).toEqual([{ id: 2, reason: 'grief', note: 'Pushing players into lava at spawn' }])
    expect(form.hidden).toBe(false)
    expect(status.hidden).toBe(false)
    expect(status.textContent).toBe('Please wait 42 s before sending another report.')

    nextResult = { ok: false, status: 'failed' }
    send.click()
    await Promise.resolve()
    await Promise.resolve()
    expect(status.textContent).toBe('Could not send the report right now. Please try again.')
  })
})
