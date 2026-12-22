import { describe, expect, it } from 'vitest'
import { BOT_ID_BASE, MAX_BOTS, PROTOCOL_VERSION, encodeState } from '../../shared/protocol'
import { Room, type Peer } from '../../server/room'

function makePeer(): Peer & { sent: unknown[]; closed: { code?: number; reason?: string } | null } {
  const peer = {
    sent: [] as unknown[],
    closed: null as { code?: number; reason?: string } | null,
    send(data: string | ArrayBuffer | Uint8Array) {
      if (typeof data === 'string') peer.sent.push(JSON.parse(data))
      else peer.sent.push(data)
    },
    close(code?: number, reason?: string) {
      peer.closed = { code, reason }
    },
  }
  return peer
}

function hello(peer: Peer, room: Room, opts: { name: string; aid?: string; token?: string }): number {
  room.connect(peer)
  room.receive(peer, JSON.stringify({
    type: 'hello',
    v: PROTOCOL_VERSION,
    name: opts.name,
    kind: 'buggy',
    colors: { body: '#2266cc', accent: '#ffffff' },
    aid: opts.aid,
    token: opts.token,
  }))
  const info = room.info(peer)
  expect(info).toBeDefined()
  return info!.id
}

function sendPose(peer: Peer, room: Room, id: number, t: number, x = 0, y = 2, z = 0, vx = 10): void {
  const bytes = encodeState({
    id,
    t,
    p: [x, y, z],
    q: [0, 0, 0, 1],
    v: [vx, 0, 0],
    w: [0, 0, 0],
    input: { x: 0, y: 1, z: 0, w: 0, brakes: false, special: false, fire: false, zorb: false },
  })
  room.receive(peer, bytes)
}

describe('Room long-running churn memory bounds', () => {
  it('keeps roomMuted, holdFrac, lastContact, shoved, gusted, and botBase strictly bounded across 250 churn cycles', () => {
    let clock = 1_000_000
    const room = new Room('churn-room', { now: () => clock })
    // Disable rejoin holds so disconnect leaves immediately
    const hostPeer = makePeer()
    const hostId = hello(hostPeer, room, { name: 'Host', aid: 'aid-host', token: '0123456789abcdef0123456789abcdef' })
    room.receive(hostPeer, JSON.stringify({ type: 'param', id: 'game.rejoin', value: false }))
    room.receive(hostPeer, JSON.stringify({ type: 'param', id: 'game.mode', value: 2 })) // KotH
    room.receive(hostPeer, JSON.stringify({ type: 'zone', zone: { x: 0, y: 2, z: 0, r: 20 } }))
    sendPose(hostPeer, room, hostId, clock / 1000, 0, 2, 0, 15)

    // Out-of-range botBase IDs must be rejected
    for (let i = 0; i < 100; i++) {
      room.receive(hostPeer, JSON.stringify({ type: 'bot-base', id: BOT_ID_BASE + MAX_BOTS + i, traits: { speed: 0.5 } }))
    }
    const internals = room as unknown as {
      roomMuted: Set<string>
      holdFrac: Map<number, number>
      lastContact: Map<number, unknown>
      botBase: Map<number, unknown>
      players: Map<Peer, { shoved: Map<number, number>; gusted: Map<number, number> }>
    }
    expect(internals.botBase.size).toBe(0)

    // 250 guest join -> KotH hold -> ram/shove -> gust -> mute -> leave cycles
    for (let i = 0; i < 250; i++) {
      clock += 2_000
      sendPose(hostPeer, room, hostId, clock / 1000, 0, 2, 0, 15)
      const guest = makePeer()
      const aid = `aid-guest-${i}`
      const token = i.toString(16).padStart(32, '0')
      const gid = hello(guest, room, { name: `Guest${i}`, aid, token })
      sendPose(guest, room, gid, clock / 1000, 1, 2, 0, 12)
      clock += 1_000
      room.tick()
      // Ram (sets lastContact + host.shoved)
      room.receive(hostPeer, JSON.stringify({ type: 'ram', with: gid, push: [4, 0, 0] }))
      // Gust (sets host.gusted)
      room.receive(hostPeer, JSON.stringify({ type: 'yoink', y: { s: 'fling', to: gid, v: [4, 1, 0] } }))
      // Mute guest (adds a:aid and t:token to roomMuted)
      room.receive(hostPeer, JSON.stringify({ type: 'mute', id: gid, muted: true }))
      room.disconnect(guest)
    }

    const hostPlayer = internals.players.get(hostPeer)!
    expect(internals.holdFrac.size).toBeLessThanOrEqual(1)
    expect(internals.lastContact.size).toBeLessThanOrEqual(1)
    expect(hostPlayer.shoved.size).toBe(0)
    expect(hostPlayer.gusted.size).toBe(0)
    expect(internals.roomMuted.size).toBeLessThanOrEqual(256)

    // Emptying the room must clear roomMuted, holdFrac, and lastContact
    room.disconnect(hostPeer)
    expect(room.playerCount).toBe(0)
    expect(internals.roomMuted.size).toBe(0)
    expect(internals.holdFrac.size).toBe(0)
    expect(internals.lastContact.size).toBe(0)

    // Previously muted guest rejoining the emptied room must NOT come back muted
    const returning = makePeer()
    hello(returning, room, { name: 'FreshGuest', aid: 'aid-guest-249', token: (249).toString(16).padStart(32, '0') })
    expect(room.info(returning)?.muted).toBeUndefined()
  })
})
