import { afterEach, describe, expect, it, vi } from 'vitest'
import { CARD_CLOSE } from '../../src/ui/cardClose'
import { PORTAL_TITLE } from '../../src/ui/creatorKeyRow'
import { bindPortalHeading, openPortal } from '../../src/ui/creatorReveal'

class FakeElement extends EventTarget {
  className = ''
  id = ''
  textContent = ''
  innerHTML = ''
  type = ''
  value = ''
  name = ''
  placeholder = ''
  autocomplete = ''
  spellcheck = false
  open = false
  attributes = new Map<string, string>()
  parentElement: FakeElement | null = null
  children: FakeElement[] = []

  constructor(readonly tagName: string) {
    super()
  }

  get classes(): string[] {
    return this.className.split(/\s+/).filter(Boolean)
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name)
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parentElement = this
      this.children.push(node)
    }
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

  matchesSelector(selector: string): boolean {
    if (selector === 'dialog.creator-portal[open]') {
      return this.tagName === 'DIALOG' && this.classes.includes('creator-portal') && (this.open || this.hasAttribute('open'))
    }
    if (selector === '.mira-shell') return this.classes.includes('mira-shell')
    if (selector === '.creator-key-input') return this.classes.includes('creator-key-input')
    if (selector === '.creator-key-button') return this.classes.includes('creator-key-button')
    return false
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this
    while (cur) {
      if (cur.matchesSelector(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }

  querySelector(selector: string): FakeElement | null {
    const parts = selector.split(',').map(s => s.trim())
    for (const part of parts) {
      for (const child of this.children) {
        if (child.matchesSelector(part)) return child
        const nested = child.querySelector(part)
        if (nested) return nested
      }
    }
    return null
  }

  focus(): void {}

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

function stubMinimalDom() {
  const shell = new FakeElement('DIV')
  shell.className = 'mira-shell exploration-ui'
  const body = new FakeElement('BODY')
  body.append(shell)
  const win = new EventTarget()
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', {
    body,
    createElement: (tag: string) => new FakeElement(tag.toUpperCase()),
  })
  return { shell, body }
}

describe('Dimensional portal reveal and modal contract', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('opens only after five heading taps within the time window', () => {
    const heading = new EventTarget() as HTMLElement
    const open = vi.fn()
    let time = 0
    bindPortalHeading(heading, new AbortController().signal, open, () => time)
    const tap = () => heading.dispatchEvent(new Event('click'))
    for (let i = 0; i < 4; i++) tap()
    time = 2501
    tap()
    expect(open).not.toHaveBeenCalled()
    for (let i = 0; i < 4; i++) tap()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('mounts a standard modal-card directly on .mira-shell and closes Settings / panels before opening', () => {
    const { shell } = stubMinimalDom()
    const settingsHost = new FakeElement('DIV')
    settingsHost.className = 'lobby-settings-host'
    const settingsCard = new FakeElement('SECTION')
    settingsCard.className = 'world-inspector lobby-settings'
    const heading = new FakeElement('H2')
    heading.textContent = 'Settings'
    settingsCard.append(heading)
    settingsHost.append(settingsCard)
    shell.append(settingsHost)

    const order: string[] = []
    const onClose = vi.fn()
    const ac = new AbortController()
    const dialog = openPortal(heading as unknown as HTMLElement, ac.signal, {
      onBeforeOpen: () => {
        order.push('before-open')
        settingsHost.remove()
      },
      onClose,
    }) as unknown as FakeElement

    expect(dialog).not.toBeNull()
    expect(order).toEqual(['before-open'])
    expect(settingsHost.parentElement).toBeNull()
    expect(dialog.parentElement).toBe(shell)
    expect(dialog.classes).toContain('creator-portal')
    expect(dialog.classes).toContain('modal-card')
    expect(dialog.classes).toContain('wi-glass')
    expect(dialog.open).toBe(true)

    const title = dialog.children[0]?.children[0]
    const closeBtn = dialog.children[0]?.children[1]
    expect(title?.textContent).toBe(PORTAL_TITLE)
    expect(closeBtn?.className).toBe('card-close')
    expect(closeBtn?.innerHTML).toBe(CARD_CLOSE)

    // Re-triggering while open does not create a duplicate modal.
    expect(openPortal(heading as unknown as HTMLElement, ac.signal)).toBeNull()

    // Clicking the backdrop (dialog itself) closes and removes the modal once.
    const backdropClick = new Event('click')
    Object.defineProperty(backdropClick, 'target', { value: dialog })
    dialog.dispatchEvent(backdropClick)

    expect(dialog.open).toBe(false)
    expect(dialog.parentElement).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)

    // Subsequent abort does not fire onClose again.
    ac.abort()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes cleanly via Escape and the upper-right close button', () => {
    const { shell } = stubMinimalDom()
    const heading = new FakeElement('H2')
    shell.append(heading)

    const ac = new AbortController()
    const first = openPortal(heading as unknown as HTMLElement, ac.signal) as unknown as FakeElement
    expect(first.open).toBe(true)
    const esc = new Event('keydown') as KeyboardEvent & Event
    Object.defineProperty(esc, 'key', { value: 'Escape' })
    first.dispatchEvent(esc)
    expect(first.open).toBe(false)
    expect(first.parentElement).toBeNull()

    const second = openPortal(heading as unknown as HTMLElement, ac.signal) as unknown as FakeElement
    expect(second.open).toBe(true)
    const closeBtn = second.children[0]!.children[1]!
    closeBtn.dispatchEvent(new Event('click'))
    expect(second.open).toBe(false)
    expect(second.parentElement).toBeNull()
  })
})
