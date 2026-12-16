import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOBBY_POPULATION_DAY_MS, type PopulationSql } from '../../server/lobbyPopulation'
import { ACTIVE_REPORT_MS, PresenceReporter } from '../../server/presenceReporter'
import { PRESENCE_TTL_MS } from '../../server/registry'
import { RoomDO } from '../../server/worker'

function storageFixture() {
  const database = new DatabaseSync(':memory:')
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
  })
  const env = { ROOMS: { idFromName: (name: string) => name } }
  return { database, setAlarm, deleteAll, room: (name: string) => new RoomDO(stateOf(name) as never, env as never) }
}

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

      const restarted = fixture.room('#status')
      expect(await populationOf(restarted)).toBeUndefined()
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
