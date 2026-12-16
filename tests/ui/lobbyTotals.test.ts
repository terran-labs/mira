import { describe, expect, it } from 'vitest'
import { lobbyTotalsText } from '../../src/ui/galaxy/LobbyTotals'
import { lobbyPopulation, PRESENCE_TTL, readPresence } from '../../src/ui/galaxy/presence'

describe('lobby totals footer', () => {
  const format = new Intl.NumberFormat('en-US')

  it('hides online at confirmed zero and distinguishes missing totals', () => {
    expect(lobbyTotalsText({ online: 0, today: 0 }, format)).toEqual({ online: '', today: '0 players today' })
    expect(lobbyTotalsText(null, format)).toEqual({ online: '', today: 'Player totals unavailable' })
  })

  it('formats counts in the supplied locale and uses the singular for one player', () => {
    expect(lobbyTotalsText({ online: 1, today: 12345 }, format)).toEqual({
      online: '1 player online',
      today: '12,345 players today',
    })
    expect(lobbyTotalsText({ online: 0, today: 1 }, format).today).toBe('1 player today')
  })

  it('shows a live zero and drops the same data when its presence snapshot expires', () => {
    const at = 100_000
    const response = { version: 1, generatedAt: at, ttlMs: PRESENCE_TTL, byRecipe: [] }
    expect(lobbyPopulation(readPresence(response), at)).toBeNull()
    const snapshot = readPresence({ ...response, population: { online: 0, today: 0 } })
    expect(lobbyPopulation(snapshot, at + PRESENCE_TTL - 1)).toEqual({ online: 0, today: 0 })
    expect(lobbyPopulation(snapshot, at + PRESENCE_TTL)).toBeNull()
  })
})
