import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { trackFocusModality } from '../../src/ui/cardClose'
import { Shell } from '../../src/ui/Shell'
import { TintTransition } from '../../src/vehicles/tints'

const readSrc = (rel: string) => readFileSync(new URL('../../src/' + rel, import.meta.url), 'utf8')

describe('P0 #803: modal X close buttons and icon-only dismiss controls never show focus rings', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('focuses the Vehicle Switcher dialog container (tabIndex -1) instead of its X button on V', () => {
    class FakeElement {
      constructor(readonly tagName = 'CANVAS') {}
      closest() { return null }
    }
    vi.stubGlobal('Element', FakeElement)
    vi.stubGlobal('HTMLElement', FakeElement)

    type StubNode = {
      className: string
      dataset: Record<string, string>
      children: StubNode[]
      attrs: Record<string, string>
      setAttribute: (k: string, v: string) => void
      addEventListener: () => void
      append: (...nodes: StubNode[]) => void
      replaceChildren: (...nodes: StubNode[]) => void
      focus: ReturnType<typeof vi.fn>
      onclick: () => void
    }
    const makeNode = (): StubNode => {
      const n: StubNode = {
        className: '', dataset: {}, children: [], attrs: {},
        setAttribute(k, v) { n.attrs[k] = v },
        addEventListener() {},
        append(...nodes) { n.children.push(...nodes) },
        replaceChildren(...nodes) { n.children = nodes },
        focus: vi.fn(),
        onclick: () => {},
      }
      return n
    }

    const closeBtn = makeNode()
    const dialog = {
      className: '',
      tabIndex: 0,
      setAttribute: vi.fn(),
      close: vi.fn(),
      showModal: vi.fn(),
      focus: vi.fn(),
      remove: vi.fn(),
      onclose: undefined as (() => void) | undefined,
      querySelector: (selector: string) => selector === 'button' ? closeBtn : makeNode(),
    }
    const dom = {
      documentElement: { dataset: {} as Record<string, string> },
      querySelector: vi.fn(),
      activeElement: null,
      createElement: (tag: string) => tag === 'dialog' ? dialog : makeNode(),
      append: vi.fn(),
    }
    vi.stubGlobal('document', dom)

    const shell = Object.assign(Object.create(Shell.prototype), {
      started: true,
      element: dom,
      inspector: { open: false },
      touch: { available: false },
      sessionNet: () => ({ gear: { current: 'bungee' }, bungee: { attached: false } }),
      nearVehiclePad: () => false,
      releaseCursor: vi.fn(),
      game: { canvas: {}, input: {} },
      choice: { vehicleKind: 'buggy-syn3h', bodyColor: '#1768b4', accentColor: '#49e6ff' },
      resumedTint: { body: '#1768b4', accent: '#49e6ff', trim: '#292132' },
      tintTransition: new TintTransition({ body: '#1768b4', accent: '#49e6ff' }),
      shownColors: { body: '', accent: '', trim: '' },
      activeVehicleKind: 'buggy-syn3h',
      activeVehicleConfig: 0,
      syncThrottleBlock: vi.fn(),
      setTint: vi.fn(),
      randomizeTint: vi.fn(),
      openColorPalette: vi.fn(),
    })

    const event = { code: 'KeyV', target: new FakeElement('CANVAS'), preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() }
    shell.keydown(event)

    expect(dialog.tabIndex).toBe(-1)
    expect(dialog.showModal).toHaveBeenCalledOnce()
    expect(dialog.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(closeBtn.focus).not.toHaveBeenCalled()
  })

  it('does not flip data-focus-by to keyboard on gameplay driving/shortcut keys, only on UI keyboard navigation', () => {
    class MockEl {
      constructor(private readonly interactive: boolean) {}
      closest() { return this.interactive ? this : null }
    }
    const listeners = new Map<string, ((ev: unknown) => void)[]>()
    const root = { dataset: {} as Record<string, string> }
    vi.stubGlobal('Element', MockEl)
    vi.stubGlobal('document', { documentElement: root })
    vi.stubGlobal('addEventListener', (type: string, fn: (ev: unknown) => void) => {
      const list = listeners.get(type) ?? []
      list.push(fn)
      listeners.set(type, list)
    })

    const abort = new AbortController()
    trackFocusModality(abort.signal)

    const fire = (type: string, ev: unknown) => { for (const fn of listeners.get(type) ?? []) fn(ev) }
    const canvas = new MockEl(false)
    const button = new MockEl(true)

    // Pointer click sets pointer modality.
    fire('pointerdown', {})
    expect(root.dataset.focusBy).toBe('pointer')

    // Gameplay driving & modal shortcut keys on canvas must NOT switch modality to keyboard.
    for (const key of ['w', 'a', 's', 'd', 'v', 'V', 'Escape', ' ', 'ArrowUp', 'ArrowLeft', 'f', 'z']) {
      fire('keydown', { key, target: canvas })
      expect(root.dataset.focusBy, `key "${key}" on canvas must not flip focusBy to keyboard`).toBe('pointer')
    }

    // Tab always enters keyboard navigation modality.
    fire('keydown', { key: 'Tab', target: canvas })
    expect(root.dataset.focusBy).toBe('keyboard')

    // Pointer resets back to pointer; Enter on an interactive UI control enters keyboard modality.
    fire('pointerdown', {})
    expect(root.dataset.focusBy).toBe('pointer')
    fire('keydown', { key: 'Enter', target: button })
    expect(root.dataset.focusBy).toBe('keyboard')
  })
})
