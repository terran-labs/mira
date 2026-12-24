/**
 * New World for me always opens a world (the owner, 24 December 2026, #1008).
 *
 * Bug: with the room service unreachable, the button ended in "The new public world could not
 * open. Try again." and the card under it said "Could not refresh public worlds." with a Try
 * again button. The owner hit it twice in one night. One test per way a player got stuck; each
 * ends with the player in the suggested world, and the last ones with that world shared once
 * the room service answers, with no reload.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPublicWorld, publicWorldClaim } from '../../src/net/publicWorlds'
import { BiomeBanner } from '../../src/ui/galaxy/BiomeBanner'
import { createNewWorldForMe, proposeNewWorld, type ClaimedPublicWorld, type DriveAlone } from '../../src/ui/galaxy/newWorldForMe'
import type { RankedPublicRoom } from '../../src/ui/galaxy/publicDirectory'

const room = 'public-volcanic#1025~d3a7594c-474f-42ef-a68a-136e4c73317d'
const proposal = proposeNewWorld({ seed: 4242, nameSeed: 172 }, () => 390, () => 621)
const claimed: ClaimedPublicWorld = { room, seed: proposal.seed, nameSeed: proposal.nameSeed }
const failure = (code: string) => Object.assign(new Error(code), { code })

/** Pauses the test releases by hand, in the order they were asked for. */
function clock() {
  const waits: { ms: number; done: () => void }[] = []
  return {
    waits,
    wait: (ms: number) => new Promise<void>(done => { waits.push({ ms, done }) }),
    /** Let the oldest pause end, then let everything it wakes run. */
    async pass(): Promise<void> {
      waits.shift()?.done()
      for (let i = 0; i < 8; i++) await Promise.resolve()
    },
  }
}

function driver() {
  const state = { alone: true, entered: 0, shared: [] as ClaimedPublicWorld[], publicEntries: 0 }
  const alone: DriveAlone = {
    enter: async () => { state.entered++; return true },
    share: world => { state.shared.push(world) },
    wanted: () => state.alone,
  }
  const enterPublic = async () => { state.publicEntries++; return true }
  return { state, alone, enterPublic }
}

const navigation = { roomURL: () => new URL('https://mira.cc/'), navigate: () => {}, newAttempt: () => 'one-attempt' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('New World for me opens a world whatever the room service does', () => {
  it('room service down: the player drives the suggested world alone at once', async () => {
    const time = clock()
    const { state, alone, enterPublic } = driver()
    const claim = vi.fn(async () => { throw failure('request-failed') })
    const open = createNewWorldForMe({ ...navigation, claim, wait: time.wait })
    await expect(open('volcanic', proposal, () => true, enterPublic, alone)).resolves.toBe(true)
    expect(state.entered).toBe(1)
    expect(state.publicEntries).toBe(0)
  })

  it('network off after the page loaded: the real request fails and the player still drives', async () => {
    const time = clock()
    const { state, alone, enterPublic } = driver()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    const open = createNewWorldForMe({ ...navigation, claim: createPublicWorld, newAttempt: () => crypto.randomUUID(), wait: time.wait })
    await expect(open('volcanic', proposal, () => true, enterPublic, alone)).resolves.toBe(true)
    expect(state.entered).toBe(1)
  })

  it('room service slow: the player waits the grace and no longer', async () => {
    const time = clock()
    const { state, alone, enterPublic } = driver()
    const claim = vi.fn(() => new Promise<ClaimedPublicWorld>(() => {}))
    const open = createNewWorldForMe({ ...navigation, claim, wait: time.wait, graceMs: 2500 })
    const opening = open('volcanic', proposal, () => true, enterPublic, alone)
    await Promise.resolve()
    expect(state.entered).toBe(0)
    expect(time.waits[0].ms).toBe(2500)
    await time.pass()
    await expect(opening).resolves.toBe(true)
    expect(state.entered).toBe(1)
  })

  it('biome full, or a browser that blocks storage: still a world, never a refusal', async () => {
    for (const code of ['capacity', 'storage', 'unavailable']) {
      const time = clock()
      const { state, alone, enterPublic } = driver()
      const open = createNewWorldForMe({ ...navigation, claim: async () => { throw failure(code) }, wait: time.wait })
      await expect(open('volcanic', proposal, () => true, enterPublic, alone)).resolves.toBe(true)
      expect(state.entered, code).toBe(1)
    }
  })

  it('a prompt yes from the room service opens the public world, as before', async () => {
    const time = clock()
    const { state, alone, enterPublic } = driver()
    const open = createNewWorldForMe({ ...navigation, claim: async () => claimed, wait: time.wait })
    await expect(open('volcanic', proposal, () => true, enterPublic, alone)).resolves.toBe(true)
    expect(state.publicEntries).toBe(1)
    expect(state.entered).toBe(0)
    expect(state.shared).toEqual([])
  })

  it('the room service returning makes the world shared, with the same attempt and no second world', async () => {
    const time = clock()
    const { state, alone, enterPublic } = driver()
    const claim = vi.fn<(recipe: string, world: unknown, attempt: string) => Promise<ClaimedPublicWorld>>()
      .mockRejectedValueOnce(failure('request-failed'))
      .mockRejectedValueOnce(failure('request-failed'))
      .mockResolvedValueOnce(claimed)
    const open = createNewWorldForMe({ ...navigation, claim, wait: time.wait, retryMs: [2000, 30_000] })
    await open('volcanic', proposal, () => true, enterPublic, alone)
    expect(state.entered).toBe(1)
    expect(state.shared).toEqual([])
    time.waits.shift() // the grace, which the failed claim beat
    expect(time.waits.map(w => w.ms)).toEqual([2000])
    await time.pass() // the first quiet retry fails too
    expect(state.shared).toEqual([])
    await time.pass() // the room service is back
    expect(state.shared).toEqual([claimed])
    expect(state.entered).toBe(1)
    expect(claim.mock.calls.map(call => call[2])).toEqual(['one-attempt', 'one-attempt', 'one-attempt'])
    expect(time.waits).toEqual([])
  })

  it('a slow claim that lands after the player drove off shares that same world', async () => {
    const time = clock()
    const { state, alone, enterPublic } = driver()
    let land!: (world: ClaimedPublicWorld) => void
    const claim = vi.fn(() => new Promise<ClaimedPublicWorld>(resolve => { land = resolve }))
    const open = createNewWorldForMe({ ...navigation, claim, wait: time.wait })
    const opening = open('volcanic', proposal, () => true, enterPublic, alone)
    await Promise.resolve()
    await time.pass()
    await opening
    land(claimed)
    for (let i = 0; i < 8; i++) await Promise.resolve()
    expect(state.shared).toEqual([claimed])
    expect(claim).toHaveBeenCalledOnce()
  })

  it('stops asking once the player has left that world or a friend has joined it', async () => {
    const time = clock()
    const { state, alone, enterPublic } = driver()
    const claim = vi.fn(async (): Promise<ClaimedPublicWorld> => { throw failure('request-failed') })
    const open = createNewWorldForMe({ ...navigation, claim, wait: time.wait })
    await open('volcanic', proposal, () => true, enterPublic, alone)
    time.waits.shift() // the grace, which the failed claim beat
    state.alone = false
    await time.pass()
    expect(claim).toHaveBeenCalledOnce()
    expect(time.waits).toEqual([])
    expect(state.shared).toEqual([])
  })

  it('a taken suggestion is the one answer handed back, for the game to redraw and ask again', async () => {
    const time = clock()
    const { state, alone, enterPublic } = driver()
    const open = createNewWorldForMe({ ...navigation, claim: async () => { throw failure('proposal-conflict') }, wait: time.wait })
    await expect(open('volcanic', proposal, () => true, enterPublic, alone)).rejects.toMatchObject({ code: 'proposal-conflict' })
    expect(state.entered).toBe(0)
    // The button is not left busy: the redrawn suggestion can be asked at once.
    const again = createNewWorldForMe({ ...navigation, claim: async () => claimed, wait: time.wait })
    await expect(again('volcanic', proposal, () => true, enterPublic, alone)).resolves.toBe(true)
  })
})

describe('a claim does not need session storage', () => {
  it('keeps the proof for this page when storage is blocked', async () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => null,
      setItem: () => { throw new Error('Storage is unavailable.') },
      removeItem: () => {},
    })
    const reply = { room, recipeId: 'volcanic', seed: proposal.seed, nameSeed: proposal.nameSeed, expiresAt: Date.now() + 30_000, ttlMs: 30_000 }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(reply)))
    const attempt = '4542de80-99c1-466a-83cc-5b0f8d8afd01'
    await expect(createPublicWorld('volcanic', proposal, attempt)).resolves.toMatchObject({ room })
    expect(publicWorldClaim(room)).toBe(attempt)
  })
})

describe('the public worlds list is a courtesy', () => {
  /** The card with a list already shown, built without a browser as the directory tests do. */
  function card(rows: RankedPublicRoom[]) {
    vi.stubGlobal('document', { hidden: false, activeElement: null })
    vi.stubGlobal('HTMLButtonElement', class {})
    const more = { hidden: true, textContent: '', setAttribute: vi.fn() }
    const status = { textContent: '' }
    const newWorld = { disabled: false, hidden: false }
    const scroller = { hidden: false, scrollTop: 0, getBoundingClientRect: () => ({ top: 0 }) }
    const banner: BiomeBanner = Object.assign(Object.create(BiomeBanner.prototype), {
      element: { hidden: false }, recipe: 'alpine', rows, byRoom: new Map(rows.map(row => [row.room, row])),
      emptyUntil: 0, emptyHint: { hidden: true }, scroller, newWorld, failures: 0, retryCursor: null,
      cursor: null, hasPage: rows.length > 0, extended: false,
      options: { name: (row: RankedPublicRoom) => row.room },
      landscapeRail: { matches: false }, availableUntil: new Map(), controls: new Map(), visibleRooms: new Set(),
      list: { insertBefore: vi.fn(), firstElementChild: null }, worldsTitle: {}, more, status,
      roomObserver: { observe: vi.fn(), unobserve: vi.fn() },
      makeControl: () => ({ item: { remove: vi.fn(), nextElementSibling: null }, button: { setAttribute: vi.fn() }, name: {}, occupancy: {}, seats: {} }),
      queueRender: () => banner['render'](),
    })
    return { banner, more, status, newWorld }
  }
  const listed: RankedPublicRoom = {
    recipeId: 'alpine', room: 'public-alpine#2', slot: 2, players: 5, active: 3, held: 1,
    capacity: 12, availableSeats: 6, joinable: true,
  }

  it('a failed list request keeps the list, says nothing, offers no button and retries by itself', async () => {
    vi.useFakeTimers()
    try {
      const { banner, more, status, newWorld } = card([listed])
      const fetcher = vi.fn()
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockImplementation(async () => Response.json({
          version: 1, generatedAt: Date.now(), ttlMs: 30_000, total: 1, rows: [listed], next: null, nextCursor: null,
        }))
      vi.stubGlobal('fetch', fetcher)

      await banner['load'](null)
      const quiet = () => {
        expect(banner['rows']).toEqual([listed])
        expect(status.textContent).toBe('')
        expect(more.hidden).toBe(true)
        expect(more.textContent).not.toMatch(/again/i)
        expect(newWorld.disabled).toBe(false)
      }
      quiet()
      // Nobody presses anything: the card asks again, sooner than its ordinary refresh.
      await vi.advanceTimersByTimeAsync(2500)
      expect(fetcher).toHaveBeenCalledTimes(2)
      quiet()
      await vi.advanceTimersByTimeAsync(5000)
      expect(fetcher).toHaveBeenCalledTimes(3)
      quiet()
      expect(banner['failures']).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('with no list yet it looks briefly, then settles to no line at all while it keeps asking', async () => {
    vi.useFakeTimers()
    try {
      const { banner, more, status } = card([])
      const fetcher = vi.fn(async () => { throw new TypeError('Failed to fetch') })
      vi.stubGlobal('fetch', fetcher)
      const first = banner['load'](null)
      expect(status.textContent).toBe('Finding public worlds…')
      await first
      expect(status.textContent).toBe('')
      expect(more.hidden).toBe(true)
      await vi.advanceTimersByTimeAsync(2500)
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(status.textContent).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a list request that never answers stops saying it is looking', async () => {
    vi.useFakeTimers()
    try {
      const { banner, status } = card([])
      vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
      void banner['load'](null)
      expect(status.textContent).toBe('Finding public worlds…')
      await vi.advanceTimersByTimeAsync(2500)
      expect(status.textContent).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })
})
