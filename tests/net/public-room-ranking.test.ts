import { describe, expect, it } from 'vitest'
import { PRESENCE_TTL_MS, RoomRegistry } from '../../server/registry'
import { MAX_PUBLIC_ROOMS, PUBLIC_ROOM_PAGE_SIZE, publicRoomId, type PublicRankedRoomPage } from '../../shared/publicRooms'

const now = 100_000
const capacity = 12
const base = 'public-alpine'

function report(registry: RoomRegistry, slot: number, players: number, active: number, held = 0, at = now) {
  registry.report(publicRoomId(base, slot), players, at, 'alpine', active, held)
}

function rankedQuery(cursor?: string) {
  const params = new URLSearchParams({ recipe: 'alpine', order: 'recommended' })
  if (cursor) params.set('cursor', cursor)
  return params
}

function rankedPage(registry: RoomRegistry, at = now, cursor?: string): PublicRankedRoomPage {
  const page = registry.publicDirectory(rankedQuery(cursor), at, capacity)
  if (!page || page === 'expired' || !('nextCursor' in page)) throw new Error('Expected a ranked public page')
  return page as PublicRankedRoomPage
}

describe('recommended public worlds', () => {
  it('ranks by activity and actual seats, with deterministic ties and full rooms last', () => {
    const registry = new RoomRegistry()
    report(registry, 1, 11, 11)
    expect(registry.assign({ base, cap: capacity, open: true }, now)).toBe(base)
    report(registry, 2, 9, 9)
    report(registry, 3, 9, 9, 2)
    report(registry, 4, 6, 6)
    report(registry, 5, 7, 6)
    report(registry, 6, 6, 6)
    report(registry, 7, 2, 0)
    report(registry, 8, 3, 0)
    report(registry, 9, 12, 12)
    report(registry, 10, 5, 2, 7)
    report(registry, 11, 0, 0, 8)
    report(registry, 12, 7, 7, 0, now - PRESENCE_TTL_MS)
    registry.report('private-room', 8, now, 'alpine', 8)
    const result = rankedPage(registry)
    expect(result.rows.map(row => row.slot)).toEqual([2, 4, 6, 5, 3, 7, 8, 9, 1, 10])
    expect(result.rows.map(row => row.availableSeats)).toEqual([3, 6, 6, 5, 1, 10, 9, 0, 0, 0])
    expect(result.rows.slice(-3).map(row => row.joinable)).toEqual([false, false, false])
    expect(result.total).toBe(10)
  })

  it('ranks the entire capacity before the first page and walks each slot once', () => {
    const registry = new RoomRegistry()
    for (let slot = 1; slot < MAX_PUBLIC_ROOMS; slot++) report(registry, slot, capacity, capacity)
    report(registry, MAX_PUBLIC_ROOMS, 2, 2)
    let page = rankedPage(registry)
    expect(page.rows).toHaveLength(PUBLIC_ROOM_PAGE_SIZE)
    expect(page.rows[0].slot).toBe(MAX_PUBLIC_ROOMS)
    expect(page.next).toBeNull()
    const slots = page.rows.map(row => row.slot)
    while (page.nextCursor) {
      page = rankedPage(registry, now, page.nextCursor)
      slots.push(...page.rows.map(row => row.slot))
    }
    expect(slots).toHaveLength(MAX_PUBLIC_ROOMS)
    expect(new Set(slots).size).toBe(MAX_PUBLIC_ROOMS)
    expect(page.total).toBe(MAX_PUBLIC_ROOMS)
  })

  it('keeps cursor order but refreshes counts and skips a room whose last player left', () => {
    const registry = new RoomRegistry()
    for (let slot = 1; slot <= 30; slot++) report(registry, slot, 1, 1)
    report(registry, 27, 1, 1, 0, now - PRESENCE_TTL_MS + 1)
    const first = rankedPage(registry)
    const cursor = first.nextCursor!
    report(registry, 25, 0, 0, 2, now + 1)
    report(registry, 26, 12, 12, 0, now + 1)
    report(registry, 29, 8, 8, 0, now + 1)
    const second = rankedPage(registry, now + 1, cursor)
    expect(second.rows.map(row => row.slot)).toEqual([26, 28, 29, 30])
    expect(second.total).toBe(28)
    expect(second.rows[0]).toMatchObject({ active: 12, joinable: false, availableSeats: 0 })
    expect(registry.publicDirectory(rankedQuery(cursor), now + first.ttlMs, capacity)).toBe('expired')
    const refreshed = rankedPage(registry, now + first.ttlMs)
    expect(refreshed.rows[0].slot).toBe(29)
    expect(refreshed.total).toBe(28)
  })

  it('keeps an empty biome empty and preserves the ordinary selector and paging order', () => {
    const registry = new RoomRegistry()
    expect(rankedPage(registry)).toMatchObject({ rows: [], total: 0, nextCursor: null })
    report(registry, 1, 0, 0, 2, now + 5000)
    report(registry, 2, 1, 0, 0, now + 5000)
    report(registry, 3, 2, 2, 0, now + 5000)
    expect(rankedPage(registry, now + 5000).rows.map(row => row.slot)).toEqual([3, 2])
    const ordinary = registry.publicDirectory(new URLSearchParams('recipe=alpine'), now + 5000, capacity)
    expect(ordinary).toMatchObject({ rows: [{ slot: 2 }, { slot: 3 }], total: 2, next: null })
    expect(ordinary).not.toHaveProperty('nextCursor')
    const exact = registry.publicDirectory(new URLSearchParams('recipe=alpine&slot=2'), now + 5000, capacity)
    expect(exact).toMatchObject({ rows: [{ slot: 2 }] })
    expect(registry.publicDirectory(new URLSearchParams('recipe=alpine&order=recommended&slot=2'), now + 5000, capacity)).toBeNull()
  })

  it('batches exact live rooms, including reservations, without following a reused display slot', () => {
    const registry = new RoomRegistry()
    const retired = 'public-alpine#1025~123e4567-e89b-42d3-a456-426614174000'
    const replacement = 'public-alpine#1025~123e4567-e89b-42d3-a456-426614174001'
    report(registry, 1, 11, 11)
    expect(registry.assign({ base, cap: capacity, open: true }, now)).toBe(base)
    report(registry, 2, 2, 0)
    registry.report(retired, 2, now, 'alpine', 2)
    registry.report(retired, 0, now + 1)
    registry.report(replacement, 1, now + 1, 'alpine', 1)
    const addresses = ['public-alpine#1', 'public-alpine#2', retired]
    const query = new URLSearchParams({ recipe: 'alpine', order: 'availability' })
    for (const address of addresses) query.append('room', address)
    expect(registry.publicDirectory(query, now + 1, capacity)).toMatchObject({
      kind: 'availability', recipeId: 'alpine', addresses, rows: [
        { room: base, availableSeats: 0, joinable: false },
        { room: 'public-alpine#2', availableSeats: 10, joinable: true },
      ],
    })
  })

  it('rejects foreign, noncanonical, duplicate and over-cap batches without affecting ordinary GETs', () => {
    const registry = new RoomRegistry()
    report(registry, 1, 4, 4)
    const makeBatch = (rooms: string[]) => {
      const params = new URLSearchParams({ recipe: 'alpine', order: 'availability' })
      for (const room of rooms) params.append('room', room)
      return params
    }
    const capacityBatch = Array.from({ length: PUBLIC_ROOM_PAGE_SIZE }, (_, i) => `public-alpine#${i + 1}`)
    expect(registry.publicDirectory(makeBatch(capacityBatch), now, capacity)).toMatchObject({
      addresses: capacityBatch, rows: [{ room: base, players: 4 }],
    })
    for (const rooms of [[], ['private-room'], ['public-alpine'], ['public-desert#1'], ['public-alpine#01'],
      ['public-alpine#1', 'public-alpine#1'], [...capacityBatch, 'public-alpine#25']]) {
      expect(registry.publicDirectory(makeBatch(rooms), now, capacity)).toBeNull()
    }
    const withCursor = makeBatch(['public-alpine#1'])
    withCursor.set('cursor', 'invalid')
    expect(registry.publicDirectory(withCursor, now, capacity)).toBeNull()
    expect(rankedPage(registry).rows.map(row => row.room)).toEqual([base])
  })
})
