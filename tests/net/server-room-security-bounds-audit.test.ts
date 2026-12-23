import { describe, expect, it, vi } from 'vitest'
import { Room, type Peer, type RoomSnapshot } from '../../server/room'
import { BANISH_CAP, BanishList } from '../../server/banish'
import {
  BOT_ID_BASE,
  CLOSE_EJECTED,
  MAX_PLAYER_ID,
  MODE_KOTH,
  MODE_TAG,
  PROTOCOL_VERSION,
  encodeState,
  type ServerMessage,
  type WireState,
} from '../../shared/protocol'
import { cleanPublishSdp, cleanSdp } from '../../shared/voice'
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

function makeState(
  t: number,
  p: [number, number, number],
  v: [number, number, number] = [0, 0, 0],
  extra: Partial<WireState> = {},
): Uint8Array {
  return encodeState({
    id: 0,
    t,
    p,
    q: [0, 0, 0, 1],
    v,
    w: [0, 0, 0],
    input: emptyInputLike(),
    ...extra,
  })
}

function join(
  room: Room,
  name: string,
  extra: Record<string, unknown> = {},
): { peer: FakePeer; id: number; welcome: Extract<ServerMessage, { type: 'welcome' }> } {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(
    peer,
    JSON.stringify({
      type: 'hello',
      v: PROTOCOL_VERSION,
      modes: 2,
      largeWelcome: true,
      name,
      params: {},
      ...extra,
    }),
  )
  const welcome = peer.last('welcome')!
  expect(welcome).toBeDefined()
  return { peer, id: welcome.id, welcome }
}

describe('Core room server security, bounds, and hostile-input audit', () => {
  it('skips in-use player IDs when nextId wraps around MAX_PLAYER_ID and never issues a bot ID to a human', () => {
    let clock = 100_000
    const room = new Room('id-wrap', { now: () => clock })
    const host = join(room, 'Host')
    expect(host.id).toBe(1)

    // Simulate a long-lived room whose nextId reached MAX_PLAYER_ID while player 1 is still host.
    const internals = room as unknown as { nextId: number }
    internals.nextId = MAX_PLAYER_ID
    const atMax = join(room, 'AtMax')
    expect(atMax.id).toBe(MAX_PLAYER_ID)

    // Next join wraps past MAX_PLAYER_ID and must skip active host id 1 instead of colliding.
    const afterWrap = join(room, 'AfterWrap')
    expect(afterWrap.id).toBe(2)
    expect(afterWrap.id).not.toBe(host.id)
    expect(afterWrap.id).toBeLessThan(BOT_ID_BASE)

    // Restore and adopt a player at MAX_PLAYER_ID: nextId must wrap to 1, never BOT_ID_BASE.
    const snap = room.snapshot()
    const restored = new Room('id-wrap', { now: () => clock })
    restored.restore(snap)
    const adoptedPeer = new FakePeer()
    restored.adopt(adoptedPeer, room.info(atMax.peer)!)
    const fresh = join(restored, 'FreshAfterAdopt')
    expect(fresh.id).toBeGreaterThanOrEqual(1)
    expect(fresh.id).toBeLessThan(BOT_ID_BASE)
    expect(fresh.id).not.toBe(MAX_PLAYER_ID)
  })

  it('removes refused peers from pending on protocol mismatch, banish refusal, and full room', () => {
    let clock = 200_000
    const room = new Room('pending-cleanup', { now: () => clock, maxPlayers: 2 })
    const host = join(room, 'Host', { aid: 'a'.repeat(32) })
    const guest = join(room, 'Guest', { aid: 'b'.repeat(32) })

    // 1. Protocol mismatch removes peer from pending immediately.
    const badProto = new FakePeer()
    room.connect(badProto)
    room.receive(badProto, JSON.stringify({ type: 'hello', v: 999, name: 'Old' }))
    expect(badProto.closed?.code).toBe(4000)
    expect(room.connectionCount).toBe(2)

    // 2. Full room removes peer from pending immediately.
    const overflow = new FakePeer()
    room.connect(overflow)
    room.receive(overflow, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, name: 'Full' }))
    expect(overflow.closed?.code).toBe(4001)
    expect(room.connectionCount).toBe(2)

    // 3. Banished peer is removed from pending immediately.
    room.receive(host.peer, JSON.stringify({ type: 'eject', id: guest.id, banish: '24h' }))
    expect(room.connectionCount).toBe(1)
    const banned = new FakePeer()
    room.connect(banned)
    room.receive(banned, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, name: 'Guest', aid: 'b'.repeat(32) }))
    expect(banned.closed?.code).toBe(CLOSE_EJECTED)
    expect(room.connectionCount).toBe(1)
  })

  it('rejects ram reports against a disconnected held seat during the RESPONDING_MS window', () => {
    let clock = 300_000
    const room = new Room('ram-held', { now: () => clock })
    const host = join(room, 'Host', {
      resume: 'h'.repeat(32),
      params: { 'game.mode': MODE_TAG, 'game.rejoin': true },
    })
    const guest = join(room, 'Guest', { resume: 'g'.repeat(32) })
    clock += 3100
    room.receive(host.peer, makeState(clock / 1000, [0, 5, 0], [15, 0, 0]))
    room.receive(guest.peer, makeState(clock / 1000, [2, 5, 0], [0, 0, 0]))

    // Guest disconnects into a held seat; its lastStateAt is still fresh (< RESPONDING_MS).
    room.disconnect(guest.peer)
    expect(room.heldCount).toBe(1)
    host.peer.texts.length = 0

    clock += 200
    room.receive(host.peer, makeState(clock / 1000, [1, 5, 0], [15, 0, 0]))
    room.receive(host.peer, JSON.stringify({ type: 'ram', other: guest.id, push: [10, 0, 0] }))

    // Held ghost cannot be rammed or receive Tag "it".
    expect(host.peer.all('game').filter((m) => m.event === 'ram')).toHaveLength(0)
    expect(room.snapshot().it).toBe(host.id)
  })

  it('clears koth.out when a player or bot leaves and drops a leaving player cord', () => {
    let clock = 400_000
    const room = new Room('koth-out-cleanup', { now: () => clock })
    const host = join(room, 'Host', {
      params: { 'game.mode': MODE_KOTH, 'game.rejoin': false, 'bungee.allowed': true, 'bungee.vehicles': true },
    })
    const guest = join(room, 'Guest')
    const botId = BOT_ID_BASE

    room.receive(host.peer, makeState(clock / 1000, [0, 5, 0], [0, 0, 0]))
    room.receive(guest.peer, makeState(clock / 1000, [5, 5, 0], [0, 0, 0]))
    room.receive(host.peer, makeState(clock / 1000, [8, 5, 0], [5, 0, 0], { bot: true, id: botId }))

    // Guest attaches a cord to host and gets stuck in lava; bot also gets stuck in lava.
    room.receive(guest.peer, JSON.stringify({ type: 'cord', cord: { s: 'on', to: host.id, r: 8 } }))
    room.receive(guest.peer, JSON.stringify({ type: 'stuck', held: true }))
    room.receive(host.peer, JSON.stringify({ type: 'stuck', bot: botId }))
    expect(host.peer.last('game')?.game.koth.out[guest.id]).toBeDefined()
    expect(host.peer.last('game')?.game.koth.out[botId]).toBeDefined()

    host.peer.texts.length = 0
    // Guest leaves (rejoin off): cord is dropped and koth.out[guest.id] is deleted.
    room.disconnect(guest.peer)
    expect(host.peer.all('cord').some((m) => m.from === guest.id && m.cord.s === 'off')).toBe(true)

    // Bot leaves: koth.out[botId] is deleted so a respawned bot in the same slot is not penalized.
    room.receive(host.peer, JSON.stringify({ type: 'bot-leave', bot: botId }))
    room.receive(host.peer, JSON.stringify({ type: 'zone', zone: { x: 0, z: 0, inner: 0, outer: 20, yMin: -5, yMax: 20 } }))
    const kothOut = host.peer.last('game')?.game.koth.out ?? {}
    expect(kothOut[guest.id]).toBeUndefined()
    expect(kothOut[botId]).toBeUndefined()
  })

  it('sanitizes control chars, bidi overrides, and filtered words in race destination labels and cancel reasons', () => {
    let clock = 500_000
    const room = new Room('race-sanitize', { now: () => clock })
    const host = join(room, 'Host', { params: { 'race.auto': true } })
    const guest = join(room, 'Guest')
    const botId = BOT_ID_BASE
    room.receive(host.peer, makeState(clock / 1000, [0, 5, 0]))
    room.receive(host.peer, makeState(clock / 1000, [5, 5, 0], [0, 0, 0], { bot: true, id: botId }))
    room.receive(host.peer, JSON.stringify({ type: 'race-ready', driving: true }))

    // Invisible/control-only destination label is rejected.
    room.receive(
      host.peer,
      JSON.stringify({
        type: 'race',
        race: {
          id: 'bad-label',
          revision: 1,
          phase: 'countdown',
          remainingMs: 5000,
          destination: { label: '\u0000\u202e\n\r   ', x: 100, y: 5, z: 0, radius: 10 },
          participants: [
            { id: host.id, name: 'Host', status: 'racing' },
            { id: botId, name: 'Bot 1', status: 'racing' },
          ],
          winnerId: null,
        },
      }),
    )
    expect(guest.peer.last('race')).toBeUndefined()

    // Control and bidi chars are stripped from destination label and cancel reason.
    room.receive(
      host.peer,
      JSON.stringify({
        type: 'race',
        race: {
          id: 'clean-race',
          revision: 1,
          phase: 'countdown',
          remainingMs: 5000,
          destination: { label: 'Summit\u202e\nRidge', x: 100, y: 5, z: 0, radius: 10 },
          participants: [
            { id: host.id, name: 'Host', status: 'racing' },
            { id: botId, name: 'Bot 1', status: 'racing' },
          ],
          winnerId: null,
        },
      }),
    )
    const started = guest.peer.last('race')?.race
    expect(started?.destination.label).toBe('Summit Ridge')

    room.receive(
      host.peer,
      JSON.stringify({
        type: 'race',
        race: {
          ...started!,
          revision: 2,
          phase: 'cancelled',
          reason: 'Bad\u0007\u202e\r\nreason',
        },
      }),
    )
    expect(guest.peer.last('race')?.race?.reason).toBe('Bad reason')
  })

  it('throttles client rescued error logs per connection so floods cannot spam logs', () => {
    let clock = 600_000
    const room = new Room('rescued-throttle', { now: () => clock })
    const player = join(room, 'Flooder')
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (let i = 0; i < 15; i++) {
        clock += 100
        room.receive(player.peer, JSON.stringify({ type: 'rescued', cause: 'fell' }))
      }
      expect(spy).toHaveBeenCalledTimes(1)

      // After the throttle window elapses, the next event logs with the suppressed count.
      clock += 11_000
      room.receive(player.peer, JSON.stringify({ type: 'rescued', cause: 'outside' }))
      expect(spy).toHaveBeenCalledTimes(2)
      const secondPayload = JSON.parse(spy.mock.calls[1][0] as string) as { cause: string; suppressed?: number }
      expect(secondPayload.cause).toBe('outside')
      expect(secondPayload.suppressed).toBe(14)
    } finally {
      spy.mockRestore()
    }
  })

  it('refuses identity-less ghost entries in BanishList so clients without aid/token cannot fill BANISH_CAP', () => {
    let clock = 700_000
    const list = new BanishList([], () => clock)
    expect(list.add({ name: 'Ghost', until: null, choice: 'permanent' })).toBeNull()
    expect(list.list()).toHaveLength(0)

    const room = new Room('banish-no-id', { now: () => clock })
    const host = join(room, 'Host')
    for (let i = 0; i < 5; i++) {
      const noIdGuest = join(room, `NoId${i}`)
      room.receive(host.peer, JSON.stringify({ type: 'eject', id: noIdGuest.id, banish: 'permanent' }))
      expect(noIdGuest.peer.closed?.code).toBe(CLOSE_EJECTED)
    }
    host.peer.texts.length = 0
    room.receive(host.peer, JSON.stringify({ type: 'banishes' }))
    expect(host.peer.last('banishes')?.list).toEqual([])
    expect(BANISH_CAP).toBe(200)
  })

  it('rejects bare carriage-return line smuggling in cleanSdp and cleanPublishSdp', () => {
    const smuggled = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=rtpmap:111 opus/48000/2\r\na=x\rm=video 9 RTP/SAVPF 96\r\n'
    expect(cleanSdp(smuggled)).toBeNull()
    expect(cleanPublishSdp(smuggled, '0')).toBeNull()

    const valid = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=rtpmap:111 opus/48000/2\r\n'
    expect(cleanSdp(valid)).toBe(valid)
    expect(cleanPublishSdp(valid, '0')).toContain('b=AS:64')
  })

  it('restores safely when a persisted snapshot omits params or holds malformed scores and nextId', () => {
    let clock = 800_000
    const room = new Room('corrupt-snapshot', { now: () => clock })
    const badSnap = {
      params: undefined as unknown as Record<string, number | boolean>,
      it: Number.NaN,
      scores: { 1: 5, 2: Number.NaN, '-3': 9, bad: 4 } as unknown as Record<number, number>,
      nextId: BOT_ID_BASE + 10,
      host: 0,
      locked: false,
    } satisfies RoomSnapshot
    expect(() => room.restore(badSnap)).not.toThrow()
    const snap = room.snapshot()
    expect(snap.it).toBe(0)
    // Explore mode zeroes surviving valid score keys; invalid keys are dropped.
    expect(snap.scores).toEqual({ 1: 0 })
    expect(snap.nextId).toBe(1)

    // In Tag mode, valid finite scores survive while NaN/negative/non-integer keys are dropped.
    const tagRoom = new Room('corrupt-snapshot-tag', { now: () => clock })
    tagRoom.restore({
      ...badSnap,
      modes: 2,
      params: { 'game.mode': MODE_TAG },
    })
    expect(tagRoom.snapshot().scores).toEqual({ 1: 5 })
  })
})
