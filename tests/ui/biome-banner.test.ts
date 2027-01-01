import { afterEach, describe, expect, it, vi } from 'vitest'
import { DISSOLVE_FALLBACK_MS } from '../../src/ui/hudScan'
import { atmosphereTint, BiomeBanner } from '../../src/ui/galaxy/BiomeBanner'
import {
  applyPublicRoomAvailability, fetchPublicRoomAvailability, fetchRecommendedPublicRooms, mergeRankedPublicRooms,
  linkedPublicSlot, PublicDirectoryCursorExpired, publicRoomRefreshTargets, rankedRoomJoinable, type RankedPublicRoom,
} from '../../src/ui/galaxy/publicDirectory'

function row(slot: number, patch: Partial<RankedPublicRoom> = {}): RankedPublicRoom {
  return {
    recipeId: 'alpine', room: slot === 1 ? 'public-alpine' : `public-alpine#${slot}`, slot,
    players: 5, active: 3, held: 1, capacity: 12, availableSeats: 6, joinable: true,
    ...patch,
  }
}

function pendingAnimation() {
  let finish!: () => void
  let reject!: (reason: DOMException) => void
  const finished = new Promise<void>((resolve, fail) => { finish = resolve; reject = fail })
  return { finished, finish, cancel: vi.fn(() => reject(new DOMException('Animation cancelled', 'AbortError'))) }
}

function paneSurface(...initialClasses: string[]) {
  const classes = new Set(initialClasses)
  const properties = new Map<string, string>()
  return {
    classList: {
      add: (name: string) => classes.add(name),
      contains: (name: string) => classes.has(name),
      remove: (name: string) => classes.delete(name),
    },
    style: {
      setProperty: (name: string, value: string) => properties.set(name, value),
      getPropertyValue: (name: string) => properties.get(name) ?? '',
      removeProperty: (name: string) => properties.delete(name),
    },
  }
}

describe('biome banner atmosphere tint', () => {
  // Bug it catches: a card for an airless world tinted as if it had air, or a world's tint lost.
  it('tints worlds with air by their own atmosphere and leaves the airless Moon neutral', () => {
    const fire = atmosphereTint('volcanic'), alpine = atmosphereTint('alpine')
    for (const tint of [fire, alpine]) expect(tint).toMatch(/^rgb\(\d{1,3} \d{1,3} \d{1,3}\)$/)
    expect(fire).not.toBe(alpine)
    expect(atmosphereTint('moon')).toBeUndefined()
  })
})

// Bug it catches: the button of a visitor's link (?meet=) that promises an animal and leads to a land without it.
describe("the button to a visitor's animals", () => {
  it("names the first room of the planet's own public world that is not full, and never one a player made", () => {
    const made = row(1025, { room: 'public-alpine#1025~d3a7594c-474f-42ef-a68a-136e4c73317d', name: 'Somebody\u2019s' })
    const full = row(1, { availableSeats: 0, joinable: false }), second = row(2)
    const slot = (...rows: RankedPublicRoom[]) => linkedPublicSlot('public-alpine', rows)
    expect([slot(), slot(made), slot(second)]).toEqual([1, 1, 1])
    // A full room passes its visitors to the next, listed or not (server/registry.ts PublicSeats).
    expect([slot(made, full, second), slot(full, made)]).toEqual([2, 2])
  })

  it('stands on the card with its line, first, and on no other card', () => {
    vi.stubGlobal('document', { createElement: () => ({ dataset: {}, querySelector: () => ({ textContent: '' }) }) })
    try {
      const read = () => ({ textContent: '', hidden: false }), small = read(), guest = read()
      const meet = { hidden: false, focus: vi.fn(), querySelector: () => small }, newWorld = { hidden: false, focus: vi.fn() }
      const called = read(), village = { hidden: true, focus: vi.fn(), querySelector: () => called }
      const banner: BiomeBanner = Object.assign(Object.create(BiomeBanner.prototype), {
        element: { ...paneSurface('biome-banner'), hidden: true }, facts: { replaceChildren: vi.fn(), append: vi.fn(), parentElement: { scrollTop: 0 } }, story: read(), guest, title: read(), suggestion: read(),
        meet, village, newWorld, scrollBody: { scrollTop: 0 }, scroller: { scrollTop: 0 }, reducedMotion: { matches: true }, retirePane: vi.fn(), resetDirectory: vi.fn(), load: vi.fn(),
        options: { close: vi.fn(), guest: (recipe: string) => recipe === 'ice' ? 'Polar bears live here.' : undefined, meetName: () => 'Glacial One', villageName: (recipe: string) => recipe === 'moon' ? 'Quiet Harbour' : undefined },
      })
      banner.show('ice')
      expect([guest.hidden, guest.textContent, meet.hidden, small.textContent]).toEqual([false, 'Polar bears live here.', false, 'Glacial One'])
      expect([meet.focus.mock.calls.length, newWorld.focus.mock.calls.length]).toEqual([1, 0])
      banner.show('alpine')
      expect([guest.hidden, guest.textContent, meet.hidden]).toEqual([true, '', true])
      expect([meet.focus.mock.calls.length, newWorld.focus.mock.calls.length, village.hidden]).toEqual([1, 1, true])
      // Where the player has built, the way back to that comes before a new world, by its name (#542).
      banner.show('moon')
      expect([village.hidden, called.textContent, village.focus.mock.calls.length, newWorld.focus.mock.calls.length]).toEqual([false, 'Quiet Harbour', 1, 1])
      banner.show('desert')
      expect(village.hidden).toBe(true)
      Object.assign(banner['options'], { guest: (id: string) => id === 'ice' ? 'A Yeti family lives here.' : undefined, meetOnly: () => true })
      banner.show('ice')
      expect([meet.hidden, newWorld.hidden]).toEqual([false, true])
      banner.show('alpine')
      expect([meet.hidden, newWorld.hidden]).toEqual([true, false])
    } finally { vi.unstubAllGlobals() }
  })
})

describe('biome banner directory', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('shows the hint only while a complete empty first page is fresh', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('document', { hidden: false })
      vi.stubGlobal('HTMLButtonElement', class {})
      const emptyHint = { hidden: true }
      const scroller = { scrollTop: 0, getBoundingClientRect: () => ({ top: 0 }) }
      const banner: BiomeBanner = Object.assign(Object.create(BiomeBanner.prototype), {
        element: { hidden: false }, recipe: 'alpine', rows: [], emptyUntil: 0, emptyHint, scroller, meet: { hidden: true },
        newWorld: { hidden: false },
        options: { name: (room: RankedPublicRoom) => room.room },
        landscapeRail: { matches: false }, availableUntil: new Map(), controls: new Map(),
        visibleRooms: new Set(),
        list: { insertBefore: vi.fn() }, worldsTitle: {}, more: { setAttribute: vi.fn() }, retry: {}, status: {},
        roomObserver: { observe: vi.fn() }, scheduleRefresh: vi.fn(),
        makeControl: () => ({
          item: {}, button: { setAttribute: vi.fn() }, name: {}, occupancy: {}, seats: {},
        }),
        queueRender: () => banner['render'](),
      })
      const page = (patch = {}) => Response.json({
        version: 1, generatedAt: Date.now(), ttlMs: 1000,
        total: 0, rows: [], next: null, nextCursor: null, ...patch,
      })
      let deliver!: (response: Response) => void
      const fetcher = vi.fn()
        .mockImplementationOnce(() => new Promise<Response>(resolve => { deliver = resolve }))
        .mockImplementationOnce(() => page())
        .mockImplementationOnce(() => new Promise<Response>(resolve => { deliver = resolve }))
        .mockImplementationOnce(() => page({ generatedAt: Date.now() - 2000 }))
        .mockImplementationOnce(() => page({ total: 1, nextCursor: 'more' }))
        .mockImplementationOnce(() => page())
        .mockImplementationOnce(() => page({ total: 1, rows: [row(2)] }))
      vi.stubGlobal('fetch', fetcher)

      const loading = banner['load'](null)
      expect(emptyHint.hidden).toBe(true)
      deliver(page())
      await loading
      expect(emptyHint.hidden).toBe(false)
      await vi.advanceTimersByTimeAsync(1000)
      expect(emptyHint.hidden).toBe(true)

      await banner['load'](null)
      expect(emptyHint.hidden).toBe(false)
      const refresh = banner['load'](null)
      expect(emptyHint.hidden).toBe(true)
      deliver(new Response(null, { status: 503 }))
      await refresh
      expect(emptyHint.hidden).toBe(true)

      await banner['load'](null)
      expect(emptyHint.hidden).toBe(true) // stale response
      await banner['load'](null)
      expect(emptyHint.hidden).toBe(true) // incomplete first page
      await banner['load']('more')
      expect(emptyHint.hidden).toBe(true) // a continuation cannot establish absence
      await banner['load'](null)
      expect(emptyHint.hidden).toBe(true) // populated response
    } finally {
      vi.useRealTimers()
    }
  })

  it('reveals the banner, retires on biome switch and interactive close, and skips motion when requested', async () => {
    const first = pendingAnimation(), next = pendingAnimation(), completed = pendingAnimation()
    const animate = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(next).mockReturnValueOnce(completed)
    const outgoingFade = pendingAnimation(), closeFade = pendingAnimation()
    const copiedControl = { removeAttribute: vi.fn() }
    const makeOutgoing = (fade: ReturnType<typeof pendingAnimation>) => ({
      ...paneSurface('biome-banner'),
      dataset: {} as Record<string, string>,
      animate: vi.fn(() => fade), remove: vi.fn(), inert: false,
      setAttribute: vi.fn(), removeAttribute: vi.fn(),
      querySelectorAll: () => [copiedControl], querySelector: () => ({ scrollTop: 0 }),
    })
    const outgoing = makeOutgoing(outgoingFade)
    const closeOutgoing = makeOutgoing(closeFade)
    const focus = vi.fn()
    const reducedMotion = { matches: false }
    const read = () => ({ textContent: '' })
    vi.stubGlobal('CSS', { supports: () => false })
    vi.stubGlobal('document', {
      documentElement: { dataset: { glassMaterial: 'holodeck', gfx: '2' }, classList: { contains: () => false } },
      createElement: () => ({ dataset: {}, style: { removeProperty: vi.fn() }, setAttribute: vi.fn(), querySelector: read }),
    })
    vi.stubGlobal('getComputedStyle', () => ({ opacity: '0.6', getPropertyValue: () => '' }))
    const facts = { replaceChildren: vi.fn(), append: vi.fn(), parentElement: { scrollTop: 0 } }
    const element = {
      ...paneSurface('biome-banner'),
      dataset: {} as Record<string, string>,
      hidden: true, animate,
      cloneNode: vi.fn().mockReturnValueOnce(outgoing).mockReturnValueOnce(closeOutgoing), before: vi.fn(),
    }
    const banner: BiomeBanner = Object.assign(Object.create(BiomeBanner.prototype), {
      element, facts, story: read(), guest: read(), title: read(), suggestion: read(), newWorld: { focus }, meet: { hidden: true }, village: { hidden: true },
      scrollBody: { scrollTop: 0 }, scroller: { scrollTop: 0 }, reducedMotion,
      resetDirectory: vi.fn(), load: vi.fn(), options: { close: vi.fn() },
    })
    banner.show('alpine')
    expect(banner.open).toBe(true)
    expect(animate).toHaveBeenCalledExactlyOnceWith(
      [{ opacity: 0 }, { opacity: 1 }],
      expect.objectContaining({ duration: DISSOLVE_FALLBACK_MS }),
    )
    expect(facts.append).toHaveBeenCalled()
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(element.cloneNode).not.toHaveBeenCalled()
    banner.show('alpine', undefined, 'Updated suggestion')
    expect(animate).toHaveBeenCalledOnce()
    expect(first.cancel).not.toHaveBeenCalled()
    expect(element.cloneNode).not.toHaveBeenCalled()

    banner.show('ares')
    expect(animate).toHaveBeenCalledTimes(2)
    expect(outgoing.animate).toHaveBeenCalledExactlyOnceWith(
      [{ opacity: 1 }, { opacity: 0 }], expect.objectContaining({ duration: DISSOLVE_FALLBACK_MS }),
    )
    expect(outgoing.classList.contains('is-retiring')).toBe(true)
    expect(outgoing.classList.contains('biome-banner')).toBe(false)
    expect(outgoing.inert).toBe(true)
    expect(outgoing.setAttribute).toHaveBeenCalledWith('aria-hidden', 'true')
    expect(copiedControl.removeAttribute).toHaveBeenCalledWith('id')
    expect(first.cancel).toHaveBeenCalledOnce()
    await expect(first.finished).rejects.toMatchObject({ name: 'AbortError' })

    banner.close(false)
    expect(banner.open).toBe(false)
    expect(next.cancel).toHaveBeenCalledOnce()
    expect(outgoingFade.cancel).toHaveBeenCalledOnce()
    expect(outgoing.remove).toHaveBeenCalledOnce()
    expect(element.dataset.hudDissolve).toBeUndefined()

    banner.show('ice')
    completed.finish()
    await completed.finished
    expect(banner.open).toBe(true)
    expect(element.dataset.hudDissolve).toBeUndefined()

    // Interactive close (restoreFocus = true) retires via non-interactive dissolve clone (#1697).
    banner.close(true)
    expect(banner.open).toBe(false)
    expect(closeOutgoing.classList.contains('is-retiring')).toBe(true)
    expect(closeOutgoing.inert).toBe(true)
    expect(closeOutgoing.animate).toHaveBeenCalledOnce()
    closeFade.finish()
    await closeFade.finished
    expect(closeOutgoing.remove).toHaveBeenCalledOnce()

    reducedMotion.matches = true
    banner.show('ice')
    banner.show('alpine')
    expect(banner.open).toBe(true)
    expect(animate).toHaveBeenCalledTimes(3)
    expect(element.cloneNode).toHaveBeenCalledTimes(2)
  })

  it('keeps the opening tap off the card controls without delaying a fresh press (#1843)', () => {
    const element = Object.assign(new EventTarget(), paneSurface(), { hidden: true })
    const banner: BiomeBanner = Object.assign(Object.create(BiomeBanner.prototype), {
      element, pointers: new Set(), scrollBody: {}, facts: { parentElement: {} }, canDissolve: () => false,
    })
    banner['bindCardClicks'](new AbortController().signal)
    const close = vi.fn()
    element.addEventListener('click', close)
    const click = (detail: number) => element.dispatchEvent(Object.assign(new Event('click', { cancelable: true }), { detail }))

    banner['revealOpen'](true, () => false)
    expect(click(1)).toBe(false)
    expect(close).not.toHaveBeenCalled()

    banner['revealOpen'](true, () => false)
    expect(click(0)).toBe(true)
    expect(close).toHaveBeenCalledOnce()

    // Some browsers send the opening click to the canvas. The first real card tap must still work.
    banner['revealOpen'](true, () => false)
    element.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerId: 11 }))
    expect(click(1)).toBe(true)
    expect(close).toHaveBeenCalledTimes(2)
  })

  // #747 (7801815818): a first opening's reveal held while the selected globe crosses the card. Held means
  // undrawn (no mask frame at all), focused, and out of pointer hit testing. Keyboard or assistive input
  // shows it whole at once and never acts on an unseen control; Tab and the like still work; the galaxy's
  // release plays the normal reveal; a close cancels; switches, declines and reduced motion never hold.
  it('holds a first reveal undrawn, exposes it on intentional input, and never acts on an unseen control', () => {
    const animate = vi.fn(() => pendingAnimation())
    const focus = vi.fn()
    const reducedMotion = { matches: false }
    const read = () => ({ textContent: '' })
    vi.stubGlobal('CSS', { supports: () => false, registerProperty: vi.fn() })
    vi.stubGlobal('document', { createElement: () => ({ dataset: {}, querySelector: read }) })
    vi.stubGlobal('getComputedStyle', () => ({ opacity: '0', getPropertyValue: () => '' }))
    const element = { ...paneSurface('biome-banner'), hidden: true, animate, cloneNode: vi.fn(), before: vi.fn() }
    const banner: BiomeBanner = Object.assign(Object.create(BiomeBanner.prototype), {
      element, facts: { replaceChildren: vi.fn(), append: vi.fn(), parentElement: { scrollTop: 0 } }, story: read(), guest: read(), title: read(),
      suggestion: read(), newWorld: { focus }, meet: { hidden: true }, village: { hidden: true }, scrollBody: { scrollTop: 0 }, scroller: { scrollTop: 0 }, reducedMotion,
      resetDirectory: vi.fn(), load: vi.fn(), options: { close: vi.fn() },
    })
    let release: (() => void) | undefined
    const hold = vi.fn((r: () => void) => { release = r; return true })
    const input = () => ({ preventDefault: vi.fn(), stopPropagation: vi.fn() })
    const held = () => element.style.getPropertyValue('opacity') === '0' && element.classList.contains('is-reveal-held')
    // Held: undrawn and untouchable, yet focused (the programmatic focus does not release it).
    banner.show('ice', undefined, undefined, hold)
    expect(animate).not.toHaveBeenCalled()
    expect(held()).toBe(true)
    expect(focus).toHaveBeenCalled()
    // An activating key (or an assistive click) shows the card whole at once and is withheld.
    const enter = input()
    banner['heldInput'](enter, true)
    expect(enter.preventDefault).toHaveBeenCalled()
    expect(held()).toBe(false)
    expect(animate).not.toHaveBeenCalled()
    release!()
    expect(animate).not.toHaveBeenCalled()
    // Ordinary input afterwards is untouched.
    const later = input()
    banner['heldInput'](later, true)
    expect(later.preventDefault).not.toHaveBeenCalled()
    // Tab (not activating) shows it whole and passes through.
    banner.close(false)
    banner.show('ice', undefined, undefined, hold)
    const tab = input()
    banner['heldInput'](tab, false)
    expect(tab.preventDefault).not.toHaveBeenCalled()
    expect(held()).toBe(false)
    // The galaxy's release plays the normal reveal once.
    banner.close(false)
    banner.show('ice', undefined, undefined, hold)
    release!()
    expect(held()).toBe(false)
    expect(animate).toHaveBeenCalledOnce()
    release!()
    expect(animate).toHaveBeenCalledOnce()
    // A close cancels the hold; its stale release does nothing.
    banner.close(false)
    banner.show('ice', undefined, undefined, hold)
    banner.close(false)
    expect(held()).toBe(false)
    release!()
    expect(animate).toHaveBeenCalledOnce()
    // Not held: the galaxy declines, a switch, reduced motion.
    banner.show('ice', undefined, undefined, () => false)
    expect(held()).toBe(false)
    expect(animate).toHaveBeenCalledTimes(2)
    hold.mockClear()
    banner.show('alpine', undefined, undefined, hold)
    expect(hold).not.toHaveBeenCalled()
    expect(animate).toHaveBeenCalledTimes(3)
    banner.close(false)
    reducedMotion.matches = true
    banner.show('ice', undefined, undefined, hold)
    expect(hold).not.toHaveBeenCalled()
    expect(held()).toBe(false)
  })

  // Fast switch during a vertical dissolve strips temporary spark/mask state from the live pane
  // and hands a clean, non-interactive clone to the outgoing vertical dissolve without re-measuring.
  it('clears temporary dissolve state cleanly when a switch interrupts an open reveal', () => {
    const activeFade = { motion: pendingAnimation(), cancel: vi.fn(), progress: () => 0.45 }
    const element = {
      ...paneSurface('biome-banner'),
      dataset: { hudDissolve: 'vertical-in' } as Record<string, string>,
      hidden: false, before: vi.fn(),
      getBoundingClientRect: vi.fn(() => ({ width: 1016, height: 342 })),
      cloneNode: vi.fn(),
    }
    const copy = {
      ...paneSurface('biome-banner'), dataset: { hudDissolve: 'vertical-in' } as Record<string, string>,
      inert: false, animate: vi.fn(() => pendingAnimation()), remove: vi.fn(),
      setAttribute: vi.fn(), removeAttribute: vi.fn(), querySelectorAll: () => [], querySelector: () => ({ scrollTop: 0 }),
      getBoundingClientRect: vi.fn(() => ({ width: 0, height: 0 })),
    }
    element.cloneNode.mockImplementation(() => copy)
    vi.stubGlobal('CSS', { supports: () => false })
    vi.stubGlobal('document', {
      documentElement: { dataset: { glassMaterial: 'holodeck', gfx: '2' }, classList: { contains: () => false } },
      createElement: () => ({ dataset: {}, style: { removeProperty: vi.fn() }, setAttribute: vi.fn(), querySelector: () => ({ textContent: '' }) }),
    })
    vi.stubGlobal('getComputedStyle', () => ({ opacity: '0.8', getPropertyValue: () => '' }))
    const banner: BiomeBanner = Object.assign(Object.create(BiomeBanner.prototype), {
      element, fade: activeFade, reducedMotion: { matches: false }, facts: { parentElement: { scrollTop: 0 } },
      scrollBody: { scrollTop: 0 }, scroller: { scrollTop: 0 },
    })
    banner['retirePane']()
    expect(activeFade.cancel).toHaveBeenCalledOnce()
    expect(copy.classList.contains('is-retiring')).toBe(true)
    expect(copy.inert).toBe(true)
    expect(copy.dataset.hudDissolve).toBeUndefined()
    expect(copy.getBoundingClientRect).not.toHaveBeenCalled()
    expect(copy.animate).toHaveBeenCalledOnce()
  })

  it('preserves server recommendation order while a newly full room moves behind joinable rows', () => {
    const reached = [row(3), row(8), row(9, { players: 0, active: 0, held: 1 })]
    const next = [row(3, { players: 11, held: 1, availableSeats: 0 }), row(9, { players: 0, active: 0 }), row(2)]
    const result = mergeRankedPublicRooms(reached, next)
    expect(result.map(room => room.slot)).toEqual([8, 2, 3])
    expect(rankedRoomJoinable(result[2])).toBe(false)
    expect(rankedRoomJoinable(row(1, { joinable: false }))).toBe(false)
    expect(mergeRankedPublicRooms([], [row(1, { players: 0, active: 0 })])).toEqual([])
  })

  it('keeps opaque pagination and drops rows outside their exact public identities', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({
      version: 1, generatedAt: Date.now(), ttlMs: 45_000, total: 2, next: null, nextCursor: 'another-page',
      rows: [row(2), row(3, { room: 'public-alpine#9' }), row(4, { room: 'private' }),
        row(5, { recipeId: 'desert' }), row(1025, { room: 'public-alpine#1025~not-a-room-id' })],
    }))
    vi.stubGlobal('fetch', fetcher)
    const result = await fetchRecommendedPublicRooms('alpine', 'page+/?', new AbortController().signal)
    const [path] = fetcher.mock.calls[0]
    expect(new URL(path, 'https://local.test').searchParams.get('cursor')).toBe('page+/?')
    expect(new URL(path, 'https://local.test').searchParams.get('order')).toBe('recommended')
    expect(result.rows.map(room => room.room)).toEqual(['public-alpine#2'])
  })

  it('identifies an expired continuation so the UI can restart at page one', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 409 })))
    await expect(fetchRecommendedPublicRooms('alpine', 'expired', new AbortController().signal)).rejects.toBeInstanceOf(PublicDirectoryCursorExpired)
  })

  it('reconciles changed page-one rooms without replaying the first page or changing the cursor', async () => {
    const controller = new AbortController()
    const first = Array.from({ length: 24 }, (_, index) => row(index + 1))
    const full = row(1, { players: 12, held: 0, availableSeats: 0, joinable: false })
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ version: 1, generatedAt: Date.now(), ttlMs: 30_000,
        total: 25, rows: [row(25), row(26)], next: null, nextCursor: null }))
      .mockResolvedValueOnce(Response.json({ version: 1, kind: 'availability', recipeId: 'alpine',
        generatedAt: Date.now(), ttlMs: 30_000, addresses: ['public-alpine#1', 'public-alpine#2'], rows: [full] }))
    vi.stubGlobal('fetch', fetcher)

    const page = await fetchRecommendedPublicRooms('alpine', 'alpine:original:24', controller.signal)
    const reached = mergeRankedPublicRooms(first, page.rows)
    const batch = await fetchPublicRoomAvailability('alpine', ['public-alpine', 'public-alpine#2'], controller.signal)
    const updated = applyPublicRoomAvailability(reached, batch)
    expect(fetcher.mock.calls.map(([path]) => new URL(path, 'https://local.test').searchParams.get('cursor')))
      .toEqual(['alpine:original:24', null])
    expect(updated.map(r => r.slot)).toEqual([...Array.from({ length: 24 }, (_, index) => index + 3), 1])
    expect(updated.at(-1)).toEqual(full)
    expect(rankedRoomJoinable(updated.at(-1)!)).toBe(false)
  })

  it('rejects invalid requests locally and caps the window with focus first', async () => {
    const visible = Array.from({ length: 30 }, (_, index) => `public-alpine#${index + 2}`)
    const targets = publicRoomRefreshTargets('public-alpine', visible, ['public-alpine#99'])
    expect(targets).toEqual(['public-alpine', ...visible.slice(0, 23)])
    expect(publicRoomRefreshTargets(visible[0], visible.slice(0, 2), ['public-alpine#99']))
      .toEqual([...visible.slice(0, 2), 'public-alpine#99'])
    const signal = new AbortController().signal
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    for (const rooms of [visible, ['private-room'], ['public-desert'], ['public-alpine#1'], ['public-alpine', 'public-alpine']]) {
      await expect(fetchPublicRoomAvailability('alpine', rooms, signal)).rejects.toThrow('Invalid availability')
    }
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('distinguishes a confirmed absence from transient, legacy, stale and mismatched replies', async () => {
    const signal = new AbortController().signal
    const old = [row(1), row(2)]
    const data = {
      version: 1, kind: 'availability', recipeId: 'alpine', generatedAt: Date.now(),
      ttlMs: 30_000, addresses: ['public-alpine#1'], rows: [],
    }
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ...data, kind: undefined, next: null, total: 0 }))
      .mockResolvedValueOnce(Response.json({ ...data, generatedAt: Date.now() - 10_000 }))
      .mockResolvedValueOnce(Response.json({ ...data, addresses: ['public-alpine#2'] }))
      .mockResolvedValueOnce(Response.json({ ...data, rows: [row(2)] }))
      .mockResolvedValueOnce(Response.json({ ...data, rows: [row(1, { availableSeats: 8 })] }))
      .mockResolvedValueOnce(Response.json(data))
    vi.stubGlobal('fetch', fetcher)
    for (let attempt = 0; attempt < 6; attempt++) {
      await expect(fetchPublicRoomAvailability('alpine', ['public-alpine'], signal)).rejects.toThrow()
    }
    const confirmed = await fetchPublicRoomAvailability('alpine', ['public-alpine'], signal)
    expect(applyPublicRoomAvailability(old, confirmed)).toEqual([row(2)])
  })

  it('rejects a delayed reply even when the fetch implementation delivers after cancellation', async () => {
    const controller = new AbortController()
    let deliver!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { deliver = resolve })))
    const pending = fetchPublicRoomAvailability('alpine', ['public-alpine'], controller.signal)
    controller.abort()
    deliver(Response.json({ version: 1, kind: 'availability', recipeId: 'alpine', generatedAt: Date.now(),
      ttlMs: 30_000, addresses: ['public-alpine#1'], rows: [] }))
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })
})
