/**
 * Blocking invariants for #1069:
 * On a phone (portrait 390x844 and landscape 844x390), the home screen prompt
 * ("Play Mira full screen / Pin to your home screen for 1-tap launch") and an open
 * pinned world card must never overlap, all card content must stay inside the viewport,
 * and nothing already on screen may jump when either one appears or is dismissed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CARD_MARGIN,
  PINNED_MIN_HEIGHT,
  PlanetTooltip,
  cardCovers,
  placePinnedCard,
  placePlanetCard,
  type Rect,
} from '../../src/ui/galaxy/PlanetTooltip'
import { mountMobileNudge } from '../../src/ui/keep/mobileNudge'
import type { PwaInstallController, PwaInstallSnapshot } from '../../src/ui/pwa/install'

function makeFakeElement(): any {
  const classes = new Set<string>()
  const children: any[] = []
  const queried = new Map<string, any>()
  const attrs = new Map<string, string>()
  const listeners = new Map<string, ((event: any) => void)[]>()
  const el: any = {
    className: '',
    hidden: false,
    inert: false,
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 844,
    clientWidth: 390,
    offsetWidth: 366,
    offsetHeight: 280,
    tabIndex: -1,
    dataset: {},
    textContent: '',
    innerHTML: '',
    parentElement: null,
    style: { transform: '', maxHeight: '', paddingRight: '', pointerEvents: '', vars: {} as Record<string, string>, setProperty(k: string, v: string) { this.vars[k] = v } },
    classList: {
      add: (...names: string[]) => { for (const n of names) if (n) classes.add(n) },
      remove: (...names: string[]) => { for (const n of names) classes.delete(n) },
      toggle: (name: string, on?: boolean) => {
        const next = on ?? !classes.has(name)
        if (next) classes.add(name)
        else classes.delete(name)
        return next
      },
      contains: (name: string) => classes.has(name),
    },
    setAttribute: (k: string, v: string) => { attrs.set(k, v) },
    getAttribute: (k: string) => attrs.get(k),
    append: (...nodes: any[]) => { for (const n of nodes) { if (n) { n.parentElement = el; children.push(n) } } },
    replaceChildren: (...nodes: any[]) => { children.length = 0; el.append(...nodes) },
    remove: () => {},
    focus: vi.fn(),
    addEventListener: (type: string, fn: (event: any) => void) => { listeners.set(type, [...(listeners.get(type) ?? []), fn]) },
    click: () => { for (const fn of listeners.get('click') ?? []) fn({ stopPropagation() {} }) },
    querySelector: (sel: string) => {
      const cls = sel.startsWith('.') ? sel.slice(1) : ''
      const walk = (node: any): any => {
        for (const c of node._children ?? []) {
          if (cls && typeof c.className === 'string' && c.className.split(/\s+/).includes(cls)) return c
          const hit = walk(c)
          if (hit) return hit
        }
        return null
      }
      const found = walk(el)
      if (found) return found
      if (!queried.has(sel)) {
        const stub = makeFakeElement()
        stub.parentElement = el
        queried.set(sel, stub)
      }
      return queried.get(sel)
    },
    _children: children,
  }
  return el
}

function stubDoc() {
  const host = makeFakeElement()
  host.clientWidth = 390
  host.clientHeight = 844
  vi.stubGlobal('document', {
    createElement: () => makeFakeElement(),
    activeElement: null,
  })
  return host
}

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    clear() { map.clear() },
    getItem(k: string) { return map.get(k) ?? null },
    key(i: number) { return [...map.keys()][i] ?? null },
    removeItem(k: string) { map.delete(k) },
    setItem(k: string, v: string) { map.set(k, String(v)) },
  }
}

function makeController(snapshot: PwaInstallSnapshot): { controller: PwaInstallController; emit: () => void } {
  const listeners = new Set<() => void>()
  const controller = {
    snapshot: () => snapshot,
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    prompt: async () => 'dismissed' as const,
  } as unknown as PwaInstallController
  return { controller, emit: () => { for (const fn of listeners) fn() } }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('#1069 phone home screen prompt vs pinned world card placement', () => {
  const nudgeRect = (host: { width: number; height: number }): Rect => {
    const width = Math.min(360, host.width - 24)
    return { x: (host.width - width) / 2, y: 12, width, height: 60 }
  }
  const dockRect = (host: { width: number; height: number }): Rect => ({
    x: host.width - 16 - 68,
    y: host.height - 16 - 52,
    width: 68,
    height: 52,
  })

  it('never overlaps the top home screen prompt across phone portrait (390x844), phone landscape (844x390), and desktop (1280x800)', () => {
    const cases = [
      { name: 'phone portrait', host: { width: 390, height: 844 }, box: { width: 366, height: 280 }, topMargin: 88 },
      { name: 'phone landscape', host: { width: 844, height: 390 }, box: { width: 380, height: 244 }, topMargin: 88 },
      { name: 'desktop', host: { width: 1280, height: 800 }, box: { width: 336, height: 446 }, topMargin: CARD_MARGIN },
    ] as const

    for (const c of cases) {
      const prompt = nudgeRect(c.host)
      const dock = dockRect(c.host)
      const checkPrompt = c.topMargin > CARD_MARGIN
      for (let x = 40; x <= c.host.width - 40; x += 45) {
        for (let y = 110; y <= c.host.height - 90; y += 37) {
          const place = { x, y, radius: 14, visible: true, caption: 34 }
          const at = placePinnedCard(place, c.host, c.box, dock, c.topMargin)
          const rect = { x: at.x, y: at.y }
          const size = { width: c.box.width, height: at.height }
          const label = `${c.name} planet (${x},${y})`
          expect(at.y, label).toBeGreaterThanOrEqual(c.topMargin)
          expect(at.y + at.height, label).toBeLessThanOrEqual(c.host.height - CARD_MARGIN)
          expect(at.x, label).toBeGreaterThanOrEqual(CARD_MARGIN)
          expect(at.x + c.box.width, label).toBeLessThanOrEqual(c.host.width - CARD_MARGIN)
          expect(at.height, label).toBeGreaterThanOrEqual(PINNED_MIN_HEIGHT)
          if (checkPrompt) {
            expect(cardCovers(rect, size, prompt), `${label} overlaps home screen prompt`).toBe(false)
          }
        }
      }
    }
  })

  it('keeps non-pinned hover and coarse finger strips clear of topMargin when a top prompt is active', () => {
    const host = { width: 390, height: 844 }, box = { width: 366, height: 170 }
    const prompt = nudgeRect(host)
    const topMargin = 88
    for (const y of [160, 420, 640]) {
      const at = placePlanetCard({ x: 195, y, radius: 18, visible: true }, host, box, true, undefined, topMargin)
      expect(at.y).toBeGreaterThanOrEqual(topMargin)
      expect(cardCovers(at, box, prompt)).toBe(false)
    }
  })

  it('never jumps an already-open pinned card when the home screen prompt appears or is dismissed', () => {
    const host = stubDoc()
    let pinned: string | undefined = 'swamp'
    let topInsetValue = 88 // reserved while pending on mobile browser
    const reported: (Rect | undefined)[] = []

    const tip = new PlanetTooltip(host as unknown as HTMLElement, {
      enabled: () => true,
      recipeOf: id => id,
      pinnedNameOf: () => 'Ylriel II',
      descending: () => false,
      coarse: () => true,
      reducedMotion: () => true,
      now: () => 0,
      pinned: () => pinned,
      avoid: () => dockRect({ width: 390, height: 844 }),
      topInset: () => topInsetValue,
      onCardRect: r => { reported.push(r) },
    })

    ;(tip.element as any).offsetWidth = 366
    ;(tip.element as any).offsetHeight = 280
    const places = [{ id: 'swamp', x: 225, y: 407, radius: 14, visible: true, caption: 34 }]
    tip.point('swamp')

    // Order B step 1: card opens before 15 s prompt timer fires (prompt pending -> topInset 88).
    tip.layout(places)
    const before = reported.at(-1)!
    expect(before).toBeDefined()
    expect(before.y).toBeGreaterThanOrEqual(88)
    expect(cardCovers(before, before, nudgeRect({ width: 390, height: 844 }))).toBe(false)

    // Order B step 2: 15 s timer fires, prompt fades in at y=12..70 -> topInset stays 88 -> 0 px jump.
    topInsetValue = 88
    tip.layout(places)
    const afterPrompt = reported.at(-1)!
    expect(afterPrompt).toEqual(before)

    // Order C: user dismisses the prompt while card stays open -> topInset drops to 12, latched -> 0 px jump.
    topInsetValue = CARD_MARGIN
    tip.layout(places)
    const afterDismiss = reported.at(-1)!
    expect(afterDismiss).toEqual(before)

    // Closing and reopening after prompt dismissal uses the full viewport again cleanly.
    pinned = undefined
    tip.point(undefined)
    tip.layout(places)
    pinned = 'swamp'
    tip.point('swamp')
    tip.layout(places)
    const reopened = reported.at(-1)!
    expect(reopened).toBeDefined()
    expect(reopened.y).toBeGreaterThanOrEqual(CARD_MARGIN)
    tip.dispose()
  })

  it('reports mobileNudge.pending accurately on mobile, after dismissal, on standalone PWA, and on desktop', () => {
    const host = stubDoc()
    const storage = makeMemoryStorage()

    const mobile = makeController({
      platform: 'ios-safari',
      tab: 'ios',
      standalone: false,
      canPrompt: false,
      justInstalled: false,
      isMobile: true,
      inAppIos: false,
    })
    const nudge = mountMobileNudge(host as unknown as HTMLElement, {
      onOpenKeep: () => {},
      controller: mobile.controller,
      storage,
    })
    expect(nudge.pending).toBe(true)

    // Dismissing clears pending immediately so future cards do not reserve prompt space.
    nudge.notifyWorldReturn()
    ;(nudge.element.querySelector('.keep-nudge-dismiss') as any).click()
    expect(nudge.pending).toBe(false)
    nudge.dispose()

    // Desktop browsers never report pending.
    const desktop = makeController({
      platform: 'desktop-chromium',
      tab: 'desktop',
      standalone: false,
      canPrompt: false,
      justInstalled: false,
      isMobile: false,
      inAppIos: false,
    })
    const deskNudge = mountMobileNudge(host as unknown as HTMLElement, {
      onOpenKeep: () => {},
      controller: desktop.controller,
      storage: makeMemoryStorage(),
    })
    expect(deskNudge.pending).toBe(false)
    deskNudge.dispose()

    // Installed standalone PWAs never report pending.
    const standalone = makeController({
      platform: 'ios-safari',
      tab: 'ios',
      standalone: true,
      canPrompt: false,
      justInstalled: false,
      isMobile: true,
      inAppIos: false,
    })
    const standaloneNudge = mountMobileNudge(host as unknown as HTMLElement, {
      onOpenKeep: () => {},
      controller: standalone.controller,
      storage: makeMemoryStorage(),
    })
    expect(standaloneNudge.pending).toBe(false)
    standaloneNudge.dispose()
  })
})
