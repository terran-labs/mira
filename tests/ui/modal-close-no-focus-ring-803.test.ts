import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { trackFocusModality } from '../../src/ui/cardClose'
import { Shell } from '../../src/ui/Shell'
import { TintTransition } from '../../src/vehicles/tints'

const readSrc = (rel: string) => readFileSync(new URL('../../src/' + rel, import.meta.url), 'utf8')

describe('P0 #803: modal X close buttons and icon-only dismiss controls never show focus rings', () => {
  it('suppresses outline and box-shadow on .card-close and all close/dismiss icon controls even under keyboard modality', () => {
    const chrome = readSrc('ui/card-chrome.css')
    // The old rule that painted a white circle on button.card-close:focus under data-focus-by="keyboard" must be gone.
    expect(chrome).not.toMatch(/button\.card-close:focus\s*\{[^}]*outline:\s*2px/)
    expect(chrome).not.toMatch(/button\.card-close:focus\s*\{[^}]*outline-color:\s*Highlight/)

    // Shared suppression covers both :focus and :focus-visible, with and without data-focus-by="keyboard".
    expect(chrome).toContain('html button.card-close:is(:focus, :focus-visible)')
    expect(chrome).toContain('html[data-focus-by="keyboard"] .mira-shell :is(')
    for (const selector of [
      'button.card-close',
      'button.lobby-close',
      'button.report-close',
      'button.pp-close',
      'button.wi-card-close',
      'button.panels-close',
      'button.about-back',
      'button.update-dismiss',
      'button.keep-nudge-dismiss',
      'button.rail-search-clear',
      '.lobby-quick-controls > button',
    ]) {
      expect(chrome).toContain(selector)
    }
    expect(chrome).toMatch(/outline:\s*none\s*!important;/)
    expect(chrome).toMatch(/box-shadow:\s*none\s*!important;/)

    // Dialog containers focused with tabindex="-1" must never draw an outline either.
    expect(chrome).toContain('html .mira-shell :is(dialog, [role="dialog"]):is(:focus, :focus-visible)')
    const shellCss = readSrc('ui/shell.css')
    expect(shellCss).toContain('.mira-shell dialog:is(:focus, :focus-visible), .mira-shell [role="dialog"]:is(:focus, :focus-visible) { outline: none; }')
    expect(shellCss).not.toMatch(/@media\s*\(forced-colors:\s*active\)\s*\{\s*\.mira-shell\s*:focus-visible\s*\{/)

    // Individual component stylesheets must not re-enable focus outlines on icon dismiss/quick controls.
    expect(chrome).not.toMatch(/\.rail-search-clear:focus-visible\s*\{\s*outline:\s*1px/)
    const lobbySettingsCss = readSrc('ui/lobby-settings.css')
    expect(lobbySettingsCss).not.toMatch(/\.lobby-quick-controls\s*>\s*button:focus-visible\s*\{\s*outline:\s*2px/)
    const updatesCss = readSrc('ui/updates/updates.css')
    expect(updatesCss).toContain('.update-dismiss:is(:focus, :focus-visible) { outline: none; box-shadow: none; }')
    expect(updatesCss).toContain('button:not(.update-dismiss):focus-visible')
    const keepCss = readSrc('ui/keep/keep.css')
    expect(keepCss).toContain('button.keep-nudge-dismiss:is(:focus, :focus-visible)')
    expect(keepCss).not.toMatch(/:is\(button\.keep-nudge-cta,\s*button\.keep-nudge-dismiss\):focus-visible/)
  })

  it('never auto-focuses modal X close buttons when opening dialogs or sheets', () => {
    const shell = readSrc('ui/Shell.ts')
    expect(shell).not.toContain("guide.querySelector<HTMLElement>('.about-back')!.focus")
    expect(shell).toContain('<dialog class="in-play-about" tabindex="-1"')

    const colorPalette = readSrc('ui/ColorPaletteModal.ts')
    expect(colorPalette).not.toContain('this.closeBtn.focus(')
    expect(colorPalette).toContain('dialog.tabIndex = -1')

    const publicList = readSrc('ui/galaxy/PublicPlanetList.ts')
    expect(publicList).not.toContain("querySelector<HTMLButtonElement>('.card-close')!.focus")
    expect(publicList).toContain('dialog.tabIndex = -1')

    const lobbySheet = readSrc('ui/LobbySheet.ts')
    expect(lobbySheet).not.toContain('this.close_.autofocus = true')
    expect(lobbySheet).not.toContain('this.close_.focus(')
    expect(lobbySheet).toContain('this.element.tabIndex = -1')

    const lobbySettings = readSrc('ui/LobbySettings.ts')
    expect(lobbySettings).not.toContain('this.closeBtn.focus(')
    expect(lobbySettings).toContain('panel.tabIndex = -1')

    const playerPanel = readSrc('ui/players/PlayerPanel.ts')
    expect(playerPanel).not.toContain('this.closeBtnEl?.focus(')
    expect(playerPanel).toContain('el.tabIndex = -1')

    const creatorReveal = readSrc('ui/creatorReveal.ts')
    expect(creatorReveal).not.toContain('?? close')
    expect(creatorReveal).toContain('dialog.tabIndex = -1')

    const creationPortal = readSrc('ui/galaxy/creationPortal.ts')
    expect(creationPortal).toContain('dialog.tabIndex = -1')
    expect(creationPortal).toContain('dialog.focus?.({ preventScroll: true })')
  })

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
      focus: ReturnType<typeof vi.fn>
      onclick: () => void
    }
    const makeNode = (): StubNode => {
      const n: StubNode = {
        className: '', dataset: {}, children: [], attrs: {},
        setAttribute(k, v) { n.attrs[k] = v },
        addEventListener() {},
        append(...nodes) { n.children.push(...nodes) },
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

  it('preserves 2px keyboard :focus-visible outlines on vehicle, config, and Game mode pills in both Game card and Vehicle Switcher (#760)', () => {
    const chrome = readSrc('ui/card-chrome.css')
    const shellCss = readSrc('ui/shell.css')
    const focusRule = 'html .mira-shell.exploration-ui :is(.world-inspector .wi-cards, .play-help-dialog) :is(.wi-vehicle-picker > .wi-vehicle-option, .wi-row[data-id="game.mode"] > .wi-seg > button, .wi-config-picker > .wi-config-option):focus-visible'
    const checkedVehicleIdx = chrome.indexOf('.wi-vehicle-picker > .wi-vehicle-option, .wi-row[data-id="game.mode"] > .wi-seg > button):is(.is-on')
    const checkedConfigIdx = chrome.indexOf('.wi-config-picker > .wi-config-option[aria-checked="true"]')
    const focusIdx = chrome.indexOf(focusRule)

    expect(checkedVehicleIdx).toBeGreaterThan(-1)
    expect(checkedConfigIdx).toBeGreaterThan(-1)
    expect(focusIdx).toBeGreaterThan(checkedVehicleIdx)
    expect(focusIdx).toBeGreaterThan(checkedConfigIdx)
    expect(chrome.slice(focusIdx, focusIdx + 360)).toContain('outline: 2px solid white;')

    // Pointer clicks/taps still suppress focus outlines on buttons and color/action inputs.
    expect(shellCss).toContain('html[data-focus-by="pointer"] .mira-shell')
    expect(shellCss).toContain('[type="color"]')
    expect(shellCss).toContain('outline: none !important;')
  })
})
