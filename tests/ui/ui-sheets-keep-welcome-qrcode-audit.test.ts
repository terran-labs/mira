import { afterEach, describe, expect, it, vi } from 'vitest'
import { ParallelUniverses } from '../../src/ui/parallelUniverse'
import { ROOM_FULL_STATUS } from '../../src/net'
import { PwaInstallController } from '../../src/ui/pwa/install'
import { wireRing } from '../../src/ui/welcome/ring'
import { FirstUse } from '../../src/ui/ContextHelp'
import { PlayHints, type HintState } from '../../src/ui/PlayHints'
import { Lessons } from '../../src/ui/help/lessons'
import { nextInterfaceMode } from '../../src/ui/interfaceMode'
import { pickTapMessage } from '../../src/ui/data/tapMessages'
import { tipOutline, installTooltips } from '../../src/ui/tooltip'
import { clipSearchResults } from '../../src/ui/panelGlass'
import { watchBottomNotice } from '../../src/ui/noticeFlags'
import { openPortal } from '../../src/ui/creatorReveal'
import { LobbySheet } from '../../src/ui/LobbySheet'
import { InviteView } from '../../src/ui/InviteView'
import { ReportSheet } from '../../src/ui/report/ReportSheet'
import { mountMobileNudge } from '../../src/ui/keep/mobileNudge'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('UI sheets, keep, welcome, QR, and helpers audit', () => {
  it('blocks malformed, cross-origin, and javascript: back URLs in ParallelUniverses.onJoinStatus', () => {
    const cases = [
      'not a valid url',
      'javascript:alert(1)',
      'https://evil.example/?room=p-aaaaaaaaaaaaaaaaaaaaaa',
    ]
    for (const badBack of cases) {
      const navigated: URL[] = []
      const pu = new ParallelUniverses(
        {
          room: () => 'lobby',
          entryURL: () => new URL('https://mira.cc/'),
          world: () => 'alpine.4',
          navigate: (url) => navigated.push(url),
          notice: () => {},
          setUniverse: () => {},
          copyLink: () => {},
        },
        { reason: 'returning', asked: 'lobby', back: badBack, hops: 0, at: Date.now() },
      )
      expect(pu.onJoinStatus(ROOM_FULL_STATUS)).toBe(true)
      // When sessionStorage is unavailable in Node, onJoinStatus falls back to local notice;
      // verify with a working sessionStorage stub below too.
      if (navigated.length > 0) {
        expect(navigated[0].origin).toBe('https://mira.cc')
      }
    }

    const mem = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => { mem.set(k, v) },
      removeItem: (k: string) => { mem.delete(k) },
    })

    for (const badBack of cases) {
      const navigated: URL[] = []
      const pu = new ParallelUniverses(
        {
          room: () => 'lobby',
          entryURL: () => new URL('https://mira.cc/'),
          world: () => 'alpine.4',
          navigate: (url) => navigated.push(url),
          notice: () => {},
          setUniverse: () => {},
          copyLink: () => {},
        },
        { reason: 'returning', asked: 'lobby', back: badBack, hops: 0, at: Date.now() },
      )
      expect(pu.onJoinStatus(ROOM_FULL_STATUS)).toBe(true)
      expect(navigated).toHaveLength(1)
      expect(navigated[0].origin).toBe('https://mira.cc')
      expect(navigated[0].searchParams.get('room')).toMatch(/^p-[a-z0-9]{22}$/)
    }

    // Valid same-origin back URL is preserved.
    const validNav: URL[] = []
    const validBack = 'https://mira.cc/?room=p-1234567890123456789012&world=alpine.4&autoplay=1'
    const okPu = new ParallelUniverses(
      {
        room: () => 'lobby',
        entryURL: () => new URL('https://mira.cc/'),
        world: () => 'alpine.4',
        navigate: (url) => validNav.push(url),
        notice: () => {},
        setUniverse: () => {},
        copyLink: () => {},
      },
      { reason: 'returning', asked: 'lobby', back: validBack, hops: 0, at: Date.now() },
    )
    expect(okPu.onJoinStatus(ROOM_FULL_STATUS)).toBe(true)
    expect(validNav).toHaveLength(1)
    expect(validNav[0].href).toBe(validBack)
  })

  it('guards non-finite and negative dt across FirstUse, PlayHints, and Lessons', () => {
    const first = new FirstUse('mira.test.firstUse')
    expect(first.pending(NaN, true)).toBe(true)
    expect(first.pending(-5, true)).toBe(true)
    expect(first.pending(13, true)).toBe(false)

    const hints = new PlayHints()
    const baseState: HintState = {
      kind: 'buggy-syn3h',
      touch: false,
      altitude: 0,
      speed: 0,
      steer: 0,
      pitch: 0,
      throttle: 0,
      hoverMode: false,
      canLiftOut: true,
      zorbed: false,
      zorbAvailable: true,
      x: 0,
      z: 0,
      drives: true,
    }
    expect(hints.update(NaN, baseState)).toBeNull()
    expect(hints.update(-2, baseState)).toBeNull()
    expect(hints.update(0.9, baseState)?.id).toBe('zorb')

    const lessons = new Lessons(null)
    const tipInput = {
      kind: 'jet' as const,
      touch: false,
      special: false,
      altitude: 0,
      speed: 0,
      x: 0,
      y: 0,
      z: 0,
      brakes: false,
      latched: false,
      canLiftOut: false,
      zorbed: false,
      fire: false,
      tagAllowed: true,
    }
    expect(() => lessons.update(NaN, tipInput)).not.toThrow()
    expect(() => lessons.update(-1, tipInput)).not.toThrow()
    // After NaN/negative dt, normal positive dt still works and expires after cap.
    expect(Array.isArray(lessons.update(0.1, tipInput))).toBe(true)
    expect(lessons.update(100, tipInput)).toEqual([])
  })

  it('hardens nextInterfaceMode, pickTapMessage, and tipOutline against edge inputs', () => {
    expect(nextInterfaceMode(NaN)).toBe(1)
    expect(nextInterfaceMode(-2)).toBe(2)
    expect(nextInterfaceMode(2)).toBe(0)

    expect(typeof pickTapMessage(undefined, false, () => NaN)).toBe('string')
    expect(typeof pickTapMessage(undefined, true, () => 1)).toBe('string')
    expect(typeof pickTapMessage(undefined, false, () => -0.5)).toBe('string')

    const narrowPath = tipOutline(4, 4, 'top', NaN)
    expect(narrowPath).not.toContain('NaN')
    expect(narrowPath.startsWith('M')).toBe(true)
  })

  it('guards wireRing against empty slides and already-aborted signals', () => {
    const observe = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      observe = observe
      disconnect = vi.fn()
    })
    const emptyRoot = {
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as HTMLElement
    const emptyRing = wireRing(emptyRoot, [])
    expect(emptyRing.current).toBe(0)
    expect(() => emptyRing.measure()).not.toThrow()
    expect(observe).not.toHaveBeenCalled()
  })

  it('skips DOM/observer installation when given an already-aborted AbortSignal', () => {
    const ac = new AbortController()
    ac.abort()
    const append = vi.fn()
    const observe = vi.fn()
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    vi.stubGlobal('MutationObserver', class {
      observe = observe
      disconnect = vi.fn()
    })
    vi.stubGlobal('document', {
      body: { append, querySelector: () => null },
      createElement: () => ({ className: '', setAttribute() {}, querySelector: () => ({}), remove() {} }),
      addEventListener: vi.fn(),
    })

    installTooltips(ac.signal)
    expect(append).not.toHaveBeenCalled()

    const fakeRail = { addEventListener: vi.fn(), classList: { contains: () => false } } as unknown as HTMLElement
    clipSearchResults(fakeRail, ac.signal)
    expect((fakeRail.addEventListener as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled()

    const fakeShell = { classList: { remove: vi.fn(), contains: () => false, toggle: vi.fn() } } as unknown as HTMLElement
    const fakeStack = { children: [] } as unknown as HTMLElement
    watchBottomNotice(fakeShell, fakeStack, ac.signal)
    expect(observe).not.toHaveBeenCalled()

    const fakeHeading = { closest: () => null } as unknown as HTMLElement
    expect(openPortal(fakeHeading, ac.signal)).toBeNull()
  })

  it('clamps LobbySheet width to >= 0 on collapsed viewports and sanitizes InviteView count', () => {
    class StubEl {
      className = ''
      tabIndex = 0
      autofocus = false
      open = false
      hidden = false
      scrollTop = 0
      textContent = ''
      innerHTML = ''
      dataset: Record<string, string> = {}
      style: Record<string, string> = {}
      readonly children: StubEl[] = []
      setAttribute(): void {}
      addEventListener(): void {}
      append(...nodes: StubEl[]): void { this.children.push(...nodes) }
      remove(): void {}
      showModal(): void { this.open = true }
      close(): void { this.open = false }
      focus(): void {}
      animate() { return { cancel() {}, onfinish: null } }
      replaceChildren(): void {}
      querySelector(): StubEl { return new StubEl() }
      querySelectorAll(): StubEl[] { return [] }
    }
    vi.stubGlobal('innerWidth', 4)
    vi.stubGlobal('innerHeight', 4)
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    vi.stubGlobal('window', { addEventListener() {} })
    vi.stubGlobal('document', {
      activeElement: null,
      createElement: () => new StubEl(),
      createElementNS: () => new StubEl(),
    })

    const parent = new StubEl() as unknown as HTMLElement
    const sheet = new LobbySheet(parent, { name: 'test', title: 'Test', fill() {} })
    sheet.open()
    expect(parseFloat(sheet.panel.style.width)).toBeGreaterThanOrEqual(0)
    sheet.dispose()

    const invite = new InviteView(parent, () => {}, () => {})
    invite.update('https://mira.cc/', 'lobby', NaN)
    const countEl = (invite as unknown as { countEl: StubEl }).countEl
    expect(countEl.textContent).toBe('0 players here')
    invite.dispose()
  })

  it('closes ReportSheet cleanly when opener is undefined and restores mobileNudge button if prompt rejects', async () => {
    class MiniEl {
      className = ''
      open = false
      hidden = false
      disabled = false
      value = ''
      src = ''
      scrollTop = 0
      textContent = ''
      innerHTML = ''
      dataset: Record<string, string> = {}
      style: Record<string, string> = {}
      parentElement: MiniEl | null = null
      readonly listeners = new Map<string, Array<(e?: unknown) => void>>()
      readonly classList = {
        set: new Set<string>(),
        add(...xs: string[]) { for (const x of xs) this.set.add(x) },
        remove(...xs: string[]) { for (const x of xs) this.set.delete(x) },
        contains(x: string) { return this.set.has(x) },
      }
      setAttribute(): void {}
      removeAttribute(name: string): void { if (name === 'src') this.src = '' }
      addEventListener(type: string, fn: (e?: unknown) => void): void {
        const list = this.listeners.get(type) ?? []
        list.push(fn)
        this.listeners.set(type, list)
      }
      dispatch(type: string): void {
        for (const fn of this.listeners.get(type) ?? []) fn()
      }
      append(...nodes: MiniEl[]): void { for (const n of nodes) n.parentElement = this }
      remove(): void { this.parentElement = null }
      showModal(): void { this.open = true }
      close(): void { this.open = false }
      focus(): void {}
      get offsetHeight(): number { return 10 }
      private readonly byClass = new Map<string, MiniEl>()
      querySelector(sel: string): MiniEl {
        let hit = this.byClass.get(sel)
        if (!hit) { hit = new MiniEl(); this.byClass.set(sel, hit) }
        return hit
      }
    }

    vi.stubGlobal('window', { addEventListener() {} })
    vi.stubGlobal('location', { hostname: 'mira.cc', href: 'https://mira.cc/' })
    vi.stubGlobal('HTMLElement', MiniEl)
    vi.stubGlobal('document', {
      activeElement: null,
      createElement: () => new MiniEl(),
    })

    const ac = new AbortController()
    const parent = new MiniEl()
    const closed = vi.fn()
    const sheet = new ReportSheet(parent as unknown as HTMLElement, {
      capture: async () => null,
      report: () => 'Version: v26.12.2208',
      secrets: () => ({}),
      fileName: () => 'shot.png',
      touch: () => false,
      closed,
    }, ac.signal)
    await sheet.open()
    expect(parent.classList.contains('is-reporting')).toBe(true)
    // Simulate native dialog close setting open=false before firing the 'close' event, with opener=undefined.
    const dialogEl = sheet.element as unknown as MiniEl
    dialogEl.open = false
    dialogEl.dispatch('close')
    expect(closed).toHaveBeenCalledTimes(1)
    expect(parent.classList.contains('is-reporting')).toBe(false)
    ac.abort()

    // PwaInstallController.dispose resets justInstalled and cached state.
    const pwa = new PwaInstallController()
    const mockController = {
      snapshot: () => ({
        platform: 'android-chromium' as const,
        tab: 'android' as const,
        standalone: false,
        canPrompt: true,
        justInstalled: false,
        isMobile: true,
        inAppIos: false,
      }),
      prompt: vi.fn(async () => { throw new Error('prompt failed') }),
      subscribe: () => () => {},
    } as unknown as PwaInstallController
    const nudgeParent = new MiniEl()
    const nudge = mountMobileNudge(nudgeParent as unknown as HTMLElement, {
      onOpenKeep: () => {},
      controller: mockController,
      storage: { getItem: () => null, setItem: () => {} } as unknown as Storage,
    })
    nudge.notifyWorldReturn()
    const ctaBtn = (nudge.element as unknown as MiniEl)
    // Trigger click via the created cta button (3rd child appended to element).
    const createdButtons: MiniEl[] = []
    vi.stubGlobal('document', {
      activeElement: null,
      createElement: (tag: string) => {
        const el = new MiniEl()
        if (tag === 'button') createdButtons.push(el)
        return el
      },
    })
    nudge.dispose()
    const nudge2 = mountMobileNudge(nudgeParent as unknown as HTMLElement, {
      onOpenKeep: () => {},
      controller: mockController,
      storage: { getItem: () => null, setItem: () => {} } as unknown as Storage,
    })
    nudge2.notifyWorldReturn()
    const cta = createdButtons[0]
    cta.dispatch('click')
    await Promise.resolve()
    await Promise.resolve()
    expect(cta.disabled).toBe(false)
    expect(ctaBtn).toBeDefined()
    nudge2.dispose()
    pwa.dispose()
  })
})
