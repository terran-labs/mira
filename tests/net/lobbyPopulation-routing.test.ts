import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOBBY_POPULATION_DAY_MS, type PopulationSql } from '../../server/lobbyPopulation'
import { ACTIVE_REPORT_MS, PresenceReporter } from '../../server/presenceReporter'
import { PRESENCE_TTL_MS } from '../../server/registry'
import { RoomDO } from '../../server/worker'

function storageFixture(counter?: { idFromName(name: string): string; get(): { fetch(request: Request): Promise<Response> } }) {
  const database = new DatabaseSync(':memory:')
  const pending: Promise<unknown>[] = []
  const kv = new Map<string, unknown>()
  let alarm: number | null = null
  const sql: PopulationSql = {
    exec<T extends Record<string, string | number>>(query: string, ...bindings: (string | number)[]): Iterable<T> {
      return database.prepare(query).all(...bindings) as T[]
    },
  }
  const setAlarm = vi.fn(async (at: number) => { alarm = at })
  const deleteAll = vi.fn(async () => { kv.clear() })
  const stateOf = (name: string) => ({
    id: name,
    storage: {
      get: async (key: string) => kv.get(key),
      put: async (key: string, value: unknown) => { kv.set(key, value) },
      getAlarm: async () => alarm,
      setAlarm,
      sql,
      deleteAll,
      transactionSync<T>(callback: () => T): T {
        database.exec('BEGIN')
        try {
          const result = callback()
          database.exec('COMMIT')
          return result
        } catch (error) {
          database.exec('ROLLBACK')
          throw error
        }
      },
    },
    getWebSockets: () => [],
    blockConcurrencyWhile: async (callback: () => Promise<void>) => callback(),
    waitUntil: (promise: Promise<unknown>) => { pending.push(promise) },
  })
  const env = { ROOMS: { idFromName: (name: string) => name }, ...(counter ? { PLAYERS_TODAY: counter } : {}) }
  const settle = async () => { while (pending.length) await pending.shift() }
  return { database, setAlarm, deleteAll, settle, room: (name: string) => new RoomDO(stateOf(name) as never, env as never) }
}

const reportTo = (registry: RoomDO, room: string, keys: string[] | null, active = keys?.length ?? 1) =>
  registry.fetch(new Request('https://registry/report', {
    method: 'POST',
    body: JSON.stringify({ room, players: active, active, ...(keys ? { populationKeys: keys } : {}) }),
  }))
const key = (n: number) => n.toString(16).padStart(64, '0')
/** The stored lease rows, as the store keeps them (an internal encoding, inspected only here). */
const leaseRows = (database: DatabaseSync) =>
  (database.prepare('SELECT room, expires_at AS expiresAt FROM lobby_population_rooms ORDER BY room').all() as { room: string; expiresAt: number }[])

const populationOf = async (registry: RoomDO) =>
  (await (await registry.fetch(new Request('https://registry/presence'))).json()).population

afterEach(() => { vi.restoreAllMocks() })

describe('room population plumbing', () => {
  it('restores reports across registry eviction and deletes idle history on the registry alarm', async () => {
    const start = Date.UTC(2026, 10, 1, 8, 30)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    const fixture = storageFixture()
    try {
      const registry = fixture.room('#status')
      expect(await populationOf(registry)).toEqual({ online: 0, today: 0 })
      await registry.fetch(new Request('https://registry/report', {
        method: 'POST',
        body: JSON.stringify({ room: 'private-test-world', players: 1, active: 1, populationKeys: ['a'.repeat(64)] }),
      }))
      expect(fixture.setAlarm).toHaveBeenLastCalledWith(start + PRESENCE_TTL_MS)

      // After a wake the day is exact at once; the live count waits for the room or its lease (#759).
      const restarted = fixture.room('#status')
      expect(await populationOf(restarted)).toEqual({ today: 1 })
      clock.mockReturnValue(start + PRESENCE_TTL_MS)
      await restarted.alarm()
      expect(fixture.setAlarm).toHaveBeenLastCalledWith(start + LOBBY_POPULATION_DAY_MS)
      expect(await populationOf(restarted)).toEqual({ online: 0, today: 1 })

      clock.mockReturnValue(start + LOBBY_POPULATION_DAY_MS - 1)
      expect(await populationOf(restarted)).toEqual({ online: 0, today: 1 })
      clock.mockReturnValue(start + LOBBY_POPULATION_DAY_MS)
      await restarted.alarm()
      expect(await populationOf(restarted)).toEqual({ online: 0, today: 0 })
      expect(fixture.database.prepare('SELECT player_key FROM lobby_population_seen').all()).toEqual([])
      expect(fixture.deleteAll).not.toHaveBeenCalled()
    } finally {
      fixture.database.close()
    }
  })

  it('keeps an active legacy lease without browser keys unavailable', async () => {
    const fixture = storageFixture()
    try {
      const registry = fixture.room('#status')
      await registry.fetch(new Request('https://registry/report', {
        method: 'POST',
        body: JSON.stringify({ room: 'legacy-room', players: 1, active: 1 }),
      }))
      expect(await populationOf(registry)).toBeUndefined()
      expect(await populationOf(fixture.room('#status'))).toBeUndefined()
    } finally {
      fixture.database.close()
    }
  })

  it('keeps storage errors unavailable instead of showing a confirmed zero', async () => {
    const fixture = storageFixture()
    fixture.database.close()
    expect(await populationOf(fixture.room('#status'))).toBeUndefined()
  })

  it('leaves normal room cleanup alarms on the ordinary room path', async () => {
    const fixture = storageFixture()
    try {
      await fixture.room('a-vacant-world').alarm()
      expect(fixture.deleteAll).toHaveBeenCalledOnce()
      expect(fixture.setAlarm).not.toHaveBeenCalled()
    } finally {
      fixture.database.close()
    }
  })

  it('reports a changed set of active players even when the counts match', async () => {
    let now = 0
    const send = vi.fn(async () => {})
    const reporter = new PresenceReporter(send, () => now)
    const base = { room: 'a-world', players: 2, active: 1, recipeId: null }
    await reporter.report({ ...base, populationKeys: ['first'] }, 0)
    now = ACTIVE_REPORT_MS
    await reporter.report({ ...base, populationKeys: ['second'] }, 0)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith({ ...base, populationKeys: ['second'] })
  })
})

// #759: just after the registry wakes, the day's count is exact (it is saved as reports arrive), and
// the live count waits until every remembered room has reported again or its lease has run out.
describe('registry wake', () => {
  const start = Date.UTC(2026, 11, 16, 20)
  const counterStub = (today: () => number | Error) => ({
    idFromName: (name: string) => name,
    get: () => ({ fetch: async () => { const value = today(); if (value instanceof Error) throw value; return Response.json({ today: value }) } }),
  })

  it('shows the day at once after a wake, restores the live count on the room\'s next report, and counts nobody twice', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(start)
    const fixture = storageFixture()
    try {
      const first = fixture.room('#status')
      await reportTo(first, 'world', [key(1), key(2)])
      expect(await populationOf(first)).toEqual({ online: 2, today: 2 })
      const woken = fixture.room('#status')
      expect(await populationOf(woken)).toEqual({ today: 2 })
      await reportTo(woken, 'world', [key(1), key(2)])
      expect(await populationOf(woken)).toEqual({ online: 2, today: 2 })
      await reportTo(woken, 'other-world', [key(1)])
      expect(await populationOf(woken)).toEqual({ online: 2, today: 2 })
    } finally {
      fixture.database.close()
    }
  })

  it('restores the live count when an unreported lease runs out, exactly at its deadline', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    const fixture = storageFixture()
    try {
      await reportTo(fixture.room('#status'), 'world', [key(1)])
      const woken = fixture.room('#status')
      clock.mockReturnValue(start + PRESENCE_TTL_MS - 1)
      expect(await populationOf(woken)).toEqual({ today: 1 })
      clock.mockReturnValue(start + PRESENCE_TTL_MS)
      expect(await populationOf(woken)).toEqual({ online: 0, today: 1 })
    } finally {
      fixture.database.close()
    }
  })

  it('treats a lease saved before keyed leases were marked as unknown until that room reports or lapses', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    const fixture = storageFixture()
    try {
      await reportTo(fixture.room('#status'), 'world', [key(1)])
      // Pre-upgrade data: the same lease without the keyed marking.
      fixture.database.exec("UPDATE lobby_population_rooms SET room = substr(room, 7) WHERE room LIKE 'keyed:%'")
      const woken = fixture.room('#status')
      expect(await populationOf(woken)).toBeUndefined()
      await reportTo(woken, 'world', [key(1), key(2)])
      expect(await populationOf(woken)).toEqual({ online: 2, today: 2 })
      expect(leaseRows(fixture.database).map(row => row.room.startsWith('keyed:'))).toEqual([true])

      await reportTo(fixture.room('#status'), 'world', [key(1)])
      fixture.database.exec("UPDATE lobby_population_rooms SET room = substr(room, 7) WHERE room LIKE 'keyed:%'")
      const lapsed = fixture.room('#status')
      clock.mockReturnValue(start + PRESENCE_TTL_MS)
      expect(await populationOf(lapsed)).toEqual({ online: 0, today: 2 })
    } finally {
      fixture.database.close()
    }
  })

  it('keeps the day unknown while any remembered room lacks keys, and states it once that room reports them', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(start)
    const fixture = storageFixture()
    try {
      const first = fixture.room('#status')
      await reportTo(first, 'keyed-world', [key(1)])
      await reportTo(first, 'legacy-world', null)
      expect(await populationOf(first)).toBeUndefined()
      const woken = fixture.room('#status')
      expect(await populationOf(woken)).toBeUndefined()
      await reportTo(woken, 'legacy-world', [key(2)])
      expect(await populationOf(woken)).toEqual({ today: 2 })
      await reportTo(woken, 'keyed-world', [key(1)])
      expect(await populationOf(woken)).toEqual({ online: 2, today: 2 })
    } finally {
      fixture.database.close()
    }
  })

  it('keeps one form of a room\'s lease through keyed, keyless and keyed reports, and none after an empty one', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(start)
    const fixture = storageFixture()
    try {
      const registry = fixture.room('#status')
      const forms = () => leaseRows(fixture.database).map(row => row.room.startsWith('keyed:') ? 'keyed' : 'unmarked')
      await reportTo(registry, 'world', [key(1)])
      expect(forms()).toEqual(['keyed'])
      await reportTo(registry, 'world', null)
      expect(forms()).toEqual(['unmarked'])
      expect(await populationOf(fixture.room('#status'))).toBeUndefined()
      await reportTo(registry, 'world', [key(1)])
      expect(forms()).toEqual(['keyed'])
      expect(await populationOf(fixture.room('#status'))).toEqual({ today: 1 })
      await reportTo(registry, 'world', [], 0)
      expect(forms()).toEqual([])
      // No stale lease survives a restart: the live count is exact at once.
      expect(await populationOf(fixture.room('#status'))).toEqual({ online: 0, today: 1 })
    } finally {
      fixture.database.close()
    }
  })

  it('takes a room found in both forms as unknown, until the later of its two deadlines', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    const fixture = storageFixture()
    try {
      await reportTo(fixture.room('#status'), 'world', [key(1)])
      const [{ room }] = leaseRows(fixture.database)
      fixture.database.prepare('INSERT INTO lobby_population_rooms (room, expires_at) VALUES (?, ?)')
        .run(room.slice('keyed:'.length), start + PRESENCE_TTL_MS + 5000)
      const woken = fixture.room('#status')
      expect(await populationOf(woken)).toBeUndefined()
      clock.mockReturnValue(start + PRESENCE_TTL_MS)
      expect(await populationOf(woken)).toBeUndefined()
      clock.mockReturnValue(start + PRESENCE_TTL_MS + 5000)
      expect(await populationOf(woken)).toEqual({ online: 0, today: 1 })
    } finally {
      fixture.database.close()
    }
  })


  it('with the shared counter, gives an empty host its live zero at once and the shared day once read, never a false zero', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(start)
    const fixture = storageFixture(counterStub(() => 7))
    try {
      const empty = fixture.room('#status')
      expect(await populationOf(empty)).toEqual({ online: 0 })
      await fixture.settle()
      expect(await populationOf(empty)).toEqual({ online: 0, today: 7 })
    } finally {
      fixture.database.close()
    }
    // The counter down: the live zero alone, never a day.
    const down = storageFixture(counterStub(() => new Error('counter down')))
    try {
      const empty = down.room('#status')
      expect(await populationOf(empty)).toEqual({ online: 0 })
      await down.settle()
      expect(await populationOf(empty)).toEqual({ online: 0 })
    } finally {
      down.database.close()
    }
  })

  it('with the shared counter, withholds even a warm shared day while a live room\'s keys are unknown, and states it after fresh reports or expiry', async () => {
    let now = start
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    let shared: number | Error = 5
    const fixture = storageFixture(counterStub(() => shared))
    try {
      const warm = fixture.room('#status')
      await reportTo(warm, 'keyed-world', [key(1)])
      await fixture.settle()
      expect(await populationOf(warm)).toEqual({ online: 1, today: 5 })
      // A keyless report in the same, warm instance: the day is unknown, so it is withheld.
      await reportTo(warm, 'legacy-world', null)
      await fixture.settle()
      expect(await populationOf(warm)).toBeUndefined()
      await fixture.settle()
      expect(await populationOf(warm)).toBeUndefined()
      await reportTo(warm, 'legacy-world', [key(2)])
      await fixture.settle()
      expect(await populationOf(warm)).toEqual({ online: 2, today: 5 })

      // Restarted with a lease saved without its keys (pre-upgrade): withheld though the counter answers.
      fixture.database.exec("UPDATE lobby_population_rooms SET room = substr(room, 7) WHERE room LIKE 'keyed:%'")
      const restarted = fixture.room('#status')
      expect(await populationOf(restarted)).toBeUndefined()
      await fixture.settle()
      expect(await populationOf(restarted)).toBeUndefined()
      // Its leases run out: the live count and the shared day are both exact again.
      now = start + PRESENCE_TTL_MS
      expect(await populationOf(restarted)).toEqual({ online: 0, today: 5 })

      // The counter down with an unknown lease: nothing at all.
      shared = new Error('counter down')
      await reportTo(restarted, 'legacy-world', null)
      await fixture.settle()
      expect(await populationOf(restarted)).toBeUndefined()
    } finally {
      fixture.database.close()
    }
  })
  it('with the shared counter, shows its day after a wake, never the host\'s own, and the live count once known', async () => {
    let now = start
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    let shared: number | Error = 5
    const fixture = storageFixture(counterStub(() => shared))
    try {
      const first = fixture.room('#status')
      await reportTo(first, 'world', [key(1)])
      await fixture.settle()
      expect(await populationOf(first)).toEqual({ online: 1, today: 5 })
      const woken = fixture.room('#status')
      // The first read warms the shared count while the room has not reported: nothing exact yet.
      expect(await populationOf(woken)).toBeUndefined()
      await fixture.settle()
      expect(await populationOf(woken)).toEqual({ today: 5 })
      await reportTo(woken, 'world', [key(1)])
      await fixture.settle()
      expect(await populationOf(woken)).toEqual({ online: 1, today: 5 })

      // The counter down after a wake: no day at all, never the host's own 1.
      shared = new Error('counter down')
      const downed = fixture.room('#status')
      expect(await populationOf(downed)).toBeUndefined()
      await fixture.settle()
      expect(await populationOf(downed)).toBeUndefined()
      await reportTo(downed, 'world', [key(1)])
      await fixture.settle()
      expect(await populationOf(downed)).toEqual({ online: 1 })
    } finally {
      fixture.database.close()
    }
  })
})
