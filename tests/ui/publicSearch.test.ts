import { afterEach, describe, expect, it, vi } from 'vitest'
import { searchPublicRooms } from '../../src/ui/galaxy/publicSearch'

const room = { room: 'public-alpine#2', recipeId: 'alpine', slot: 2, joinable: true }
const zora = { kind: 'player', label: 'Žora', world: 'Northern Reach', room }
const response = (hits: unknown) => Response.json({ hits })

afterEach(() => vi.unstubAllGlobals())

describe('Spotlight public search', () => {
  it('posts a folded, bounded query and preserves duplicate names with distinct exact public destinations', async () => {
    const other = { ...room, room: 'public-alpine#3', slot: 3 }
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) => response([
      zora, zora, { ...zora, room: other },
      { ...zora, room: { ...room, room: 'friends-trip' } },
      { ...zora, label: 'Unrelated player' },
      { kind: 'world', label: 'Zoral', world: 'Zoral', room },
    ]))
    vi.stubGlobal('fetch', fetcher)
    const rows = await searchPublicRooms('  ŽÓra  ', new AbortController().signal)
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0][0]).toBe('/public-rooms')
    expect(fetcher.mock.calls[0][1]).toMatchObject({ method: 'POST', body: '{"query":"zora"}', cache: 'no-store', referrerPolicy: 'origin' })
    expect(rows.map(row => [row.kind, row.room.room])).toEqual([
      ['player', room.room], ['player', other.room], ['world', room.room],
    ])
    expect(rows[0]?.detail).not.toEqual(rows[1]?.detail)
    expect(rows[0]?.id).not.toEqual(rows[1]?.id)
  })

  it('avoids empty and oversized requests, and rejects a failed request rather than returning no matches', async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 503 }))
    vi.stubGlobal('fetch', fetcher)
    const signal = new AbortController().signal
    await expect(searchPublicRooms('  ', signal)).resolves.toEqual([])
    await expect(searchPublicRooms('a'.repeat(65), signal)).resolves.toEqual([])
    expect(fetcher).not.toHaveBeenCalled()
    await expect(searchPublicRooms('zora', signal)).rejects.toThrow('unavailable')
  })

  it('discards a response that resolves after its search is canceled', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', vi.fn(async () => {
      controller.abort()
      return response([zora])
    }))
    await expect(searchPublicRooms('zora', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
})
