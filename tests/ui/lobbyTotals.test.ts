import { describe, expect, it } from 'vitest'
import { lobbyTotalsText, mountLobbyTotals } from '../../src/ui/galaxy/LobbyTotals'
import { lobbyPopulation, PRESENCE_TTL, readPresence } from '../../src/ui/galaxy/presence'

interface FakeEl {
  tagName: string
  className: string
  hidden: boolean
  textContent: string
  parent: FakeEl | null
  children: FakeEl[]
  ownerDocument: { createElement: (tag: string) => FakeEl }
  append: (...nodes: FakeEl[]) => void
  remove: () => void
}

function createFakeHost(): FakeEl {
  const doc = {
    createElement: (tag: string): FakeEl => {
      const node: FakeEl = {
        tagName: tag.toUpperCase(),
        className: '',
        hidden: false,
        textContent: '',
        parent: null,
        children: [],
        ownerDocument: doc,
        append(...nodes: FakeEl[]) {
          for (const child of nodes) {
            child.parent = node
            node.children.push(child)
          }
        },
        remove() {
          if (!node.parent) return
          const index = node.parent.children.indexOf(node)
          if (index >= 0) node.parent.children.splice(index, 1)
          node.parent = null
        },
      }
      return node
    },
  }
  return doc.createElement('footer')
}

describe('lobby totals footer', () => {
  const format = new Intl.NumberFormat('en-US')

  it('hides online at confirmed zero and leaves both lines empty when totals are missing', () => {
    expect(lobbyTotalsText({ online: 0, today: 0 }, format)).toEqual({ online: '', today: '0 players today' })
    expect(lobbyTotalsText(null, format)).toEqual({ online: '', today: '' })
  })

  it('shows the day alone while the live count recovers after a wake, through the real reader (#759)', () => {
    const at = 100_000
    const response = { version: 1, generatedAt: at, ttlMs: PRESENCE_TTL, byRecipe: [] }
    const woken = lobbyPopulation(readPresence({ ...response, population: { today: 3 } }), at)
    expect(woken).toEqual({ today: 3 })
    expect(lobbyTotalsText(woken, format)).toEqual({ online: '', today: '3 players today' })
    const recovered = lobbyPopulation(readPresence({ ...response, population: { online: 2, today: 3 } }), at)
    expect(lobbyTotalsText(recovered, format)).toEqual({ online: '2 players online', today: '3 players today' })
    // A malformed or empty count is never shown as a number, zero or placeholder text (#1331).
    const broken = lobbyPopulation(readPresence({ ...response, population: { online: 2, today: -3 } }), at)
    expect(lobbyTotalsText(broken, format)).toEqual({ online: '', today: '' })
    expect(lobbyTotalsText(lobbyPopulation(readPresence({ ...response, population: {} }), at), format)).toEqual({
      online: '',
      today: '',
    })
  })

  it('formats counts in the supplied locale and uses the singular for one player', () => {
    expect(lobbyTotalsText({ online: 1, today: 12345 }, format)).toEqual({
      online: '1 player online',
      today: '12,345 players today',
    })
    expect(lobbyTotalsText({ online: 0, today: 1 }, format).today).toBe('1 player today')
    expect(lobbyTotalsText({ online: 0, today: 9 }, format).today).toBe('9 players today')
  })

  it('shows a live zero and drops the same data when its presence snapshot expires', () => {
    const at = 100_000
    const response = { version: 1, generatedAt: at, ttlMs: PRESENCE_TTL, byRecipe: [] }
    expect(lobbyPopulation(readPresence(response), at)).toBeNull()
    const snapshot = readPresence({ ...response, population: { online: 0, today: 0 } })
    expect(lobbyPopulation(snapshot, at + PRESENCE_TTL - 1)).toEqual({ online: 0, today: 0 })
    expect(lobbyPopulation(snapshot, at + PRESENCE_TTL)).toBeNull()
  })

  it('hides the footer host cleanly when totals are unavailable and reveals it on live counts (#1331)', () => {
    const host = createFakeHost()
    const mounted = mountLobbyTotals(host as unknown as HTMLElement)
    const [totals] = host.children
    const [online, today] = totals.children

    expect(host.hidden).toBe(true)
    expect(online.textContent).toBe('')
    expect(today.textContent).toBe('')

    // Confirmed zero online with day count absent still produces no text, so the host stays hidden.
    mounted.setPopulation({ online: 0 })
    expect(host.hidden).toBe(true)

    mounted.setPopulation({ online: 0, today: 5 })
    expect(host.hidden).toBe(false)
    expect(online.textContent).toBe('')
    expect(today.textContent).toMatch(/5 players today/)

    mounted.setPopulation({ online: 2, today: 5 })
    expect(host.hidden).toBe(false)
    expect(online.textContent).toMatch(/2 players online/)
    expect(today.textContent).toMatch(/5 players today/)

    mounted.setPopulation(null)
    expect(host.hidden).toBe(true)
    expect(online.textContent).toBe('')
    expect(today.textContent).toBe('')

    mounted.dispose()
    expect(host.children).toHaveLength(0)
    expect(host.hidden).toBe(true)
  })
})
