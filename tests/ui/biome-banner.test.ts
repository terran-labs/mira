import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchRecommendedPublicRooms, mergeRankedPublicRooms, PublicDirectoryCursorExpired, rankedRoomJoinable, type RankedPublicRoom } from '../../src/ui/galaxy/publicDirectory'

function row(slot: number, patch: Partial<RankedPublicRoom> = {}): RankedPublicRoom {
  return {
    recipeId: 'alpine', room: slot === 1 ? 'public-alpine' : `public-alpine#${slot}`, slot,
    players: 5, active: 3, held: 1, capacity: 12, availableSeats: 6, joinable: true,
    ...patch,
  }
}

describe('biome banner directory', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('preserves server recommendation order while a newly full room moves behind joinable rows', () => {
    const reached = [row(3), row(8), row(9, { players: 0, active: 0, held: 1 })]
    const next = [row(3, { players: 11, held: 1, availableSeats: 0 }), row(9, { players: 0, active: 0 }), row(2)]
    const result = mergeRankedPublicRooms(reached, next)
    expect(result.map(room => room.slot)).toEqual([8, 2, 3])
    expect(rankedRoomJoinable(result[2])).toBe(false)
    expect(rankedRoomJoinable(row(1, { joinable: false }))).toBe(false)
    expect(mergeRankedPublicRooms([], [row(1, { players: 0, active: 0 })])).toEqual([])
  })

  it('keeps opaque pagination and drops rows outside their exact public identities', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({
      version: 1, generatedAt: Date.now(), ttlMs: 45_000, total: 2, next: null, nextCursor: 'another-page',
      rows: [row(2), row(3, { room: 'public-alpine#9' }), row(4, { room: 'private' }),
        row(5, { recipeId: 'desert' }), row(1025, { room: 'public-alpine#1025~not-a-room-id' })],
    }))
    vi.stubGlobal('fetch', fetcher)
    const result = await fetchRecommendedPublicRooms('alpine', 'page+/?', new AbortController().signal)
    const [path] = fetcher.mock.calls[0]
    expect(new URL(path, 'https://local.test').searchParams.get('cursor')).toBe('page+/?')
    expect(new URL(path, 'https://local.test').searchParams.get('order')).toBe('recommended')
    expect(result.rows.map(room => room.room)).toEqual(['public-alpine#2'])
  })

  it('identifies an expired continuation so the UI can restart at page one', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 409 })))
    await expect(fetchRecommendedPublicRooms('alpine', 'expired', new AbortController().signal)).rejects.toBeInstanceOf(PublicDirectoryCursorExpired)
  })
})
