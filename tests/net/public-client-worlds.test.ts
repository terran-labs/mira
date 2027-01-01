import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLOSE_EJECTED, CLOSE_ROOM_UNAVAILABLE } from '../../shared/protocol'
import { worldSeed } from '../../shared/params'
import { NetClient, roomWsUrl } from '../../src/net'
import { defaultReportTransport, setReportTransport } from '../../src/net/analytics'
import { clearPublicWorldClaim, createPublicWorld, lookupPublicWorld, publicWorldClaim, resolvePublicWorldLink } from '../../src/net/publicWorlds'
import { LobbyAddress } from '../../src/ui/LobbyAddress'

const room = 'public-alpine#1025~3dc0856d-e59d-4239-83c5-db296a418104'
const replacement = 'public-alpine#1025~823aa372-c5f5-4db6-b890-0ea66cf95ab8'
const attempt = '4542de80-99c1-466a-83cc-5b0f8d8afd01'
const proposal = { seed: 843, nameSeed: 6482 }
const world = { room, recipeId: 'alpine', ...proposal }
const worldCode = 'alpine.843~world.nameSeed=6482'

beforeEach(() => {
  setReportTransport(() => {})
  const store = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  })
})
afterEach(() => {
  setReportTransport(defaultReportTransport)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('retired public world links', () => {
  const link = new URLSearchParams({ room, world: worldCode })
  const missing = () => new Response(null, { status: 404 })
  const reserve = (_url: string, init: RequestInit) => Response.json({
    ...JSON.parse(String(init.body)), room: replacement, expiresAt: Date.now() + 30_000, ttlMs: 30_000,
  })

  it('reopens the linked seed pair under a new identity and never reuses the retired proof', async () => {
    const request = vi.fn(reserve).mockImplementationOnce(missing)
    vi.stubGlobal('fetch', request)
    const result = await resolvePublicWorldLink(room, link)
    expect(result).toMatchObject({ room: replacement, recovered: 'alpine', world: proposal })
    expect(request).toHaveBeenCalledTimes(2)
    const body = JSON.parse(String(request.mock.calls[1][1].body))
    expect(body).toEqual({ ...proposal, recipeId: 'alpine', attempt: expect.any(String) })
    expect(publicWorldClaim(replacement)).toBe(body.attempt)
    expect(publicWorldClaim(room)).toBeUndefined()
    await resolvePublicWorldLink(replacement, link)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it.each(['', 'ice.843', 'alpine.0', 'alpine.1000000', 'alpine.123bad'])('uses ordinary assignment without creating a world for "%s"', async world => {
    const request = vi.fn(missing)
    vi.stubGlobal('fetch', request)
    expect(await resolvePublicWorldLink(room, new URLSearchParams({ world }))).toMatchObject({ room: 'public-alpine' })
    expect(request).toHaveBeenCalledOnce()
  })

  it.each(['capacity', 'proposal-conflict'])('does not retry a rejected reservation (%s)', async code => {
    const request = vi.fn().mockReturnValueOnce(missing()).mockReturnValueOnce(Response.json({ code }, { status: 409 }))
    vi.stubGlobal('fetch', request)
    expect(await resolvePublicWorldLink(room, link)).toMatchObject({ room: 'public-alpine' })
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('never creates on an offline lookup or trusts edited seeds over a live directory entry', async () => {
    const request = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockReturnValueOnce(Response.json(world))
    vi.stubGlobal('fetch', request)
    await expect(resolvePublicWorldLink(room, link)).rejects.toMatchObject({ code: 'request-failed' })
    expect(await resolvePublicWorldLink(room, new URLSearchParams({ world: 'alpine.123' }))).toEqual({ room, world })
    expect(request).toHaveBeenCalledTimes(2)
  })

  function connectedClient() {
    return Object.assign(Object.create(NetClient.prototype), {
      ctx: { room, onPublicRoomRecovery: vi.fn() }, assignedRoom: room, arrivalSpawnNeeded: false,
      conn: { open: vi.fn(), close: vi.fn() }, unsentWorld: new Map(), onDisconnect: vi.fn(), stoppedHere: vi.fn(),
    })
  }

  it('reconnects a driver on the same seed without a fresh spawn and bounds replacement attempts', async () => {
    const reports: string[] = []
    setReportTransport(body => reports.push(body))
    const request = vi.fn(reserve)
    vi.stubGlobal('fetch', request)
    const net = connectedClient()
    net.onRoomRefused(CLOSE_ROOM_UNAVAILABLE)
    expect(net.conn.close).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(net.conn.open).toHaveBeenCalledOnce())
    expect(JSON.parse(String(request.mock.calls[0][1].body)).seed).toBe(worldSeed.value)
    expect(net.ctx.onPublicRoomRecovery).toHaveBeenCalledWith(replacement)
    expect(reports.map(body => JSON.parse(body))).toEqual([expect.objectContaining({ kind: 'room_move', code: CLOSE_ROOM_UNAVAILABLE })])
    expect(reports.join('')).not.toContain(room)
    expect(net.arrivalSpawnNeeded).toBe(false)
    expect(net.offlineArrival).toBe('waiting')
    net.onRoomRefused(CLOSE_ROOM_UNAVAILABLE)
    await vi.waitFor(() => expect(net.conn.open).toHaveBeenCalledTimes(2))
    expect(request).toHaveBeenCalledOnce()
    expect(net.room).toBe('public-alpine')
    expect(publicWorldClaim(replacement)).toBeUndefined()
    expect(net.stoppedHere).not.toHaveBeenCalled()
  })

  it('stops on ejection and never lets a late reservation undo a banishment', async () => {
    const request = vi.fn(reserve)
    vi.stubGlobal('fetch', request)
    const ejected = connectedClient()
    ejected.onRoomRefused(CLOSE_EJECTED)
    expect(request).not.toHaveBeenCalled()
    expect(ejected.stoppedHere).toHaveBeenCalledOnce()
    expect(ejected.conn.open).not.toHaveBeenCalled()
    const net = connectedClient()
    net.onRoomRefused(CLOSE_ROOM_UNAVAILABLE)
    net.onEjected({ by: 0, banish: 'permanent', seconds: null })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(net.stoppedHere).toHaveBeenCalledOnce()
    expect(net.conn.open).not.toHaveBeenCalled()
    expect(publicWorldClaim(replacement)).toBeUndefined()
  })

  it('refuses the world of a mismatched welcome, and asks again for its own (#1443)', () => {
    const request = vi.fn()
    vi.stubGlobal('fetch', request)
    const net = Object.assign(connectedClient(), { mics: new Map(), busyRetries: 0 })
    net.conn.reconnectSoon = vi.fn()
    for (let i = 0; i < 9; i++) net.onMessage({ type: 'welcome', room: replacement, params: {} })
    expect(net.stoppedHere).not.toHaveBeenCalled()
    expect(net.room).toBe(room)
    expect(net.conn.reconnectSoon).toHaveBeenCalledTimes(9)
    expect(net.conn.reconnectSoon).toHaveBeenLastCalledWith(5000)
    expect(request).not.toHaveBeenCalled()
  })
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
