import { afterEach, describe, expect, it, vi } from 'vitest'
import { params, worldNameSeed, worldSeed } from '../../shared/params'
import { isParallelRoom } from '../../src/net/parallel'
import { Connection } from '../../src/net/Connection'
import { NetClient } from '../../src/net'
import { PublicWorldError } from '../../src/net/publicWorlds'
import { BiomeBanner } from '../../src/ui/galaxy/BiomeBanner'
import { Shell } from '../../src/ui/Shell'
import { openingHour } from '../../src/world/landingHour'
import { currentPlanet } from '../../src/world/planets'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('BiomeBanner offline public-rooms UX (#1332)', () => {
  it('shows calm offline solo copy when GET /public-rooms fails, keeps New World for Me usable, and recovers when online', async () => {
    vi.stubGlobal('document', { hidden: false, activeElement: null })
    vi.stubGlobal('HTMLButtonElement', class {})
    const emptyHint = { hidden: true }
    const scroller = { hidden: true, scrollTop: 0, getBoundingClientRect: () => ({ top: 0 }) }
    const more = { hidden: true, textContent: '', setAttribute: vi.fn() }
    const retry = { hidden: true, focus: vi.fn() }
    const status = { textContent: '' }
    const newWorld = { disabled: false, focus: vi.fn() }
    const banner: BiomeBanner = Object.assign(Object.create(BiomeBanner.prototype), {
      element: { hidden: false },
      recipe: 'alpine',
      rows: [],
      byRoom: new Map(),
      cursor: null,
      extended: false,
      hasPage: false,
      failed: false,
      emptyUntil: 0,
      emptyHint,
      scroller,
      meet: { hidden: true },
      newWorld,
      options: { name: (room: { room: string }) => room.room },
      landscapeRail: { matches: false },
      availableUntil: new Map(),
      controls: new Map(),
      visibleRooms: new Set(),
      list: { firstElementChild: null, insertBefore: vi.fn(), contains: () => false },
      worldsTitle: { hidden: true },
      more,
      retry,
      status,
      roomObserver: { observe: vi.fn(), unobserve: vi.fn() },
      scheduleRefresh: vi.fn(),
      makeControl: () => ({
        item: { remove: vi.fn(), nextElementSibling: null, getBoundingClientRect: () => ({ top: 0, bottom: 0 }) },
        button: { disabled: false, dataset: {}, setAttribute: vi.fn(), focus: vi.fn(), scrollIntoView: vi.fn() },
        name: { textContent: '' },
        occupancy: { textContent: '' },
        seats: { textContent: '' },
      }),
      queueRender: () => banner['render'](),
    })

    const fetcher = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({
        version: 1,
        generatedAt: Date.now(),
        ttlMs: 30_000,
        total: 1,
        next: null,
        nextCursor: null,
        rows: [{
          recipeId: 'alpine',
          room: 'public-alpine',
          slot: 1,
          players: 2,
          active: 2,
          held: 0,
          capacity: 12,
          availableSeats: 10,
          joinable: true,
        }],
      }))
    vi.stubGlobal('fetch', fetcher)

    await banner['load'](null)
    expect(status.textContent).toBe('Offline · solo play available')
    expect(status.textContent).not.toContain('Could not refresh')
    // A failed first page needs a reachable retry even with the room scroller hidden (#1785).
    expect(scroller.hidden).toBe(true)
    expect(more.hidden).toBe(true)
    expect(retry.hidden).toBe(false)
    expect(newWorld.disabled).toBe(false)

    await banner['load'](null)
    expect(status.textContent).toBe('Offline · solo play available')
    expect(retry.hidden).toBe(false)

    vi.stubGlobal('document', { hidden: false, activeElement: retry })
    await banner['load'](null)
    expect(status.textContent).toBe('')
    expect(retry.hidden).toBe(true)
    expect(scroller.hidden).toBe(false)
    expect(newWorld.focus).toHaveBeenCalled()
    expect(banner['rows']).toHaveLength(1)
  })
})

describe('Shell offline solo world entry (#1332)', () => {
  it('unblocks waitForEntryWorld immediately when net.offlineSolo is true', async () => {
    let rafCalls = 0
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCalls++
      queueMicrotask(() => cb(performance.now()))
      return rafCalls
    })
    const shell = Object.assign(Object.create(Shell.prototype), {
      game: { prefetchEntryFleet: vi.fn() },
      ground: { ready: true },
      leftWorld: false,
      sessionNet: () => ({
        connected: false,
        arrivalPlacementPending: true,
        joinStatus: '',
        offlineSolo: true,
        returnToWorld: vi.fn(),
      }),
    })
    const start = performance.now()
    await Shell.prototype['waitForEntryWorld'].call(shell, false)
    expect(performance.now() - start).toBeLessThan(1000)
    // Only the single required post-wait frame runs (zero spin waiting for the 8s timeout).
    expect(rafCalls).toBe(1)
  })

  it('launches proposed world locally in a parallel room with exact seeds and activates offline solo bots', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const prevSnapshot = params.snapshot('world')
    const roomInput = { value: '' }
    const showPlay = vi.fn()
    const enterOfflineSolo = vi.fn()
    const onPlay = vi.fn()
    const begin = vi.fn()
    const say = vi.fn()
    const close = vi.fn()
    const shell = Object.assign(Object.create(Shell.prototype), {
      dropping: false,
      savedEntering: false,
      started: false,
      galaxy: { live: false, setSurfaceWorld: vi.fn() },
      roomInput,
      lobbyAddress: { showPlay },
      biomeBanner: { close },
      requestEntryCursor: vi.fn(),
      stopAttract: vi.fn(),
      begin,
      onPlay,
      sessionNet: () => ({ enterOfflineSolo }),
      enterWithoutFlight: vi.fn(async (join?: () => boolean) => { join?.() }),
      say,
    })
    try {
      const proposal = { seed: 44123, nameSeed: 778899, name: 'Silver Crest' }
      const entered = await Shell.prototype['enterOfflineSoloWorld'].call(shell, 'alpine', proposal)
      expect(entered).toBe(true)
      expect(isParallelRoom(roomInput.value)).toBe(true)
      expect(currentPlanet().id).toBe('alpine')
      expect(worldSeed.value).toBe(44123)
      expect(worldNameSeed.value).toBe(778899)
      expect(begin).toHaveBeenCalledOnce()
      expect(onPlay).toHaveBeenCalledOnce()
      expect(params.get('sun.timeOfDay')!.value).toBe(openingHour())
      expect(enterOfflineSolo).toHaveBeenCalledOnce()
      expect(showPlay).toHaveBeenCalledWith(roomInput.value, expect.stringContaining('alpine.44123'))
      expect(close).toHaveBeenCalledWith(false)
      expect(say).toHaveBeenCalledWith('Playing solo with bots while offline.')
    } finally {
      params.applySnapshot(prevSnapshot, 'preset')
    }
  })

  it('switches an already-started session into an offline solo world with exact seeds', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const prevSnapshot = params.snapshot('world')
    const roomInput = { value: 'public-volcanic' }
    const showPlay = vi.fn()
    const enterOfflineSolo = vi.fn()
    const switchRoom = vi.fn((_room: string, beforeOpen?: () => void) => { beforeOpen?.() })
    const shell = Object.assign(Object.create(Shell.prototype), {
      dropping: false,
      savedEntering: false,
      started: true,
      onNewWorld: vi.fn(),
      galaxy: { live: false, setSurfaceWorld: vi.fn() },
      roomInput,
      lobbyAddress: { showPlay },
      biomeBanner: { close: vi.fn() },
      requestEntryCursor: vi.fn(),
      stopAttract: vi.fn(),
      sessionNet: () => ({ switchRoom, enterOfflineSolo }),
      enterWithoutFlight: vi.fn(async (join?: () => boolean) => { join?.() }),
      say: vi.fn(),
    })
    try {
      const proposal = { seed: 91234, nameSeed: 334455, name: 'Amber Ridge' }
      const entered = await Shell.prototype['enterOfflineSoloWorld'].call(shell, 'desert', proposal)
      expect(entered).toBe(true)
      expect(switchRoom).toHaveBeenCalledOnce()
      const [switchedRoom] = switchRoom.mock.calls[0]
      expect(isParallelRoom(switchedRoom)).toBe(true)
      expect(roomInput.value).toBe(switchedRoom)
      expect(currentPlanet().id).toBe('desert')
      expect(params.get('sun.timeOfDay')!.value).toBe(openingHour())
      expect(shell.onNewWorld).toHaveBeenCalledOnce()
      expect(worldSeed.value).toBe(91234)
      expect(worldNameSeed.value).toBe(334455)
      expect(enterOfflineSolo).toHaveBeenCalledOnce()
      expect(showPlay).toHaveBeenCalledWith(switchedRoom, expect.stringContaining('desert.91234'))
    } finally {
      params.applySnapshot(prevSnapshot, 'preset')
    }
  })

  it('distinguishes backend unavailability from intentional online rejections', () => {
    // PublicWorldError codes that represent intentional live-server rejections vs backend unavailability.
    const intentional = new Set(['proposal-conflict', 'attempt-mismatch', 'capacity'])
    expect(intentional.has(new PublicWorldError('request-failed').code)).toBe(false)
    expect(intentional.has(new PublicWorldError('unavailable').code)).toBe(false)
    expect(intentional.has(new PublicWorldError('storage').code)).toBe(false)
    expect(intentional.has(new PublicWorldError('proposal-conflict').code)).toBe(true)
    expect(intentional.has(new PublicWorldError('attempt-mismatch').code)).toBe(true)
    expect(intentional.has(new PublicWorldError('capacity').code)).toBe(true)
  })
})

describe('Connection and NetClient offline solo bot activation (#1332)', () => {
  it('pauses WebSocket reconnect attempts while navigator.onLine is false and resumes immediately on window online', () => {
    vi.useFakeTimers()
    const sockets: { close: ReturnType<typeof vi.fn> }[] = []
    class FakeSocket {
      readyState = 0
      binaryType = ''
      close = vi.fn()
      constructor() { sockets.push(this) }
    }
    const listeners = new Map<string, Set<() => void>>()
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.stubGlobal('window', {
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn)
      },
    })
    let online = false
    vi.stubGlobal('navigator', { get onLine() { return online } })

    const conn = new Connection('ws://fixture/ws?room=p-offline')
    const failed = vi.fn()
    conn.onFailedAttempt = failed
    conn.open()

    expect(sockets).toHaveLength(0)
    expect(conn.waitingForOnline).toBe(true)
    expect(conn.state).toBe('closed')
    expect(failed).toHaveBeenCalledWith(1)

    vi.advanceTimersByTime(30_000)
    expect(sockets).toHaveLength(0)

    online = true
    for (const fn of listeners.get('online') ?? []) fn()
    expect(conn.waitingForOnline).toBe(false)
    expect(sockets).toHaveLength(1)
    conn.close()
  })

  it('activates local bots when offline/unreachable and yields back cleanly on guest welcome', () => {
    const bots = { remote: true, vehicles: [], setPlayerCount: vi.fn() }
    const net = Object.create(NetClient.prototype) as Record<string, any>
    Object.assign(net, {
      id: 0,
      welcomed: false,
      outsideWorld: false,
      localAfterFull: false,
      localOffline: false,
      hostThroughDrop: false,
      wasHost: false,
      uiDirty: false,
      conn: { state: 'closed', waitingForOnline: true, retryAt: 0 },
      game: { host: 0 },
      players: new Map(),
      remotes: new Map(),
      departing: new Map(),
      botGear: new Map(),
      botKinds: new Map(),
      bots,
      ctx: { room: 'p-1234567890123456789012' },
      event: vi.fn(),
    })

    expect(net.offlineSolo).toBe(false)
    expect(bots.remote).toBe(true)

    net.enterOfflineSolo()
    expect(net.offlineSolo).toBe(true)
    expect(bots.remote).toBe(false)
    expect(bots.setPlayerCount).toHaveBeenCalledWith(1)

    // Backend recovers and welcomes us as a guest (another player is host): hand bots back to host.
    net.conn.state = 'open'
    net.welcomed = true
    net.localOffline = false
    net.id = 2
    net.game = { host: 1 }
    net.updateBotRole()
    expect(net.offlineSolo).toBe(false)
    expect(bots.remote).toBe(true)
  })
})
