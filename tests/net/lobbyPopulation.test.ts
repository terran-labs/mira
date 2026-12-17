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
    expect(readLobbyPopulation({ today: 1 })).toBeNull()
    // The day's count is shared across hosts and reported with its own lag (#759): it may trail.
    expect(readLobbyPopulation({ online: 2, today: 1 })).toEqual({ online: 2, today: 1 })
    expect(readLobbyPopulation({ online: 0, today: 0 })).toEqual({ online: 0, today: 0 })
  })
})
