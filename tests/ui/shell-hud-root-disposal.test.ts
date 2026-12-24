import { afterEach, describe, expect, it, vi } from 'vitest'
import { TouchControls, TAG_FADE_MS } from '../../src/ui/TouchControls'
import { setTouchAiming, touchAiming } from '../../src/core/touchAim'
import { MatchHud } from '../../src/ui/MatchHud'
import { RaceHud } from '../../src/ui/RaceHud'
import { FocusHud } from '../../src/ui/inspector/FocusHud'
import { VehicleNameplates } from '../../src/ui/nameplates/VehicleNameplates'
import { Shell } from '../../src/ui/Shell'

function makeClassList() {
  const set = new Set<string>()
  return {
    add: (...names: string[]) => { for (const n of names) set.add(n) },
    remove: (...names: string[]) => { for (const n of names) set.delete(n) },
    toggle: (name: string, force?: boolean) => {
      const on = force ?? !set.has(name)
      if (on) set.add(name); else set.delete(name)
      return on
    },
    contains: (name: string) => set.has(name),
  }
}

function makeEl() {
  const el = {
    isConnected: true,
    hidden: false,
    classList: makeClassList(),
    dataset: {} as Record<string, string>,
    remove: vi.fn(() => { el.isConnected = false }),
  }
  return el
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setTouchAiming(false)
})

describe('Shell and HUD root disposal', () => {
  it('TouchControls.dispose clears TAG fadeTimer, touchAim and touch-in-use state, and is idempotent', () => {
    vi.useFakeTimers()
    // The page as a finger left it: left marked, a laptop keeps the readouts a touch brings up (#972).
    const attributes = new Set(['data-touch-in-use'])
    const docEl = {
      dataset: {} as Record<string, string>,
      toggleAttribute: (name: string, force: boolean) => { if (force) attributes.add(name); else attributes.delete(name) },
    }
    vi.stubGlobal('document', { documentElement: docEl, body: { classList: makeClassList() } })
    const abort = new AbortController()
    const el = makeEl()
    let fadeFired = false
    setTouchAiming(true)
    docEl.dataset.touchAim = 'on'

    const controls: TouchControls = Object.assign(Object.create(TouchControls.prototype), {
      element: el,
      abort,
      kind: 'buggy',
      active: true,
      jetThrottleLatch: null,
      throttleButtons: [],
      fadeTimer: 0,
      resetters: [
        () => {
          // Simulate TagStick reset scheduling a fade timer during reset().
          docEl.dataset.touchAim = 'out'
          ;(controls as unknown as { fadeTimer: ReturnType<typeof setTimeout> }).fadeTimer = setTimeout(() => {
            fadeFired = true
          }, TAG_FADE_MS)
        },
      ],
    })

    controls.dispose()
    expect(abort.signal.aborted).toBe(true)
    expect(el.remove).toHaveBeenCalledTimes(1)
    expect(docEl.dataset.touchAim).toBeUndefined()
    expect(touchAiming()).toBe(false)
    expect(attributes.has('data-touch-in-use')).toBe(false)

    vi.advanceTimersByTime(TAG_FADE_MS * 2)
    expect(fadeFired).toBe(false)

    // Second dispose is safe and leaves global touchAim clean.
    expect(() => controls.dispose()).not.toThrow()
    expect(docEl.dataset.touchAim).toBeUndefined()
    expect(touchAiming()).toBe(false)
  })

  it('MatchHud, RaceHud, FocusHud, and VehicleNameplates dispose cleanly and idempotently', () => {
    vi.useFakeTimers()
    const parent = makeEl()
    parent.classList.add('has-match', 'match-announcing', 'is-round-end', 'has-landmark-race')

    const timerFired = vi.fn()
    const match = Object.assign(Object.create(MatchHud.prototype), {
      parent,
      element: makeEl(),
      announcement: makeEl(),
      timer: setTimeout(timerFired, 50),
      roundTimer: setInterval(timerFired, 50),
    }) as MatchHud
    match.dispose()
    vi.advanceTimersByTime(200)
    expect(timerFired).not.toHaveBeenCalled()
    expect(parent.classList.contains('has-match')).toBe(false)
    expect(parent.classList.contains('is-round-end')).toBe(false)
    expect(() => match.dispose()).not.toThrow()

    const raceAbort = new AbortController()
    const race = Object.assign(Object.create(RaceHud.prototype), {
      parent,
      element: makeEl(),
      abort: raceAbort,
    }) as RaceHud
    race.dispose()
    expect(raceAbort.signal.aborted).toBe(true)
    expect(parent.classList.contains('has-landmark-race')).toBe(false)
    expect(() => race.dispose()).not.toThrow()

    const focusEl = makeEl()
    const focus = Object.assign(Object.create(FocusHud.prototype), {
      element: focusEl,
    }) as FocusHud
    focus.dispose()
    expect(focusEl.remove).toHaveBeenCalledTimes(1)
    expect(() => focus.dispose()).not.toThrow()

    const platesRoot = makeEl()
    const visibilityObserver = { disconnect: vi.fn() }
    const modeUnsubscribe = vi.fn()
    const renderHook = { dispose: vi.fn() }
    const unsubscribe = vi.fn()
    const hud = { dispose: vi.fn() }
    const plates = Object.assign(Object.create(VehicleNameplates.prototype), {
      root: platesRoot,
      visibilityObserver,
      modeUnsubscribe,
      renderHook,
      unsubscribe,
      hud,
      plates: new Map([['a', {}]]),
      free: [{}],
    }) as VehicleNameplates
    plates.dispose()
    expect(visibilityObserver.disconnect).toHaveBeenCalledTimes(1)
    expect(modeUnsubscribe).toHaveBeenCalledTimes(1)
    expect(renderHook.dispose).toHaveBeenCalledTimes(1)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(hud.dispose).toHaveBeenCalledTimes(1)
    expect(platesRoot.remove).toHaveBeenCalledTimes(1)
    expect(() => plates.dispose()).not.toThrow()
  })

  it('Shell.dispose wires child disposers, aborts whisper/biome/livePhoto watchers, clears timers, and is idempotent', () => {
    vi.useFakeTimers()
    const bodyClassList = makeClassList()
    bodyClassList.add('has-game-shell')
    vi.stubGlobal('document', {
      documentElement: { dataset: {} as Record<string, string> },
      body: { classList: bodyClassList },
    })

    const root = makeEl()
    const whisperWatch = new AbortController()
    const biomeEntryPending = new AbortController()
    const livePhotoSession = new AbortController()
    const helpInput = new AbortController()
    const abort = new AbortController()

    const timerFired = vi.fn()
    const whisperTimer = setTimeout(timerFired, 50)
    const roomNoticeTimer = setTimeout(timerFired, 50)
    const shotTimer = setTimeout(timerFired, 50)
    const tipsFade = setTimeout(timerFired, 50)
    const livePhotoStatusTimer = setTimeout(timerFired, 50)
    const tintTimer = setTimeout(timerFired, 50)
    const mobileNudgeTimer = setTimeout(timerFired, 50)
    const customMapTimer = setTimeout(timerFired, 50)
    const helpTimer = setTimeout(timerFired, 50)

    const playerPanel = { dispose: vi.fn() }
    const banished = { dispose: vi.fn() }
    const board = { dispose: vi.fn() }
    const hudBoard = { dispose: vi.fn() }
    const coveredClimb = vi.fn()
    const qualityVeil = makeEl()
    const vehicleSwitcher = { open: true, close: vi.fn(() => { vehicleSwitcher.open = false }) }
    const twinChooser = { open: true, close: vi.fn(() => { twinChooser.open = false }) }

    const game = {
      onCoveredClimb: coveredClimb,
      input: { throttleBlocked: true, suspended: true, mouseFire: true },
    }
    const stubDisposable = () => ({ dispose: vi.fn() })
    const sessionChatUnsub = vi.fn()
    const pauseUnsub = vi.fn()

    const shell = Object.assign(Object.create(Shell.prototype), {
      element: root,
      shaderCovered: () => false,
      coveredClimb,
      game,
      previousSuspended: false,
      abort,
      chipSizes: { disconnect: vi.fn() },
      releaseCursor: vi.fn(),
      exitLivePhoto: vi.fn(),
      sessionChatUnsubscribe: sessionChatUnsub,
      pauseUnsubscribe: pauseUnsub,
      whisperWatch,
      whisperTimer,
      biomeEntryPending,
      roomNoticeTimer,
      shotTimer,
      tipsFade,
      livePhotoStatusTimer,
      livePhotoSession,
      twinChooser,
      vehicleSwitcher,
      qualityVeil,
      tintTimer,
      mobileNudgeTimer,
      customMapTimer,
      helpTimer,
      helpInput,
      playerPanel,
      banished,
      board,
      hudBoard,
      toastStack: stubDisposable(),
      performancePanel: stubDisposable(),
      lobbySettings: stubDisposable(),
      aboutSheet: stubDisposable(),
      keepSheet: stubDisposable(),
      mobileNudge: stubDisposable(),
      updatesSheet: stubDisposable(),
      gearSelector: stubDisposable(),
      help: stubDisposable(),
      inspector: stubDisposable(),
      focusHud: stubDisposable(),
      fpsMeter: stubDisposable(),
      raceHud: stubDisposable(),
      matchHud: stubDisposable(),
      invite: stubDisposable(),
      panels: stubDisposable(),
      touch: stubDisposable(),
    }) as Shell

    shell.dispose()

    expect(playerPanel.dispose).toHaveBeenCalledTimes(1)
    expect(banished.dispose).toHaveBeenCalledTimes(1)
    expect(board.dispose).toHaveBeenCalledTimes(1)
    expect(hudBoard.dispose).toHaveBeenCalledTimes(1)
    expect(whisperWatch.signal.aborted).toBe(true)
    expect(biomeEntryPending.signal.aborted).toBe(true)
    expect(livePhotoSession.signal.aborted).toBe(true)
    expect(helpInput.signal.aborted).toBe(true)
    expect(abort.signal.aborted).toBe(true)
    expect(vehicleSwitcher.close).toHaveBeenCalledTimes(1)
    expect(twinChooser.close).toHaveBeenCalledTimes(1)
    expect(qualityVeil.remove).toHaveBeenCalledTimes(1)
    expect(game.onCoveredClimb).toBeUndefined()
    expect(game.input.throttleBlocked).toBe(false)
    expect(game.input.suspended).toBe(false)
    expect(game.input.mouseFire).toBe(false)
    expect(bodyClassList.contains('has-game-shell')).toBe(false)
    expect(root.remove).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(200)
    expect(timerFired).not.toHaveBeenCalled()

    // Second dispose does not throw or double-call cleared unsubscribes.
    expect(() => shell.dispose()).not.toThrow()
    expect(sessionChatUnsub).toHaveBeenCalledTimes(1)
    expect(pauseUnsub).toHaveBeenCalledTimes(1)
  })
})
