import { afterEach, describe, expect, it, vi } from 'vitest'
import { BanishedList } from '../../src/ui/players/BanishedList'
import { PlayerPanel } from '../../src/ui/players/PlayerPanel'
import { Scoreboard } from '../../src/ui/Scoreboard'
import { installTooltips } from '../../src/ui/tooltip'
import { LobbySheet } from '../../src/ui/LobbySheet'
import { LobbySettings } from '../../src/ui/LobbySettings'
import { ReportSheet } from '../../src/ui/report/ReportSheet'

describe('UI sheets, player panel, scoreboard, tooltip, and report lifecycle cleanup', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('clears BanishedList 30s countdown interval and removes DOM on dispose()', () => {
    vi.useFakeTimers()
    const clearSpy = vi.spyOn(globalThis, 'clearInterval')
    const details = { remove: vi.fn() }
    const list = Object.create(BanishedList.prototype) as Record<string, unknown>
    const timer = setInterval(() => {}, 30_000)
    Object.assign(list, { timer, timed: [{}], details })

    ;(list as { dispose(): void }).dispose()
    expect(clearSpy).toHaveBeenCalledWith(timer)
    expect(list.timer).toBe(0)
    expect((list.timed as unknown[]).length).toBe(0)
    expect(details.remove).toHaveBeenCalledTimes(1)
  })

  it('disconnects Scoreboard ResizeObserver, cancels fit rAF, and aborts listeners on dispose()', () => {
    const cancelRaf = vi.fn()
    vi.stubGlobal('cancelAnimationFrame', cancelRaf)
    const resize = { disconnect: vi.fn() }
    const abort = new AbortController()
    const rows = new Map([['1', {}]])
    const previousEvents = new Set(['ev'])
    const board = Object.create(Scoreboard.prototype) as Record<string, unknown>
    Object.assign(board, { fitQueued: 42, resize, abort, rows, previousEvents })

    ;(board as { dispose(): void }).dispose()
    expect(cancelRaf).toHaveBeenCalledWith(42)
    expect(board.fitQueued).toBe(0)
    expect(resize.disconnect).toHaveBeenCalledTimes(1)
    expect(abort.signal.aborted).toBe(true)
    expect(rows.size).toBe(0)
    expect(previousEvents.size).toBe(0)
  })

  it('aborts PlayerPanel global listeners, clears timers, and disposes EjectDialog on dispose()', () => {
    vi.useFakeTimers()
    const hoverFired = vi.fn()
    const leaveFired = vi.fn()
    const abort = new AbortController()
    const dialog = { open: false, close: vi.fn(), dispose: vi.fn() }
    const el = { hidden: true, remove: vi.fn() }
    const panel = Object.create(PlayerPanel.prototype) as Record<string, unknown>
    Object.assign(panel, {
      abort,
      dialog,
      element: el,
      hoverTimer: setTimeout(hoverFired, 250),
      leaveTimer: setTimeout(leaveFired, 300),
      resets: new Map(),
      traitControls: new Map(),
      muteBtns: [{}],
      vehicleBtns: [{}],
      sidebar: () => null,
      actions: { changed: vi.fn() },
    })

    ;(panel as { dispose(): void }).dispose()
    expect(abort.signal.aborted).toBe(true)
    expect(dialog.dispose).toHaveBeenCalledTimes(1)
    expect(el.remove).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1000)
    expect(hoverFired).not.toHaveBeenCalled()
    expect(leaveFired).not.toHaveBeenCalled()
  })

  it('cancels pending tooltip hover timer when AbortSignal fires', () => {
    vi.useFakeTimers()
    const classList = { add: vi.fn(), remove: vi.fn() }
    const tip = {
      className: '',
      innerHTML: '',
      dataset: {},
      style: {},
      offsetWidth: 60,
      offsetHeight: 24,
      classList,
      setAttribute: vi.fn(),
      querySelector: () => ({ setAttribute: vi.fn(), textContent: '' }),
      remove: vi.fn(),
    }
    const docListeners = new Map<string, (ev: unknown) => void>()
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    vi.stubGlobal('Element', class {})
    vi.stubGlobal('Node', class {})
    vi.stubGlobal('addEventListener', vi.fn())
    vi.stubGlobal('document', {
      createElement: () => tip,
      body: { append: vi.fn() },
      documentElement: { dataset: {} },
      addEventListener: (type: string, fn: (ev: unknown) => void) => { docListeners.set(type, fn) },
    })

    const abort = new AbortController()
    installTooltips(abort.signal)
    const target = Object.assign(new (globalThis.Element as unknown as new () => object)(), {
      isConnected: true,
      dataset: { tip: 'Close' },
      closest: () => target,
      getBoundingClientRect: () => ({ left: 10, right: 40, top: 10, bottom: 30, width: 30, height: 20 }),
    })
    docListeners.get('pointerover')?.({ pointerType: 'mouse', target })
    abort.abort()
    vi.advanceTimersByTime(1000)
    expect(tip.remove).toHaveBeenCalledTimes(1)
    expect(classList.add).not.toHaveBeenCalled()
  })

  it('cancels in-flight LobbySheet fade animation and LobbySettings liquidGone timer on dispose()', () => {
    vi.useFakeTimers()
    const cancelFade = vi.fn()
    const closeDialog = vi.fn()
    const removeDialog = vi.fn()
    const sheet = Object.create(LobbySheet.prototype) as Record<string, unknown>
    Object.assign(sheet, {
      shown: true,
      fading: { cancel: cancelFade },
      followRaf: 0,
      abort: new AbortController(),
      element: { open: true, close: closeDialog, remove: removeDialog },
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    ;(sheet as { dispose(): void }).dispose()
    expect(sheet.shown).toBe(false)
    expect(cancelFade).toHaveBeenCalledTimes(1)
    expect(closeDialog).toHaveBeenCalledTimes(1)
    expect(removeDialog).toHaveBeenCalledTimes(1)

    const timerFired = vi.fn()
    const cancelClosing = vi.fn()
    const settings = Object.create(LobbySettings.prototype) as Record<string, unknown>
    Object.assign(settings, {
      liquidGone: setTimeout(timerFired, 260),
      closing: { cancel: cancelClosing },
      abort: new AbortController(),
      performance: { dispose: vi.fn() },
      inspector: { dispose: vi.fn() },
      host: { remove: vi.fn() },
      dock: { remove: vi.fn() },
    })
    ;(settings as { dispose(): void }).dispose()
    expect(cancelClosing).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(500)
    expect(timerFired).not.toHaveBeenCalled()
  })

  it('closes open ReportSheet dialog, clears is-reporting class, and removes dialog on AbortSignal', () => {
    const parentRemove = vi.fn()
    const close = vi.fn()
    const remove = vi.fn()
    const removeAttr = vi.fn()
    const dialog = {
      open: true,
      className: '',
      innerHTML: '',
      parentElement: { classList: { remove: parentRemove } },
      setAttribute: vi.fn(),
      querySelector: () => ({ addEventListener: vi.fn(), removeAttribute: removeAttr }),
      addEventListener: vi.fn(),
      close,
      remove,
    }
    vi.stubGlobal('document', { createElement: () => dialog })
    vi.stubGlobal('window', { addEventListener: vi.fn() })
    const abort = new AbortController()
    const parent = { append: vi.fn() } as unknown as HTMLElement
    new ReportSheet(parent, {
      capture: async () => null,
      report: () => '',
      secrets: () => ({}),
      fileName: () => 'shot.png',
      touch: () => false,
      closed: () => {},
    }, abort.signal)

    abort.abort()
    expect(close).toHaveBeenCalledTimes(1)
    expect(parentRemove).toHaveBeenCalledWith('is-reporting')
    expect(remove).toHaveBeenCalledTimes(1)
  })
})
