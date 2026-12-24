import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { RoomDO } from '../../server/worker'
import type { PopulationSql } from '../../server/lobbyPopulation'
import {
  BOT_ID_BASE, MAX_EXTRA_ROOM_PARAMS, MODE_KOTH, MODE_TAG, PROTOCOL_VERSION, STATE_BYTES,
  encodeState, type ServerMessage, type WireState,
} from '../../shared/protocol'
import { emptyInputLike } from './helpers'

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
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.texts.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type)
  }
  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    return this.all(type).at(-1)
  }
}

function makeState(t: number, p: [number, number, number], v: [number, number, number] = [0, 0, 0], extra: Partial<WireState> = {}): Uint8Array {
  return encodeState({
    id: 0, t, p, q: [0, 0, 0, 1], v, w: [0, 0, 0], input: emptyInputLike(), ...extra,
  })
}

function join(room: Room, name: string, extra: Record<string, unknown> = {}): { peer: FakePeer; id: number; welcome: Extract<ServerMessage, { type: 'welcome' }> } {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({
    type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, alpineRelief4: true, terrainRevision: 2, name, params: {}, ...extra,
  }))
  const welcome = peer.last('welcome')!
  expect(welcome).toBeDefined()
  return { peer, id: welcome.id, welcome }
}

describe('server hostile WebSocket frame fuzzing & bounds', () => {
  it('rejects fractional bot IDs across bot, bot-leave, bot-kind, and chat without growing botKinds or botBase', () => {
    let clock = 100_000
    const room = new Room('fuzz-bot-ids', { now: () => clock })
    const host = join(room, 'Host')
    const guest = join(room, 'Guest')
    guest.peer.texts.length = 0

    for (let i = 1; i <= 30; i++) {
      const fractional = BOT_ID_BASE + i * 0.001
      room.receive(host.peer, JSON.stringify({
        type: 'bot', id: fractional, kind: 'jet', traits: { boldness: 0.8 },
      }))
      room.receive(host.peer, JSON.stringify({ type: 'bot-kind', bot: fractional, kind: 'hovercraft' }))
      room.receive(host.peer, JSON.stringify({ type: 'bot-leave', bot: fractional }))
      room.receive(host.peer, JSON.stringify({ type: 'chat', bot: fractional, text: 'spoof' }))
    }

    const internals = room as unknown as {
      botKinds: Map<number, unknown>
      botBase: Map<number, unknown>
      botKindOverrides: Map<number, unknown>
    }
    expect(internals.botKinds.size).toBe(0)
    expect(internals.botBase.size).toBe(0)
    expect(internals.botKindOverrides.size).toBe(0)
    expect(guest.peer.all('chat')).toEqual([])
    expect(guest.peer.all('bot-kind')).toEqual([])
  })

  it('drops non-finite JSON 1e309 ping timestamps and collinear portal frames while accepting valid ones', () => {
    let clock = 200_000
    // A key made here for this run: Alice may place portals.
    const key = randomBytes(24).toString('base64url')
    const room = new Room('fuzz-ping-portal', { now: () => clock, creatorKeySha256: createHash('sha256').update(key).digest('hex') })
    const a = join(room, 'Alice', { creator: key })
    const b = join(room, 'Bob')
    a.peer.texts.length = 0
    b.peer.texts.length = 0

    // JSON 1e309 parses to Infinity in JS; pong must never emit t: null.
    room.receive(a.peer, '{"type":"ping","t":1e309}')
    room.receive(a.peer, '{"type":"ping","t":-1e309}')
    expect(a.peer.all('pong')).toEqual([])

    room.receive(a.peer, '{"type":"ping","t":123.5}')
    expect(a.peer.all('pong')).toHaveLength(1)
    expect(a.peer.last('pong')!.t).toBe(123.5)

    room.receive(a.peer, makeState(clock / 1000, [0, 5, 0]))
    // Collinear portal n and up vectors must be rejected so receivers never build a zero basis.
    room.receive(a.peer, JSON.stringify({ type: 'portal', portal: { slot: 0, p: [10, 5, 10], n: [0, 1, 0], up: [0, 1, 0] } }))
    room.receive(a.peer, JSON.stringify({ type: 'portal', portal: { slot: 0, p: [10, 5, 10], n: [0, 1, 0], up: [0, -1, 0] } }))
    expect(b.peer.all('portal')).toEqual([])

    // Orthogonal valid frame succeeds.
    room.receive(a.peer, JSON.stringify({ type: 'portal', portal: { slot: 0, p: [10, 5, 10], n: [0, 1, 0], up: [0, 0, 1] } }))
    expect(b.peer.all('portal')).toHaveLength(1)
  })

  it('survives a randomized hostile JSON and binary fuzz storm without throwing or corrupting honest play', () => {
    let clock = 300_000
    const room = new Room('fuzz-storm', { now: () => clock })
    const honest = join(room, 'Honest')
    const attacker = join(room, 'Attacker')
    room.receive(honest.peer, makeState(clock / 1000, [0, 10, 0]))
    room.receive(attacker.peer, makeState(clock / 1000, [5, 10, 0]))

    const hostileJson = [
      '',
      'null',
      '[]',
      '42',
      '{"type":123}',
      '{"type":"__proto__"}',
      '{"type":"ping","t":"bad"}',
      '{"type":"param","id":null,"value":1e309}',
      '{"type":"fire","shot":null}',
      '{"type":"fire","shot":{"id":1.5,"o":[0,0,0],"d":[0,0,1],"boost":0,"t":1e309}}',
      '{"type":"hit","shooter":1e309,"shot":1e309,"victim":"x"}',
      '{"type":"detonate","shooter":1,"shot":1,"at":[1e309,0,0],"cause":"contact"}',
      '{"type":"ram","other":"2","push":[1e309,0,0]}',
      '{"type":"cord","cord":{"s":"on","at":[0,0,0],"r":1e309}}',
      '{"type":"yoink","y":{"s":"fling","to":1,"v":[1e309,0,0]}}',
      '{"type":"portal","portal":null}',
      '{"type":"charge","c":1e309}',
      '{"type":"creature","e":[1,2,3,4,5,6,7,8,9]}',
      '{"type":"mute","id":null,"muted":"yes"}',
      '{"type":"eject","id":1,"banish":"__proto__"}',
      '{"type":"unbanish","ref":{"$ne":null}}',
      '{"type":"report","id":1,"reason":"__proto__","note":12345}',
      '{"type":"bot-traits","bot":65280,"traits":["bad"]}',
      '{"type":"profile","colors":null,"name":123,"trim":{},"vcfg":1e309}',
      '{"type":"race","race":null}',
      '{"type":"race-leave","id":123}',
      '{"type":"voice-join","listen":"yes"}',
      '{"type":"voice-mutes","ids":"all"}',
      '{"type":"voice-channel","channel":"__proto__"}',
      '{"type":"stuck","bot":"bad"}',
      '{"type":"rescued","cause":123}',
    ]
    for (const frame of hostileJson) {
      clock += 50
      expect(() => room.receive(attacker.peer, frame)).not.toThrow()
    }
    for (const badBin of [new Uint8Array(0), new Uint8Array(17), new Uint8Array(STATE_BYTES + 12), new Uint8Array(STATE_BYTES).fill(0xff)]) {
      expect(() => room.receive(attacker.peer, badBin)).not.toThrow()
    }

    // Honest peer remains completely unaffected and responsive.
    clock += 1000
    honest.peer.texts.length = 0
    room.receive(honest.peer, JSON.stringify({ type: 'ping', t: 99 }))
    expect(honest.peer.last('pong')?.t).toBe(99)
  })
})

describe('server toroidal wrap-seam (+-1024 m on medium 2048 m world) validation', () => {
  it('validates laser, pester, bungee cord, yoink, ram, KotH zone, and race cleanly across +-1024 m', () => {
    let clock = 400_000
    const room = new Room('wrap-2048', { now: () => clock })
    // Default planetSize = 1 -> 2048 m tile -> seam at +-1024 m.
    const host = join(room, 'Host', { params: { 'terrain.planetSize': 1, 'game.mode': MODE_TAG, 'race.auto': true } })
    const guest = join(room, 'Guest')
    const botId = BOT_ID_BASE

    clock += 3100
    // Place host at +1021, guest at -1021 (6 m apart across the +-1024 seam, 2042 m apart naively).
    room.receive(host.peer, makeState(clock / 1000, [1021, 10, 0], [20, 0, 0]))
    room.receive(guest.peer, makeState(clock / 1000, [-1021, 10, 0], [0, 0, 0]))
    room.receive(host.peer, makeState(clock / 1000, [-1020, 10, 5], [5, 0, 0], { bot: true, id: botId }))
    guest.peer.texts.length = 0

    // 1. Laser fire whose muzzle crosses to -1023.
    room.receive(host.peer, JSON.stringify({
      type: 'fire', shot: { id: 1, o: [-1023, 10, 0], d: [1, 0, 0], boost: 0, t: clock / 1000 },
    }))
    expect(guest.peer.all('fire')).toHaveLength(1)

    // 2. Pester lock across +-1024 seam.
    room.receive(host.peer, JSON.stringify({
      type: 'fire', shot: { id: 2, k: 'pester', to: guest.id, o: [1022, 10, 0], d: [1, 0, 0], boost: 0, t: clock / 1000 },
    }))
    expect(guest.peer.all('fire')).toHaveLength(2)

    // 3. Bungee hook & anchor across +-1024 seam.
    room.receive(host.peer, JSON.stringify({
      type: 'cord', cord: { s: 'hook', o: [-1023, 10, 0], d: [40, 0, 0], t: clock / 1000 },
    }))
    room.receive(host.peer, JSON.stringify({
      type: 'cord', cord: { s: 'on', to: guest.id, r: 8 },
    }))
    expect(guest.peer.all('cord')).toHaveLength(2)
    room.receive(host.peer, JSON.stringify({ type: 'cord', cord: { s: 'off' } }))

    // 4. Yoink grab across +-1024 seam stays attached across tick().
    room.receive(host.peer, JSON.stringify({ type: 'yoink', y: { s: 'grab', to: guest.id } }))
    expect(guest.peer.last('yoink')).toEqual({ type: 'yoink', from: host.id, y: { s: 'grab', to: guest.id } })
    clock += 200
    room.receive(host.peer, makeState(clock / 1000, [1021, 10, 0], [20, 0, 0]))
    room.receive(guest.peer, makeState(clock / 1000, [-1021, 10, 0], [0, 0, 0]))
    expect(guest.peer.last('yoink')?.y.s).toBe('grab')
    room.receive(host.peer, JSON.stringify({ type: 'yoink', y: { s: 'drop', to: guest.id } }))

    // 5. Ram + shove across +-1024 seam passes "it".
    room.receive(host.peer, JSON.stringify({ type: 'ram', other: guest.id, push: [12, 0, 0] }))
    expect(guest.peer.last('shove')).toEqual({ type: 'shove', from: host.id, push: [12, 0, 0] })
    expect(guest.peer.last('game')).toMatchObject({ event: 'ram', game: { it: guest.id } })

    // 6. KotH zone straddling +-1024 seam scores for guest on the opposite side.
    room.receive(host.peer, JSON.stringify({ type: 'param', id: 'game.mode', value: MODE_KOTH }))
    room.receive(host.peer, JSON.stringify({ type: 'zone', zone: { x: 1020, z: 0, inner: 0, outer: 25, yMin: 0, yMax: 40 } }))
    // Move host and bot out of zone; keep guest at -1021 (7 m from zone center across seam).
    for (let i = 0; i < 6; i++) {
      clock += 250
      room.receive(host.peer, makeState(clock / 1000, [0, 10, 0], [0, 0, 0]))
      room.receive(guest.peer, makeState(clock / 1000, [-1021, 10, 0], [0, 0, 0]))
      room.receive(host.peer, makeState(clock / 1000, [0, 10, 10], [0, 0, 0], { bot: true, id: botId }))
    }
    expect(guest.peer.last('game')!.game.koth.holder).toBe(guest.id)

    // 7. Race enrollment & destination across +-1024 seam (host at +1021, bot at -1020, destination at -900 -> 127 m across seam).
    room.receive(host.peer, JSON.stringify({ type: 'race-ready', driving: true }))
    room.receive(host.peer, makeState(clock / 1000, [1021, 10, 0], [5, 0, 0]))
    room.receive(host.peer, makeState(clock / 1000, [-1020, 10, 5], [5, 0, 0], { bot: true, id: botId }))
    room.receive(host.peer, JSON.stringify({
      type: 'race',
      race: {
        id: 'seam-race-1', revision: 1, phase: 'countdown', remainingMs: 5000,
        destination: { label: 'Seam Ridge', x: -900, y: 10, z: 0, radius: 15 },
        participants: [
          { id: host.id, name: 'Host', status: 'racing' },
          { id: botId, name: 'Bot 1', status: 'racing' },
        ],
        winnerId: null,
      },
    }))
    expect(guest.peer.last('race')?.race?.id).toBe('seam-race-1')
  })
})

describe('server hibernation restore, unknown-param cap, capability preservation, and orphaned host/it recovery', () => {
  it('enforces MAX_EXTRA_ROOM_PARAMS across hibernation restore cycles and sanitizes persisted botTraits', () => {
    let clock = 500_000
    const room1 = new Room('hib-params', { now: () => clock })
    const host1 = join(room1, 'Host')

    // Fill unknown room params to the exact cap.
    const extra: Record<string, number> = {}
    for (let i = 0; i < MAX_EXTRA_ROOM_PARAMS + 20; i++) extra[`custom.key_${i}`] = i
    for (const [id, value] of Object.entries(extra)) {
      room1.receive(host1.peer, JSON.stringify({ type: 'param', id, value }))
      clock += 50
    }
    const snap = room1.snapshot()
    const customBefore = Object.keys(snap.params).filter(k => k.startsWith('custom.key_')).length
    expect(customBefore).toBe(MAX_EXTRA_ROOM_PARAMS)

    // Inject hostile botTraits into persisted snapshot (simulating corrupted/legacy storage).
    const mutatedSnap = {
      ...snap,
      botTraits: {
        [BOT_ID_BASE]: { boldness: 99, curiosity: -5, evil: 'x' as unknown as number },
        [BOT_ID_BASE + 0.5]: { boldness: 0.5 },
      },
    }

    // Wake into a new Room instance: unknownCount must still be at cap (cannot add more custom keys!).
    const room2 = new Room('hib-params', { now: () => clock })
    room2.restore(mutatedSnap)
    const host2 = new FakePeer()
    room2.adopt(host2, room1.info(host1.peer)!, room1.token(host1.peer), false, undefined, false, undefined, undefined, undefined, room1.capabilitiesOf(host1.peer))

    room2.receive(host2, JSON.stringify({ type: 'param', id: 'custom.overflow_after_wake', value: 1 }))
    expect(room2.snapshot().params['custom.overflow_after_wake']).toBeUndefined()
    const afterBotTraits = room2.snapshot().botTraits!
    expect(afterBotTraits[BOT_ID_BASE]).toEqual({ boldness: 1, curiosity: 0 })
    expect(afterBotTraits[BOT_ID_BASE + 0.5]).toBeUndefined()
  })

  it('recovers orphaned host and tag "it" after hibernation when the previous host socket vanished', () => {
    let clock = 600_000
    const room1 = new Room('hib-orphan', { now: () => clock })
    const a = join(room1, 'HostA', { params: { 'game.rejoin': false, 'game.mode': MODE_TAG } })
    const b = join(room1, 'GuestB')
    room1.receive(a.peer, makeState(clock / 1000, [0, 5, 0]))
    room1.receive(b.peer, makeState(clock / 1000, [10, 5, 0]))
    expect(b.welcome.game.host).toBe(a.id)
    expect(b.welcome.game.it).toBe(a.id)

    // Hibernate and wake with ONLY GuestB's socket still open (HostA vanished without leave).
    const snap = room1.snapshot()
    clock += 5000
    const room2 = new Room('hib-orphan', { now: () => clock })
    room2.restore(snap)
    const bPeer2 = new FakePeer()
    room2.adopt(bPeer2, room1.info(b.peer)!, null, false, undefined, false, room1.stateOf(b.peer), undefined, null, room1.capabilitiesOf(b.peer))

    // First tick / message from GuestB immediately recovers both host and Tag "it".
    room2.receive(bPeer2, makeState(clock / 1000, [12, 5, 0]))
    const hostEvent = bPeer2.all('game').find(m => m.event === 'host')
    expect(hostEvent?.game.host).toBe(b.id)
    expect(bPeer2.last('game')?.game.it).toBe(b.id)

    // GuestB now holds real host authority (can lock/unlock).
    room2.receive(bPeer2, JSON.stringify({ type: 'lock', locked: true }))
    expect(bPeer2.last('game')).toMatchObject({ event: 'lock', game: { host: b.id, locked: true } })
  })

  it('preserves alpineRelief4 and terrainRevision across hibernation adopt and roster restore', () => {
    let clock = 700_000
    const room1 = new Room('hib-caps', { now: () => clock })
    const host = join(room1, 'ModernHost', {
      resume: 'a'.repeat(32),
      params: { 'terrain.kind': 2, 'terrain.alpineAscent': 1, 'terrain.alpineRelief': 4, 'terrain.alpineRevision': 2 },
    })
    expect(room1.capabilitiesOf(host.peer)).toEqual({ alpineRelief4: true, terrainRevision: 2 })

    const snap = room1.snapshot()
    clock += 2000
    const room2 = new Room('hib-caps', { now: () => clock })
    room2.restore(snap)
    const adoptedPeer = new FakePeer()
    room2.adopt(
      adoptedPeer,
      room1.info(host.peer)!,
      room1.token(host.peer),
      false,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      room1.capabilitiesOf(host.peer),
    )

    // Modern client can still keep/write alpineRelief 4 and terrainRevision 2 after hibernation wake.
    room2.receive(adoptedPeer, JSON.stringify({ type: 'param', id: 'terrain.alpineRevision', value: 2 }))
    expect(room2.snapshot().params['terrain.alpineRevision']).toBe(2)
    room2.receive(adoptedPeer, JSON.stringify({ type: 'param', id: 'terrain.alpineRelief', value: 4 }))
    expect(room2.snapshot().params['terrain.alpineRelief']).toBe(4)
  })

  it('sanitizes hostile non-finite or negative /report active counts before updating LobbyPopulation', async () => {
    const db = new DatabaseSync(':memory:')
    const kv = new Map<string, unknown>()
    const sql: PopulationSql = {
      exec<T extends Record<string, string | number>>(query: string, ...bindings: (string | number)[]): Iterable<T> {
        return db.prepare(query).all(...bindings) as T[]
      },
    }
    const state = {
      id: '#status',
      storage: {
        get: async (k: string) => kv.get(k),
        put: async (k: string, v: unknown) => { kv.set(k, v) },
        getAlarm: async () => null,
        setAlarm: async () => {},
        sql,
        deleteAll: async () => { kv.clear() },
        transactionSync<T>(cb: () => T): T {
          db.exec('BEGIN')
          try {
            const out = cb()
            db.exec('COMMIT')
            return out
          } catch (err) {
            db.exec('ROLLBACK')
            throw err
          }
        },
      },
      getWebSockets: () => [],
      blockConcurrencyWhile: async (cb: () => Promise<void>) => cb(),
      waitUntil: () => {},
    }
    const env = { ROOMS: { idFromName: (name: string) => name } }
    const registry = new RoomDO(state as never, env as never)
    const validKey = 'a'.repeat(64)

    await registry.fetch(new Request('https://registry/report', {
      method: 'POST',
      body: JSON.stringify({ room: 'good-room', players: 1, active: 1, populationKeys: [validKey] }),
    }))
    // Hostile reports with non-finite (1e309 -> Infinity) or negative active/players must not poison population.
    await registry.fetch(new Request('https://registry/report', {
      method: 'POST',
      body: '{"room":"bad-room","players":1,"active":1e309,"populationKeys":["' + 'b'.repeat(64) + '"]}',
    }))
    await registry.fetch(new Request('https://registry/report', {
      method: 'POST',
      body: '{"room":"neg-room","players":-5,"active":-5,"populationKeys":[]}',
    }))

    const presence = await (await registry.fetch(new Request('https://registry/presence'))).json() as { population?: { online?: number; today?: number } }
    expect(presence.population).toEqual({ online: 2, today: 2 })
  })
})
