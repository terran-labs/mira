/**
 * Players today across Mira's public hosts (#759). Bugs these catch: the same browser counted twice
 * across mira.cc and beta.mira.cc; a client able to write a digest or a raw cookie reaching a room;
 * a late-joining host extending visits that had already ended; a counter outage shown as a smaller
 * day count; automated pages, paused players or a second tab counted as more players; a woken room
 * forgetting who a socket was; and a cookie kept far longer than the day it serves.
 */
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOBBY_POPULATION_DAY_MS, type PopulationSql } from '../../server/lobbyPopulation'
import {
  COOKIE_MAX_AGE_S, MAX_REPORT_KEYS, PLAYERS_TODAY_DAY_MS, PLAYERS_TODAY_FRESH_MS, PLAYERS_TODAY_HEADER,
  PLAYERS_TODAY_PRESENCE_WAIT_MS, PLAYERS_TODAY_PUSH_MS, PLAYERS_TODAY_READ_MS,
  PlayersTodayDO, PlayersTodayStore, SharedPlayersToday, newPlayerId, playerCookie, playersTodayDigest, readPlayerId,
} from '../../server/playersToday'
import { Room, type Peer } from '../../server/room'
import worker, { RoomDO, withPlayerCookie } from '../../server/worker'
import { sha256Hex } from '../../server/log'
import { readLobbyPopulation } from '../../shared/lobbyPopulation'
import { encodeState, PROTOCOL_VERSION } from '../../shared/protocol'
import { lobbyTotalsText } from '../../src/ui/galaxy/LobbyTotals'
import { emptyInputLike } from './helpers'

const sqlOf = (database: DatabaseSync): PopulationSql => ({
  exec<T extends Record<string, string | number>>(query: string, ...bindings: (string | number)[]): Iterable<T> {
    return database.prepare(query).all(...bindings) as T[]
  },
})
const digest = (n: number) => playersTodayDigest(n.toString(16).padStart(32, '0'))

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('the Players today cookie', () => {
  const id = 'ab'.repeat(16)

  it('is shared by mira.cc and its subdomains, host-only elsewhere, and lasts the day it serves', () => {
    for (const host of ['https://mira.cc/', 'https://beta.mira.cc/']) {
      const c = playerCookie(id, new URL(host))
      expect(c).toContain('Domain=mira.cc')
      expect(c).toContain('Secure')
      expect(c).toContain('HttpOnly')
      expect(c).toContain('SameSite=Lax')
      expect(c).toContain(`Max-Age=${COOKIE_MAX_AGE_S}`)
    }
    // The day plus an hour, never a long-lived tracker.
    expect(COOKIE_MAX_AGE_S).toBeLessThanOrEqual(PLAYERS_TODAY_DAY_MS / 1000 + 3600)
    for (const host of ['https://syn3h-staging.example.workers.dev/', 'http://localhost:5173/', 'https://notmira.cc/']) {
      expect(playerCookie(id, new URL(host))).not.toContain('Domain=')
    }
    expect(playerCookie(id, new URL('http://beta.mira.test/'), 'mira.test')).toContain('Domain=mira.test')
    expect(playerCookie(id, new URL('http://beta.mira.test/'), 'mira.test')).not.toContain('Secure')
  })

  it('reads only a well-formed id', () => {
    expect(readPlayerId(`a=1; mira_pt=${id}; b=2`)).toBe(id)
    expect(readPlayerId('mira_pt=../../etc')).toBeNull()
    expect(readPlayerId(`mira_pt=${id.toUpperCase()}`)).toBeNull()
    expect(readPlayerId(null)).toBeNull()
    expect(newPlayerId()).toMatch(/^[0-9a-f]{32}$/)
    expect(newPlayerId()).not.toBe(newPlayerId())
  })

  it('is set on a first page load and refreshed with the same id on the next, and on nothing else', () => {
    const env = {} as never
    const html = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html; charset=utf-8' } })
    const first = withPlayerCookie(new Request('https://mira.cc/'), new URL('https://mira.cc/'), env, html())
    const set = first.headers.get('set-cookie') ?? ''
    const minted = /mira_pt=([0-9a-f]{32})/.exec(set)?.[1]
    expect(minted).toMatch(/^[0-9a-f]{32}$/)
    const again = withPlayerCookie(new Request('https://beta.mira.cc/', { headers: { cookie: `mira_pt=${minted}` } }), new URL('https://beta.mira.cc/'), env, html())
    expect(again.headers.get('set-cookie')).toContain(`mira_pt=${minted}`)
    const asset = withPlayerCookie(new Request('https://mira.cc/app.js'), new URL('https://mira.cc/app.js'), env, new Response('x', { headers: { 'content-type': 'text/javascript' } }))
    expect(asset.headers.get('set-cookie')).toBeNull()
    const status = withPlayerCookie(new Request('https://mira.cc/presence'), new URL('https://mira.cc/presence'), env, Response.json({}))
    expect(status.headers.get('set-cookie')).toBeNull()
    // A frozen version's page is an entry page too: a first visit through it gets its id there.
    const frozen = withPlayerCookie(new Request('https://mira.cc/v/26.12.1601/'), new URL('https://mira.cc/v/26.12.1601/'), env, html())
    expect(frozen.headers.get('set-cookie')).toMatch(/mira_pt=[0-9a-f]{32}/)
  })

  it('never makes an id on a room connection that arrived without one', () => {
    // A cookie made here would not be the key this connection is counted by, and a browser that
    // cannot keep cookies would get a new one each time. The 101 is a stand-in: Node cannot build one.
    const upgrade = { status: 101, headers: new Headers(), webSocket: {} } as unknown as Response
    expect(withPlayerCookie(new Request('https://mira.cc/ws'), new URL('https://mira.cc/ws'), {} as never, upgrade)).toBe(upgrade)
  })
})

describe('the room connection carries only the Worker\'s digest', () => {
  async function forwarded(headers: Record<string, string>) {
    let seen: Request | null = null
    const env = {
      ROOMS: { idFromName: (n: string) => n, get: () => ({ fetch: async (r: Request) => { seen = r; return new Response(null, { status: 204 }) } }) },
      ASSETS: { fetch: async (r: Request) => new URL(r.url).pathname === '/build.json' ? Response.json({ version: 'v26.12.2302' }) : new Response('') },
    }
    await worker.fetch(new Request('https://mira.cc/ws?room=private-test-room&rel=26.12.2302', { headers: { upgrade: 'websocket', ...headers } }), env as never)
    return seen as Request | null
  }

  it('strips the raw cookie and a client-written digest, and adds the digest of a valid cookie', async () => {
    const id = 'cd'.repeat(16)
    const withCookie = await forwarded({ cookie: `other=1; mira_pt=${id}`, [PLAYERS_TODAY_HEADER]: 'f'.repeat(64) })
    expect(withCookie?.headers.get('cookie')).toBeNull()
    expect(withCookie?.headers.get(PLAYERS_TODAY_HEADER)).toBe(playersTodayDigest(id))
    const forged = await forwarded({ [PLAYERS_TODAY_HEADER]: 'f'.repeat(64) })
    expect(forged?.headers.get(PLAYERS_TODAY_HEADER)).toBeNull()
  })
})

describe('a room\'s players for the count', () => {
  const peer = (): Peer => ({ send() {}, close() {} })
  const hello = (name: string, extra: object = {}) =>
    JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, ...extra })
  const state = (paused: boolean) =>
    encodeState({ id: 0, t: 1, p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(), paused })
  const join = (room: Room, name: string, key?: string, extra?: object) => {
    const p = peer()
    room.connect(p)
    room.setPlayersTodayKey(p, key)
    room.receive(p, hello(name, extra))
    return p
  }

  it('keeps one stable key for a browser without the cookie across repeated connections', () => {
    const aid = '12'.repeat(16)
    const keys = new Set<string>()
    const room = new Room('no-cookie')
    for (let visit = 0; visit < 3; visit++) {
      const p = join(room, 'C', undefined, { aid })
      keys.add(room.presence(true).populationKeys![0])
      room.disconnect(p)
    }
    expect([...keys]).toEqual([sha256Hex(`lobby-browser:${aid}`)])
  })

  it('keys a browser by its digest, so two tabs are one player, and keeps the old key without one', () => {
    const room = new Room('count')
    const aid = 'ef'.repeat(16)
    join(room, 'A', digest(1), { aid })
    join(room, 'A2', digest(1))
    join(room, 'B', undefined, { aid })
    const keys = room.presence(true).populationKeys
    expect(keys).toEqual([digest(1), sha256Hex(`lobby-browser:${aid}`)].sort())
    expect(room.presence(true).active).toBe(3)
  })

  it('leaves out automated pages and paused players, from the live and daily keys alike', () => {
    const room = new Room('count')
    join(room, 'Human', digest(1))
    join(room, 'Robot', digest(2), { auto: 1 })
    const paused = join(room, 'Away', digest(3))
    room.receive(paused, state(true))
    expect(room.presence(true).populationKeys).toEqual([digest(1)])
  })

  it('remembers a woken socket\'s digest and automation from its attachment', () => {
    const room = new Room('wake')
    const a = peer(), b = peer()
    const info = (id: number) => ({ id, name: `P${id}`, slot: id, score: 0, kind: 'buggy' as const, colors: ['#000000', '#ffffff'] as [string, string] })
    room.setPlayersTodayKey(a, digest(7))
    room.adopt(a, info(1), null, false)
    room.setPlayersTodayKey(b, digest(8), true)
    room.adopt(b, info(2), null, false)
    expect(room.presence(true).populationKeys).toEqual([digest(7)])
  })
})

describe('the shared counter', () => {
  it('counts each digest once until its own expiry, clamped to a day, and never extends one', () => {
    const store = new PlayersTodayStore(sqlOf(new DatabaseSync(':memory:')))
    const t = 1_000_000
    store.report([[digest(1), t + 1000], [digest(2), t + 5000]], t)
    // The same browser from the other host, with an earlier expiry: one row, the later expiry kept.
    store.report([[digest(1), t + 500]], t)
    expect(store.count(t)).toBe(2)
    expect(store.count(t + 1000)).toBe(1)
    // Already past, or claiming more than a day: ignored, or held to a day.
    store.report([[digest(3), t - 1]], t)
    store.report([[digest(4), t + 10 * PLAYERS_TODAY_DAY_MS]], t)
    expect(store.count(t + PLAYERS_TODAY_DAY_MS - 1)).toBe(1)
    expect(store.count(t + PLAYERS_TODAY_DAY_MS)).toBe(0)
    expect(store.expire(t + 5000)).toBe(t + PLAYERS_TODAY_DAY_MS)
  })

  it('schedules its cleanup for the earliest stored expiry, however soon', async () => {
    const alarms: number[] = []
    const counter = new PlayersTodayDO({ storage: { sql: sqlOf(new DatabaseSync(':memory:')), setAlarm: async at => { alarms.push(at) }, getAlarm: async () => alarms.at(-1) ?? null } })
    const now = Date.now()
    await counter.fetch(new Request('https://c/report', { method: 'POST', body: JSON.stringify({ entries: [[digest(1), now + PLAYERS_TODAY_DAY_MS - 1000], [digest(2), now + 5 * 60_000]] }) }))
    expect(alarms.at(-1)).toBe(now + 5 * 60_000)
  })

  it('answers only report and count, and refuses malformed reports', async () => {
    const counter = new PlayersTodayDO({ storage: { sql: sqlOf(new DatabaseSync(':memory:')), setAlarm: async () => {}, getAlarm: async () => null } })
    const post = (body: unknown) => counter.fetch(new Request('https://c/report', { method: 'POST', body: JSON.stringify(body) }))
    const now = Date.now()
    expect((await post({ entries: [[digest(1), now + 1000]] })).status).toBe(200)
    expect((await post({ entries: [['not-a-digest', now + 1000]] })).status).toBe(400)
    expect((await post({ keys: [digest(1)] })).status).toBe(400)
    expect((await post({ entries: Array.from({ length: MAX_REPORT_KEYS + 1 }, (_, i) => [digest(i), now + 1000]) })).status).toBe(400)
    expect(await (await counter.fetch(new Request('https://c/count'))).json()).toEqual({ today: 1 })
    expect((await counter.fetch(new Request('https://c/list'))).status).toBe(404)
    expect((await counter.fetch(new Request('https://c/report', { method: 'PUT', body: '{}' }))).status).toBe(404)
  })
})

describe('a registry\'s side of the shared count', () => {
  it('sends a new browser at once, batches renewals, and keeps everything through a failure', async () => {
    const shared = new SharedPlayersToday()
    const sends: ([string, number][] | null)[] = []
    let fail = false
    const send = async (entries: [string, number][] | null) => { sends.push(entries); if (fail) throw new Error('down'); return 5 }
    let now = 1_000_000
    shared.note([[digest(1), now + PLAYERS_TODAY_DAY_MS]], now)
    expect(shared.due(now)).toBe(true)
    await shared.flush(now, send)
    expect(shared.today(now)).toBe(5)
    // A renewal of the same browser waits for the push interval; a new browser goes within a second.
    now += 2000
    shared.note([[digest(1), now + PLAYERS_TODAY_DAY_MS]], now)
    expect(shared.due(now)).toBe(false)
    shared.note([[digest(2), now + PLAYERS_TODAY_DAY_MS]], now)
    expect(shared.due(now)).toBe(true)
    // The counter fails: nothing is lost, the next try waits a full push interval, and once the
    // last total is too old the day's count is not shown at all.
    fail = true
    await shared.flush(now, send)
    expect(shared.due(now + 1500)).toBe(false)
    expect(shared.due(now + PLAYERS_TODAY_PUSH_MS)).toBe(true)
    expect(shared.today(now - 2000 + PLAYERS_TODAY_FRESH_MS)).toBeNull()
    fail = false
    await shared.flush(now + PLAYERS_TODAY_PUSH_MS, send)
    expect(sends.at(-1)?.map(([k]) => k).sort()).toEqual([digest(1), digest(2)].sort())
  })
})

describe('two hosts sharing one counter', () => {
  function counterNamespace() {
    const counter = new PlayersTodayDO({ storage: { sql: sqlOf(new DatabaseSync(':memory:')), setAlarm: async () => {}, getAlarm: async () => null } })
    let down = false
    return {
      setDown(v: boolean) { down = v },
      ns: { idFromName: (n: string) => n, get: () => ({ fetch: async (r: Request) => { if (down) throw new Error('counter down'); return counter.fetch(r) } }) },
    }
  }
  function registry(counter?: { idFromName(n: string): string; get(): { fetch(r: Request): Promise<Response> } }, database = new DatabaseSync(':memory:')) {
    const pending: Promise<unknown>[] = []
    const kv = new Map<string, unknown>()
    const state = {
      id: '#status',
      storage: {
        sql: sqlOf(database), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v) },
        getAlarm: async () => null, setAlarm: async () => {}, deleteAll: async () => {},
        transactionSync<T>(fn: () => T): T { database.exec('BEGIN'); try { const r = fn(); database.exec('COMMIT'); return r } catch (e) { database.exec('ROLLBACK'); throw e } },
      },
      getWebSockets: () => [], blockConcurrencyWhile: async (fn: () => Promise<void>) => fn(), waitUntil: (p: Promise<unknown>) => { pending.push(p) },
    }
    const env = { ROOMS: { idFromName: (n: string) => n }, ...(counter ? { PLAYERS_TODAY: counter } : {}) }
    const reg = new RoomDO(state as never, env as never)
    const settle = async () => { while (pending.length) await pending.shift() }
    return {
      database,
      async report(room: string, keys: string[], active = keys.length) {
        await reg.fetch(new Request('https://registry/report', { method: 'POST', body: JSON.stringify({ room, players: active, active, populationKeys: keys }) }))
        await settle()
      },
      async population() {
        const first = (await (await reg.fetch(new Request('https://registry/presence'))).json()).population
        await settle()
        return first
      },
      settle,
    }
  }

  it('counts the same browser on both hosts once, different browsers apart, and keeps live counts local', async () => {
    let now = Date.UTC(2026, 11, 16, 20)
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const { ns } = counterNamespace()
    const production = registry(ns), beta = registry(ns)
    await production.report('prod-room', [digest(1), digest(2)])
    now += 2000
    await beta.report('beta-room', [digest(1)])
    expect(await beta.population()).toEqual({ online: 1, today: 2 })
    expect(await production.population()).toMatchObject({ online: 2 })
    now += 2000
    await beta.report('beta-room', [digest(1), digest(3)])
    expect(await beta.population()).toEqual({ online: 2, today: 3 })
  })

  it('takes over a host\'s earlier visitors with their own expiries, without extending them', async () => {
    let now = Date.UTC(2026, 11, 16, 20)
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    // Before the shared binding a beta visitor comes and goes.
    const database = new DatabaseSync(':memory:')
    const alone = registry(undefined, database)
    await alone.report('beta-room', [digest(1)])
    await alone.report('beta-room', [])
    expect(await alone.population()).toEqual({ online: 0, today: 1 })
    // Six hours later a lobby read arrives before any room reports on beta.
    const visitAt = now
    now += 6 * 3600_000
    const { ns } = counterNamespace()
    const joined = registry(ns, database)
    expect(await joined.population()).toEqual({ online: 0, today: 1 })
    expect(await registry(ns).population()).toEqual({ online: 0, today: 1 })
    now += 2000
    await joined.report('beta-room', [digest(2)])
    expect(await joined.population()).toEqual({ online: 1, today: 2 })
    // The earlier visitor ends when their own day does, not six hours later.
    now = visitAt + LOBBY_POPULATION_DAY_MS
    now += PLAYERS_TODAY_PUSH_MS
    await joined.report('beta-room', [digest(2)])
    expect(await joined.population()).toEqual({ online: 1, today: 1 })
  })

  it('shows no day count while the counter cannot be reached, never a smaller local one, and keeps the live count', async () => {
    let now = Date.UTC(2026, 11, 16, 20)
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const counter = counterNamespace()
    counter.setDown(true)
    const host = registry(counter.ns)
    await host.report('room', [digest(1), digest(2)])
    expect(await host.population()).toEqual({ online: 2 })
    counter.setDown(false)
    now += PLAYERS_TODAY_PUSH_MS
    await host.population()
    expect(await host.population()).toEqual({ online: 2, today: 2 })
  })

  it('keeps the counts available when a room\'s only active players are bots', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 16, 20))
    const host = registry()
    await host.report('room', [digest(1)])
    // Its person pauses; four bots play on: an explicit empty list, not a missing one.
    await host.report('room', [], 4)
    expect(await host.population()).toEqual({ online: 0, today: 1 })
  })

  it('counts a host\'s own day as before where no counter is bound', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 16, 20))
    const host = registry()
    await host.report('room', [digest(1)])
    expect(await host.population()).toEqual({ online: 1, today: 1 })
  })
})

describe('cold /presence bounded shared counter read (#1314)', () => {
  function controlledRegistry(onFetch: (req: Request) => Promise<Response>) {
    const database = new DatabaseSync(':memory:')
    const pending: Promise<unknown>[] = []
    const kv = new Map<string, unknown>()
    const state = {
      id: '#status',
      storage: {
        sql: sqlOf(database), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v) },
        getAlarm: async () => null, setAlarm: async () => {}, deleteAll: async () => {},
        transactionSync<T>(fn: () => T): T { database.exec('BEGIN'); try { const r = fn(); database.exec('COMMIT'); return r } catch (e) { database.exec('ROLLBACK'); throw e } },
      },
      getWebSockets: () => [], blockConcurrencyWhile: async (fn: () => Promise<void>) => fn(), waitUntil: (p: Promise<unknown>) => { pending.push(p) },
    }
    const env = {
      ROOMS: { idFromName: (n: string) => n },
      PLAYERS_TODAY: { idFromName: (n: string) => n, get: () => ({ fetch: onFetch }) },
    }
    const reg = new RoomDO(state as never, env as never)
    return {
      reg,
      presence: async () => (await (await reg.fetch(new Request('https://registry/presence'))).json()).population,
      settle: async () => { while (pending.length) await pending.shift() },
      close: () => database.close(),
    }
  }

  it('returns today on the very first cold /presence and again immediately after a 3-minute quiet spell', async () => {
    let now = Date.UTC(2026, 11, 25, 21, 56)
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    let count = 11
    let calls = 0
    const host = controlledRegistry(async () => { calls++; return Response.json({ today: count }) })
    try {
      expect(await host.presence()).toEqual({ online: 0, today: 11 })
      expect(calls).toBe(1)

      // After PLAYERS_TODAY_FRESH_MS (3 minutes) of quiet, sharedToday.today(now) expires;
      // the first /presence awaits the fresh count rather than returning a blank day.
      count = 14
      now += PLAYERS_TODAY_FRESH_MS
      expect(await host.presence()).toEqual({ online: 0, today: 14 })
      expect(calls).toBe(2)
    } finally {
      host.close()
    }
  })

  it('coalesces concurrent cold /presence requests onto a single PlayersTodayDO read', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 25, 21, 56))
    let calls = 0
    let markStarted!: () => void
    const started = new Promise<void>(resolve => { markStarted = resolve })
    let release!: (res: Response) => void
    const host = controlledRegistry(() => {
      calls++
      markStarted()
      return new Promise<Response>(resolve => { release = resolve })
    })
    try {
      const first = host.presence()
      const second = host.presence()
      const third = host.presence()
      await started
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(calls).toBe(1)
      release(Response.json({ today: 19 }))
      expect(await Promise.all([first, second, third])).toEqual([
        { online: 0, today: 19 },
        { online: 0, today: 19 },
        { online: 0, today: 19 },
      ])
      expect(calls).toBe(1)
    } finally {
      host.close()
    }
  })

  it('never blocks /report, /assign, or /totals while PlayersTodayDO is pending, and coalesces /presence onto /report\'s in-flight flush', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 25, 21, 56))
    let calls = 0
    let release!: (res: Response) => void
    const host = controlledRegistry(() => {
      calls++
      return new Promise<Response>(resolve => { release = resolve })
    })
    try {
      const reportRes = await host.reg.fetch(new Request('https://registry/report', {
        method: 'POST', body: JSON.stringify({ room: 'world', players: 1, active: 1, populationKeys: [digest(1)] }),
      }))
      expect(reportRes.status).toBe(204)
      expect(calls).toBe(1)

      // /totals and /assign also return immediately while PlayersTodayDO is stalled.
      const totalsRes = await host.reg.fetch(new Request('https://registry/totals'))
      expect(totalsRes.status).toBe(200)
      const assignRes = await host.reg.fetch(new Request('https://registry/assign', {
        method: 'POST', body: JSON.stringify({ base: 'alpine' }),
      }))
      expect(assignRes.status).toBe(200)

      // A cold /presence arriving now joins /report's in-flight flush without a second RPC.
      const presencePromise = host.presence()
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(calls).toBe(1)
      release(Response.json({ today: 8 }))
      expect(await presencePromise).toEqual({ online: 1, today: 8 })
      expect(calls).toBe(1)
    } finally {
      host.close()
    }
  })

  it('does not delay warm /presence requests when a background refresh is due', async () => {
    let now = Date.UTC(2026, 11, 25, 21, 56)
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    let calls = 0
    let releaseRefresh!: (res: Response) => void
    const host = controlledRegistry(() => {
      calls++
      if (calls === 1) return Promise.resolve(Response.json({ today: 11 }))
      return new Promise<Response>(resolve => { releaseRefresh = resolve })
    })
    try {
      expect(await host.presence()).toEqual({ online: 0, today: 11 })
      // Past PLAYERS_TODAY_READ_MS (20s) but inside PLAYERS_TODAY_FRESH_MS (3m):
      // returns cached 11 immediately while refreshing in the background.
      now += PLAYERS_TODAY_READ_MS
      expect(await host.presence()).toEqual({ online: 0, today: 11 })
      expect(calls).toBe(2)
      releaseRefresh(Response.json({ today: 12 }))
      await host.settle()
      expect(await host.presence()).toEqual({ online: 0, today: 12 })
    } finally {
      host.close()
    }
  })

  it('bounds cold /presence wait to PLAYERS_TODAY_PRESENCE_WAIT_MS and lets the background read finish warming the cache', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.UTC(2026, 11, 25, 21, 56))
    let markStarted!: () => void
    const started = new Promise<void>(resolve => { markStarted = resolve })
    let release!: (res: Response) => void
    const host = controlledRegistry(() => {
      markStarted()
      return new Promise<Response>(resolve => { release = resolve })
    })
    try {
      let settled = false
      const first = host.presence().then(p => { settled = true; return p })
      await started
      await vi.advanceTimersByTimeAsync(PLAYERS_TODAY_PRESENCE_WAIT_MS - 1)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await first).toEqual({ online: 0 })

      // When the slow counter read finally answers in waitUntil, subsequent /presence calls see it.
      release(Response.json({ today: 23 }))
      await host.settle()
      expect(await host.presence()).toEqual({ online: 0, today: 23 })
    } finally {
      host.close()
    }
  })

  it('falls back immediately to omitting today on HTTP error without stalling follow-up requests during backoff', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 25, 21, 56))
    let calls = 0
    const host = controlledRegistry(async () => { calls++; return new Response('boom', { status: 500 }) })
    try {
      expect(await host.presence()).toEqual({ online: 0 })
      expect(calls).toBe(1)
      // During PLAYERS_TODAY_PUSH_MS failure backoff, follow-up /presence skips the counter immediately.
      expect(await host.presence()).toEqual({ online: 0 })
      expect(calls).toBe(1)
    } finally {
      host.close()
    }
  })
})

describe('the lobby\'s reading of the counts', () => {
  it('shows the live count alone when the day\'s count is left out, and accepts a day count trailing the live one', () => {
    expect(readLobbyPopulation({ online: 3 })).toEqual({ online: 3 })
    expect(readLobbyPopulation({ online: 3, today: 2 })).toEqual({ online: 3, today: 2 })
    expect(readLobbyPopulation({ online: -1, today: 2 })).toBeNull()
    expect(readLobbyPopulation({ online: 1, today: 1.5 })).toBeNull()
    const format = new Intl.NumberFormat('en-US')
    expect(lobbyTotalsText({ online: 3 }, format)).toEqual({ online: '3 players online', today: '' })
  })
})
