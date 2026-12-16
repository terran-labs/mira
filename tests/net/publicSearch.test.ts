import { describe, expect, it } from 'vitest'
import { RoomRegistry, PRESENCE_TTL_MS } from '../../server/registry'
import { Room, type Peer } from '../../server/room'
import { BOT_ID_BASE, encodeState, PROTOCOL_VERSION } from '../../shared/protocol'
import { publicPlanetIdentity } from '../../shared/publicPlanetNames'
import { publicSearchQuery, PUBLIC_SEARCH_LIMIT } from '../../shared/publicSearch'
import { readSearchQuery } from '../../server/publicSearch'
import { emptyInputLike } from './helpers'

function connected(room: Room, name: string, resume?: string): Peer {
  const peer: Peer = { send() {}, close() {} }
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, name, params: {}, resume }))
  return peer
}

const state = (paused = false, bot = false) => encodeState({
  id: bot ? BOT_ID_BASE : 0, t: 1, p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0],
  input: emptyInputLike(), paused, bot,
})

describe('public Spotlight search', () => {
  it('uses canonical aliases and preserves the exact public planet behind a generated name or code', () => {
    const registry = new RoomRegistry()
    const anchor = registry.searchPublicWorlds('alpine', 100, 12)
    expect(anchor[0]?.room).toEqual({ room: 'public-alpine', recipeId: 'alpine', slot: 1, joinable: true })
    const name = publicPlanetIdentity('alpine', 2)!
    registry.report('public-alpine#2', 1, 100, 'alpine')
    expect(registry.searchPublicWorlds(name.code.toLowerCase(), 100, 12)).toMatchObject([
      { label: name.name, room: { room: 'public-alpine#2' } },
    ])
    expect(registry.searchPublicWorlds(name.name.toLowerCase(), 100 + PRESENCE_TTL_MS, 12)).toEqual([])
  })

  it('does not disclose private, paused, held, stale, bot or automatic numeric-ID names', () => {
    let now = 100
    const room = new Room('public-alpine', { now: () => now })
    const privateRoom = new Room('friends-trip', { now: () => now })
    const peer = connected(room, 'Žora', 'public-search-test-token-0001')
    const friend = connected(privateRoom, 'Žora')
    privateRoom.receive(friend, state())
    expect(privateRoom.matchPublicSearch('zor')).toEqual([])
    expect(privateRoom.presence(true).searchPrefixes).toBeUndefined()
    expect(room.matchPublicSearch('zor')).toEqual([])
    room.receive(peer, state())
    room.receive(peer, state(false, true))
    expect(room.matchPublicSearch('zor')).toEqual(['Žora'])
    expect(room.presence(true).searchPrefixes).toEqual(['zor'])
    expect(room.matchPublicSearch('bot')).toEqual([])
    const unnamed = connected(room, '')
    room.receive(unnamed, state())
    expect(room.matchPublicSearch('player')).toEqual([])
    room.receive(peer, state(true))
    expect(room.matchPublicSearch('zor')).toEqual([])
    room.receive(peer, state())
    now += 6000
    expect(room.matchPublicSearch('zor')).toEqual([])
    room.receive(peer, state())
    room.disconnect(peer)
    expect(room.matchPublicSearch('zor')).toEqual([])
  })

  it('keeps same-name players in different rooms distinct and bounds live confirmations', () => {
    const registry = new RoomRegistry()
    const first = 'public-alpine#1025~4a2161fe-8ab0-4ac0-b954-fadaa099f615'
    const second = 'public-alpine#1025~6ff6884e-f44b-4ca8-8c96-0e490e7a6fc4'
    for (const room of ['friends-trip', first, 'public-alpine#2', 'public-alpine#3', 'public-alpine#4', 'public-alpine#5']) {
      registry.report(room, 1, 100, 'alpine', 1, 0, 19, 27)
      registry.reportPublicSearch(room, ['zor'], 100, 12)
    }
    expect(registry.publicPlayerCandidates('zor', 100, 12)).toHaveLength(4)
    expect(registry.publicPlayerCandidates('zo', 100, 12)).toEqual([])
    expect(registry.publicPlayerCandidates('zor', 100, 12)).not.toContain('friends-trip')
    const hits = [first, 'public-alpine#2'].flatMap(room => registry.publicPlayerHits(room, 'zor', ['Žora', 'Žora', 'Someone else'], 100, 12))
    expect(hits.map(hit => hit.room.room)).toEqual([first, 'public-alpine#2'])
    expect(hits[0]?.room).toEqual({ room: first, recipeId: 'alpine', slot: 1025, joinable: true })
    registry.report(second, 1, 101, 'alpine', 1, 0, 19, 27)
    expect(registry.publicPlayerHits(first, 'zor', ['Žora'], 101, 12)).toEqual([])
    expect(registry.publicPlayerHits(second, 'zor', Array(PUBLIC_SEARCH_LIMIT + 1).fill('Žora'), 101, 12)).toEqual([])
    expect(new RoomRegistry(registry.save()).publicPlayerCandidates('zor', 101, 12)).toEqual([])
  })

  it('normalizes accents and rejects malformed or oversized input', () => {
    expect(readSearchQuery('{"query":"  Žóra  "}')).toBe('zora')
    expect(readSearchQuery('{"query":[]}')).toBeNull()
    expect(publicSearchQuery('×!?')).toBeNull()
    expect(publicSearchQuery('a'.repeat(65))).toBeNull()
  })
})
