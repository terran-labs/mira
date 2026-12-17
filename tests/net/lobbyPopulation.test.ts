import { describe, expect, it } from 'vitest'
import { LOBBY_POPULATION_DAY_MS, LobbyPopulation } from '../../server/lobbyPopulation'
import { readLobbyPopulation } from '../../shared/lobbyPopulation'

const lease = 90_000

describe('lobby population', () => {
  it('counts an active player, then drops them from online when they pause or leave', () => {
    const counts = new LobbyPopulation(lease)
    expect(counts.snapshot(0)).toEqual({ online: 0, today: 0 })
    counts.report('public-world', ['player-a'], 1)
    expect(counts.snapshot(1)).toEqual({ online: 1, today: 1 })
    counts.report('public-world', [], 2)
    expect(counts.snapshot(2)).toEqual({ online: 0, today: 1 })
  })

  it('deduplicates multiple tabs and includes active participation in private rooms', () => {
    const counts = new LobbyPopulation(lease)
    counts.report('public-world', ['player-a', 'player-a'], 0)
    counts.report('private-world', ['player-a', 'player-b'], 1)
    expect(counts.snapshot(1)).toEqual({ online: 2, today: 2 })
    counts.report('public-world', [], 2)
    expect(counts.snapshot(2)).toEqual({ online: 2, today: 2 })
    expect(counts.snapshot(1 + lease)).toEqual({ online: 0, today: 2 })
  })

  it('expires participation exactly 24 hours after the last active report, renewing on reentry', () => {
    const counts = new LobbyPopulation(lease)
    const start = Date.UTC(2026, 10, 1, 8, 30)
    const reentry = start + LOBBY_POPULATION_DAY_MS - 1
    counts.report('world', ['returning', 'departed'], start)
    counts.report('world', ['returning'], reentry)
    expect(counts.snapshot(start + LOBBY_POPULATION_DAY_MS)).toEqual({ online: 1, today: 1 })
    expect(counts.snapshot(reentry + LOBBY_POPULATION_DAY_MS - 1)).toEqual({ online: 0, today: 1 })
    expect(counts.snapshot(reentry + LOBBY_POPULATION_DAY_MS)).toEqual({ online: 0, today: 0 })
  })

  it('distinguishes a missing or invalid snapshot from a confirmed zero', () => {
    expect(readLobbyPopulation(undefined)).toBeNull()
    expect(readLobbyPopulation(null)).toBeNull()
    expect(readLobbyPopulation({})).toBeNull()
    // The day's count is shared across hosts and reported with its own lag (#759): it may trail.
    expect(readLobbyPopulation({ online: 2, today: 1 })).toEqual({ online: 2, today: 1 })
    expect(readLobbyPopulation({ online: 0, today: 0 })).toEqual({ online: 0, today: 0 })
    // Either count alone: the day while the live count recovers after a wake, or the live count
    // while the shared day cannot be read (#759).
    expect(readLobbyPopulation({ today: 1 })).toEqual({ today: 1 })
    expect(readLobbyPopulation({ online: 0 })).toEqual({ online: 0 })
    expect(readLobbyPopulation({ today: 0 })).toEqual({ today: 0 })
    // A malformed present count discards the snapshot, even beside a good one.
    for (const bad of [-1, 1.5, '2', null, Number.MAX_SAFE_INTEGER + 2, NaN, true]) {
      expect(readLobbyPopulation({ online: 1, today: bad }), String(bad)).toBeNull()
      expect(readLobbyPopulation({ online: bad, today: 1 }), String(bad)).toBeNull()
      expect(readLobbyPopulation({ online: bad }), String(bad)).toBeNull()
    }
    expect(readLobbyPopulation({ online: 1, other: 'ignored' })).toEqual({ online: 1 })
  })

  it('after a wake states the day at once and the live count only once every saved room has reported or lapsed', () => {
    const start = Date.UTC(2026, 11, 16, 20)
    // Two rooms saved with their keys and one saved without them (legacy or pre-upgrade).
    const woken = new LobbyPopulation(lease, {
      rooms: [{ room: 'a', expiresAt: start + 30_000 }, { room: 'b', expiresAt: start + 60_000 }],
      seen: [{ key: 'player-a', expiresAt: start + 1000 }, { key: 'player-b', expiresAt: start + LOBBY_POPULATION_DAY_MS }],
    })
    expect(woken.known(start)).toEqual({ today: 2 })
    woken.report('a', ['player-a'], start + 10)
    expect(woken.known(start + 10)).toEqual({ today: 2 })
    // The day's entry ends exactly at its expiry; a renewed one runs on.
    expect(woken.known(start + 1000)).toEqual({ today: 2 })
    // Room b never reports again: its lease lapses at its own deadline, and only then is online exact.
    expect(woken.known(start + 60_000 - 1)).toEqual({ today: 2 })
    expect(woken.known(start + 60_000)).toEqual({ online: 1, today: 2 })

    const unknown = new LobbyPopulation(lease, {
      rooms: [{ room: 'a', expiresAt: start + 30_000 }, { room: 'old', expiresAt: start + 60_000, unkeyed: true }],
      seen: [{ key: 'player-a', expiresAt: start + LOBBY_POPULATION_DAY_MS }],
    })
    // A live room whose players' keys are unknown hides the day too: nothing exact to state.
    expect(unknown.known(start)).toEqual({})
    unknown.report('old', ['player-c'], start + 5)
    expect(unknown.known(start + 5)).toEqual({ today: 2 })
    unknown.report('a', [], start + 6)
    expect(unknown.known(start + 6)).toEqual({ online: 1, today: 2 })
  })

  it('keeps the day unknown while a live room has sent a legacy report, until it reports keys or lapses', () => {
    const counts = new LobbyPopulation(lease)
    counts.report('keyed', ['player-a'], 0)
    expect(counts.known(0)).toEqual({ online: 1, today: 1 })
    counts.awaitReport('legacy', 1)
    expect(counts.known(1)).toEqual({})
    expect(counts.known(1 + lease)).toEqual({ online: 0, today: 1 })
    counts.awaitReport('legacy', 2 + lease)
    counts.report('legacy', ['player-b'], 3 + lease)
    expect(counts.known(3 + lease)).toEqual({ online: 1, today: 2 })
  })
})
