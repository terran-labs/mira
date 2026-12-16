import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { roomWsUrl } from '../../src/net'
import { clearPublicWorldClaim, createPublicWorld, lookupPublicWorld, publicWorldClaim } from '../../src/net/publicWorlds'
import { LobbyAddress } from '../../src/ui/LobbyAddress'

const room = 'public-alpine#1025~3dc0856d-e59d-4239-83c5-db296a418104'
const replacement = 'public-alpine#1025~823aa372-c5f5-4db6-b890-0ea66cf95ab8'
const attempt = '4542de80-99c1-466a-83cc-5b0f8d8afd01'
const proposal = { seed: 843, nameSeed: 6482 }
const world = { room, recipeId: 'alpine', ...proposal }
const worldCode = 'alpine.843~world.nameSeed=6482'

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('generated public world identity', () => {
  it('reserves the previewed planet and confines the claim to that exact room', async () => {
    const response = { ...world, expiresAt: Date.now() + 30_000, ttlMs: 30_000 }
    const request = vi.fn(async (_path: string, _init: RequestInit) => Response.json(response))
    vi.stubGlobal('fetch', request)

    await expect(createPublicWorld('alpine', proposal, attempt)).resolves.toEqual(response)
    const [path, init] = request.mock.calls[0]
    expect(path).toBe('/public-worlds')
    expect(JSON.parse(String(init.body))).toEqual({ recipeId: 'alpine', ...proposal, attempt })
    expect(publicWorldClaim(room)).toBe(attempt)
    expect(publicWorldClaim(replacement)).toBeUndefined()
    vi.stubGlobal('location', new URL('https://mira.cc/'))
    const socket = new URL(roomWsUrl(room))
    expect(socket.searchParams.get('room')).toBe(room)
    expect(socket.searchParams.has('assign')).toBe(false)
    expect(socket.href).not.toContain(attempt)
    clearPublicWorldClaim(room)
    expect(publicWorldClaim(room)).toBeUndefined()
  })

  it('uses the remaining lifetime even when the phone clock is ahead of the server', async () => {
    const serverNow = Date.now()
    const phoneNow = serverNow + 10 * 60_000
    const ttlMs = 30_000
    const response = { ...world, expiresAt: serverNow + ttlMs, ttlMs }
    const clock = vi.spyOn(Date, 'now').mockReturnValue(phoneNow)
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(response)))

    await expect(createPublicWorld('alpine', proposal, attempt)).resolves.toEqual(response)
    expect(publicWorldClaim(room)).toBe(attempt)
    clock.mockReturnValue(phoneNow + ttlMs - 1)
    expect(publicWorldClaim(room)).toBe(attempt)
    clock.mockReturnValue(phoneNow + ttlMs)
    expect(publicWorldClaim(room)).toBeUndefined()
  })

  it('does not create another attempt when a retry returns an expired claim', async () => {
    const request = vi.fn(async () => Response.json({ ...world, expiresAt: Date.now(), ttlMs: 0 }))
    vi.stubGlobal('fetch', request)

    await expect(createPublicWorld('alpine', proposal, attempt)).rejects.toMatchObject({ code: 'request-failed' })
    expect(request).toHaveBeenCalledTimes(1)
    expect(publicWorldClaim(room)).toBeUndefined()
  })

  it('reports a proposal conflict and rejects any different preview or replacement', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 'proposal-conflict' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ ...world, seed: 5, expiresAt: Date.now() + 30_000, ttlMs: 30_000 }))
      .mockResolvedValueOnce(Response.json({ ...world, room: replacement }))
    vi.stubGlobal('fetch', request)

    await expect(createPublicWorld('alpine', proposal, attempt)).rejects.toMatchObject({ code: 'proposal-conflict' })
    await expect(createPublicWorld('alpine', proposal, attempt)).rejects.toMatchObject({ code: 'request-failed' })
    expect(publicWorldClaim(room)).toBeUndefined()
    await expect(lookupPublicWorld(room)).rejects.toMatchObject({ code: 'request-failed' })
    const [path] = request.mock.calls[2]
    expect(new URL(String(path), 'https://mira.cc').searchParams.get('room')).toBe(room)
  })

  it('carries the new exact room and preview through a switch, invite and reload', () => {
    const location = { href: `https://mira.cc/?room=${encodeURIComponent(replacement)}&world=alpine.5&v=26.12.1501` }
    const address = new LobbyAddress(location, {
      state: null,
      replaceState(_state, _title, url) { location.href = String(url) },
    })
    address.showLobby()
    address.showPlay(room, worldCode)
    for (const url of [address.playURL(), address.vehicleReloadURL(room, 'alpine'), new URL(address.inviteURL(room, worldCode))]) {
      expect(url.searchParams.get('room')).toBe(room)
      expect(url.searchParams.get('world')).toBe(worldCode)
      expect(url.searchParams.get('v')).toBe('26.12.1501')
      expect(url.href).not.toContain(attempt)
    }
    address.showPlay('public-alpine')
    expect(address.playURL().searchParams.has('world')).toBe(false)
  })
})
