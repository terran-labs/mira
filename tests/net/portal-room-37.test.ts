/**
 * Shared-room multiplayer Portal Gun protocol & room server tests (#37):
 *  - Server validates finite coordinates, normalized non-zero normals, slot bounds, rate limit.
 *  - Strictly 1 active A/B pair per connected player (bounded by room player count).
 *  - Impersonation impossible: server always stamps authenticated sender `from`.
 *  - Late joiners receive active portals on `welcome`.
 *  - Disconnect, `portal.allowed = false`, and terrain seed changes auto-clear portals cleanly.
 */
import { createHash, randomBytes } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { type Peer, Room } from '../../server/room'
import { PROTOCOL_VERSION, type ServerMessage, encodeState } from '../../shared/protocol'
import { emptyInputLike } from './helpers'

class FakePeer implements Peer {
  json: ServerMessage[] = []
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') this.json.push(JSON.parse(data))
  }
  close(): void {}
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.json.filter(m => m.type === type) as never
  }
  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    return this.all(type).at(-1)
  }
}

let clock = 0
let room: Room

/** Join, and be somewhere: a portal is taken only within its owner's reach (portal-reach-1038.test.ts). */
/** A key made here for this run, and the hash a room is set up with: these players may place portals. */
const KEY = randomBytes(24).toString('base64url')
const HASH = createHash('sha256').update(KEY).digest('hex')

function join(name: string): { peer: FakePeer; id: number } {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, name, params: {}, creator: KEY }))
  room.receive(peer, encodeState({ id: 0, t: clock / 1000, p: [0, 5, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike() }))
  return { peer, id: peer.last('welcome')!.id }
}

const send = (peer: Peer, msg: object) => room.receive(peer, JSON.stringify(msg))

beforeEach(() => {
  clock = 200_000
  room = new Room('portal-test', { now: () => clock, creatorKeySha256: HASH })
})

describe('shared-room Portal Gun server validation & sync (#37)', () => {
  it('relays valid A/B pairs, normalizes normals, caps at 1 pair per player, and replays to late joiners', () => {
    const p1 = join('Alice')
    const p2 = join('Bob')
    expect(p1.peer.last('welcome')?.portalSync).toBe(true)

    send(p1.peer, { type: 'portal', portal: { slot: 0, p: [10, 5, -20], n: [0, 0, 1.2], up: [0, 1.1, 0] } })
    clock += 200
    send(p1.peer, { type: 'portal', portal: { slot: 1, p: [80, 12, 30], n: [1, 0, 0], up: [0, 1, 0] } })

    const relayed = p2.peer.all('portal')
    expect(relayed).toHaveLength(2)
    expect(relayed[0].from).toBe(p1.id)
    expect(relayed[0].portal).toMatchObject({ slot: 0, p: [10, 5, -20], n: [0, 0, 1], up: [0, 1, 0] })
    expect(relayed[1].from).toBe(p1.id)
    expect(relayed[1].portal).toMatchObject({ slot: 1, p: [80, 12, 30], n: [1, 0, 0], up: [0, 1, 0] })

    // Replacing slot 0 overwrites in place: still at most 2 portals for p1.
    clock += 200
    send(p1.peer, { type: 'portal', portal: { slot: 0, p: [15, 6, -10], n: [0, 0, -1], up: [0, 1, 0] } })

    // Late joiner receives p1's exact latest A/B pair on welcome.
    const p3 = join('Cara')
    const welcome = p3.peer.last('welcome')!
    expect(welcome.portals).toHaveLength(2)
    expect(welcome.portals!.find(e => e.slot === 0)?.p).toEqual([15, 6, -10])
    expect(welcome.portals!.find(e => e.slot === 1)?.p).toEqual([80, 12, 30])
  })

  it('rejects non-finite coordinates, zero normals, out-of-bounds positions, rapid floods, and impersonation', () => {
    const p1 = join('Alice')
    const p2 = join('Bob')

    // Hostile malformed messages (NaN serializes as null, zero normals, huge coords, bad slot).
    send(p1.peer, { type: 'portal', from: p2.id, portal: { slot: 0, p: [NaN, 0, 0], n: [0, 0, 1], up: [0, 1, 0] } })
    send(p1.peer, { type: 'portal', portal: { slot: 0, p: [0, 0, 0], n: [0, 0, 0], up: [0, 1, 0] } })
    send(p1.peer, { type: 'portal', portal: { slot: 0, p: [999999, 0, 0], n: [0, 0, 1], up: [0, 1, 0] } })
    send(p1.peer, { type: 'portal', portal: { slot: 2, p: [0, 0, 0], n: [0, 0, 1], up: [0, 1, 0] } })
    expect(p2.peer.all('portal')).toHaveLength(0)

    // Impersonation attempt with forged `from: p2.id` is stamped with real sender `p1.id`.
    send(p1.peer, { type: 'portal', from: p2.id, portal: { slot: 0, p: [1, 2, 3], n: [0, 0, 1], up: [0, 1, 0] } })
    expect(p2.peer.all('portal')).toHaveLength(1)
    expect(p2.peer.last('portal')!.from).toBe(p1.id)

    // Rapid flood (< 150 ms) is dropped cleanly.
    clock += 50
    send(p1.peer, { type: 'portal', portal: { slot: 1, p: [20, 2, 3], n: [0, 0, 1], up: [0, 1, 0] } })
    expect(p2.peer.all('portal')).toHaveLength(1)
  })

  it('auto-clears portals on disconnect, portal.allowed = false, and world seed change', () => {
    const p1 = join('Alice')
    const p2 = join('Bob')

    send(p1.peer, { type: 'portal', portal: { slot: 0, p: [10, 4, 0], n: [0, 0, 1], up: [0, 1, 0] } })
    clock += 200
    send(p1.peer, { type: 'portal', portal: { slot: 1, p: [50, 4, 0], n: [0, 0, 1], up: [0, 1, 0] } })
    expect(p2.peer.all('portal')).toHaveLength(2)

    // Disconnect auto-clears p1's pair and notifies p2.
    room.disconnect(p1.peer)
    expect(p2.peer.last('portal')).toEqual({ type: 'portal', from: p1.id, portal: { slot: 'clear' } })

    // Late joiner sees 0 portals.
    const p3 = join('Cara')
    expect(p3.peer.last('welcome')!.portals).toEqual([])

    // Changing world.seed clears Bob's active portal.
    clock += 200
    send(p2.peer, { type: 'portal', portal: { slot: 0, p: [12, 4, 0], n: [0, 0, 1], up: [0, 1, 0] } })
    expect(p3.peer.last('portal')?.from).toBe(p2.id)
    send(p2.peer, { type: 'param', id: 'world.seed', value: 777 })
    expect(p3.peer.last('portal')).toEqual({ type: 'portal', from: p2.id, portal: { slot: 'clear' } })

    // Turning portal.allowed off blocks new placements.
    send(p2.peer, { type: 'param', id: 'portal.allowed', value: false })
    clock += 200
    const before = p3.peer.all('portal').length
    send(p2.peer, { type: 'portal', portal: { slot: 0, p: [12, 4, 0], n: [0, 0, 1], up: [0, 1, 0] } })
    expect(p3.peer.all('portal').length).toBe(before)
  })
})
