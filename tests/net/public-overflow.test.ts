/**
 * Public room overflow (server/registry.ts PublicSeats, server/worker.ts assignPublic).
 *
 * Bugs these guard against, on launch day with hundreds of arrivals at once:
 *  - the thirteenth visitor is refused or plays alone while another public room has people;
 *  - simultaneous arrivals are all sent to the last seat, and some are refused;
 *  - a dropped or reloaded player, or everyone after a deploy, is sent to a different room and
 *    loses their place;
 *  - a stranger is assigned into a room someone named "lobby-2" or "public-friends" themselves;
 *  - a client's "that room is full" lingers, or one hostile client empties a room of newcomers;
 *  - a frozen client, or either switch off, behaves differently from before overflow existed;
 *  - a slow or failing registry sends a crowd at a full room.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ASSIGN_PATIENCE_MS, ASSIGN_TTL_MS, FLAG_TRUST_MS, FULL_HINT_MS, FULL_HINT_SLACK, HELD_TTL_MS, isAnyPublicRoom,
  isPublicBase, isPublicRoom, MAX_PUBLIC_ROOMS, OFF_CACHE_MS, PUBLIC_ROOM_HEADER, publicRooms, RESERVE_MS, RoomRegistry,
} from '../../server/registry'
import { roomName } from '../../server/util'
import { roomTag } from '../../server/log'
import * as entry from '../../server/worker'
import worker, { forgetOverflowCache, RoomDO, roomNameFor } from '../../server/worker'
import { CLOSE_BUSY, CLOSE_ROOM_UNAVAILABLE, MAX_ROOM_PLAYERS, PROTOCOL_VERSION } from '../../shared/protocol'
import { Room } from '../../server/room'

const CAP = MAX_ROOM_PLAYERS

describe('public seat assignment', () => {
  it('fills the public room first, then sends the next arrival to the second public room', () => {
    const r = new RoomRegistry()
    const got = Array.from({ length: CAP + 1 }, (_, i) => r.assign({ cap: CAP }, 1000 + i))
    expect(got.slice(0, CAP).every((room) => room === 'lobby')).toBe(true)
    expect(got[CAP]).toBe('lobby#2')
  })

  it('never seats more than the cap in a room, and seats everyone, for 50 arrivals in ten seconds', () => {
    const r = new RoomRegistry()
    const rooms = new Map<string, number>()
    const reports: { at: number; room: string }[] = []
    let refused = 0
    for (let i = 0; i < 50; i++) {
      const now = i * 200
      for (const due of reports.filter((x) => x.at <= now)) r.report(due.room, rooms.get(due.room)!, due.at)
      reports.splice(0, reports.length, ...reports.filter((x) => x.at > now))
      const seat = r.assign({ cap: CAP }, now)
      if (!seat) { refused++; continue }
      const n = rooms.get(seat) ?? 0
      if (n >= CAP) { refused++; continue }
      rooms.set(seat, n + 1)
      reports.push({ at: now + 150 + (i % 7) * 100, room: seat })
    }
    expect(refused).toBe(0)
    expect(Math.max(...rooms.values())).toBeLessThanOrEqual(CAP)
    expect([...rooms.values()].reduce((a, b) => a + b, 0)).toBe(50)
    expect(Math.min(...rooms.values())).toBeGreaterThan(1)
  })

  it('counts held places as taken seats while they can still be held', () => {
    const r = new RoomRegistry()
    r.report('lobby', CAP - 2, 0, null, undefined, 2)
    expect(r.assign({ cap: CAP }, 1)).toBe('lobby#2')
    // Holds run out while the room hibernates and it never reports again: not held forever.
    r.report('lobby', 0, 10, null, undefined, CAP)
    expect(r.assign({ cap: CAP }, 10 + HELD_TTL_MS - 1)).toBe('lobby#2')
    expect(r.assign({ cap: CAP }, 10 + HELD_TTL_MS)).toBe('lobby')
  })

  it("a rise in a room's report uses up its reservations, so seats are not counted twice", () => {
    const r = new RoomRegistry()
    for (let i = 0; i < 4; i++) expect(r.assign({ cap: CAP }, 0)).toBe('lobby')
    r.report('lobby', 4, 100)
    const left = CAP - 4
    const next = Array.from({ length: left + 1 }, () => r.assign({ cap: CAP }, 200))
    expect(next.filter((x) => x === 'lobby')).toHaveLength(left)
    expect(next[left]).toBe('lobby#2')
  })

  it('lets a reservation lapse after RESERVE_MS when its arrival never turns up', () => {
    const r = new RoomRegistry()
    r.report('lobby', CAP - 1, 0)
    expect(r.assign({ cap: CAP }, 0)).toBe('lobby')
    expect(r.assign({ cap: CAP }, 1)).toBe('lobby#2')
    r.report('lobby', CAP - 1, RESERVE_MS - 1)
    expect(r.assign({ cap: CAP }, RESERVE_MS + 1)).toBe('lobby')
  })

  it('sends a returning player back to their room: the room, not the registry, decides', () => {
    const r = new RoomRegistry()
    r.report('lobby', 3, 0)
    r.report('lobby#2', 10, 0)
    expect(r.assign({ cap: CAP, prefer: 'lobby#2' }, 1)).toBe('lobby#2')
    r.report('lobby#2', CAP, 2)
    expect(r.assign({ cap: CAP, prefer: 'lobby#2' }, 3)).toBe('lobby#2')
    expect(r.assign({ cap: CAP, full: 'lobby#2' }, 4)).toBe('lobby')
  })

  it('sends a returning player back to their room after a restart of every object', () => {
    const before = new RoomRegistry()
    before.report('lobby', CAP, 0)
    before.report('lobby#2', CAP, 0)
    const after = new RoomRegistry(before.save())
    expect(after.assign({ cap: CAP, prefer: 'lobby#2' }, 1000)).toBe('lobby#2')
    expect(after.assign({ cap: CAP, prefer: 'lobby' }, 1001)).toBe('lobby')
  })

  it('ignores a prefer or full that is not a public room', () => {
    for (const name of ['secret-room', 'lobby-2', 'lobby#1', 'lobby#1025', 'lobby#02', '../lobby', '']) {
      const r = new RoomRegistry()
      expect(r.assign({ cap: CAP, prefer: name }, 0)).toBe('lobby')
      expect(r.assign({ cap: CAP, full: name }, 0)).toBe('lobby')
    }
  })

  it('believes a refusal briefly, only for the room it names, and a report overrides it', () => {
    const r = new RoomRegistry()
    r.report('lobby', CAP - FULL_HINT_SLACK, 0)
    expect(r.assign({ cap: CAP, full: 'lobby' }, 1)).toBe('lobby#2')
    expect(r.assign({ cap: CAP }, 2)).toBe('lobby#2')
    expect(r.assign({ cap: CAP }, 1 + FULL_HINT_MS)).toBe('lobby')
    expect(r.assign({ cap: CAP, full: 'lobby' }, 10)).toBe('lobby#2')
    r.report('lobby', CAP - FULL_HINT_SLACK, 11)
    expect(r.assign({ cap: CAP }, 12)).toBe('lobby')
  })

  it('a hostile hint cannot empty a room that is far from full', () => {
    const r = new RoomRegistry()
    r.report('lobby', 3, 0)
    expect(r.assign({ cap: CAP, full: 'lobby' }, 1)).toBe('lobby#2')
    expect(r.assign({ cap: CAP }, 2)).toBe('lobby')
    expect(r.assign({ cap: CAP, full: 'lobby#3' }, 3)).toBe('lobby')
  })

  it('does not trust counts older than the presence TTL (a room reset by a deploy)', () => {
    const r = new RoomRegistry()
    r.report('lobby', CAP, 0)
    expect(r.assign({ cap: CAP }, ASSIGN_TTL_MS - 1)).toBe('lobby#2')
    expect(r.assign({ cap: CAP }, ASSIGN_TTL_MS)).toBe('lobby')
  })

  it('reports no seat when every public room is full', () => {
    const r = new RoomRegistry()
    for (const room of publicRooms()) r.report(room, CAP, 0)
    expect(r.assign({ cap: CAP }, 1)).toBeNull()
    expect(publicRooms()).toHaveLength(MAX_PUBLIC_ROOMS)
    expect(publicRooms().every((room) => isPublicRoom(room))).toBe(true)
  })

  it('assigns 10,000 simultaneous arrivals to one biome without overbooking', () => {
    const r = new RoomRegistry()
    const base = 'public-alpine'
    const counts = new Map<string, number>()
    for (let i = 0; i < 10_000; i++) {
      const seat = r.assign({ base, cap: CAP }, 100)
      if (!seat) throw new Error(`No seat for arrival ${i}`)
      counts.set(seat, (counts.get(seat) ?? 0) + 1)
    }
    expect(counts.size).toBe(Math.ceil(10_000 / CAP))
    expect(Math.max(...counts.values())).toBe(CAP)
    expect(r.assign({ base: 'public-desert', cap: CAP }, 100)).toBe('public-desert')
    // A cached full block must reopen at expiry even without a new room report.
    expect(r.assign({ base, cap: CAP }, 100 + RESERVE_MS)).toBe(base)
  })

  it('keeps held-only rooms for seating but counts nobody playing in them', () => {
    const r = new RoomRegistry()
    r.report('lobby', 0, 0, 'alpine', undefined, 3)
    r.report('lobby#2', 2, 0, 'alpine')
    expect(r.totals(1)).toEqual({ rooms: 1, players: 2 })
    expect(r.presence(1).byRecipe).toEqual([{ recipeId: 'alpine', rooms: 1, players: 2, active: 2, oldestReportAt: 0 }])
    expect(new RoomRegistry(r.save()).totals(1)).toEqual({ rooms: 1, players: 2 })
    r.report('lobby', 0, 2, 'alpine', undefined, 0)
    expect(Object.keys(r.save())).toEqual(['lobby#2'])
  })

  it('an overflow room names itself when it refuses; every other refusal is unchanged on the wire', () => {
    const refusal = (name: string): string => {
      const room = new Room(name, { maxPlayers: 1 })
      const hello = (n: string) => JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, alpineRelief4: true, modes: 2, name: n, params: {} })
      const first = { send() {}, close() {} }
      room.connect(first); room.receive(first, hello('A'))
      const sent: string[] = []
      const second = { send: (d: string | Uint8Array) => { if (typeof d === 'string') sent.push(d) }, close() {} }
      room.connect(second); room.receive(second, hello('B'))
      return sent.at(-1)!
    }
    expect(refusal('lobby')).toBe('{"type":"error","message":"room is full"}')
    expect(refusal('lobby-2')).toBe('{"type":"error","message":"room is full"}')
    expect(JSON.parse(refusal('lobby#2'))).toEqual({ type: 'error', message: 'room is full', room: 'lobby#2' })
    expect(JSON.parse(refusal('public-alpine#2'))).toEqual({ type: 'error', message: 'room is full', room: 'public-alpine#2' })
  })

  it('does not recreate a forgotten overflow room for one returning player', () => {
    const r = new RoomRegistry()
    r.report('lobby', 3, 0)
    expect(r.assign({ cap: CAP, prefer: 'lobby#5' }, 1)).toBe('lobby')
  })

  it('does not recreate a room that holds only expired places for a returning player', () => {
    const r = new RoomRegistry()
    r.report('lobby', CAP - 3, 0)
    r.report('lobby#2', 0, 0, null, undefined, 1)
    expect(r.assign({ cap: CAP, prefer: 'lobby#2' }, HELD_TTL_MS - 1)).toBe('lobby#2')
    expect(r.assign({ cap: CAP, prefer: 'lobby#2' }, HELD_TTL_MS)).toBe('lobby')
    expect(r.assign({ cap: CAP, prefer: 'lobby#2', open: false }, HELD_TTL_MS)).toBe('lobby')
  })

  it('switched off, drains: new arrivals go to lobby, returning players keep their overflow room', () => {
    const r = new RoomRegistry()
    r.report('lobby', CAP, 0)
    r.report('lobby#2', 9, 0)
    expect(r.assign({ cap: CAP, open: false }, 1)).toBe('lobby')
    expect(r.assign({ cap: CAP, open: false, prefer: 'lobby#2' }, 2)).toBe('lobby#2')
    expect(r.assign({ cap: CAP, open: false, prefer: 'lobby#3' }, 3)).toBe('lobby')
    const left = CAP - 9
    const next = Array.from({ length: left + 1 }, (_, i) => r.assign({ cap: CAP }, 4 + i))
    expect(next.slice(0, left).every((x) => x === 'lobby#2')).toBe(true)
    expect(next[left]).toBe('lobby#3')
  })

  it('overflow names cannot be typed: no ?room= value becomes one', () => {
    for (const room of publicRooms().slice(1)) {
      expect(room).toContain('#')
      expect(isPublicRoom(roomName(room))).toBe(false)
      expect(roomName(room)).toBe(room.replace('#', '-'))
    }
  })

  it('recognises canonical per-planet public bases and rejects custom private lookalikes', () => {
    expect(isPublicBase('lobby')).toBe(true)
    expect(isPublicBase('public-alpine')).toBe(true)
    expect(isPublicBase('public-friends')).toBe(false)
    expect(isAnyPublicRoom('public-alpine#2')).toBe(true)
    expect(isAnyPublicRoom('public-friends#2')).toBe(false)
  })
})

type Store = Map<string, unknown>
function registryObject(store: Store = new Map()): RoomDO {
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
const report = (registry: RoomDO, room: string, players: number) =>
  registry.fetch(new Request('https://registry/report', { method: 'POST', body: JSON.stringify({ room, players, recipeId: null }) }))

const TOKEN = 'test-switch-token-not-a-real-secret'
function environment(master: string | undefined, registry: { fetch(req: Request): Promise<Response> } = registryObject()) {
  const reached: { room: string; request: Request }[] = []
  let registryCalls = 0
  const env = {
    PUBLIC_OVERFLOW: master,
    OVERFLOW_TOKEN: TOKEN,
    // A deployment that knows its release (#836): without one a public address seats nobody.
    ASSETS: { fetch: async (r: Request) => new URL(r.url).pathname === '/build.json' ? Response.json({ version: 'v26.12.2302' }) : new Response('asset') },
    ROOMS: {
      idFromName: (name: string) => ({ name }),
      get: ({ name }: { name: string }) => ({
        fetch: async (req: Request) => {
          if (name === '#status') { registryCalls++; return registry.fetch(req) }
          reached.push({ room: name, request: req })
          return new Response('room')
        },
      }),
    },
  }
  return { env, reached, calls: () => registryCalls }
}
const join = (query: string, headers: Record<string, string> = {}) =>
  new Request(`https://mira.cc/ws?${query}&rel=26.12.2302`, { headers: { Upgrade: 'websocket', ...headers } })
const flip = (env: object, on: boolean, token = TOKEN) =>
  worker.fetch(new Request('https://mira.cc/overflow', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ on }) }), env as never)

function stubSockets() {
  const closed: { code: number; sent: string[] }[] = []
  class Pair {
    0 = {}
    1: { accept(): void; send(s: string): void; close(code: number): void }
    constructor() {
      const record = { code: 0, sent: [] as string[] }
      closed.push(record)
      this[1] = { accept() {}, send: (s) => { record.sent.push(s) }, close: (code) => { record.code = code } }
    }
  }
  const Real = Response
  class Upgradable extends Real {
    constructor(body?: BodyInit | null, init?: ResponseInit) { super(body, init?.status === 101 ? { ...init, status: 200 } : init) }
  }
  vi.stubGlobal('WebSocketPair', Pair)
  vi.stubGlobal('Response', Upgradable)
  return closed
}

describe('public overflow in the Worker', () => {
  beforeEach(() => forgetOverflowCache())
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('exports only what workerd accepts from an entry module (handlers, classes, functions)', () => {
    for (const [name, value] of Object.entries(entry)) {
      if (name !== 'default') expect([name, typeof value]).toEqual([name, 'function'])
    }
  })

  it('master switch off: the request reaches lobby untouched and the registry is never asked', async () => {
    for (const master of [undefined, 'off', 'on']) {
      const { env, reached, calls } = environment(master)
      const req = join('room=lobby&assign=1')
      await worker.fetch(req, env as never)
      expect(reached).toHaveLength(1)
      expect(reached[0].room).toBe('lobby')
      expect(reached[0].request.url).toBe(req.url)
      expect(reached[0].request.headers.has(PUBLIC_ROOM_HEADER)).toBe(false)
      expect(calls()).toBe(0)
    }
  })

  it('runtime flag starts ON by default on cold boot, and once killed off caches off for OFF_CACHE_MS', async () => {
    const { env, reached, calls } = environment('runtime')
    for (let i = 0; i <= CAP; i++) await worker.fetch(join('room=lobby&assign=1'), env as never)
    expect(reached.slice(0, CAP).every((r) => r.room === 'lobby' && !r.request.headers.has(PUBLIC_ROOM_HEADER))).toBe(true)
    expect(reached[CAP].room).toBe('lobby#2')
    expect(calls()).toBe(CAP + 1)
    // Emergency kill switch turns overflow off and lets the isolate skip asking for OFF_CACHE_MS.
    const offEnv = environment('runtime', registryObject(new Map<string, unknown>([['overflow', false]])))
    forgetOverflowCache()
    const first = join('room=lobby&assign=1')
    await worker.fetch(first, offEnv.env as never)
    expect(offEnv.reached[0].room).toBe('lobby')
    expect(offEnv.reached[0].request.url).toBe(first.url)
    expect(offEnv.reached[0].request.headers.has(PUBLIC_ROOM_HEADER)).toBe(false)
    expect(offEnv.calls()).toBe(1)
    for (let i = 0; i < 20; i++) await worker.fetch(join('room=lobby&assign=1'), offEnv.env as never)
    expect(offEnv.calls()).toBe(1)
    expect(offEnv.reached.every((r) => r.room === 'lobby' && !r.request.headers.has(PUBLIC_ROOM_HEADER))).toBe(true)
    expect(OFF_CACHE_MS).toBeGreaterThan(0)
  })

  it('the switch needs the secret, and with it on the thirteenth arrival goes to the second public room', async () => {
    const { env, reached } = environment('runtime')
    expect((await flip(env, true, 'wrong')).status).toBe(404)
    expect((await worker.fetch(new Request('https://mira.cc/overflow'), env as never)).status).toBe(404)
    expect(await (await flip(env, true)).json()).toEqual({ master: true, on: true })
    for (let i = 0; i <= CAP; i++) await worker.fetch(join('room=lobby&assign=1'), env as never)
    expect(reached.slice(0, CAP).every((r) => r.room === 'lobby' && !r.request.headers.has(PUBLIC_ROOM_HEADER))).toBe(true)
    const last = reached[CAP]
    expect(last.room).toBe('lobby#2')
    expect(roomNameFor(last.request)).toBe('lobby#2')
    expect(last.request.headers.get('Upgrade')).toBe('websocket')
    await flip(env, false)
    await worker.fetch(join('room=lobby&assign=1'), env as never)
    expect(reached.at(-1)!.room).toBe('lobby')
  })

  it('overflows canonical per-planet public rooms separately and rejects cross-planet prefer', async () => {
    const { env, reached } = environment('runtime')
    await flip(env, true)
    for (let i = 0; i <= CAP; i++) await worker.fetch(join('room=public-alpine&assign=1'), env as never)
    expect(reached.slice(0, CAP).every((r) => r.room === 'public-alpine' && !r.request.headers.has(PUBLIC_ROOM_HEADER))).toBe(true)
    const last = reached[CAP]
    expect(last.room).toBe('public-alpine#2')
    expect(roomNameFor(last.request)).toBe('public-alpine#2')
    // Cross-planet prefer ('lobby#2') must not pull an alpine arrival off alpine.
    await worker.fetch(join('room=public-alpine&assign=1&prefer=lobby%232'), env as never)
    expect(reached.at(-1)!.room).toBe('public-alpine#2')
    // A custom private room starting with 'public-' is not treated as a canonical public base.
    await worker.fetch(join('room=public-friends&assign=1'), env as never)
    expect(reached.at(-1)!.room).toBe('public-friends')
  })

  it("a frozen client (no assign) gets today's behaviour with overflow on", async () => {
    const { env, reached } = environment('runtime')
    await flip(env, true)
    for (let i = 0; i <= CAP; i++) await worker.fetch(join('room=lobby'), env as never)
    expect(reached.every((r) => r.room === 'lobby')).toBe(true)
  })

  it('a room someone named lobby-2 is never assigned into, and stays theirs', async () => {
    const { env, reached } = environment('runtime')
    await flip(env, true)
    await worker.fetch(join('room=lobby-2'), env as never)
    for (let i = 0; i <= CAP; i++) await worker.fetch(join('room=lobby&assign=1'), env as never)
    expect(reached.at(-1)!.room).toBe('lobby#2')
    expect(reached.filter((r) => r.room === 'lobby-2')).toHaveLength(1)
    for (const query of ['room=lobby-2', 'room=lobby-2&assign=1&prefer=lobby%232', 'room=lobby%232']) {
      await worker.fetch(join(query, { [PUBLIC_ROOM_HEADER]: 'lobby#2' }), env as never)
      const got = reached.at(-1)!
      expect(got.room).toBe('lobby-2')
      expect(got.request.headers.has(PUBLIC_ROOM_HEADER)).toBe(false)
      expect(roomNameFor(got.request)).toBe('lobby-2')
    }
    await worker.fetch(join('room=lobby', { [PUBLIC_ROOM_HEADER]: 'lobby#3' }), env as never)
    expect(roomNameFor(reached.at(-1)!.request)).toBe('lobby')
  })

  it('a reconnect returns to its room while lobby has seats, and after a restart', async () => {
    const store: Store = new Map<string, unknown>([['overflow', true]])
    const registry = registryObject(store)
    const { env, reached } = environment('runtime', registry)
    await report(registry, 'lobby', 4)
    await report(registry, 'lobby#2', 9)
    await worker.fetch(join('room=lobby&assign=1&prefer=lobby%232'), env as never)
    expect(reached.at(-1)!.room).toBe('lobby#2')
    await report(registry, 'lobby', CAP)
    await report(registry, 'lobby#2', CAP)
    const restarted = environment('runtime', registryObject(store))
    await worker.fetch(join('room=lobby&assign=1&prefer=lobby%232'), restarted.env as never)
    expect(restarted.reached.map((r) => r.room)).toEqual(['lobby#2'])
  })

  it('switched off, the Worker drains: a returning overflow player keeps their room while lobby is full', async () => {
    const store: Store = new Map<string, unknown>([['overflow', false]])
    const registry = registryObject(store)
    const { env, reached, calls } = environment('runtime', registry)
    await report(registry, 'lobby', CAP)
    await report(registry, 'lobby#2', 9)
    await worker.fetch(join('room=lobby&assign=1'), env as never)
    expect(reached.at(-1)!.room).toBe('lobby')
    const asked = calls()
    await worker.fetch(join('room=lobby&assign=1'), env as never)
    expect(calls()).toBe(asked)
    await worker.fetch(join('room=lobby&assign=1&prefer=lobby%232'), env as never)
    expect(calls()).toBe(asked + 1)
    expect(reached.at(-1)!.room).toBe('lobby#2')
  })

  it('fails open to lobby for new players while an unverified return receives busy', async () => {
    const closed = stubSockets()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const down = environment('runtime', { fetch: async () => { throw new Error('registry down') } })
    await worker.fetch(join('room=lobby&assign=1'), down.env as never)
    await worker.fetch(join('room=lobby&assign=1&prefer=lobby%232'), down.env as never)
    expect(down.reached.map((r) => r.room)).toEqual(['lobby'])
    expect(closed[0].code).toBe(CLOSE_BUSY)
  })

  it('routes exact public invites with assignment disabled and refuses empty or invalid destinations', async () => {
    const closed = stubSockets()
    const registry = registryObject()
    await report(registry, 'public-alpine#834', 1)
    const { env, reached } = environment('off', registry)
    await worker.fetch(join('room=public-alpine%231&assign=1'), env as never)
    await worker.fetch(join('room=public-alpine%23834&assign=1&prefer=public-alpine%232'), env as never)
    await worker.fetch(join('room=public-alpine%23835'), env as never)
    await worker.fetch(join('room=public-alpine%2302'), env as never)
    expect(reached.map(r => r.room)).toEqual(['public-alpine', 'public-alpine#834'])
    expect(closed.map(c => c.code)).toEqual([CLOSE_ROOM_UNAVAILABLE, CLOSE_ROOM_UNAVAILABLE])
  })

  it('distinguishes identical refusals with the room tag and both releases, without recording request text', async () => {
    const closed = stubSockets()
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {})
    const registry = registryObject()
    const { env } = environment('off', registry)
    const made = 'public-alpine#1025~3dc0856d-e59d-4239-83c5-db296a418104'
    const invalid = 'public-alpine#typed-address'
    const idle = 'public-alpine#835'
    const query = (name: string) => `room=${encodeURIComponent(name)}&claim=private-proof`
    await worker.fetch(join(query(invalid) + '&rel=private-value'), env as never)
    await worker.fetch(join(query(made) + '&rel=v26.12.2201'), env as never)
    await worker.fetch(join(query(idle)), env as never)
    await registry.fetch(join(query(made), { [PUBLIC_ROOM_HEADER]: made }))
    const refused = logs.mock.calls.map(([line]) => JSON.parse(line)).filter(row => row.event === 'room_refused')
    const expected = (room: string, reason: string, clientRelease = '26.12.2302') => ({
      event: 'room_refused', room: roomTag(room), code: CLOSE_ROOM_UNAVAILABLE, reason, clientRelease, serverRelease: '26.12.2302',
    })
    expect(refused).toEqual([
      expected(invalid, 'invalid_exact_address', '0.0.0'),
      expected(made, 'created_world_not_found', '26.12.2201'),
      expected(idle, 'numbered_room_inactive'),
      expected(made, 'invalid_world_authorization'),
    ])
    expect(closed.map(c => c.code)).toEqual(refused.map(r => r.code))
  })

  it('refuses an exact overflow hello if the last player left in the meantime', () => {
    const room = new Room('public-alpine#834')
    const hello = JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, alpineRelief4: true, modes: 2, name: 'Driver', params: {} })
    const host = { send() {}, close() {} }
    let code = 0
    const invitee = { send() {}, close(closed: number) { code = closed } }
    room.connect(host)
    room.receive(host, hello)
    room.connect(invitee)
    room.receive(host, JSON.stringify({ type: 'leave' }))
    room.receive(invitee, hello, true)
    expect(code).toBe(CLOSE_ROOM_UNAVAILABLE)
    expect(room.playerCount).toBe(0)
  })

  it('lists and searches only active public slots, including after a registry wake', async () => {
    const store: Store = new Map()
    const registry = registryObject(store)
    for (let slot = 2; slot < 33; slot++) await report(registry, `public-alpine#${slot}`, 1)
    await report(registry, 'public-alpine', 1)
    await report(registry, 'public-alpine-35', 12)
    await report(registry, 'public-kalraith', 12)
    await report(registry, 'public-alpine#33', 0)
    const { env } = environment('runtime', registryObject(store))
    const directory = async (query = '') =>
      (await worker.fetch(new Request(`https://mira.cc/public-rooms${query}`), env as never)).json()
    const summary = await directory() as { byRecipe: { total: number; sample: { slot: number }[] }[] }
    expect(summary.byRecipe.map(row => [row.total, row.sample.map(room => room.slot)])).toEqual([[32, [1, 2, 3]]])
    const first = await directory('?recipe=alpine') as { next: number; rows: unknown[] }
    expect(first.rows).toHaveLength(24)
    expect(first.next).toBe(24)
    const rest = await directory('?recipe=alpine&after=24') as { next: number | null; rows: { slot: number }[] }
    expect(rest.rows.map(row => row.slot)).toEqual([25, 26, 27, 28, 29, 30, 31, 32])
    expect(rest.next).toBeNull()
    const search = await directory('?recipe=alpine&q=alw') as { rows: { slot: number }[] }
    expect(search.rows.map(row => row.slot)).toEqual([32])
    const availability = '?recipe=alpine&order=availability&room=public-alpine%231&room=public-alpine%2333'
    const batch = await worker.fetch(new Request(`https://mira.cc/public-rooms${availability}`), env as never)
    expect(batch.status).toBe(200)
    expect(batch.headers.get('cache-control')).toBe('no-store')
    expect(await batch.json()).toMatchObject({
      kind: 'availability', addresses: ['public-alpine#1', 'public-alpine#33'], rows: [{ room: 'public-alpine', players: 1 }],
    })
    const foreign = new Request('https://mira.cc/public-rooms?recipe=alpine&order=availability&room=public-desert%231')
    expect((await worker.fetch(foreign, env as never)).status).toBe(400)
  })

  it('loads a legacy snapshot and keeps a departure removed across registry wakes', async () => {
    const store: Store = new Map([['counts', { 'public-alpine#3': { at: Date.now(), players: 2 } }]])
    const registry = registryObject(store)
    const query = new Request('https://registry/public-rooms?recipe=alpine&slot=3')
    const before = await (await registry.fetch(query)).json() as { rows: { players: number }[] }
    expect(before.rows.map(row => row.players)).toEqual([2])
    await report(registry, 'public-alpine#3', 0)
    const after = await (await registryObject(store).fetch(query)).json() as { rows: unknown[] }
    expect(after.rows).toEqual([])
  })

  it('a retry naming its room as full is not sent back there when the registry fails', async () => {
    const closed = stubSockets()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const down = environment('runtime', { fetch: async () => { throw new Error('registry down') } })
    await worker.fetch(join('room=lobby&assign=1&prefer=lobby%232&full=lobby%232'), down.env as never)
    expect(down.reached.map((r) => r.room)).toEqual(['lobby'])
    await worker.fetch(join('room=lobby&assign=1&full=lobby'), down.env as never)
    expect(down.reached).toHaveLength(1)
    expect(closed[0].code).toBe(CLOSE_BUSY)
  })

  it('closes a new client as busy (to retry once) when overflow is on and the registry fails', async () => {
    const closed = stubSockets()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const real = registryObject(new Map<string, unknown>([['overflow', true]]))
    let mode: 'real' | 'slow' | 'failing' | 'nonsense' = 'real'
    const { env, reached } = environment('runtime', {
      fetch: (req) => mode === 'real' ? real.fetch(req)
        : mode === 'slow' ? new Promise<Response>(() => {})
        : mode === 'failing' ? Promise.reject(new Error('registry down'))
        : Promise.resolve(new Response('../etc', { headers: { 'x-overflow': 'on' } })),
    })
    await worker.fetch(join('room=lobby&assign=1'), env as never)
    expect(reached.map((r) => r.room)).toEqual(['lobby'])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    mode = 'slow'
    const pending = worker.fetch(join('room=lobby&assign=1'), env as never)
    await vi.advanceTimersByTimeAsync(ASSIGN_PATIENCE_MS)
    await pending
    vi.useRealTimers()
    mode = 'failing'
    await worker.fetch(join('room=lobby&assign=1'), env as never)
    mode = 'nonsense'
    await worker.fetch(join('room=lobby&assign=1'), env as never)
    expect(reached).toHaveLength(1)
    expect(closed.map((c) => c.code)).toEqual([CLOSE_BUSY, CLOSE_BUSY, CLOSE_BUSY])
    expect(closed.every((c) => JSON.parse(c.sent[0]).type === 'error')).toBe(true)
    expect(FLAG_TRUST_MS).toBeGreaterThan(ASSIGN_PATIENCE_MS)
  })

  it('uses a valid seat that arrives after the patience period (a late timer), and logs it as late', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line) })
    const real = registryObject(new Map<string, unknown>([['overflow', true]]))
    let clock = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    let slow = false
    const { env, reached } = environment('runtime', {
      fetch: async (req) => { if (slow) clock += 1700; return real.fetch(req) },
    })
    for (let i = 0; i < CAP; i++) await worker.fetch(join('room=lobby&assign=1'), env as never)
    slow = true
    await worker.fetch(join('room=lobby&assign=1'), env as never)
    expect(reached.map((r) => r.room).at(-1)).toBe('lobby#2')
    expect(reached).toHaveLength(CAP + 1)
    expect(lines.filter((l) => l.includes('"assign_slow"') && l.includes('"outcome":"late"'))).toHaveLength(1)
  })
})
