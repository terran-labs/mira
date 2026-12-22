import { describe, expect, it } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { encodeState, PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'

class FakePeer implements Peer {
  readonly texts: ServerMessage[] = []
  readonly binaries: Uint8Array[] = []
  closed: { code?: number; reason?: string } | null = null
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') this.texts.push(JSON.parse(data) as ServerMessage)
    else this.binaries.push(new Uint8Array(data))
  }
  close(code?: number, reason?: string): void {
    this.closed = { code, reason }
  }
}

function setupWrappingRoom() {
  let clock = 100_000
  const room = new Room('wrap-adversarial', { now: () => clock })
  const honest = new FakePeer()
  const attacker = new FakePeer()
  room.connect(honest)
  room.receive(honest, JSON.stringify({
    type: 'hello', v: PROTOCOL_VERSION, name: 'Honest',
    params: { 'terrain.wrap': true, 'terrain.planetSize': 1 },
  }))
  room.connect(attacker)
  room.receive(attacker, JSON.stringify({
    type: 'hello', v: PROTOCOL_VERSION, name: 'Attacker',
  }))
  const place = (peer: Peer, p: [number, number, number]) => {
    room.receive(peer, encodeState({
      id: 0, t: clock / 1000, p, q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0],
      input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false },
    }))
  }
  place(honest, [0, 15, 0])
  place(attacker, [6, 15, 0])
  honest.texts.length = 0
  return { room, honest, attacker, nowS: () => clock / 1000, advance: (ms: number) => { clock += ms } }
}

describe('wire handler adversarial hardening', () => {
  it('blocks 1e38 wrapDistance bypass on laser, bigRed, pester, and bungee hook/anchor', () => {
    const { room, honest, attacker, nowS, advance } = setupWrappingRoom()
    const t = nowS()

    room.receive(attacker, JSON.stringify({ type: 'fire', shot: { id: 1, o: [1e38, 15, 1e38], d: [0, 0, 1], boost: 0, t } }))
    advance(500)
    room.receive(attacker, JSON.stringify({ type: 'fire', shot: { id: 2, k: 'red', o: [1e38, 15, 1e38], d: [0, 0, 1], boost: 0, t: nowS() } }))
    advance(500)
    room.receive(attacker, JSON.stringify({ type: 'fire', shot: { id: 3, k: 'pester', to: 1, o: [1e38, 15, 1e38], d: [0, 0, 1], boost: 0, t: nowS() } }))
    room.receive(attacker, JSON.stringify({ type: 'cord', cord: { s: 'hook', o: [1e38, 15, 1e38], d: [0, 0, 10], t: nowS() } }))
    room.receive(attacker, JSON.stringify({ type: 'cord', cord: { s: 'on', at: [1e38, 15, 1e38], n: [0, 1, 0], r: 10 } }))

    expect(honest.texts.filter((m) => m.type === 'fire' || m.type === 'cord')).toEqual([])
  })

  it('strips arbitrary extra properties from relayed fire shots (tag beam and bigRed)', () => {
    const { room, honest, attacker, nowS, advance } = setupWrappingRoom()

    room.receive(attacker, JSON.stringify({
      type: 'fire',
      shot: { id: 10, o: [6, 15, 0], d: [0, 0, 1], boost: 0, t: nowS(), extraJunk: 'X'.repeat(500), spoofed: true },
    }))
    advance(1500)
    room.receive(attacker, JSON.stringify({
      type: 'fire',
      shot: { id: 11, k: 'red', o: [6, 15, 0], d: [0, 0, 1], boost: 0, t: nowS(), extraJunk: 'RED_JUNK' },
    }))

    const fires = honest.texts.filter((m): m is Extract<ServerMessage, { type: 'fire' }> => m.type === 'fire')
    expect(fires).toHaveLength(2)
    expect(Object.keys(fires[0].shot).sort()).toEqual(['boost', 'd', 'id', 'o', 't'])
    expect(Object.keys(fires[1].shot).sort()).toEqual(['boost', 'd', 'id', 'k', 'o', 't'])
    expect(fires[1].shot.k).toBe('red')
  })

  it('rejects CSS injection colors, huge race proposals, bad voice payloads, and chat spoofing', () => {
    const { room, honest, attacker } = setupWrappingRoom()

    room.receive(attacker, JSON.stringify({ type: 'profile', colors: ['red; background:url(x)', '#112233'], trim: 'expression(1)' }))
    room.receive(attacker, JSON.stringify({
      type: 'race',
      race: {
        id: 'evil', revision: 1, phase: 'countdown', remainingMs: 5000,
        destination: { label: 'X'.repeat(200), x: 1e38, y: 0, z: 1e38, radius: 1e38 },
        participants: Array.from({ length: 100 }, (_, i) => ({ id: i + 1, name: 'A', status: 'racing' })),
        winnerId: null,
      },
    }))
    room.receive(attacker, JSON.stringify({ type: 'voice-publish', gen: 1, sdp: 12345, mid: '0' }))
    room.receive(attacker, JSON.stringify({ type: 'chat', from: 1, text: 'hello \u0000\u202eworld' }))

    expect(honest.texts.filter((m) => m.type === 'profile')).toEqual([])
    expect(honest.texts.filter((m) => m.type === 'race')).toEqual([])
    expect(honest.texts.filter((m) => m.type.startsWith('voice'))).toEqual([])
    const chats = honest.texts.filter((m): m is Extract<ServerMessage, { type: 'chat' }> => m.type === 'chat')
    expect(chats).toHaveLength(1)
    expect(chats[0].from).toBe(2)
    expect(chats[0].text).toBe('hello world')
  })
})
