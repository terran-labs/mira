/**
 * The room server's storage of a room's build (#542), through the real room object.
 *
 * The room object sleeps when nobody is sending and is made again from its storage and its
 * sockets. The bugs each case would catch:
 *  - the build held only in memory: a room that slept with its builder still connected woke with
 *    no base, and a player joining then saw bare ground;
 *  - a base left in storage after the room emptied, there for the next stranger to find.
 * tests/build/room-sync.test.ts holds the room's own rules; this holds the wiring to storage.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUILD_STORE_KEYS } from '../../server/room'
import { RoomDO } from '../../server/worker'
import { PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'

const KEY = 'mira:7:3'
const hello = (name: string, rejoin: boolean) =>
  JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, params: { 'game.rejoin': rejoin }, buildSync: 1 })
const half = (h: string, q: number, d: unknown[]) => JSON.stringify({ type: 'build', h, w: KEY, q, i: 0, n: 1, d })
const PIECES = [{ id: 1, k: 'pad', x: 10, y: 40, z: -5, r: 0, s: 1, g: 1 }, { id: 2, k: 'dome', x: 20, y: 41, z: -9, r: 0.5, s: 1, g: 1 }]
const STAMPS = [[0, 5, 6, 30, 4], [0, 50, -60, 20, 2]]

class FakeSocket {
  json: ServerMessage[] = []
  constructor(public attachment: unknown) {}
  send(data: string | Uint8Array) { if (typeof data === 'string') this.json.push(JSON.parse(data)) }
  close() {}
  serializeAttachment(v: unknown) { this.attachment = v }
  deserializeAttachment() { return this.attachment }
  builds() { return this.json.filter((m): m is Extract<ServerMessage, { type: 'build' }> => m.type === 'build') }
}

/** One room object over `sockets` and `store`; made again with the same two, it is the room after a sleep. */
function roomObject(sockets: FakeSocket[], store: Map<string, unknown>): RoomDO {
  const state = {
    storage: {
      get: async (k: string) => store.get(k), put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)) },
      delete: async (k: string) => store.delete(k), deleteAll: async () => { store.clear() }, setAlarm: async () => {},
    },
    waitUntil: () => {}, acceptWebSocket: () => {}, getWebSockets: () => sockets,
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>) => fn(),
  }
  const env = { ROOMS: { idFromName: () => ({}), get: () => ({ fetch: async () => new Response(null, { status: 204 }) }) } }
  return new RoomDO(state as never, env as never)
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

afterEach(() => { vi.restoreAllMocks() })

describe('the room object keeps a build through its sleep', () => {
  it('wakes with every half its builder sent, and gives them to a player who joins then', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const store = new Map<string, unknown>()
    const builder = new FakeSocket({ room: 'base-542', at: 1 })
    const sockets = [builder]
    const first = roomObject(sockets, store)
    await settle()
    first.webSocketMessage(builder as never, hello('Builder', true))
    first.webSocketMessage(builder as never, half('s', 1, STAMPS))
    first.webSocketMessage(builder as never, half('p', 2, PIECES))
    await settle()
    for (const key of ['build:meta', 'build:s', 'build:p']) expect(store.has(key), key).toBe(true)

    // The sleep: a new object over the same socket and storage. Its first event is a newcomer.
    const woken = roomObject(sockets, store)
    await settle()
    const late = new FakeSocket({ room: 'base-542', at: 2 })
    sockets.push(late)
    woken.webSocketMessage(late as never, hello('Late', true))
    await settle()
    const welcome = late.json.find(m => m.type === 'welcome') as Extract<ServerMessage, { type: 'welcome' }>
    expect(welcome.buildWorld).toBe(KEY)
    const got = Object.fromEntries(late.builds().map(m => [m.h, m.d]))
    // The room's own numbers name the pieces, and go on from where they were.
    expect(got.p).toEqual(PIECES.map((p, i) => ({ ...p, id: late.builds().find(m => m.h === 'p')!.ns[i] })))
    expect(got.s).toEqual(STAMPS)
    expect(got.c).toEqual([])
    expect(got.r).toEqual([])
  })

  it('goes on sending what is built to players who were there before it slept', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const store = new Map<string, unknown>()
    const builder = new FakeSocket({ room: 'on-542', at: 1 }), guest = new FakeSocket({ room: 'on-542', at: 2 })
    const sockets = [builder, guest]
    const first = roomObject(sockets, store)
    await settle()
    first.webSocketMessage(builder as never, hello('Builder', true))
    first.webSocketMessage(guest as never, hello('Guest', true))
    first.webSocketMessage(builder as never, half('p', 1, PIECES))
    await settle()
    const woken = roomObject(sockets, store)
    await settle()
    guest.json.length = 0
    woken.webSocketMessage(builder as never, JSON.stringify({ type: 'build-edit', h: 'p', w: KEY, q: 2, add: [{ ...PIECES[0], x: 90 }], drop: [] }))
    woken.webSocketMessage(builder as never, half('s', 3, STAMPS))
    await settle()
    expect(guest.json.filter(m => m.type === 'build-edit').length).toBe(1)
    expect(guest.builds().map(m => m.d)).toEqual([STAMPS])
  })

  it('leaves nothing of the build in storage once the room has emptied', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const store = new Map<string, unknown>()
    const builder = new FakeSocket({ room: 'gone-542', at: 1 })
    const sockets = [builder]
    const first = roomObject(sockets, store)
    await settle()
    first.webSocketMessage(builder as never, hello('Builder', false))
    first.webSocketMessage(builder as never, half('p', 1, PIECES))
    await settle()
    expect(store.has('build:p')).toBe(true)
    sockets.length = 0
    await first.webSocketClose(builder as never, 1001, 'gone', true)
    await settle()
    for (const key of BUILD_STORE_KEYS) expect(store.has(key), key).toBe(false)
    expect(store.has('room')).toBe(false)
  })
})
