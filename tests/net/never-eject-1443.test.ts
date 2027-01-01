/**
 * Nobody is put off the planet they are on because its room service lost track of it (#1443).
 *
 * A player was told "This public planet is no longer available" while driving. Each case is one way
 * that happened, or one way the cure could go wrong:
 * - a deploy: every open tab is then on another release, and was seated in a room of another name;
 * - a lone driver, or two friends, away for more than the 30 seconds a place is held;
 * - an address nobody was ever given, which must stay refused;
 * - empty planets kept in the lobby's lists, or using up the numbers new planets need.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocket, WebSocketServer } from 'ws'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { CLOSE_ROOM_UNAVAILABLE, MAX_ROOM_PLAYERS, parseJson, PROTOCOL_VERSION } from '../../shared/protocol'
import {
  createdPublicRoom, exactPublicBase, exactPublicRoom, MAX_CREATED_PUBLIC_ROOMS, MAX_PUBLIC_ROOMS, type CreatedPublicWorld,
} from '../../shared/publicRooms'
import { createNodeRoomService } from '../../server/nodeRoomServer'
import { PresenceReporter } from '../../server/presenceReporter'
import {
  cleanPublicWorldProposal, PUBLIC_WORLD_HEADER, PublicWorldClaims, publicWorldReservation, WORLD_KEEP_MS, type PublicWorldClaim,
} from '../../server/publicWorldCreation'
import { isPublicBase, PUBLIC_ROOM_HEADER, releaseRoomId, RoomRegistry } from '../../server/registry'
import { Room } from '../../server/room'
import { roomName } from '../../server/util'
import worker, { forgetOwnVersion } from '../../server/worker'

const CURRENT = '26.12.2801', OLDER = '26.12.2517'
const uuid = (n: number) => `9808ab44-ad88-46ac-a408-${String(n).padStart(12, '0')}`
const proposal = (n: number) => ({ recipeId: 'alpine' as const, seed: 1000 + n, nameSeed: 500_000 + n * 7919, attempt: uuid(n) })
const FAKE = `public-alpine#1025~${uuid(999_999)}`
const hello = (extra: object = {}) => JSON.stringify({
  type: 'hello', v: PROTOCOL_VERSION, name: 'Driver', sparseWorld: true, largeWelcome: true, modes: 2, alpineRelief4: true,
  terrainRevision: ALPINE_SIERRA_SETTINGS['terrain.alpineRevision'], params: {}, ...extra,
})

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('a deploy while people are playing', () => {
  const world: CreatedPublicWorld = { room: `public-alpine#1025~${uuid(1)}`, recipeId: 'alpine', seed: 42, nameSeed: 77, expiresAt: 1 }
  const closes: number[] = []

  function deployment(directoryFails = 0) {
    const seated: { id: string; room: string | null; world: string | null }[] = []
    const env = {
      PUBLIC_OVERFLOW: 'runtime',
      ASSETS: { fetch: async () => Response.json({ version: `v${CURRENT}` }) },
      ROOMS: {
        idFromName: (name: string) => name,
        get: (id: string) => ({
          async fetch(req: Request): Promise<Response> {
            if (id !== '#status') {
              seated.push({ id, room: req.headers.get(PUBLIC_ROOM_HEADER), world: req.headers.get(PUBLIC_WORLD_HEADER) })
              return new Response(null, { status: 200 })
            }
            if (directoryFails-- > 0) throw new Error('the directory is restarting')
            const asked = new URL(req.url)
            return asked.pathname === '/public-world-socket' && asked.searchParams.get('room') === world.room
              ? Response.json({ world, pending: false }) : new Response(null, { status: 404 })
          },
        }),
      },
    }
    const join = (query: Record<string, string>) => worker.fetch(
      new Request(`https://mira.cc/ws?${new URLSearchParams(query)}`, { headers: { Upgrade: 'websocket' } }), env as never)
    return { seated, join }
  }

  beforeEach(() => {
    forgetOwnVersion()
    closes.length = 0
    vi.stubGlobal('WebSocketPair', class { 0 = {}; 1 = { accept() {}, send() {}, close(code: number) { closes.push(code) } } })
    const Original = globalThis.Response
    vi.stubGlobal('Response', class extends Original {
      constructor(body?: BodyInit | null, init?: ResponseInit) { super(body, init?.status === 101 ? { ...init, status: 200 } : init) }
    })
  })

  it('brings a tab of the older release back to the made planet it was on, under its own release', async () => {
    const { seated, join } = deployment()
    await join({ room: world.room, rel: OLDER })
    expect(closes).toEqual([])
    expect(seated).toEqual([{ id: releaseRoomId(world.room, OLDER), room: world.room, world: JSON.stringify({ world, pending: false }) }])
  })

  it('keeps each numbered planet apart, so two full ones are not sent to one room', async () => {
    const { seated, join } = deployment()
    await join({ room: 'public-alpine#2', rel: OLDER })
    await join({ room: 'public-alpine', assign: '1', prefer: 'public-alpine#2', rel: OLDER })
    await join({ room: 'public-alpine', assign: '1', prefer: 'public-ice#2', rel: OLDER })
    await join({ room: 'public-alpine', assign: '1', prefer: 'public-alpine#2', full: 'public-alpine#2', rel: OLDER })
    expect(closes).toEqual([])
    expect(seated.map(s => s.id)).toEqual(['public-alpine#2', 'public-alpine#2', 'public-alpine', 'public-alpine'].map(r => releaseRoomId(r, OLDER)))
  })

  it('refuses an address nobody was given, on any release', async () => {
    const { seated, join } = deployment()
    for (const rel of [CURRENT, OLDER]) await join({ room: FAKE, rel })
    expect(seated).toEqual([])
    expect(closes).toEqual([CLOSE_ROOM_UNAVAILABLE, CLOSE_ROOM_UNAVAILABLE])
  })

  it('waits out a directory that restarts with the deploy', async () => {
    const { seated, join } = deployment(2)
    await join({ room: world.room, rel: OLDER })
    expect(closes).toEqual([])
    expect(seated).toHaveLength(1)
  })
})

describe('a made planet nobody is on for a while', () => {
  function directory() {
    const registry = new RoomRegistry(), stored = new Map<string, PublicWorldClaim>()
    const wake = () => new PublicWorldClaims(
      room => registry.entry(room), (room, now) => registry.publicInUse(room, now), (recipe, now) => registry.publicWorldsInBiome(recipe, now), {
        put: async claim => { stored.set(claim.room, structuredClone(claim)) }, remove: async room => { stored.delete(room) },
      }, stored.values())
    return { registry, stored, wake }
  }
  async function make(worlds: PublicWorldClaims, n: number, now: number): Promise<CreatedPublicWorld> {
    const made = await worlds.reserve(proposal(n), now)
    if (typeof made === 'string') throw new Error(made)
    expect(await worlds.consume(made.room, proposal(n).attempt, now)).toBe(true)
    return made
  }

  it('keeps its address, seeds and name through a restart, and stays out of every list', async () => {
    const { registry, wake } = directory()
    let now = 1_000_000, worlds = wake()
    const made = await make(worlds, 1, now)
    registry.report(made.room, 2, now, 'alpine', 2, 0, made.seed, 4242)
    await worlds.seen(made.room, now, 4242) // renamed by its host
    registry.report(made.room, 0, now += 1000, 'alpine', 0, 0)
    await worlds.seen(made.room, now)
    for (const away of [31_000, 10 * 60_000, 20 * 60 * 60_000]) {
      now += away
      worlds = wake()
      const back = worlds.forSocket(made.room, now)
      expect(back).toMatchObject({ pending: false, world: { room: made.room, seed: made.seed, nameSeed: 4242 } })
      expect(worlds.forGuest(made.room)).toMatchObject({ seed: made.seed, nameSeed: 4242 })
      expect(registry.publicDirectory(new URLSearchParams('recipe=alpine&order=recommended'), now, MAX_ROOM_PLAYERS)).toMatchObject({ rows: [], total: 0 })
      expect(registry.presence(now).byRecipe).toEqual([])
      expect(worlds.forSocket(FAKE, now)).toBeNull()
      expect(worlds.canReport(FAKE, 1, 0)).toBe(false)
    }
    // Back on it, it is listed again (the list is made afresh every five seconds).
    expect(worlds.canReport(made.room, 1, 0)).toBe(true)
    registry.report(made.room, 1, now += 5000, 'alpine', 1, 0, made.seed, 4242)
    expect(registry.publicDirectory(new URLSearchParams('recipe=alpine&order=recommended'), now, MAX_ROOM_PLAYERS)).toMatchObject({ total: 1 })
  })

  it('reopens on the same ground with the same friends, whichever comes back first', async () => {
    const made: CreatedPublicWorld = { room: `public-alpine#1025~${uuid(1)}`, recipeId: 'alpine', seed: 42318, nameSeed: 88432, expiresAt: 1 }
    const join = (room: Room, extra: object = {}) => {
      const sent: { type: string; [key: string]: unknown }[] = [], closed: number[] = []
      const peer = { send(data: string | Uint8Array) { if (typeof data === 'string') sent.push(JSON.parse(data)) }, close(code: number) { closed.push(code) } }
      room.connect(peer); room.receive(peer, hello(extra))
      expect(closed).toEqual([])
      return sent.find(m => m.type === 'welcome')!
    }
    const first = new Room(made.room, { createdWorld: made })
    join(first, { claim: uuid(1) })
    // Its room object forgets an emptied world, so the return is into a new one, and without the spent proof.
    const again = new Room(made.room, { createdWorld: made })
    const one = join(again), two = join(again)
    expect([one.room, two.room]).toEqual([made.room, made.room])
    expect(two.players).toHaveLength(2)
    const ground = (room: Room) => Object.fromEntries(Object.entries(room.snapshot().params).filter(([id]) => /^(terrain|world)\./.test(id)))
    expect(ground(again)).toEqual(ground(first))
  })

  it('makes way for new planets: names at once, addresses after a week or when every number is taken', async () => {
    const { registry, stored, wake } = directory()
    const worlds = wake()
    let now = 1_000_000
    const all: CreatedPublicWorld[] = []
    for (let n = 1; n <= MAX_CREATED_PUBLIC_ROOMS; n++) all.push(await make(worlds, n, now += 200_000))
    expect(new Set(all.map(w => createdPublicRoom(w.room)!.slot)).size).toBe(MAX_CREATED_PUBLIC_ROOMS)
    // The oldest is occupied, on another release: it is seen, and is not the one to go.
    now += 200_000
    await worlds.seen(all[0].room, now)
    const next = await make(worlds, 5000, now)
    expect(worlds.forSocket(all[0].room, now)).not.toBeNull()
    expect(worlds.forSocket(all[1].room, now)).toBeNull()
    expect(createdPublicRoom(next.room)!.slot).toBe(createdPublicRoom(all[1].room)!.slot)
    expect(stored.size).toBe(MAX_CREATED_PUBLIC_ROOMS)
    // An empty planet does not hold its seeds and name back.
    now += 200_000
    expect(await worlds.reserve({ ...proposal(700), attempt: uuid(6000) }, now)).toMatchObject({ seed: proposal(700).seed })
    // Occupied ones do, and are never given up.
    registry.report(all[900].room, 1, now, 'alpine', 1, 0, all[900].seed, all[900].nameSeed)
    expect(await worlds.reserve({ ...proposal(901), attempt: uuid(6001) }, now)).toBe('proposal-conflict')
    now += WORLD_KEEP_MS
    registry.report(all[900].room, 1, now, 'alpine', 1, 0, all[900].seed, all[900].nameSeed)
    await make(worlds, 7000, now)
    expect([...stored.keys()]).toContain(all[900].room)
    expect(stored.size).toBeLessThan(5)
  })
})

describe('the Node room server', () => {
  it('lets both friends back onto a planet that emptied, and no one onto an invented one', async () => {
    const service = createNodeRoomService({
      Room: Room as never, WebSocketServer, WebSocket, roomName, parseJson, PROTOCOL_VERSION,
      RoomRegistry: RoomRegistry as never, PresenceReporter: PresenceReporter as never, PublicWorldClaims: PublicWorldClaims as never,
      isPublicBase, cleanPublicWorldProposal, publicWorldReservation, createdPublicRoom, exactPublicBase, exactPublicRoom,
    }, { resolveChannel: () => 'production' })
    const http = createServer((req, res) => { if (!service.handleHttp(req, res)) { res.writeHead(404); res.end() } })
    http.on('upgrade', service.handleUpgrade)
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
    const host = `127.0.0.1:${(http.address() as AddressInfo).port}`
    const join = (room: string, extra: object = {}) => new Promise<{ ws: WebSocket; room?: string; players?: unknown[]; code?: number }>((resolve, reject) => {
      const ws = new WebSocket(`ws://${host}/ws?room=${encodeURIComponent(room)}`)
      ws.on('open', () => ws.send(hello(extra)))
      ws.on('message', (data, binary) => { const m = binary ? null : JSON.parse(String(data)); if (m?.type === 'welcome') resolve({ ws, room: m.room, players: m.players }) })
      ws.on('close', code => resolve({ ws, code }))
      ws.on('error', reject)
    })
    try {
      const made = await (await fetch(`http://${host}/public-worlds`, { method: 'POST', body: JSON.stringify(proposal(1)) })).json() as CreatedPublicWorld
      expect(createdPublicRoom(made.room)!.slot).toBe(MAX_PUBLIC_ROOMS + 1)
      expect((await join(made.room, { claim: proposal(1).attempt })).room).toBe(made.room)
      expect((await join(made.room)).players).toHaveLength(2)
      for (const ws of service.sockets.clients) ws.close()
      // No resume secret, so no place is held: this is the state 30 seconds after a drop.
      await vi.waitFor(() => expect(service.rooms.size).toBe(0))
      const back = [await join(made.room), await join(made.room)]
      expect(back.map(b => b.room)).toEqual([made.room, made.room])
      expect(back[1].players).toHaveLength(2)
      expect((await join(FAKE)).code).toBe(CLOSE_ROOM_UNAVAILABLE)
    } finally {
      await service.close()
      await new Promise(resolve => http.close(resolve))
    }
  })
})
