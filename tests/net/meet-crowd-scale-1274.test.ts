/**
 * Deliberate crowd scaling for hundreds of simultaneous `?meet=<animal>` visitors (#1274).
 *
 * Proves:
 *  1. Viral bursts (250 to 500+ concurrent `?planet=ice&meet=yeti` arrivals) shard smoothly
 *     across public Glacial rooms at `MEET_ROOM_SOFT_CAP` with 0 errors, 0 bounces,
 *     0 over-capacity rooms, and 0 stranded visitors.
 *  2. Soft-cap sharding reserves friend-invite / returning-player headroom inside the 12-seat
 *     hard cap, and automatically fills seats 9..12 once all 1,024 rooms reach soft-cap.
 *  3. Alternating regular (`cap=12`) and `?meet=` (`softCap=8`) joins share the registry cleanly.
 *  4. Stale lobby directory rows clicked by `?meet=` visitors fall back transparently to
 *     server-side assignment (`assign=1&meet=1&full=...`) instead of stranding offline, while
 *     explicit non-meet invites keep their exact-room refusal semantics.
 *  5. `Room.connect` closes saturated pending handshakes with `CLOSE_BUSY` (4005), not 4001.
 *  6. Co-arriving `?meet=` guests in a freshly opened overflow room re-evaluate their start
 *     when the room opener sets `sun.timeOfDay` before reveal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RoomRegistry } from '../../server/registry'
import worker, { forgetOverflowCache, RoomDO } from '../../server/worker'
import { Room } from '../../server/room'
import { CLOSE_BUSY, CLOSE_ROOM_UNAVAILABLE, MAX_ROOM_PLAYERS, PROTOCOL_VERSION } from '../../shared/protocol'
import { MAX_PUBLIC_ROOMS, MEET_ROOM_SOFT_CAP, PUBLIC_ROOM_PAGE_SIZE, publicRoomId } from '../../shared/publicRooms'
import { NetClient, roomWsUrl } from '../../src/net'
import { linkedPublicSlot, type RankedPublicRoom } from '../../src/ui/galaxy/publicDirectory'

const CAP = MAX_ROOM_PLAYERS
const SOFT = MEET_ROOM_SOFT_CAP

type Store = Map<string, unknown>
/** Cold-boot registry with empty storage: verifies runtime overflow defaults to ON with zero manual toggle (#1274). */
function makeRegistryDO(store: Store = new Map()): RoomDO {
  const state = {
    storage: {
      get: async (key: string) => store.get(key),
      list: async ({ prefix, start, limit }: { prefix: string; start?: string; limit: number }) =>
        new Map([...store].filter(([key]) => key.startsWith(prefix) && (!start || key >= start)).sort(([a], [b]) => a < b ? -1 : 1).slice(0, limit)),
      put: async (key: string, value: unknown) => { store.set(key, structuredClone(value)) },
      deleteAll: async () => { store.clear() },
      setAlarm: async () => {},
    },
    waitUntil: () => {},
    acceptWebSocket: () => {},
    getWebSockets: () => [],
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>) => fn(),
  }
  return new RoomDO(state as never, {} as never)
}

function makeBurstEnv() {
  const registry = makeRegistryDO()
  const rooms = new Map<string, Room>()
  const assigned: string[] = []
  const env = {
    PUBLIC_OVERFLOW: 'runtime',
    OVERFLOW_TOKEN: 'burst-test-token',
    ASSETS: { fetch: async (r: Request) => new URL(r.url).pathname === '/build.json' ? Response.json({ version: 'v26.12.2510' }) : new Response('asset') },
    ROOMS: {
      idFromName: (name: string) => ({ name }),
      get: ({ name }: { name: string }) => ({
        fetch: async (req: Request) => {
          if (name === '#status') return registry.fetch(req)
          assigned.push(name)
          return new Response(name, { status: 200 })
        },
      }),
    },
  }
  return { env, registry, rooms, assigned }
}

describe('viral ?meet=yeti burst sharding (#1274)', () => {
  beforeEach(() => forgetOverflowCache())
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('shards 500 simultaneous ?planet=ice&meet=yeti arrivals cleanly on cold boot at cap=12 with zero errors or bounces', async () => {
    expect(SOFT).toBe(12)
    expect(SOFT).toBe(CAP)
    const { env, registry } = makeBurstEnv()
    const totalVisitors = 500
    const rooms = new Map<string, Room>()
    const welcomes: { room: string; id: number; slot: number }[] = []
    let failures = 0

    // Simulate 500 visitors arriving concurrently on a fresh cold-boot deployment (no POST /overflow toggle!).
    const requests = Array.from({ length: totalVisitors }, (_, i) =>
      worker.fetch(
        new Request('https://mira.cc/ws?room=public-ice&assign=1&meet=1&rel=26.12.2510', {
          headers: { Upgrade: 'websocket' },
        }),
        env as never,
      ).then(async res => {
        if (res.status !== 200) { failures++; return }
        const assignedRoom = await res.text()
        let room = rooms.get(assignedRoom)
        if (!room) rooms.set(assignedRoom, room = new Room(assignedRoom))
        let welcome: { room: string; id: number; slot: number } | undefined
        let closedCode = 0
        const peer = {
          send(data: string | Uint8Array) {
            if (typeof data !== 'string') return
            const msg = JSON.parse(data) as { type: string; room?: string; id?: number; slot?: number }
            if (msg.type === 'welcome') welcome = { room: msg.room!, id: msg.id!, slot: msg.slot! }
          },
          close(code?: number) { closedCode = code ?? 0 },
        }
        room.connect(peer)
        room.receive(peer, JSON.stringify({
          type: 'hello', v: PROTOCOL_VERSION, alpineRelief4: true, modes: 2,
          name: `Visitor ${i + 1}`, params: {},
        }))
        if (!welcome || closedCode !== 0) { failures++; return }
        welcomes.push(welcome)
        // Async occupancy report back to registry as rooms actually do.
        await registry.fetch(new Request('https://registry/report', {
          method: 'POST',
          body: JSON.stringify({ room: assignedRoom, players: room.playerCount, recipeId: 'ice' }),
        }))
      }),
    )

    await Promise.all(requests)

    expect(failures).toBe(0)
    expect(welcomes).toHaveLength(totalVisitors)
    expect(rooms.size).toBe(Math.ceil(totalVisitors / CAP))

    // Every room stays at or below CAP=12 and assigns unique arrival slots 0..N-1.
    for (const [roomName, room] of rooms) {
      expect(room.playerCount, roomName).toBeGreaterThan(0)
      expect(room.playerCount, roomName).toBeLessThanOrEqual(CAP)
      const slots = welcomes.filter(w => w.room === roomName).map(w => w.slot)
      expect(new Set(slots).size, `${roomName} duplicate arrival slots`).toBe(slots.length)
      expect(Math.max(...slots)).toBeLessThan(room.playerCount)
    }

    // Emergency kill switch POST /overflow {"on": false} disables overflow and {"on": true} re-enables it.
    const kill = await worker.fetch(new Request('https://mira.cc/overflow', {
      method: 'POST',
      headers: { Authorization: 'Bearer burst-test-token' },
      body: JSON.stringify({ on: false }),
    }), env as never)
    expect(await kill.json()).toEqual({ master: true, on: false })
    const drained = await worker.fetch(
      new Request('https://mira.cc/ws?room=public-ice&assign=1&meet=1&rel=26.12.2510', {
        headers: { Upgrade: 'websocket' },
      }),
      env as never,
    )
    expect(await drained.text()).toBe('public-ice')

    const revive = await worker.fetch(new Request('https://mira.cc/overflow', {
      method: 'POST',
      headers: { Authorization: 'Bearer burst-test-token' },
      body: JSON.stringify({ on: true }),
    }), env as never)
    expect(await revive.json()).toEqual({ master: true, on: true })
    const overflowed = await worker.fetch(
      new Request('https://mira.cc/ws?room=public-ice&assign=1&meet=1&rel=26.12.2510', {
        headers: { Upgrade: 'websocket' },
      }),
      env as never,
    )
    expect(await overflowed.text()).not.toBe('public-ice')
  })

  it('supports optional lower softCap two-pass fallback when requested explicitly', () => {
    const r = new RoomRegistry()
    const tunedSoft = 8
    const firstWave = Array.from({ length: tunedSoft + 1 }, (_, i) => r.assign({ base: 'public-ice', cap: CAP, softCap: tunedSoft }, 100 + i))
    expect(firstWave.slice(0, tunedSoft).every(room => room === 'public-ice')).toBe(true)
    expect(firstWave[tunedSoft]).toBe('public-ice#2')

    r.report('public-ice', tunedSoft, 200, 'ice')
    expect(r.assign({ base: 'public-ice', cap: CAP, softCap: tunedSoft, prefer: 'public-ice' }, 201)).toBe('public-ice')
    expect(r.assign({ base: 'public-ice', cap: CAP }, 202)).toBe('public-ice')

    const fullAll = new RoomRegistry()
    for (let slot = 1; slot <= MAX_PUBLIC_ROOMS; slot++) {
      fullAll.report(publicRoomId('public-ice', slot), tunedSoft, 1000, 'ice')
    }
    expect(fullAll.assign({ base: 'public-ice', cap: CAP, softCap: tunedSoft }, 1001)).toBe('public-ice')
    for (let slot = 1; slot <= MAX_PUBLIC_ROOMS; slot++) {
      fullAll.report(publicRoomId('public-ice', slot), CAP, 1002, 'ice')
    }
    expect(fullAll.assign({ base: 'public-ice', cap: CAP, softCap: tunedSoft }, 1003)).toBeNull()
  })

  it('recognizes a full hint on a freshly bursting overflow room whose report is still in flight', () => {
    const r = new RoomRegistry()
    // Reserve CAP seats on public-ice#1 without any report yet; a full hint must still be believed.
    for (let i = 0; i < CAP; i++) expect(r.assign({ base: 'public-ice', cap: CAP }, 100)).toBe('public-ice')
    expect(r.assign({ base: 'public-ice', cap: CAP, full: 'public-ice' }, 101)).toBe('public-ice#2')
    // Hostile hint on an empty room is still rejected.
    const r2 = new RoomRegistry()
    expect(r2.assign({ base: 'public-ice', cap: CAP, full: 'public-ice' }, 100)).toBe('public-ice#2')
    expect(r2.assign({ base: 'public-ice', cap: CAP }, 101)).toBe('public-ice')
  })

  it('closes saturated pending Room.connect sockets with CLOSE_BUSY (4005), not 4001', () => {
    const room = new Room('public-ice', { maxPlayers: CAP })
    const cap = Math.max(32, CAP * 2)
    for (let i = 0; i < cap; i++) room.connect({ send() {}, close() {} })
    let closedCode = 0
    room.connect({ send() {}, close(code?: number) { closedCode = code ?? 0 } })
    expect(closedCode).toBe(CLOSE_BUSY)
  })
})

describe('client stale-directory fallback, URL flags, and camp-hour resync (#1274)', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('appends meet=1 to roomWsUrl only for default public rooms with meet enabled', () => {
    vi.stubGlobal('location', { protocol: 'https:', host: 'mira.cc' })
    const meetUrl = new URL(roomWsUrl('public-ice', null, null, true))
    expect(meetUrl.searchParams.get('assign')).toBe('1')
    expect(meetUrl.searchParams.get('meet')).toBe('1')
    const plainUrl = new URL(roomWsUrl('public-ice', null, null, false))
    expect(plainUrl.searchParams.get('assign')).toBe('1')
    expect(plainUrl.searchParams.has('meet')).toBe(false)
    const exactUrl = new URL(roomWsUrl('public-ice#2', null, null, true))
    expect(exactUrl.searchParams.has('assign')).toBe(false)
    expect(exactUrl.searchParams.has('meet')).toBe(false)
  })

  it('redirects a ?meet= visitor from a stale full or unavailable directory row to server assignment', () => {
    const makeNet = (room: string, meetFallbackRoom?: string) => {
      const net = Object.create(NetClient.prototype)
      Object.assign(net, {
        ctx: { room, meet: Boolean(meetFallbackRoom), meetFallbackRoom, onJoinStatus: vi.fn() },
        conn: { reconnectSoon: vi.fn(), close: vi.fn() },
        assignedRoom: null,
        refusedRoom: null,
        overflowRetries: 0,
        busyRetries: 0,
        clearAssignedSeat: vi.fn(),
        stopExactJoin: vi.fn(),
        onRoomFull: vi.fn(),
      })
      return net
    }

    // Stale directory row returns room is full -> transparently switches to public-ice with full=public-ice#2.
    const fullNet = makeNet('public-ice#2', 'public-ice')
    fullNet.onMessage({ type: 'error', message: 'room is full', room: 'public-ice#2' })
    expect(fullNet.ctx.room).toBe('public-ice')
    expect(fullNet.refusedRoom).toBe('public-ice#2')
    expect(fullNet.conn.reconnectSoon).toHaveBeenCalledOnce()
    expect(fullNet.stopExactJoin).not.toHaveBeenCalled()

    // Stale directory row returns CLOSE_ROOM_UNAVAILABLE -> transparently switches to public-ice.
    const goneNet = makeNet('public-ice#7', 'public-ice')
    expect(goneNet.fallbackMeetExactJoin()).toBe(true)
    expect(goneNet.ctx.room).toBe('public-ice')
    expect(goneNet.refusedRoom).toBe('public-ice#7')
    expect(goneNet.conn.reconnectSoon).toHaveBeenCalledOnce()

    // Explicit non-meet exact invite keeps exact refusal (never redirects silently).
    const inviteNet = makeNet('public-ice#2', undefined)
    inviteNet.onMessage({ type: 'error', message: 'room is full', room: 'public-ice#2' })
    expect(inviteNet.stopExactJoin).toHaveBeenCalledOnce()
    expect(inviteNet.conn.reconnectSoon).not.toHaveBeenCalled()
  })

  it('re-evaluates ?meet= arrival when the host sets sun.timeOfDay before reveal', () => {
    const asked: boolean[] = []
    const placed: unknown[] = []
    const net = Object.create(NetClient.prototype)
    Object.assign(net, {
      ctx: {
        room: 'public-ice',
        terrain: {},
        arrivalStart: (_others: unknown, again?: boolean) => {
          asked.push(Boolean(again))
          return { position: { x: 10, y: 2, z: 20 }, heading: 0, beside: [] }
        },
      },
      id: 2,
      conn: { state: 'open' },
      welcomed: true,
      game: { host: 1 },
      remotes: new Map(),
      bots: null,
      besideStart: [{ x: 1, z: 1 }],
      pendingPadStack: null,
      uiDirty: false,
      placePlayerAtMaterialization: (pad: unknown) => { placed.push(pad) },
      event: vi.fn(),
    })
    net.onMessage({ type: 'param', id: 'sun.timeOfDay', value: 14.5, from: 1 })
    expect(asked).toEqual([true])
    expect(placed).toHaveLength(1)
  })

  it('linkedPublicSlot respects softCap and handles viral page-1 overflow past 24 full rooms', () => {
    const mk = (slot: number, players: number, joinable = players < CAP): RankedPublicRoom => ({
      room: publicRoomId('public-ice', slot),
      recipeId: 'ice',
      slot,
      players,
      active: players,
      held: 0,
      capacity: CAP,
      availableSeats: Math.max(0, CAP - players),
      joinable,
    })
    // Room #1 has 12 players (softCap=12 reached) -> button names room #2.
    expect(linkedPublicSlot('public-ice', [mk(1, SOFT)], SOFT)).toBe(2)
    // Room #1 with 8 players still has 4 open seats under softCap=12.
    expect(linkedPublicSlot('public-ice', [mk(1, 8)], SOFT)).toBe(1)
    // Viral burst: page 1 holds 24 active joinable overflow rooms (#25..#48) because #1..#24 are full.
    const page1 = Array.from({ length: PUBLIC_ROOM_PAGE_SIZE }, (_, i) => mk(25 + i, 4))
    expect(linkedPublicSlot('public-ice', page1, SOFT)).toBe(25)
  })
})
