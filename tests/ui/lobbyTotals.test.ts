import { describe, expect, it } from 'vitest'
import { lobbyTotalsText } from '../../src/ui/galaxy/LobbyTotals'
import { lobbyPopulation, PRESENCE_TTL, readPresence } from '../../src/ui/galaxy/presence'

describe('lobby totals footer', () => {
  const format = new Intl.NumberFormat('en-US')

  it('hides online at confirmed zero and distinguishes missing totals', () => {
    expect(lobbyTotalsText({ online: 0, today: 0 }, format)).toEqual({ online: '', today: '0 players today' })
    expect(lobbyTotalsText(null, format)).toEqual({ online: '', today: 'Player totals unavailable' })
  })

  it('shows the day alone while the live count recovers after a wake, through the real reader (#759)', () => {
    const at = 100_000
    const response = { version: 1, generatedAt: at, ttlMs: PRESENCE_TTL, byRecipe: [] }
    const woken = lobbyPopulation(readPresence({ ...response, population: { today: 3 } }), at)
    expect(woken).toEqual({ today: 3 })
    expect(lobbyTotalsText(woken, format)).toEqual({ online: '', today: '3 players today' })
    const recovered = lobbyPopulation(readPresence({ ...response, population: { online: 2, today: 3 } }), at)
    expect(lobbyTotalsText(recovered, format)).toEqual({ online: '2 players online', today: '3 players today' })
    // A malformed count is not shown as a number or a zero: the footer says the totals are unavailable.
    const broken = lobbyPopulation(readPresence({ ...response, population: { online: 2, today: -3 } }), at)
    expect(lobbyTotalsText(broken, format)).toEqual({ online: '', today: 'Player totals unavailable' })
    expect(lobbyTotalsText(lobbyPopulation(readPresence({ ...response, population: {} }), at), format).today).toBe('Player totals unavailable')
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
