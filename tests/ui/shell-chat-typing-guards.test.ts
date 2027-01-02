import { afterEach, describe, expect, it, vi } from 'vitest'
import { Shell } from '../../src/ui/Shell'

afterEach(() => vi.unstubAllGlobals())

function stubDom() {
  class FakeElement {
    tagName = 'DIV'
    isContentEditable = false
    blurred = false
    blur() { this.blurred = true }
    closest() { return null }
    getAttribute() { return null }
  }
  class FakeHTMLElement extends FakeElement {}
  class FakeHTMLTextAreaElement extends FakeHTMLElement {
    override tagName = 'TEXTAREA'
  }
  class FakeHTMLInputElement extends FakeHTMLElement {
    override tagName = 'INPUT'
    type = 'text'
  }
  class FakeHTMLSelectElement extends FakeHTMLElement {
    override tagName = 'SELECT'
  }
  const doc = Object.assign(new EventTarget(), {
    documentElement: { dataset: {} as Record<string, string> },
    pointerLockElement: null as unknown,
    activeElement: null as unknown,
    querySelector: () => null,
  })
  const win = new EventTarget()
  vi.stubGlobal('Element', FakeElement)
  vi.stubGlobal('HTMLElement', FakeHTMLElement)
  vi.stubGlobal('HTMLTextAreaElement', FakeHTMLTextAreaElement)
  vi.stubGlobal('HTMLInputElement', FakeHTMLInputElement)
  vi.stubGlobal('HTMLSelectElement', FakeHTMLSelectElement)
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', win)
  return { FakeHTMLElement, FakeHTMLTextAreaElement, doc, win }
}

/** Shell.keydown asks the world guide whether Escape was pressed in its Search box (#1458). Here it never is. */
const guide = { finder: { element: { contains: () => false } } }

function makeShell(props: Record<string, unknown>): Shell {
  const shell = Object.create(Shell.prototype) as Record<string, unknown>
  for (const [k, v] of Object.entries(props)) {
    Object.defineProperty(shell, k, { value: v, writable: true, configurable: true, enumerable: true })
  }
  return shell as unknown as Shell
}

describe('Shell Chat-typing (input.typing) isolation guards', () => {
  it('blocks middle-click canPauseByGesture() and left-click bindCanvas() while input.typing is true', () => {
    stubDom()
    const abort = new AbortController()
    const canvas = Object.assign(new EventTarget(), {
      setPointerCapture: vi.fn(),
    }) as unknown as HTMLCanvasElement
    const captureCursor = vi.fn()
    const input = { suspended: false, typing: true, mouseFire: false }
    const shell = makeShell({
      abort,
      started: true,
      menuVisible: false,
      userPaused: false,
      dropping: false,
      inviteOpen: false,
      aboutOpen: false,
      exitAsking: false,
      qualityVeil: false,
      capturesCursor: true,
      game: { input, canvas },
      captureCursor,
    })

    const canPause = () => (shell as unknown as { canPauseByGesture(): boolean }).canPauseByGesture()
    expect(canPause()).toBe(false)

    shell.bindCanvas(canvas)
    const ev = Object.assign(new Event('pointerdown'), {
      button: 0,
      pointerType: 'mouse',
      pointerId: 1,
      stopImmediatePropagation: vi.fn(),
    })
    canvas.dispatchEvent(ev)
    expect(captureCursor).not.toHaveBeenCalled()
    expect(input.mouseFire).toBe(false)

    // Once Chat closes (input.typing = false), both gesture pause and canvas click resume normally.
    input.typing = false
    expect(canPause()).toBe(true)
    canvas.dispatchEvent(ev)
    expect(captureCursor).toHaveBeenCalledTimes(1)

    // With capturesCursor off, canvas click latches mouseFire only when not typing.
    ;(shell as unknown as { capturesCursor: boolean }).capturesCursor = false
    input.typing = true
    canvas.dispatchEvent(ev)
    expect(input.mouseFire).toBe(false)
    input.typing = false
    canvas.dispatchEvent(ev)
    expect(input.mouseFire).toBe(true)
    abort.abort()
  })

  it('blocks gameplay hotkeys during input.typing even from non-field targets, while Escape still blurs Chat without pausing', () => {
    const { FakeHTMLElement, FakeHTMLTextAreaElement } = stubDom()
    const openVehicleSwitcher = vi.fn()
    const enterLivePhoto = vi.fn(() => true)
    const setPresentation = vi.fn()
    const openJoin = vi.fn()
    const toggleHelp = vi.fn()
    const requestPause = vi.fn()
    const deliverBugshot = vi.fn()
    const captureCursor = vi.fn()

    const input = { suspended: false, typing: true, mouseFire: false }
    const shell = makeShell({
      started: true,
      menuVisible: false,
      userPaused: false,
      inviteOpen: false,
      aboutOpen: false,
      exitAsking: false,
      qualityVeil: false,
      _livePhotoOpen: false,
      presentation: false,
      shooting: false,
      capturesCursor: true,
      lobbySheets: [],
      inspector: { open: false },
      guide,
      element: {
        classList: { contains: () => false },
        querySelector: () => null,
      },
      game: { input, canvas: {} },
      sessionNet: () => null,
      openVehicleSwitcher,
      enterLivePhoto,
      setPresentation,
      openJoin,
      toggleHelp,
      requestPause,
      deliverBugshot,
      captureCursor,
    })

    const keydown = (code: string, extra: Record<string, unknown> = {}) => {
      const target = extra.target ?? new FakeHTMLElement()
      const event = {
        code,
        key: code.replace(/^Key/, '').toLowerCase(),
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        defaultPrevented: false,
        keyCode: 0,
        target,
        preventDefault: vi.fn(),
        stopImmediatePropagation: vi.fn(),
        ...extra,
      } as unknown as KeyboardEvent
      ;(shell as unknown as { keydown(e: KeyboardEvent): void }).keydown(event)
      return event
    }

    // While input.typing is true, non-field targets (e.g. Chat tab button or window) must not fire any hotkey.
    keydown('KeyV')
    keydown('KeyP', { shiftKey: true })
    keydown('KeyP')
    keydown('KeyJ')
    keydown('KeyH')
    keydown('Slash', { key: '?', shiftKey: true })
    keydown('KeyB')
    keydown('Backquote')
    keydown('KeyW')

    expect(openVehicleSwitcher).not.toHaveBeenCalled()
    expect(enterLivePhoto).not.toHaveBeenCalled()
    expect(setPresentation).not.toHaveBeenCalled()
    expect(openJoin).not.toHaveBeenCalled()
    expect(toggleHelp).not.toHaveBeenCalled()
    expect(deliverBugshot).not.toHaveBeenCalled()
    expect(requestPause).not.toHaveBeenCalled()
    expect(captureCursor).not.toHaveBeenCalled()

    // Escape from the focused chat textarea still blurs it without pausing the game.
    const textarea = new FakeHTMLTextAreaElement()
    keydown('Escape', { key: 'Escape', target: textarea })
    expect(textarea.blurred).toBe(true)
    expect(requestPause).not.toHaveBeenCalled()

    // Once input.typing is cleared, hotkeys resume cleanly.
    input.typing = false
    keydown('KeyV')
    keydown('KeyT')
    keydown('KeyH', { ctrlKey: true })
    keydown('KeyH', { repeat: true })
    expect(toggleHelp).not.toHaveBeenCalled()
    keydown('KeyH')
    expect(toggleHelp).toHaveBeenCalledTimes(1)
    keydown('Slash', { key: '?', shiftKey: true })
    expect(openVehicleSwitcher).toHaveBeenCalledTimes(1)
    expect(toggleHelp).toHaveBeenCalledTimes(2)
  })

  it('dismisses chatLink.escape() before pausing, respects IME/paused text-field Escape, and gates overlays + Spotlight cleanly', async () => {
    const { FakeHTMLElement, FakeHTMLTextAreaElement } = stubDom()
    const { chatLink } = await import('../../src/ui/chat/chatLink')
    const requestPause = vi.fn()
    const requestResume = vi.fn()
    const closeJoin = vi.fn()
    const syncThrottleBlock = vi.fn()
    const reportClose = vi.fn()
    const paletteClose = vi.fn()
    const helpClose = vi.fn()

    let chatMenuOpen = true
    chatLink.setEscape(() => {
      if (!chatMenuOpen) return false
      chatMenuOpen = false
      return true
    })

    const helpDialog = { open: true, getAttribute: () => 'vehicle-switcher-title', close: helpClose }
    const shell = makeShell({
      started: true,
      playing: true,
      menuVisible: false,
      userPaused: false,
      dropping: false,
      transitioning: false,
      creationOpen: false,
      inviteOpen: false,
      aboutOpen: false,
      exitAsking: false,
      qualityVeil: null,
      _livePhotoOpen: false,
      presentation: false,
      shooting: false,
      capturesCursor: true,
      lobbySheets: [],
      lobbySpotlight: { open: false, show: vi.fn() },
      reportSheet: { isOpen: false, close: reportClose },
      colorPalette: { isOpen: false, close: paletteClose },
      vehicleSwitcher: null,
      playerPanel: { escape: () => false, dialog: { open: false } },
      inspector: { open: false },
      guide,
      element: {
        classList: { contains: () => false },
        querySelector: () => null,
      },
      game: { input: { suspended: false, typing: false, mouseFire: false, releaseHeld: vi.fn(), poll: vi.fn() }, canvas: {} },
      requestPause,
      requestResume,
      closeJoin,
      syncThrottleBlock,
    })

    const keydown = (code: string, extra: Record<string, unknown> = {}) => {
      const target = extra.target ?? new FakeHTMLElement()
      const event = {
        code,
        key: code === 'Escape' ? 'Escape' : code.replace(/^Key/, '').toLowerCase(),
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        defaultPrevented: false,
        keyCode: 0,
        target,
        preventDefault: vi.fn(),
        stopImmediatePropagation: vi.fn(),
        ...extra,
      } as unknown as KeyboardEvent
      ;(shell as unknown as { keydown(e: KeyboardEvent): void }).keydown(event)
      return event
    }

    try {
      // 1. Open chat mute menu consumes Escape before Shell pauses.
      const evMenu = keydown('Escape')
      expect(chatMenuOpen).toBe(false)
      expect(evMenu.preventDefault).toHaveBeenCalledOnce()
      expect(evMenu.stopImmediatePropagation).toHaveBeenCalledOnce()
      expect(requestPause).not.toHaveBeenCalled()

      // 2. IME composition Escape inside a text field does not blur or pause.
      const ta = new FakeHTMLTextAreaElement()
      keydown('Escape', { target: ta, isComposing: true })
      expect(ta.blurred).toBe(false)
      expect(requestPause).not.toHaveBeenCalled()

      // 3. Escape in a text field while userPaused blurs the field without resuming pause.
      ;(shell as unknown as { userPaused: boolean }).userPaused = true
      keydown('Escape', { target: ta })
      expect(ta.blurred).toBe(true)
      expect(requestResume).not.toHaveBeenCalled()
      ;(shell as unknown as { userPaused: boolean }).userPaused = false

      // 4. InviteView stops propagation on Escape and other keys.
      ;(shell as unknown as { inviteOpen: boolean }).inviteOpen = true
      const evInvite = keydown('Escape')
      expect(closeJoin).toHaveBeenCalledOnce()
      expect(evInvite.stopImmediatePropagation).toHaveBeenCalledOnce()
      ;(shell as unknown as { inviteOpen: boolean }).inviteOpen = false

      // 5. ReportSheet, ColorPaletteModal, and VehicleSwitcher close explicitly on Escape.
      ;(shell as unknown as { reportSheet: { isOpen: boolean; close: () => void } }).reportSheet.isOpen = true
      keydown('Escape')
      expect(reportClose).toHaveBeenCalledOnce()
      ;(shell as unknown as { reportSheet: { isOpen: boolean } }).reportSheet.isOpen = false

      ;(shell as unknown as { colorPalette: { isOpen: boolean; close: () => void } }).colorPalette.isOpen = true
      keydown('Escape')
      expect(paletteClose).toHaveBeenCalledOnce()
      ;(shell as unknown as { colorPalette: { isOpen: boolean } }).colorPalette.isOpen = false

      ;(shell as unknown as { element: { querySelector: (s: string) => unknown } }).element.querySelector = (s: string) =>
        s === '.play-help-dialog[open]' ? helpDialog : null
      keydown('Escape')
      expect(helpClose).toHaveBeenCalledOnce()
      expect(syncThrottleBlock).toHaveBeenCalledOnce()
      ;(shell as unknown as { element: { querySelector: () => null } }).element.querySelector = () => null

      // 6. openSearch is blocked over LivePhoto and EjectDialog.
      const opener = new FakeHTMLElement() as unknown as HTMLElement
      ;(shell as unknown as { _livePhotoOpen: boolean })._livePhotoOpen = true
      expect((shell as unknown as { openSearch(el: HTMLElement): boolean }).openSearch(opener)).toBe(false)
      ;(shell as unknown as { _livePhotoOpen: boolean })._livePhotoOpen = false
      ;(shell as unknown as { playerPanel: { dialog: { open: boolean } } }).playerPanel.dialog.open = true
      expect((shell as unknown as { openSearch(el: HTMLElement): boolean }).openSearch(opener)).toBe(false)
    } finally {
      chatLink.setEscape(null)
    }
  })
})
