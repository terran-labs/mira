import { afterEach, describe, expect, it, vi } from 'vitest'
import { BiomeBanner } from '../../src/ui/galaxy/BiomeBanner'
import {
  applyPublicRoomAvailability, fetchPublicRoomAvailability, fetchRecommendedPublicRooms, mergeRankedPublicRooms,
  PublicDirectoryCursorExpired, publicRoomRefreshTargets, rankedRoomJoinable, type RankedPublicRoom,
} from '../../src/ui/galaxy/publicDirectory'

function row(slot: number, patch: Partial<RankedPublicRoom> = {}): RankedPublicRoom {
  return {
    recipeId: 'alpine', room: slot === 1 ? 'public-alpine' : `public-alpine#${slot}`, slot,
    players: 5, active: 3, held: 1, capacity: 12, availableSeats: 6, joinable: true,
    ...patch,
  }
}

describe('biome banner directory', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('crossfades only on a biome switch and skips motion when requested', () => {
    const fade = { cancel: vi.fn() }
    const animate = vi.fn(() => fade)
    const outgoingFade = { cancel: vi.fn(), finished: Promise.resolve() }
    const outgoing = {
      animate: vi.fn(() => outgoingFade), remove: vi.fn(), inert: false,
      classList: { remove: vi.fn(), add: vi.fn() }, setAttribute: vi.fn(), removeAttribute: vi.fn(),
      querySelectorAll: () => [], querySelector: () => ({ scrollTop: 0 }),
    }
    const focus = vi.fn()
    const reducedMotion = { matches: false }
    const read = () => ({ textContent: '' })
    vi.stubGlobal('document', { createElement: () => ({ dataset: {}, querySelector: read }) })
    vi.stubGlobal('getComputedStyle', () => ({ opacity: '0.6' }))
    const facts = { replaceChildren: vi.fn(), append: vi.fn(), parentElement: { scrollTop: 0 } }
    const element = {
      hidden: true, style: { setProperty: vi.fn() }, animate,
      cloneNode: vi.fn(() => outgoing), before: vi.fn(),
    }
    const banner: BiomeBanner = Object.assign(Object.create(BiomeBanner.prototype), {
      element, facts, story: read(), title: read(), suggestion: read(), newWorld: { focus },
      scrollBody: { scrollTop: 0 }, scroller: { scrollTop: 0 }, reducedMotion,
      resetDirectory: vi.fn(), load: vi.fn(), options: { close: vi.fn() },
    })
    banner.show('alpine')
    expect(animate).toHaveBeenCalledExactlyOnceWith(
      [{ opacity: 0 }, { opacity: 1 }], expect.objectContaining({ duration: 200 }),
    )
    expect(facts.append).toHaveBeenCalledTimes(6)
    expect(element.cloneNode).not.toHaveBeenCalled()
    banner.show('alpine', undefined, 'Updated suggestion')
    expect(animate).toHaveBeenCalledOnce()

    banner.show('ares')
    expect(animate).toHaveBeenCalledTimes(2)
    expect(outgoing.animate).toHaveBeenCalledExactlyOnceWith(
      [{ opacity: 0.6 }, { opacity: 0 }], expect.objectContaining({ duration: 180 }),
    )
    expect(outgoing.inert).toBe(true)
    expect(outgoing.setAttribute).toHaveBeenCalledWith('aria-hidden', 'true')
    expect(fade.cancel).toHaveBeenCalledOnce()

    banner.close(false)
    expect(fade.cancel).toHaveBeenCalledTimes(2)
    expect(outgoingFade.cancel).toHaveBeenCalledOnce()
    expect(outgoing.remove).toHaveBeenCalledOnce()
    reducedMotion.matches = true
    banner.show('ice')
    banner.show('alpine')
    expect(animate).toHaveBeenCalledTimes(2)
    expect(element.cloneNode).toHaveBeenCalledOnce()
    expect(focus).toHaveBeenCalledTimes(4)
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
