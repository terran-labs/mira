/**
 * The room's own clock (Room.needsClock, CLOCK_MS) and the Worker's alarm that runs it.
 *
 * Bug this guards against: two production releases were rolled back because a player alone on
 * the hill was shown holding it for 15 s and scored 0 or 1 points. The room only ticked when a
 * client message arrived, so quiet or stalled pages stopped the scoring.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLOCK_MS, type Peer, Room } from '../../server/room'
import { RoomDO } from '../../server/worker'
import { REJOIN_GRACE } from '../../src/modes/params'
import { PROTOCOL_VERSION, type ServerMessage, type WireState, encodeState } from '../../shared/protocol'
import { emptyInputLike } from './helpers'

class FakePeer implements Peer {
  json: ServerMessage[] = []
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') this.json.push(JSON.parse(data))
  }
  close(): void {}
  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    for (let i = this.json.length - 1; i >= 0; i--) if (this.json[i].type === type) return this.json[i] as never
    return undefined
  }
}

const zone = { x: 100, z: 0, inner: 20, outer: 40, yMin: 40, yMax: 80 }
const inside: [number, number, number] = [130, 50, 0]
const elsewhere: [number, number, number] = [0, 0, 0]

let clock = 0
let room: Room

const hello = (name: string, params: Record<string, number | boolean> = {}) =>
  JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, params })
function state(p: [number, number, number], extra: Partial<WireState> = {}): Uint8Array {
  return encodeState({ id: 0, t: clock / 1000, p, q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(), ...extra })
}
function join(name: string, params: Record<string, number | boolean> = {}): { peer: FakePeer; id: number } {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, hello(name, params))
  return { peer, id: peer.last('welcome')!.id }
}
const send = (peer: Peer, msg: object) => room.receive(peer, JSON.stringify(msg))

/** A and B in King of the Hill with a zone, A on the hill and B away, both having just spoken. */
function hill() {
  const a = join('A', { 'game.mode': 1 })
  const b = join('B')
  send(a.peer, { type: 'zone', zone })
  room.receive(a.peer, state(inside))
  room.receive(b.peer, state(elsewhere))
  return { a, b }
}
/** Room time passes with no client messages at all; only the clock ticks the room. */
function clockOnly(ms: number) {
  for (let t = 0; t < ms; t += CLOCK_MS) {
    clock += CLOCK_MS
    if (room.needsClock) room.tick()
  }
}
const score = (peer: FakePeer, id: number) => peer.last('game')!.game.scores[id] ?? 0

beforeEach(() => {
  clock = 100_000
  room = new Room('clock', { now: () => clock })
})

describe("the room's own clock", () => {
  it('scores a holder alone on the hill with no client messages', () => {
    const { a, b } = hill()
    expect(room.needsClock).toBe(true)
    // A two second stall, then the page speaks again (a teleport, a phone under load): the
    // hill does not flap to nobody, and every second of room time is paid.
    clockOnly(2 * CLOCK_MS)
    expect(b.peer.last('game')!.game.koth.holder).toBe(a.id)
    room.receive(a.peer, state(inside))
    const before = score(b.peer, a.id)
    for (let i = 0; i < 10; i++) {
      clockOnly(CLOCK_MS)
      // The page reports its position about once every two seconds of room time: stalled.
      if (i % 2) room.receive(a.peer, state(inside))
    }
    expect(score(b.peer, a.id) - before).toBeGreaterThanOrEqual(9)
    expect(score(b.peer, a.id) - before).toBeLessThanOrEqual(10)
  })

  it('lets go of a page that has truly stopped, rather than scoring it forever', () => {
    const { a, b } = hill()
    clockOnly(10 * CLOCK_MS)
    expect(b.peer.last('game')!.game.koth.holder).toBe(0)
    expect(score(b.peer, a.id)).toBeLessThanOrEqual(3)
  })

  it('does not score while two are inside', () => {
    const { a, b } = hill()
    room.receive(b.peer, state(inside))
    for (let i = 0; i < 10; i++) {
      clockOnly(CLOCK_MS)
      room.receive(a.peer, state(inside))
      room.receive(b.peer, state(inside))
    }
    expect(b.peer.last('game')!.game.koth.contested).toBe(true)
    expect(score(b.peer, a.id)).toBe(0)
    expect(score(b.peer, b.id)).toBe(0)
  })

  it('a paused holder or a held place does not score', () => {
    const { a, b } = hill()
    room.receive(a.peer, state(inside, { paused: true }))
    for (let i = 0; i < 5; i++) {
      clockOnly(CLOCK_MS)
      room.receive(a.peer, state(inside, { paused: true }))
      room.receive(b.peer, state(elsewhere))
    }
    expect(score(b.peer, a.id)).toBe(0)
    // Back on the hill, then the socket drops: the place is held for a rejoin (game.rejoin)
    // with A's last state inside the zone, and must not keep scoring.
    room.receive(a.peer, state(inside))
    clockOnly(CLOCK_MS)
    room.disconnect(a.peer)
    const before = score(b.peer, a.id)
    for (let i = 0; i < 5; i++) {
      clockOnly(CLOCK_MS)
      room.receive(b.peer, state(elsewhere))
    }
    expect(b.peer.last('game')!.game.koth.holder).toBe(0)
    expect(score(b.peer, a.id)).toBe(before)
  })

  it('counts each moment once when messages and the clock interleave', () => {
    const { a, b } = hill()
    // Ten seconds of room time: states every 50 ms and a clock tick every second between them,
    // sometimes in the same millisecond.
    for (let ms = 0; ms < 10_000; ms += 50) {
      clock += 50
      room.receive(a.peer, state(inside))
      if (ms % 1000 === 0) room.tick()
      if (ms % 2000 === 0) room.tick()
    }
    expect(score(b.peer, a.id)).toBeGreaterThanOrEqual(9)
    expect(score(b.peer, a.id)).toBeLessThanOrEqual(10)
  })

  it('needs no clock with nobody connected and playing, or in Explore', () => {
    expect(room.needsClock).toBe(false)
    const { a, b } = hill()
    expect(room.needsClock).toBe(true)
    room.receive(a.peer, state(inside, { paused: true }))
    room.receive(b.peer, state(elsewhere, { paused: true }))
    expect(room.needsClock).toBe(false)
    room.disconnect(a.peer)
    room.disconnect(b.peer)
    expect(room.needsClock).toBe(false)

    room = new Room('explore', { now: () => clock })
    const c = join('C', { 'game.mode': 0 })
    room.receive(c.peer, state(elsewhere))
    expect(room.needsClock).toBe(false)
  })
})

/** The Worker's Durable Object with a fake runtime: sockets, storage and its single alarm. */
describe('RoomDO runs the clock with its alarm', () => {
  class FakeSocket {
    sent: string[] = []
    constructor(private attachment: unknown) {}
    send(data: unknown): void {
      if (typeof data === 'string') this.sent.push(data)
    }
    close(): void {}
    serializeAttachment(value: unknown): void {
      this.attachment = value
    }
    deserializeAttachment(): unknown {
      return this.attachment
    }
    lastGame(): Extract<ServerMessage, { type: 'game' }> {
      const games = this.sent.map((s) => JSON.parse(s) as ServerMessage).filter((m) => m.type === 'game')
      return games[games.length - 1] as never
    }
  }
  let sockets: FakeSocket[]
  let alarms: number[]
  let durable: RoomDO

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    sockets = []
    alarms = []
    const state = {
      storage: {
        get: async () => undefined,
        put: async () => {},
        deleteAll: async () => {},
        setAlarm: async (at: number) => { alarms.push(at) },
      },
      waitUntil: () => {},
      acceptWebSocket: () => {},
      getWebSockets: () => sockets,
      blockConcurrencyWhile: async <T>(fn: () => Promise<T>) => fn(),
    }
    const env = { ROOMS: { idFromName: () => ({}), get: () => ({ fetch: async () => new Response(null, { status: 204 }) }) }, ASSETS: { fetch: async () => new Response() } }
    durable = new RoomDO(state as never, env as never)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const now = () => Date.now()
  const msgState = (p: [number, number, number]) =>
    encodeState({ id: 0, t: now() / 1000, p, q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike() }).buffer as ArrayBuffer

  it('keeps scoring on alarms alone, and schedules nothing once nobody needs it', async () => {
    const a = new FakeSocket({ room: 'hill' })
    const b = new FakeSocket({ room: 'hill' })
    sockets.push(a, b)
    durable.webSocketMessage(a as never, hello('A', { 'game.mode': 1 }))
    durable.webSocketMessage(b as never, hello('B'))
    expect(alarms).toEqual([])
    durable.webSocketMessage(a as never, JSON.stringify({ type: 'zone', zone }))
    durable.webSocketMessage(a as never, msgState(inside))
    durable.webSocketMessage(b as never, msgState(elsewhere))
    // One alarm, however many messages arrive before it fires.
    expect(alarms).toEqual([now() + CLOCK_MS])
    const aId = (JSON.parse(a.sent[0]) as Extract<ServerMessage, { type: 'welcome' }>).id

    // Pages fall quiet; the room's alarm carries on, a second apart. A speaks every other
    // second (a stalled page), B not at all after its pause below.
    durable.webSocketMessage(b as never, encodeState({ id: 0, t: now() / 1000, p: elsewhere, q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(), paused: true }).buffer as ArrayBuffer)
    for (let i = 0; i < 10; i++) {
      vi.setSystemTime(alarms[alarms.length - 1])
      await durable.alarm()
      if (i % 2) durable.webSocketMessage(a as never, msgState(inside))
    }
    expect(alarms.length).toBe(11)
    expect(b.lastGame().game.koth.holder).toBe(aId)
    expect(b.lastGame().game.scores[aId]).toBeGreaterThanOrEqual(9)

    // A pauses too: nobody is playing, so the next alarm is the last.
    durable.webSocketMessage(a as never, encodeState({ id: 0, t: now() / 1000, p: inside, q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(), paused: true }).buffer as ArrayBuffer)
    vi.setSystemTime(alarms[alarms.length - 1])
    await durable.alarm()
    const count = alarms.length
    durable.webSocketMessage(a as never, encodeState({ id: 0, t: now() / 1000, p: inside, q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(), paused: true }).buffer as ArrayBuffer)
    expect(alarms.length).toBe(count)
  })

  it('an Explore room never sets an alarm while players are connected', () => {
    const a = new FakeSocket({ room: 'explore' })
    sockets.push(a)
    durable.webSocketMessage(a as never, hello('A', { 'game.mode': 0 }))
    for (let i = 0; i < 20; i++) durable.webSocketMessage(a as never, msgState(elsewhere))
    expect(alarms).toEqual([])
  })
})

/**
 * #462: a pending hill clock alarm waking a cold RoomDO with zero sockets must not wipe held
 * player identities, host or scores while persisted roster holds are still active.
 */
describe('RoomDO preserves held identities across cold alarm wakes (#462)', () => {
  class FakeSocket {
    sent: string[] = []
    constructor(private attachment: unknown) {}
    send(data: unknown): void {
      if (typeof data === 'string') this.sent.push(data)
    }
    close(): void {}
    serializeAttachment(value: unknown): void {
      this.attachment = value
    }
    deserializeAttachment(): unknown {
      return this.attachment
    }
    welcome(): Extract<ServerMessage, { type: 'welcome' }> {
      return this.sent.map((s) => JSON.parse(s) as ServerMessage).find((m) => m.type === 'welcome') as never
    }
  }

  const helloWithToken = (name: string, resume: string, params: Record<string, number | boolean> = {}) =>
    JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, resume, params })

  let store: Map<string, unknown>
  let sockets: FakeSocket[]
  let alarms: number[]

  async function coldObject(): Promise<RoomDO> {
    const state = {
      storage: {
        get: async (key: string) => {
          const val = store.get(key)
          return val === undefined ? undefined : structuredClone(val)
        },
        put: async (key: string, value: unknown) => { store.set(key, structuredClone(value)) },
        delete: async (key: string) => store.delete(key),
        deleteAll: async () => { store.clear() },
        setAlarm: async (at: number) => { alarms.push(at) },
      },
      waitUntil: () => {},
      acceptWebSocket: () => {},
      getWebSockets: () => sockets,
      blockConcurrencyWhile: async <T>(fn: () => Promise<T>) => fn(),
    }
    const env = {
      ROOMS: { idFromName: () => ({}), get: () => ({ fetch: async () => new Response(null, { status: 204 }) }) },
      ASSETS: { fetch: async () => new Response() },
    }
    const obj = new RoomDO(state as never, env as never)
    await Promise.resolve()
    await Promise.resolve()
    return obj
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(2_000_000)
    store = new Map()
    sockets = []
    alarms = []
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const msgState = (p: [number, number, number]) =>
    encodeState({ id: 0, t: Date.now() / 1000, p, q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike() }).buffer as ArrayBuffer

  it('preserves IDs, host and scores across a cold hill alarm wake and reverse-order reconnect, then cleans up after expiry', async () => {
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args) => { logs.push(args.map(String).join(' ')) })

    const tokA = 'alice-resume-token-0001'
    const tokB = 'bob-resume-token-0002'
    const tokC = 'charlie-resume-token-0003'

    // 1. Three players join a King of the Hill room and score points with the hill clock alarm armed.
    let obj = await coldObject()
    const a1 = new FakeSocket({ room: 'hill-462' })
    const b1 = new FakeSocket({ room: 'hill-462' })
    const c1 = new FakeSocket({ room: 'hill-462' })
    sockets.push(a1, b1, c1)
    obj.webSocketMessage(a1 as never, helloWithToken('Alice', tokA, { 'game.mode': 1 }))
    obj.webSocketMessage(b1 as never, helloWithToken('Bob', tokB))
    obj.webSocketMessage(c1 as never, helloWithToken('Charlie', tokC))
    obj.webSocketMessage(a1 as never, JSON.stringify({ type: 'zone', zone }))
    obj.webSocketMessage(a1 as never, msgState(inside))
    obj.webSocketMessage(b1 as never, msgState(elsewhere))
    obj.webSocketMessage(c1 as never, msgState(elsewhere))

    // Advance several hill ticks so Alice accumulates real KOTH score and persists the snapshot.
    for (let i = 0; i < 6; i++) {
      vi.setSystemTime(alarms[alarms.length - 1])
      await obj.alarm()
      obj.webSocketMessage(a1 as never, msgState(inside))
    }
    // Give Bob a score too via a dunk / second capture so multiple scores are verified.
    obj.webSocketMessage(a1 as never, msgState(elsewhere))
    obj.webSocketMessage(b1 as never, msgState(inside))
    for (let i = 0; i < 4; i++) {
      vi.setSystemTime(alarms[alarms.length - 1])
      await obj.alarm()
      obj.webSocketMessage(a1 as never, msgState(elsewhere))
      obj.webSocketMessage(b1 as never, msgState(inside))
      obj.webSocketMessage(c1 as never, msgState(elsewhere))
    }
    // Force a snapshot write with fresh timestamps and non-zero scores (e.g. a reload right after a hill score).
    obj.webSocketMessage(a1 as never, JSON.stringify({ type: 'profile', name: 'Alice' }))
    const pendingHillAlarm = alarms[alarms.length - 1]
    const wA1 = a1.welcome()
    const wB1 = b1.welcome()
    const wC1 = c1.welcome()
    const savedBefore = store.get('room') as { host: number; scores: Record<number, number>; roster?: { at: number }[] }
    expect(savedBefore.host).toBe(wA1.id)
    expect(savedBefore.scores[wA1.id]).toBeGreaterThanOrEqual(5)
    expect(savedBefore.scores[wB1.id]).toBeGreaterThanOrEqual(3)
    expect(savedBefore.roster).toHaveLength(3)

    // 2. Cold eviction / Wrangler reload: all sockets vanish and a brand-new RoomDO wakes on the pending hill alarm (~29 s left on holds).
    sockets = []
    obj = await coldObject()
    vi.setSystemTime(pendingHillAlarm)
    await obj.alarm()

    // Saved room must still be intact, no holds_expired cleanup logged, and cleanup alarm rescheduled past hold expiry.
    expect(store.get('room')).toBeDefined()
    expect(logs.some((l) => l.includes('holds_expired'))).toBe(false)
    const cleanupAlarm = alarms[alarms.length - 1]
    const latestAt = Math.max(...(savedBefore.roster ?? []).map((r) => r.at))
    expect(cleanupAlarm).toBeGreaterThan(latestAt + REJOIN_GRACE * 1000)

    // 3. Reconnect players in REVERSE order (Charlie, Bob, Alice) inside their hold window.
    vi.setSystemTime(latestAt + 5_000)
    const c2 = new FakeSocket({ room: 'hill-462' })
    const b2 = new FakeSocket({ room: 'hill-462' })
    const a2 = new FakeSocket({ room: 'hill-462' })
    sockets.push(c2, b2, a2)
    obj.webSocketMessage(c2 as never, helloWithToken('Charlie', tokC))
    obj.webSocketMessage(b2 as never, helloWithToken('Bob', tokB))
    obj.webSocketMessage(a2 as never, helloWithToken('Alice', tokA))

    const wC2 = c2.welcome()
    const wB2 = b2.welcome()
    const wA2 = a2.welcome()
    expect(wC2.id).toBe(wC1.id)
    expect(wB2.id).toBe(wB1.id)
    expect(wA2.id).toBe(wA1.id)
    expect(wA2.game.host).toBe(wA1.id)
    expect(wB2.game.host).toBe(wA1.id)
    expect(wC2.game.host).toBe(wA1.id)
    expect(wA2.game.scores[wA1.id]).toBe(savedBefore.scores[wA1.id])
    expect(wA2.game.scores[wB1.id]).toBe(savedBefore.scores[wB1.id])

    // 4. Evict again with zero sockets, advance past the last hold expiry, and verify the empty room cleans up.
    sockets = []
    obj = await coldObject()
    const savedAfter = store.get('room') as { roster?: { at: number }[] }
    const latestAfter = Math.max(...(savedAfter.roster ?? []).map((r) => r.at))
    vi.setSystemTime(latestAfter + (REJOIN_GRACE + 2) * 1000)
    await obj.alarm()

    expect(store.get('room')).toBeUndefined()
    expect(logs.some((l) => l.includes('holds_expired'))).toBe(true)
  })

  it('cleans up immediately on a cold alarm when game.rejoin is disabled', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let obj = await coldObject()
    const a = new FakeSocket({ room: 'no-rejoin' })
    sockets.push(a)
    obj.webSocketMessage(a as never, helloWithToken('Alice', 'alice-no-rejoin-token', { 'game.mode': 1, 'game.rejoin': false }))
    expect(store.get('room')).toBeDefined()

    sockets = []
    obj = await coldObject()
    vi.setSystemTime(Date.now() + CLOCK_MS)
    await obj.alarm()
    expect(store.get('room')).toBeUndefined()
  })

  it('reschedules cleanup when a warm object with only held places wakes before holds expire', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const obj = await coldObject()
    const a = new FakeSocket({ room: 'warm-held' })
    sockets.push(a)
    obj.webSocketMessage(a as never, helloWithToken('Alice', 'alice-warm-token-0001', { 'game.mode': 1 }))
    sockets = []
    obj.webSocketClose(a as never, 1006, '', false)
    const countBefore = alarms.length

    // Simulate an earlier alarm firing 2 s later while Alice still has ~28 s left on her hold.
    vi.setSystemTime(Date.now() + 2_000)
    await obj.alarm()
    expect(store.get('room')).toBeDefined()
    expect(alarms.length).toBe(countBefore + 1)
    expect(alarms[alarms.length - 1]).toBeGreaterThan(Date.now() + (REJOIN_GRACE - 4) * 1000)

    // Once time advances to that rescheduled cleanup alarm, the empty room is cleaned up.
    vi.setSystemTime(alarms[alarms.length - 1])
    await obj.alarm()
    expect(store.get('room')).toBeUndefined()
  })
})
