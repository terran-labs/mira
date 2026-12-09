// The bot names are asked for every frame (name tags, the rescue's clumsy bot). botNamesNow
// answers from its last build while the roster, the bots, the seed and the namer are what they
// were, without making its key. Bugs it catches: a rebuild on every call (arrays, a sort and a
// join a frame), or a stale answer after a person renames, joins or leaves, or after the map
// is edited from outside (a test page does that).
import { describe, expect, it } from 'vitest'
import { NetClient } from '../../src/net'
import { BOT_ID_BASE } from '../../shared/protocol'

function client(roster: { id: number; name: string; bot?: boolean }[]) {
  let calls = 0
  const names = (seed: string, kind: 'bot' | 'player' | 'world') => { calls++; return `${kind}:${seed.split(':').pop()}` }
  const net = Object.create(NetClient.prototype) as NetClient
  Object.assign(net, { ctx: { names }, players: new Map(roster.map(p => [p.id, p])), botNames: new Map(), botNamesKey: '', botNamesTaken: new Set() })
  return { net, calls: () => calls }
}

describe('bot names, answered from the last build', () => {
  it('does not rebuild while nothing changed, and does when the roster does', () => {
    const { net, calls } = client([{ id: 1, name: 'Sam' }, { id: BOT_ID_BASE, name: 'b', bot: true }, { id: BOT_ID_BASE + 1, name: 'c', bot: true }])
    const first = net.displayName(BOT_ID_BASE)
    const built = calls()
    expect(built).toBeGreaterThan(0)
    for (let i = 0; i < 20; i++) expect(net.displayName(BOT_ID_BASE)).toBe(first)
    expect(calls()).toBe(built)
    // A person takes the bot's name: the bot is renamed away from it.
    net.players.set(1, { id: 1, name: first } as never)
    const renamed = net.displayName(BOT_ID_BASE)
    expect(renamed).not.toBe(first)
    expect(calls()).toBeGreaterThan(built)
    // A bot joins: rebuilt again, and the answer stays stable after.
    const before = calls()
    net.players.set(BOT_ID_BASE + 2, { id: BOT_ID_BASE + 2, name: 'd', bot: true } as never)
    net.displayName(BOT_ID_BASE + 2)
    expect(calls()).toBeGreaterThan(before)
    const settled = calls()
    net.displayName(BOT_ID_BASE + 2)
    expect(calls()).toBe(settled)
    // A person leaves: the names are worked out again.
    net.players.delete(1)
    net.displayName(BOT_ID_BASE)
    expect(calls()).toBeGreaterThan(settled)
  })
})
