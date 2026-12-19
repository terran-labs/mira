import { describe, expect, it } from 'vitest'
import { RoomRegistry, PRESENCE_TTL_MS } from '../../server/registry'
import { Room, type Peer } from '../../server/room'
import { BOT_ID_BASE, encodeState, PROTOCOL_VERSION } from '../../shared/protocol'
import { publicPlanetIdentity } from '../../shared/publicPlanetNames'
import { publicSearchQuery, PUBLIC_SEARCH_LIMIT } from '../../shared/publicSearch'
import { cleanSearchPrefixes, playerSearchHints, PublicSearchRate, readSearchQuery } from '../../server/publicSearch'
import { emptyInputLike } from './helpers'

function connected(room: Room, name: string, resume?: string): Peer {
  const peer: Peer = { send() {}, close() {} }
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, alpineRelief4: true, name, params: {}, resume }))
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
    expect(registry.searchPublicWorlds('al', 100, 12)).toEqual([])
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
    expect(room.presence(true).searchPrefixes).toEqual(playerSearchHints('zora').sort())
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
      registry.reportPublicSearch(room, playerSearchHints(room.endsWith('#5') ? 'zoraya' : 'zora'), 100, 12)
    }
    const broad = registry.publicPlayerCandidates('zor', 100, 12)
    expect(broad).toHaveLength(4)
    expect(broad).not.toContain('public-alpine#5')
    expect(registry.publicPlayerCandidates('zora', 100, 12)).toEqual(broad)
    expect(registry.publicPlayerCandidates('zoray', 100, 12)).toEqual(['public-alpine#5'])
    expect(registry.publicPlayerCandidates('zoraya', 100, 12)).toEqual(['public-alpine#5'])
    expect(registry.publicPlayerHits(first, 'zora', ['Zoraya', 'Žora'], 100, 12).map(hit => hit.label))
      .toEqual(['Žora', 'Zoraya'])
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

  it('reuses room hints until a rename, and evicts expired and replaced candidates', () => {
    const now = 100
    const room = new Room('public-alpine', { now: () => now })
    const peer = connected(room, 'Žora')
    room.receive(peer, state())
    const hints = room.presence(true).searchPrefixes
    expect(room.presence(true).searchPrefixes).toBe(hints)
    const registry = new RoomRegistry()
    registry.report(room.name, 1, now, 'alpine', 1)
    registry.reportPublicSearch(room.name, hints, now, 12)
    expect(registry.publicPlayerCandidates('zora', now, 12)).toEqual([room.name])

    room.receive(peer, JSON.stringify({ type: 'profile', name: 'Rumi' }))
    expect(room.matchPublicSearch('zora')).toEqual([])
    expect(room.matchPublicSearch('rumi')).toEqual(['Rumi'])
    registry.reportPublicSearch(room.name, room.presence(true).searchPrefixes, now, 12)
    expect(registry.publicPlayerCandidates('zora', now, 12)).toEqual([])
    expect(registry.publicPlayerCandidates('rumi', now, 12)).toEqual([room.name])

    const expired = now + PRESENCE_TTL_MS
    expect(registry.publicPlayerCandidates('rumi', expired, 12)).toEqual([])
    registry.report(room.name, 1, expired, 'alpine', 1)
    expect(registry.publicPlayerCandidates('rumi', expired, 12)).toEqual([])
  })

  it('bounds hints per room and permits search typing within a separate page and isolate budget', () => {
    const hints = playerSearchHints('x'.repeat(164))
    expect(hints.length).toBeLessThanOrEqual(65)
    expect(hints.every(hint => /^[0-9a-f]{12}$/.test(hint))).toBe(true)
    expect(cleanSearchPrefixes(['zora'], 1)).toEqual([])
    expect(cleanSearchPrefixes(Array(66).fill(hints[0]), 1)).toEqual([])

    let now = 100
    const rate = new PublicSearchRate(() => now)
    for (let page = 0; page < 5; page++) {
      for (let i = 0; i < 60; i++) expect(rate.allow(String(page))).toBe(true)
      expect(rate.allow(String(page))).toBe(false)
    }
    expect(rate.allow('new-page')).toBe(false)
    now = 60_000
    expect(rate.allow('new-page')).toBe(true)
  })

  it('normalizes accents and rejects malformed or oversized input', () => {
    expect(readSearchQuery('{"query":"  Žóra  "}')).toBe('zora')
    expect(readSearchQuery('{"query":[]}')).toBeNull()
    expect(publicSearchQuery('×!?')).toBeNull()
    expect(publicSearchQuery('a'.repeat(65))).toBeNull()
  })
})
