import { afterEach, describe, expect, it, vi } from 'vitest'
import { LobbySheet } from '../../src/ui/LobbySheet'

class StubEl {
  className = ''
  tabIndex = 0
  autofocus = false
  open = false
  scrollTop = 0
  textContent = ''
  innerHTML = ''
  dataset: Record<string, string> = {}
  style: Record<string, unknown> = {
    setProperty(k: string, v: string) { (this as Record<string, unknown>)[k] = v },
  }
  readonly animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null as null | (() => void) }))
  readonly focus = vi.fn(() => { (document as unknown as { activeElement: unknown }).activeElement = this })
  readonly children: StubEl[] = []
  constructor(readonly tagName: string) {}
  setAttribute(): void {}
  addEventListener(): void {}
  append(...nodes: StubEl[]): void { this.children.push(...nodes) }
  remove(): void {}
  showModal(): void { this.open = true }
  close(): void { this.open = false }
}

function stubDom(reducedMotion: boolean) {
  const doc = {
    activeElement: null as unknown,
    createElement: (tag: string) => new StubEl(tag.toUpperCase()),
  }
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', { addEventListener: vi.fn(), innerWidth: 1280, innerHeight: 720 })
  vi.stubGlobal('innerWidth', 1280)
  vi.stubGlobal('innerHeight', 720)
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: query.includes('prefers-reduced-motion') ? reducedMotion : false,
  })))
  return doc
}

afterEach(() => { vi.unstubAllGlobals() })

describe('LobbySheet reduced motion', () => {
  it('opens and closes synchronously with zero animation wait when prefers-reduced-motion is reduce', () => {
    stubDom(true)
    const parent = new StubEl('DIV') as unknown as HTMLElement
    const opener = new StubEl('BUTTON') as unknown as HTMLElement
    const closed = vi.fn()
    const sheet = new LobbySheet(parent, {
      name: 'keep',
      title: 'Keep Mira',
      fill: () => {},
      closed,
    })

    sheet.open(opener)
    expect(sheet.isOpen).toBe(true)
    expect(sheet.element.open).toBe(true)
    expect((sheet.panel as unknown as StubEl).animate).not.toHaveBeenCalled()

    sheet.close(true)
    expect(sheet.isOpen).toBe(false)
    expect(sheet.element.open).toBe(false)
    expect(closed).toHaveBeenCalledOnce()
    expect((opener as unknown as StubEl).focus).toHaveBeenCalledWith({ preventScroll: true })
    expect((sheet.panel as unknown as StubEl).animate).not.toHaveBeenCalled()
    sheet.dispose()
  })

  it('keeps the fade-out animation when prefers-reduced-motion is no-preference', () => {
    stubDom(false)
    const parent = new StubEl('DIV') as unknown as HTMLElement
    const opener = new StubEl('BUTTON') as unknown as HTMLElement
    const closed = vi.fn()
    const sheet = new LobbySheet(parent, {
      name: 'about',
      title: 'Welcome',
      fill: () => {},
      closed,
    })

    sheet.open(opener)
    expect((sheet.panel as unknown as StubEl).animate).toHaveBeenCalledOnce()

    sheet.close(true)
    expect(sheet.element.open).toBe(true)
    expect(closed).not.toHaveBeenCalled()
    expect((sheet.panel as unknown as StubEl).animate).toHaveBeenCalledTimes(2)
    const fade = (sheet.panel as unknown as StubEl).animate.mock.results[1].value as { onfinish: (() => void) | null }
    fade.onfinish?.()
    expect(sheet.element.open).toBe(false)
    expect(closed).toHaveBeenCalledOnce()
    sheet.dispose()
  })
})
