/** Room and client sync for playful-bot stop requests and cooldowns (#978). */
import { beforeEach, describe, expect, it } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { NetClient } from '../../src/net'
import { BOT_ID_BASE, PROTOCOL_VERSION, decodeState, type BotPlayState, type ServerMessage, type WireState } from '../../shared/protocol'

class FakePeer implements Peer {
  json: ServerMessage[] = []
  states: WireState[] = []
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') this.json.push(JSON.parse(data))
    else { const state = decodeState(data); if (state) this.states.push(state) }
  }
  close(): void {}
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.json.filter((m) => m.type === type) as Extract<ServerMessage, { type: T }>[]
  }
  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    return this.all(type).at(-1)
  }
}

let room: Room
let clock: number

function send(peer: Peer, msg: object) { room.receive(peer, JSON.stringify(msg)) }
function join(name: string, extra: Record<string, unknown> = {}) {
  const peer = new FakePeer()
  room.connect(peer)
  send(peer, { type: 'hello', v: PROTOCOL_VERSION, largeWelcome: true, name, params: {}, ...extra })
  return { peer, id: peer.last('welcome')!.id }
}

beforeEach(() => {
  clock = 1_700_000_000_000
  room = new Room('play-opt-out', { now: () => clock })
})

describe('bot-play room sync (#978)', () => {
  it('relays host bot-play state to guests, late joiners, host handoffs, and hibernation restores', () => {
    const host = join('Host', { resume: 'tok-host-11111111', page: 'p1' })
    const sam = join('Sam', { resume: 'tok-sam-22222222', page: 'p2' })

    // Welcome advertises botPlay support even when empty.
    expect(host.peer.last('welcome')?.botPlay).toEqual({})

    // Host records Sam saying stop with a 540 s cooldown and 1 break.
    send(host.peer, { type: 'bot-play', player: sam.id, stopped: true, cooldown: 540, played: true, breaks: 1 })
    expect(sam.peer.last('bot-play')).toEqual({
      type: 'bot-play',
      player: sam.id,
      state: { stopped: true, cooldown: 540, played: true, breaks: 1 },
    })

    // Advance 120 seconds: a late joiner receives the stopped flag and remaining 420 s cooldown.
    clock += 120_000
    const bob = join('Bob', { resume: 'tok-bob-33333333', page: 'p3' })
    expect(bob.peer.last('welcome')?.botPlay).toEqual({
      [sam.id]: { stopped: true, cooldown: 420, played: true, breaks: 1 },
    })

    // Host leaves (host transfers to Sam): botPlay state for Sam stays intact in the room.
    room.disconnect(host.peer)
    clock += 60_000
    const snap = room.snapshot()
    const restored = new Room('play-opt-out', { now: () => clock })
    restored.restore(snap)
    const samRejoin = new FakePeer()
    restored.connect(samRejoin)
    restored.receive(samRejoin, JSON.stringify({
      type: 'hello', v: PROTOCOL_VERSION, largeWelcome: true, name: 'Sam', resume: 'tok-sam-22222222', page: 'p2',
    }))
    expect(samRejoin.last('welcome')?.botPlay).toEqual({
      [sam.id]: { stopped: true, cooldown: 360, played: true, breaks: 1 },
    })
  })

  it('rejects non-host updates and invalid target ids, and sanitizes hostile restored snapshots', () => {
    const host = join('Host')
    const guest = join('Guest')

    // Guest cannot forge bot-play state.
    send(guest.peer, { type: 'bot-play', player: host.id, stopped: true, cooldown: 600 })
    expect(host.peer.all('bot-play')).toHaveLength(0)

    // Host cannot write bot IDs, missing players, or fractional IDs.
    send(host.peer, { type: 'bot-play', player: BOT_ID_BASE, stopped: true })
    send(host.peer, { type: 'bot-play', player: 999, stopped: true })
    send(host.peer, { type: 'bot-play', player: 1.5, stopped: true })
    expect(host.peer.all('bot-play')).toHaveLength(0)

    // Snapshot restore clamps excessive cooldowns and drops invalid keys.
    const snap = room.snapshot()
    ;(snap as unknown as { botPlay: Record<string, unknown> }).botPlay = {
      [guest.id]: { stopped: true, cooldownUntil: clock / 1000 + 99_999, breaks: 999 },
      [BOT_ID_BASE]: { stopped: true },
      '-1': { stopped: true },
    }
    const restored = new Room('play-opt-out', { now: () => clock })
    restored.restore(snap)
    const again = new FakePeer()
    restored.connect(again)
    restored.receive(again, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, largeWelcome: true, name: 'Check' }))
    // Only valid human IDs present in players are returned, and hostile keys are ignored.
    expect(again.last('welcome')?.botPlay).toEqual({})
  })

  it('clears stopped and breaks when a player toggles Bots may play with me off then on, and deletes on leave', () => {
    const host = join('Host')
    const sam = join('Sam')

    send(host.peer, { type: 'bot-play', player: sam.id, stopped: true, cooldown: 300, played: true, breaks: 3 })
    send(sam.peer, { type: 'profile', play: false })
    send(sam.peer, { type: 'profile', play: true })

    // Stopped and breaks cleared while preserving remaining cooldown and played flag.
    expect(host.peer.last('bot-play')).toEqual({
      type: 'bot-play',
      player: sam.id,
      state: { cooldown: 300, played: true },
    })

    // Leaving for real removes Sam's entry.
    room.disconnect(sam.peer)
    const newcomer = join('Newcomer')
    expect(newcomer.peer.last('welcome')?.botPlay).toEqual({})
  })

  it('NetClient guards bot-play sends behind roomBotPlay and preserves local state across same-room reconnects on older servers', () => {
    const sent: object[] = []
    const received: { player: number; state: BotPlayState | null }[] = []
    const fake = {
      connected: true,
      isHost: true,
      roomBotPlay: false,
      botPlay: new Map<number, { state: BotPlayState; at: number }>(),
      onBotPlayState: (player: number, state: BotPlayState | null) => { received.push({ player, state }) },
      send: (msg: object) => { sent.push(msg) },
    }

    // Older server (roomBotPlay = false): records locally without sending unknown wire messages.
    NetClient.prototype.setBotPlayState.call(fake, 2, { stopped: true, cooldown: 500, played: true })
    expect(sent).toHaveLength(0)
    const local = NetClient.prototype.botPlayStates.call(fake)
    expect(local.get(2)?.stopped).toBe(true)
    expect(local.get(2)?.cooldown).toBeGreaterThan(490)

    // Newer server (roomBotPlay = true): sends bot-play over the wire.
    fake.roomBotPlay = true
    NetClient.prototype.setBotPlayState.call(fake, 2, { stopped: true, cooldown: 480, played: true })
    expect(sent).toEqual([{ type: 'bot-play', player: 2, stopped: true, cooldown: 480, played: true }])

    // Incoming bot-play updates cache and invokes onBotPlayState.
    const onMessage = (NetClient.prototype as unknown as { onMessage(this: unknown, msg: ServerMessage): void }).onMessage
    onMessage.call(fake, { type: 'bot-play', player: 2, state: null })
    expect(fake.botPlay.has(2)).toBe(false)
    expect(received).toEqual([{ player: 2, state: null }])

    // Leaving player cleans up cached botPlay entry.
    fake.botPlay.set(3, { state: { stopped: true }, at: performance.now() / 1000 })
    const fakeLeave = {
      ...fake,
      departed: new Map<number, string>(),
      botKinds: new Map<number, string>(),
      players: new Map([[3, { id: 3, name: 'Three' }]]),
      displayName: () => 'Three',
      nameOf: () => 'Three',
      event: () => {},
      syncBotPlayerCount: () => {},
      removeRemote: () => {},
      leftThroughArch: () => false,
    }
    onMessage.call(fakeLeave, { type: 'leave', id: 3 })
    expect(fake.botPlay.has(3)).toBe(false)
  })
})
