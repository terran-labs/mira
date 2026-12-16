import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PublicRoomPage, PublicRoomRow } from '../../shared/publicRooms'
import { inviteAddress } from '../../src/ui/LobbyAddress'
import { canCreateNewWorld, createNewWorldForMe, newWorldOccupancyQuery, observeNewWorldOccupancy } from '../../src/ui/galaxy/newWorldForMe'

const now = 50_000
const selected = { address: 'public-alpine#2', seed: 4242, nameSeed: 172 }
const occupied: PublicRoomRow = {
  room: selected.address, recipeId: 'alpine', slot: 2, players: 1, active: 0, held: 0, capacity: 12, joinable: false,
}

function page(...rows: PublicRoomRow[]): PublicRoomPage {
  return { version: 1, generatedAt: now, ttlMs: 45_000, total: rows.length, rows, next: null }
}

describe('New World for Me', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
  it('looks up the exact selected slot, including the unsuffixed anchor identity', () => {
    expect(newWorldOccupancyQuery('public-alpine')?.toString()).toBe('recipe=alpine&slot=1')
    expect(newWorldOccupancyQuery('public-alpine#1')?.toString()).toBe('recipe=alpine&slot=1')
    expect(newWorldOccupancyQuery(selected.address)?.toString()).toBe('recipe=alpine&slot=2')
    expect(newWorldOccupancyQuery('public-friends')).toBeNull()
    expect(newWorldOccupancyQuery('public-alpine#02')).toBeNull()
  })

  it('counts paused humans and ignores slots with only holds, bots or reservations', () => {
    expect(canCreateNewWorld(selected.address, page(occupied), now)).toBe(true)
    const anchor = { ...occupied, slot: 1, room: 'public-alpine' }
    expect(canCreateNewWorld('public-alpine#1', page(anchor), now)).toBe(true)
    expect(canCreateNewWorld(selected.address, page(anchor), now)).toBe(false)
    expect(canCreateNewWorld(selected.address, page({ ...occupied, room: 'friends' }), now)).toBe(false)
    const noHumans = { ...occupied, players: 0, held: 12, bots: 12, reservations: 12 }
    expect(canCreateNewWorld(selected.address, page(noHumans), now)).toBe(false)
    expect(canCreateNewWorld(selected.address, null, now)).toBe(false)
    expect(canCreateNewWorld(selected.address, page(occupied), now + page().ttlMs)).toBe(false)
  })

  it('ignores a response after changing worlds and expires a confirmed occupancy report', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    let finish: (response: Response) => void = () => {}
    const fetch = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
      .mockImplementationOnce(() => Promise.resolve(Response.json(page(occupied))))
    vi.stubGlobal('fetch', fetch)
    const changed = vi.fn()
    const stale = new AbortController()
    const oldSelection = observeNewWorldOccupancy(selected.address, stale.signal, changed)
    stale.abort()
    finish(Response.json(page(occupied)))
    await oldSelection
    expect(changed).not.toHaveBeenCalled()

    await observeNewWorldOccupancy(selected.address, new AbortController().signal, changed)
    expect(changed).toHaveBeenLastCalledWith(page(occupied))
    vi.advanceTimersByTime(page().ttlMs)
    expect(changed).toHaveBeenLastCalledWith(null)
  })

  it('creates one shareable room per activation and keeps the displayed world seeds', () => {
    const firstRoom = 'p-abcdefghijklmnopqrstuv'
    const secondRoom = 'p-zyxwvutsrqponmlkjihgfe'
    const newRoom = vi.fn().mockReturnValueOnce(firstRoom).mockReturnValueOnce(secondRoom)
    const navigate = vi.fn<(url: URL) => void>()
    const roomURL = (room: string) => {
      const url = new URL('https://mira.cc/?v=26.12.1513&autoplay=1&world=desert.1')
      url.searchParams.set('room', room)
      return url
    }
    const open = createNewWorldForMe({ roomURL, navigate, newRoom })
    expect(open(selected, page(), now)).toBe(false)
    expect(newRoom).not.toHaveBeenCalled()
    expect(open(selected, page(occupied), now)).toBe(true)
    expect(open(selected, page(occupied), now)).toBe(false)
    expect(newRoom).toHaveBeenCalledTimes(1)
    const [first] = navigate.mock.calls[0]
    const world = 'alpine.4242~world.nameSeed=172'
    expect(first.searchParams.get('room')).toBe(firstRoom)
    expect(first.searchParams.get('world')).toBe(world)
    expect(first.searchParams.get('autoplay')).toBe('1')
    const invite = new URL(inviteAddress(first, firstRoom, world))
    expect(invite.searchParams.get('room')).toBe(firstRoom)
    expect(invite.searchParams.get('world')).toBe(world)
    expect(invite.searchParams.get('v')).toBe('26.12.1513')

    const openAgain = createNewWorldForMe({ roomURL, navigate, newRoom })
    expect(openAgain(selected, page(occupied), now)).toBe(true)
    expect(navigate.mock.calls[1][0].searchParams.get('room')).toBe(secondRoom)
  })
})
