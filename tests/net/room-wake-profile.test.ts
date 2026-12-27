/**
 * A room that sleeps with sockets open wakes with every player as they last were (#946).
 *
 * Bug this guards against: the room object is rebuilt from what each socket keeps (its
 * attachment). That copy of the player was written once, at hello, so after a quiet spell a
 * vehicle swap, a rename or new colours were forgotten: a newcomer saw a buggy flying where
 * a jet was, and automatic races stopped because nobody counted as driving any more.
 *
 * The sockets here copy what they are given, as the real runtime does. A fake that keeps the
 * reference would share the room's live object and hide the fault.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { RoomDO } from '../../server/worker'
import { encodeState, PROTOCOL_VERSION, type PlayerInfo } from '../../shared/protocol'
import { emptyInputLike } from './helpers'
import { knownPlayers } from './known-players'

const hello = (name: string, extra: object = {}) =>
  JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, params: { 'game.rejoin': true }, kind: 'buggy', ...extra })
const state = () =>
  encodeState({ id: 0, t: 1, p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike() })

class FakeSocket {
  readyState = 1
  sent: unknown[] = []
  attachment: unknown
  constructor(attachment: unknown) { this.attachment = structuredClone(attachment) }
  send(data: unknown) { if (typeof data === 'string') this.sent.push(JSON.parse(data)) }
  close() {}
  serializeAttachment(v: unknown) { this.attachment = structuredClone(v) }
  deserializeAttachment() { return structuredClone(this.attachment) }
  last(type: string) { return (this.sent as { type: string }[]).filter((m) => m.type === type).at(-1) as Record<string, unknown> | undefined }
}

/** One Durable Object over the given sockets and storage: making a second is a wake from sleep. */
function makeObject(sockets: FakeSocket[], store: Map<string, unknown>) {
  const doState = {
    storage: {
      get: async (k: string) => store.get(k), put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)) },
      deleteAll: async () => { store.clear() }, setAlarm: async () => {},
    },
    waitUntil: () => {}, acceptWebSocket: () => {}, getWebSockets: () => sockets,
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>) => fn(),
  }
  const env = { ROOMS: { idFromName: () => ({}), get: () => ({ fetch: async () => new Response(null, { status: 204 }) }) } }
  return new RoomDO(doState as never, env as never)
}
const settle = async () => { await Promise.resolve(); await Promise.resolve() }

afterEach(() => { vi.restoreAllMocks() })

describe('a room woken from sleep with sockets open', () => {
  it.each([
    // 2 min > REJOIN_GRACE (30 s) so the roster entry expires, yet inside SILENT_MS (3 min)
    // so the live quiet socket is not evicted as an asleep phone (#997).
    ['long after the last save (the roster entry is too old to hold)', 2 * 60_000],
    ['moments after the last save (the roster entry still holds a place)', 2_000],
  ])('shows a newcomer the vehicle and colours chosen since hello, %s', async (_when, quietMs) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let clock = 5_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const store = new Map<string, unknown>()
    const a = new FakeSocket({ room: 'wake-profile', at: 1 })
    const first = makeObject([a], store)
    await settle()
    first.webSocketMessage(a as never, hello('A', { resume: 'a'.repeat(32) }))
    clock += 250
    first.webSocketMessage(a as never, state() as never)
    // In play, A swaps to the jet in new colours and says it is driving.
    clock += 250
    first.webSocketMessage(a as never, JSON.stringify({ type: 'profile', kind: 'jet', colors: ['#112233', '#445566'] }))
    first.webSocketMessage(a as never, JSON.stringify({ type: 'race-ready', driving: true }))
    expect(a.attachment).toMatchObject({ info: { kind: 'jet', colors: ['#112233', '#445566'] }, driving: true })

    // The quiet spell, then a wake: a new object over the same socket and storage. B arrives.
    clock += quietMs
    const b = new FakeSocket({ room: 'wake-profile', at: clock })
    const woken = makeObject([a, b], store)
    await settle()
    woken.webSocketMessage(b as never, hello('B'))
    // A welcome too large for one message is followed by the others as profiles: read both.
    const seen = knownPlayers(b.sent as never).find((p) => p.name === 'A')
    expect(seen).toMatchObject({ kind: 'jet', colors: ['#112233', '#445566'] })
  })

  it('keeps the driving word, so automatic races can still start after the wake', () => {
    const peer = (): Peer => ({ send() {}, close() {} })
    const info: PlayerInfo = { id: 1, name: 'A', slot: 0, score: 0, kind: 'buggy', colors: ['#000000', '#ffffff'] }
    const said = new Room('wake-driving')
    const a = peer()
    said.adopt(a, info, null, false, undefined, false, null, undefined, null, undefined, true)
    expect(said.drivingOf(a)).toBe(true)
    // A socket from before this was kept (or a client that never said) is neither driving nor in the lobby.
    const silent = new Room('wake-silent')
    const b = peer()
    silent.adopt(b, info, null, false)
    expect(silent.drivingOf(b)).toBeUndefined()
  })

  it('a socket kept before profiles were tracked cannot undo a vehicle swap the roster saved', () => {
    let now = 1_000_000
    const peer = (): Peer => ({ send() {}, close() {} })
    const before = new Room('wake-old-socket', { now: () => now })
    const a = peer()
    before.connect(a); before.receive(a, hello('A', { resume: 'a'.repeat(32) }))
    const atHello = structuredClone(before.info(a)!)
    before.receive(a, JSON.stringify({ type: 'profile', kind: 'jet' }))
    const saved = structuredClone(before.snapshot())
    now += 2000
    // A wake inside the hold: the roster says jet, the old socket's copy still says buggy.
    const old = new Room('wake-old-socket', { now: () => now })
    old.restore(structuredClone(saved))
    const p1 = peer()
    old.adopt(p1, atHello, 'a'.repeat(32))
    expect(old.info(p1)!.kind).toBe('jet')
    // A socket kept current is the newer word and does win over the roster.
    const current = new Room('wake-old-socket', { now: () => now })
    current.restore(structuredClone(saved))
    const p2 = peer()
    current.adopt(p2, { ...atHello, kind: 'tank' }, 'a'.repeat(32), false, undefined, false, null, undefined, null, undefined, undefined, true)
    expect(current.info(p2)!.kind).toBe('tank')
  })

  it('rewrites what a socket keeps only when the profile changes, not on every state', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let clock = 7_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const a = new FakeSocket({ room: 'wake-writes', at: 1 })
    const first = makeObject([a], new Map())
    await settle()
    first.webSocketMessage(a as never, hello('A'))
    first.webSocketMessage(a as never, state() as never)
    let writes = 0
    const write = a.serializeAttachment.bind(a)
    a.serializeAttachment = (v: unknown) => { writes++; write(v) }
    // Four seconds of driving at 20 states a second: under the 5 s pose refresh, so no write at all.
    for (let i = 0; i < 80; i++) { clock += 50; first.webSocketMessage(a as never, state() as never) }
    expect(writes).toBe(0)
    first.webSocketMessage(a as never, JSON.stringify({ type: 'profile', kind: 'jet' }))
    expect(writes).toBe(1)
  })
})
