/**
 * Regression invariants for #997 ("A phone asleep with the game open keeps last night's private
 * world alive for the next visitor"):
 *
 * 1. After a Durable Object hibernation wake, a socket that has been silent longer than SILENT_MS
 *    (3 minutes) is closed and removed on the first tick before a visitor's hello is evaluated,
 *    even when game.rejoin is enabled and the sleeping phone carried a non-paused pose. The visitor
 *    brings their own world as to an empty room.
 * 2. A live paused tab or lobby socket heard within SILENT_MS refreshes its attachment timestamp
 *    and stays connected across a hibernation wake without losing its private room world.
 * 3. Both Room.adopt() branches (held-roster rekey and fresh player adoption) honor heardAt, and
 *    legacy attachments without heardAt fall back safely to now.
 * 4. Lobby / ping-only attachment refreshes stay throttled to at most once per ATTACHMENT_HEARD_MS.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Room, type Peer, type RoomSnapshot } from '../../server/room'
import { RoomDO } from '../../server/worker'
import { encodeState, PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { worldGravity } from '../../shared/params'
import { emptyInputLike } from './helpers'
import { knownParams } from './known-params'
import { knownPlayers } from './known-players'

const SILENT_LIMIT_MS = 180_000
const ALICE_TOKEN = 'asleep-phone-alice-token-123456'

const hello = (name: string, params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, params, ...extra })

const state = (t: number, paused: boolean) =>
  encodeState({ id: 0, t, p: [0, 1, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(), paused })

class FakeSocket {
  readonly sent: ServerMessage[] = []
  closed = false
  closeCode: number | undefined
  closeReason: string | undefined
  rewrites = 0
  constructor(public attachment: unknown) {}
  send(data: string | Uint8Array) {
    if (typeof data === 'string') this.sent.push(JSON.parse(data) as ServerMessage)
  }
  close(code?: number, reason?: string) {
    this.closed = true
    this.closeCode = code
    this.closeReason = reason
  }
  serializeAttachment(v: unknown) {
    this.rewrites++
    this.attachment = structuredClone(v)
  }
  deserializeAttachment() {
    return this.attachment
  }
  welcome() {
    return this.sent.find((m): m is Extract<ServerMessage, { type: 'welcome' }> => m.type === 'welcome')
  }
}

function makeRoomDO(store: Map<string, unknown>, sockets: FakeSocket[]) {
  const doState = {
    storage: {
      get: async (k: string) => store.get(k),
      put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)) },
      delete: async (k: string) => store.delete(k),
      deleteAll: async () => { store.clear() },
      setAlarm: async () => {},
    },
    waitUntil: () => {},
    acceptWebSocket: () => {},
    getWebSockets: () => sockets,
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>) => fn(),
  }
  const env = {
    ROOMS: {
      idFromName: () => ({}),
      get: () => ({ fetch: async () => new Response(null, { status: 204 }) }),
    },
  }
  return new RoomDO(doState as never, env as never)
}

class FakePeer implements Peer {
  readonly sent: ServerMessage[] = []
  closed = false
  closeCode: number | undefined
  send(data: string | Uint8Array) {
    if (typeof data === 'string') this.sent.push(JSON.parse(data) as ServerMessage)
  }
  close(code?: number) {
    this.closed = true
    this.closeCode = code
  }
  welcome() {
    return this.sent.find((m): m is Extract<ServerMessage, { type: 'welcome' }> => m.type === 'welcome')
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('#997 asleep phone does not keep last night\'s private world alive', () => {
  it('closes a sleeping phone socket after hibernation wake and lets the next visitor bring their own world', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let clock = 10_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => clock)

    const store = new Map<string, unknown>()
    const alice = new FakeSocket({ room: 'alice-private', at: clock })
    const beforeWake = makeRoomDO(store, [alice])
    await Promise.resolve(); await Promise.resolve()

    // Alice joins with rejoin enabled (default), customizes gravity, drives, then her phone sleeps.
    beforeWake.webSocketMessage(alice as never, hello('Alice', { 'game.rejoin': true, 'world.gravity': 3 }, { resume: ALICE_TOKEN }))
    clock += 1000
    beforeWake.webSocketMessage(alice as never, state(1, false) as never)
    expect(knownParams(alice.sent)['world.gravity']).toBe(3)

    // Hours pass with zero traffic from Alice; the Durable Object hibernates and wakes for Bob.
    clock += 8 * 3600_000
    const bob = new FakeSocket({ room: 'alice-private', at: clock })
    const afterWake = makeRoomDO(store, [alice, bob])
    await Promise.resolve(); await Promise.resolve()

    afterWake.webSocketMessage(bob as never, hello('Bob', { 'world.gravity': 14, 'world.seed': 777 }))

    expect(alice.closed).toBe(true)
    expect(alice.closeCode).toBe(4002)
    expect(alice.closeReason).toBe('silent')
    expect(bob.welcome()).toBeDefined()
    expect(knownParams(bob.sent)['world.gravity']).toBe(14)
    expect(knownParams(bob.sent)['world.seed']).toBe(777)
    expect(knownPlayers(bob.sent).map(p => p.name)).toEqual(['Bob'])
  })

  it('evicts a silent socket past SILENT_MS even before IDLE_RESET_MS and resets stale params for a non-sparse visitor', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let clock = 20_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => clock)

    const store = new Map<string, unknown>()
    const alice = new FakeSocket({ room: 'short-sleep', at: clock })
    const beforeWake = makeRoomDO(store, [alice])
    await Promise.resolve(); await Promise.resolve()

    beforeWake.webSocketMessage(alice as never, hello('Alice', { 'game.rejoin': true, 'world.gravity': 3 }, { resume: ALICE_TOKEN }))
    beforeWake.webSocketMessage(alice as never, JSON.stringify({ type: 'lock', locked: true }))
    clock += 1000
    beforeWake.webSocketMessage(alice as never, state(1, true) as never)

    // 3 min 30 s silence: past SILENT_MS (3 min), still under IDLE_RESET_MS (5 min).
    clock += SILENT_LIMIT_MS + 30_000
    const bob = new FakeSocket({ room: 'short-sleep', at: clock })
    const afterWake = makeRoomDO(store, [alice, bob])
    await Promise.resolve(); await Promise.resolve()

    // Non-sparse hello setting only seed must not inherit Alice's custom gravity or room lock.
    afterWake.webSocketMessage(bob as never, hello('Bob', { 'world.seed': 42 }))

    expect(alice.closed).toBe(true)
    expect(alice.closeCode).toBe(4002)
    const bobWelcome = bob.welcome()
    expect(knownParams(bob.sent)['world.seed']).toBe(42)
    expect(knownParams(bob.sent)['world.gravity']).toBe(worldGravity.def.default)
    expect(bobWelcome?.game.locked).toBe(false)
    expect(knownPlayers(bob.sent).map(p => p.name)).toEqual(['Bob'])
  })

  it('keeps an active paused tab or lobby socket heard within SILENT_MS alive across a wake', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let clock = 30_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => clock)

    const store = new Map<string, unknown>()
    const alice = new FakeSocket({ room: 'paused-private', at: clock })
    const beforeWake = makeRoomDO(store, [alice])
    await Promise.resolve(); await Promise.resolve()

    beforeWake.webSocketMessage(alice as never, hello('Alice', { 'game.rejoin': true, 'world.gravity': 3 }, { resume: ALICE_TOKEN }))
    // Lobby/ping-only socket sends periodic pings (no binary state) for 4 minutes -> heardAt stays fresh.
    for (let i = 0; i < 4; i++) {
      clock += 60_000
      beforeWake.webSocketMessage(alice as never, JSON.stringify({ type: 'ping', t: i + 1 }))
    }

    // Wake 2 minutes after the last ping (still inside SILENT_MS = 3 minutes).
    clock += 120_000
    const bob = new FakeSocket({ room: 'paused-private', at: clock })
    const afterWake = makeRoomDO(store, [alice, bob])
    await Promise.resolve(); await Promise.resolve()

    // Alice stays connected; when she replies with a ping she is not closed.
    afterWake.webSocketMessage(alice as never, JSON.stringify({ type: 'ping', t: 99 }))
    expect(alice.closed).toBe(false)

    // Now Bob joins while Alice was heard 0 ms ago (inside SILENT_MS, active tab).
    afterWake.webSocketMessage(bob as never, hello('Bob', { 'world.gravity': 14 }))
    expect(alice.closed).toBe(false)
    expect(knownPlayers(bob.sent).map(p => p.name)).toEqual(['Alice', 'Bob'])

    // Paused player heard 2 minutes ago (inside SILENT_MS and IDLE_RESET_MS) keeps their world across a wake.
    const store2 = new Map<string, unknown>()
    const pausedAlice = new FakeSocket({ room: 'paused-keeps-world', at: clock })
    const beforePaused = makeRoomDO(store2, [pausedAlice])
    await Promise.resolve(); await Promise.resolve()
    beforePaused.webSocketMessage(pausedAlice as never, hello('Alice', { 'game.rejoin': true, 'world.gravity': 3 }, { resume: ALICE_TOKEN }))
    clock += 1000
    beforePaused.webSocketMessage(pausedAlice as never, state(1, false) as never)
    clock += 1000
    beforePaused.webSocketMessage(pausedAlice as never, state(2, true) as never)
    clock += 60_000
    beforePaused.webSocketMessage(pausedAlice as never, state(62, true) as never)
    // Wake 2 minutes after last paused heartbeat (120 s < SILENT_MS, 180 s < IDLE_RESET_MS).
    clock += 120_000
    const bob2 = new FakeSocket({ room: 'paused-keeps-world', at: clock })
    const afterPaused = makeRoomDO(store2, [pausedAlice, bob2])
    await Promise.resolve(); await Promise.resolve()
    afterPaused.webSocketMessage(bob2 as never, hello('Bob', { 'world.gravity': 14 }))
    expect(pausedAlice.closed).toBe(false)
    expect(knownParams(bob2.sent)['world.gravity']).toBe(3)
    expect(knownPlayers(bob2.sent).map(p => p.name)).toEqual(['Alice', 'Bob'])
  })

  it('restores heardAt on both Room.adopt() branches (held-roster rekey and fresh adoption) and keeps legacy sockets alive', () => {
    let clock = 40_000_000
    let saved: RoomSnapshot | undefined
    const before = new Room('held-branch', { now: () => clock, onPersist: s => { saved = s } })
    const a = new FakePeer()
    before.connect(a)
    before.receive(a, hello('Alice', { 'game.rejoin': true, 'world.gravity': 3 }, { resume: ALICE_TOKEN }))
    before.receive(a, state(1, false))
    const info = before.info(a)!

    // Suppose a snapshot was written recently (within REJOIN_GRACE so restore() holds Alice's seat),
    // while Alice's socket itself has been silent past SILENT_MS.
    const oldHeardAt = clock - SILENT_LIMIT_MS - 10_000
    const after = new Room('held-branch', { now: () => clock })
    after.restore(structuredClone(saved!))
    const asleep = new FakePeer()
    after.adopt(asleep, info, ALICE_TOKEN, false, undefined, false, before.stateOf(a), undefined, undefined, { heardAt: oldHeardAt })

    const bob = new FakePeer()
    after.connect(bob)
    after.receive(bob, hello('Bob', { 'world.gravity': 14 }))
    expect(asleep.closed).toBe(true)
    expect(asleep.closeCode).toBe(4002)
    expect(knownParams(bob.sent)['world.gravity']).toBe(14)
    expect(knownPlayers(bob.sent).map(p => p.name)).toEqual(['Bob'])

    // Legacy socket adopted without heardAt falls back to now and stays connected.
    const legacyRoom = new Room('legacy-wake', { now: () => clock })
    const legacy = new FakePeer()
    legacyRoom.adopt(legacy, info)
    legacyRoom.tick()
    expect(legacy.closed).toBe(false)
    expect(legacyRoom.playerCount).toBe(1)
  })

  it('throttles lobby/ping-only heardAt attachment rewrites to at most once per ATTACHMENT_HEARD_MS', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let clock = 50_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => clock)

    const store = new Map<string, unknown>()
    const alice = new FakeSocket({ room: 'ping-throttle', at: clock })
    const doRoom = makeRoomDO(store, [alice])
    await Promise.resolve(); await Promise.resolve()

    doRoom.webSocketMessage(alice as never, hello('Alice'))
    alice.rewrites = 0

    // 30 pings inside 3 seconds: zero extra attachment rewrites because hello already stamped heardAt.
    for (let i = 0; i < 30; i++) {
      clock += 100
      doRoom.webSocketMessage(alice as never, JSON.stringify({ type: 'ping', t: i }))
    }
    expect(alice.rewrites).toBe(0)

    // Past 15 s (ATTACHMENT_HEARD_MS): exactly one rewrite records the fresh heardAt.
    clock += 15_000
    doRoom.webSocketMessage(alice as never, JSON.stringify({ type: 'ping', t: 99 }))
    expect(alice.rewrites).toBe(1)
    expect((alice.attachment as { heardAt?: number }).heardAt).toBe(clock)
  })

  it('preserves skin tone (#1422), driving flag, and fresh heardAt across a wake within SILENT_MS', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let clock = 60_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => clock)

    const store = new Map<string, unknown>()
    const alice = new FakeSocket({ room: 'skin-wake', at: clock })
    const beforeWake = makeRoomDO(store, [alice])
    await Promise.resolve(); await Promise.resolve()

    beforeWake.webSocketMessage(alice as never, hello('Alice', { 'game.rejoin': true }, { resume: ALICE_TOKEN, skin: '#c68642' }))
    clock += 1000
    beforeWake.webSocketMessage(alice as never, JSON.stringify({ type: 'profile', kind: 'jet', skin: '#8d5524' }))
    beforeWake.webSocketMessage(alice as never, JSON.stringify({ type: 'race-ready', driving: true }))
    expect((alice.attachment as { heardAt?: number; driving?: boolean; info?: { skin?: string } })).toMatchObject({
      heardAt: clock,
      driving: true,
      info: { kind: 'jet', skin: '#8d5524' },
    })

    // Wake 90 s later (past REJOIN_GRACE 30 s, inside SILENT_MS 180 s): Alice stays live with updated skin + driving.
    clock += 90_000
    const bob = new FakeSocket({ room: 'skin-wake', at: clock })
    const afterWake = makeRoomDO(store, [alice, bob])
    await Promise.resolve(); await Promise.resolve()
    afterWake.webSocketMessage(bob as never, hello('Bob'))
    expect(alice.closed).toBe(false)
    expect(knownPlayers(bob.sent).find(p => p.name === 'Alice')).toMatchObject({ kind: 'jet', skin: '#8d5524' })
  })
})
