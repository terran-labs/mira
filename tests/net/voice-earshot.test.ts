/**
 * Earshot (#856): the room forwards a Nearby speaker only to listeners within their voice range.
 * Bugs these would catch: a speaker in range not being heard, a player on Everyone not reaching a
 * distant listener, a missing position silencing someone, a speaker flapping at the edge, a
 * malformed range changing what a listener receives, a distant speaker still being relayed
 * (the cost this change exists to remove), and a client making the room renegotiate a
 * listener's browser every second by reporting positions or ranges either side of the edge. Distances come from the shared constants, not numbers.
 */
import { describe, expect, it } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { PROTOCOL_VERSION, encodeState, type ServerMessage } from '../../shared/protocol'
import { VOICE_EARSHOT_ADD_M, VOICE_EARSHOT_DROP_M, VOICE_EARSHOT_DWELL_MS, VOICE_EARSHOT_SWEEP_MS } from '../../shared/voice'
import { voiceRange } from '../../shared/params'
import type { VoiceProvider } from '../../server/voiceProvider'
import { emptyInputLike } from './helpers'

class FakeSfu implements VoiceProvider {
  sessions = 0
  subscribed: { session: string; tracks: string[] }[] = []
  closed: { session: string; mids: string[] }[] = []
  private mids = new Map<string, number>()
  async newSession() { return `session${++this.sessions}` }
  async publish() { return 'v=0\r\nsfu-answer' }
  async subscribe(session: string, tracks: { sessionId: string; trackName: string }[]) {
    this.subscribed.push({ session, tracks: tracks.map(t => t.sessionId) })
    const n = this.mids.get(session) ?? 0
    this.mids.set(session, n + tracks.length)
    return { offer: 'v=0\r\nsfu-offer', tracks: tracks.map((t, i) => ({ mid: String(n + i + 1), sessionId: t.sessionId, trackName: t.trackName })) }
  }
  async renegotiate() {}
  async close(session: string, mids: string[]) { this.closed.push({ session, mids }) }
  async iceServers() { return { iceServers: [{ urls: ['stun:stun.example:3478'] }], username: 'u' } }
  async revoke() {}
}

class TestPeer implements Peer {
  messages: ServerMessage[] = []
  answered = 0
  send(data: string | Uint8Array): void { if (typeof data === 'string') this.messages.push(JSON.parse(data)) }
  close(): void {}
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.messages.filter(msg => msg.type === type) as Extract<ServerMessage, { type: T }>[]
  }
  get id(): number { return this.all('welcome').at(-1)!.id }
  /** Speaker ids this listener is being sent now: offered and not dropped since. */
  get hears(): number[] {
    const live = new Map<string, number>()
    for (const msg of this.messages) {
      if (msg.type === 'voice-offer') for (const t of msg.tracks) live.set(t.mid, t.from)
      if (msg.type === 'voice-drop') for (const mid of msg.mids) live.delete(mid)
    }
    return [...live.values()].sort((a, b) => a - b)
  }
}

const OFFER = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=sendonly\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1\r\n'
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

function fixture() {
  let now = 100_000
  const sfu = new FakeSfu()
  const room = new Room('earshot-test', { now: () => now, voice: sfu })
  const send = (peer: TestPeer, msg: object) => room.receive(peer, JSON.stringify(msg))
  /** Let the room settle: answer every offer, more than once, since one answer can start the next. */
  const settle = async (peers: TestPeer[]) => {
    for (let round = 0; round < 6; round++) {
      await flush()
      for (const peer of peers) {
        const offers = peer.all('voice-offer')
        while (peer.answered < offers.length) {
          send(peer, { type: 'voice-answer', gen: offers[peer.answered++].gen, sdp: 'v=0\r\nbrowser-answer' })
          await flush()
        }
      }
    }
  }
  const join = () => {
    const peer = new TestPeer()
    room.connect(peer)
    send(peer, { type: 'hello', v: PROTOCOL_VERSION, name: 'Driver', params: {} })
    return peer
  }
  const speak = async (peer: TestPeer) => {
    send(peer, { type: 'voice-join' })
    await flush()
    send(peer, { type: 'voice-publish', gen: peer.all('voice-session').at(-1)!.gen, sdp: OFFER, mid: '0' })
    await flush()
  }
  /** Put a player at x metres and let the room look again at who is in earshot. */
  const place = (peer: TestPeer, x: number) => {
    now += VOICE_EARSHOT_SWEEP_MS + 1
    room.receive(peer, encodeState({ id: 0, t: now / 1000, p: [x, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike() }))
  }
  /** Let time pass with nobody moving. */
  const pass = (ms: number) => { now += ms }
  return { sfu, send, settle, join, speak, place, pass }
}

/** The narrowest range a listener can choose, and distances either side of its two edges. */
const RANGE = voiceRange.def.min ?? 100
const INSIDE = RANGE / 2
const BETWEEN = RANGE + (VOICE_EARSHOT_ADD_M + VOICE_EARSHOT_DROP_M) / 2
const BEYOND = RANGE + VOICE_EARSHOT_DROP_M + 50

describe('voice earshot', () => {
  it('tells the browser it takes a voice range', async () => {
    const f = fixture()
    const a = f.join()
    await f.speak(a)
    expect(a.all('voice-session').at(-1)!.earshot).toBe(true)
  })

  it('forwards a speaker whose position it does not know: missing data never silences anyone', async () => {
    const f = fixture()
    const [a, b] = [f.join(), f.join()]
    await f.speak(a); await f.speak(b)
    f.send(b, { type: 'voice-range', m: RANGE })
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id])
    expect(a.hears).toEqual([b.id])
  })

  it('stops forwarding a Nearby speaker beyond the listener\'s range and resumes when they come back', async () => {
    const f = fixture()
    const [a, b] = [f.join(), f.join()]
    await f.speak(a); await f.speak(b)
    f.send(b, { type: 'voice-range', m: RANGE })
    f.place(a, 0); f.place(b, INSIDE)
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id])

    f.pass(VOICE_EARSHOT_DWELL_MS) // a pair just added stays for the dwell; this one has been heard for a while
    f.place(b, BEYOND)
    await f.settle([a, b])
    expect(b.hears).toEqual([])
    expect(f.sfu.closed.length).toBeGreaterThan(0) // the relay stopped carrying it, not just the browser
    // The listener who kept the widest range still hears the far speaker.
    expect(a.hears).toEqual([b.id])

    f.pass(VOICE_EARSHOT_DWELL_MS)
    f.place(b, INSIDE)
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id])
  })

  it('a speaker reporting positions either side of the edge every sweep cannot make the room renegotiate a listener each time', async () => {
    const f = fixture()
    const [a, b] = [f.join(), f.join()]
    await f.speak(a); await f.speak(b)
    f.send(b, { type: 'voice-range', m: RANGE })
    f.place(b, 0); f.place(a, INSIDE)
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id])
    const calls = () => f.sfu.closed.filter(c => c.session === 'session2').length + f.sfu.subscribed.filter(s => s.session === 'session2').length
    const before = calls()
    // Each place() is one sweep apart. An unlimited room would spend one relay call per sweep.
    const sweeps = 40
    for (let i = 0; i < sweeps; i++) { f.place(a, i % 2 ? INSIDE : BEYOND); await f.settle([a, b]) }
    const elapsed = sweeps * (VOICE_EARSHOT_SWEEP_MS + 1)
    // At most one change of mind per dwell, plus one for the pair in flight at the start.
    expect(calls() - before).toBeLessThanOrEqual(Math.ceil(elapsed / VOICE_EARSHOT_DWELL_MS) + 1)
    // And the honest case still works: once the speaker stays near, the listener hears them again.
    f.pass(VOICE_EARSHOT_DWELL_MS); f.place(a, INSIDE)
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id])
  })

  it('a listener flipping its own range cannot do it either', async () => {
    const f = fixture()
    const [a, b] = [f.join(), f.join()]
    await f.speak(a); await f.speak(b)
    f.place(b, 0); f.place(a, BEYOND)
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id]) // the widest range until b says otherwise
    const calls = () => f.sfu.closed.filter(c => c.session === 'session2').length + f.sfu.subscribed.filter(s => s.session === 'session2').length
    const before = calls()
    const MAX = voiceRange.def.max ?? 1600
    for (let i = 0; i < 12; i++) { f.send(b, { type: 'voice-range', m: i % 2 ? MAX : RANGE }); f.place(a, BEYOND); await f.settle([a, b]) }
    expect(calls() - before).toBeLessThanOrEqual(Math.ceil(12 * (VOICE_EARSHOT_SWEEP_MS + 1) / VOICE_EARSHOT_DWELL_MS) + 1)
  })

  it('a repeated range costs no voice budget, so a real change after many repeats still lands', async () => {
    const f = fixture()
    const [a, b] = [f.join(), f.join()]
    await f.speak(a); await f.speak(b)
    f.place(b, 0); f.place(a, BEYOND)
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id])
    // More repeats of the range the room already holds than the voice budget has tokens (24),
    // inside one second and under the room's cap on messages a second (40), so only the voice
    // budget could stop the change that follows.
    f.pass(VOICE_EARSHOT_DWELL_MS) // also a fresh second for the room's message cap
    for (let i = 0; i < 30; i++) f.send(b, { type: 'voice-range', m: voiceRange.def.max ?? 1600 })
    f.send(b, { type: 'voice-range', m: RANGE })
    await f.settle([a, b])
    expect(b.hears).toEqual([])
  })

  it('does not flap at the edge: between the two thresholds a subscription stays as it was', async () => {
    const f = fixture()
    const [a, b] = [f.join(), f.join()]
    await f.speak(a); await f.speak(b)
    f.send(b, { type: 'voice-range', m: RANGE })
    f.place(a, 0); f.place(b, INSIDE)
    await f.settle([a, b])
    // Each step waits out the dwell first, so the distance threshold is what decides, not the wait.
    f.pass(VOICE_EARSHOT_DWELL_MS); f.place(b, BETWEEN)
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id]) // already heard: kept

    f.pass(VOICE_EARSHOT_DWELL_MS); f.place(b, BEYOND)
    await f.settle([a, b])
    expect(b.hears).toEqual([])
    f.pass(VOICE_EARSHOT_DWELL_MS); f.place(b, BETWEEN)
    await f.settle([a, b])
    expect(b.hears).toEqual([]) // not heard: not added until properly inside
    f.pass(VOICE_EARSHOT_DWELL_MS); f.place(b, INSIDE)
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id])
  })

  it('a speaker on Everyone reaches a distant listener at once, and falls away again on Nearby', async () => {
    const f = fixture()
    const [a, b] = [f.join(), f.join()]
    await f.speak(a); await f.speak(b)
    f.send(b, { type: 'voice-range', m: RANGE })
    await f.settle([a, b])
    f.pass(VOICE_EARSHOT_DWELL_MS)
    f.place(a, 0); f.place(b, BEYOND)
    await f.settle([a, b])
    expect(b.hears).toEqual([])

    f.send(a, { type: 'voice-channel', channel: 'global' })
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id]) // at once: Everyone never waits for a dwell

    f.send(a, { type: 'voice-channel', channel: 'spatial' })
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id]) // just added: it stays for the dwell
    f.pass(VOICE_EARSHOT_DWELL_MS)
    f.place(a, 0)
    await f.settle([a, b])
    expect(b.hears).toEqual([])
  })

  it('a far speaker flipping between Everyone and Nearby cannot make the room renegotiate a listener each time', async () => {
    const f = fixture()
    const [a, b] = [f.join(), f.join()]
    await f.speak(a); await f.speak(b)
    f.send(b, { type: 'voice-range', m: RANGE })
    await f.settle([a, b])
    f.pass(VOICE_EARSHOT_DWELL_MS)
    f.place(b, 0); f.place(a, BEYOND)
    await f.settle([a, b])
    expect(b.hears).toEqual([])
    const calls = () => f.sfu.closed.filter(c => c.session === 'session2').length + f.sfu.subscribed.filter(s => s.session === 'session2').length
    const before = calls()
    // Twelve flips, a sweep apart. An unlimited room would subscribe or close on every one.
    for (let i = 0; i < 12; i++) { f.send(a, { type: 'voice-channel', channel: i % 2 ? 'spatial' : 'global' }); f.place(a, BEYOND); await f.settle([a, b]) }
    expect(calls() - before).toBeLessThanOrEqual(Math.ceil(12 * (VOICE_EARSHOT_SWEEP_MS + 1) / VOICE_EARSHOT_DWELL_MS) + 1)
  })

  it('forgets its dwell for a speaker who leaves voice, so their return is heard at once', async () => {
    const f = fixture()
    const [a, b] = [f.join(), f.join()]
    await f.speak(a); await f.speak(b)
    f.send(b, { type: 'voice-range', m: RANGE })
    await f.settle([a, b])
    f.pass(VOICE_EARSHOT_DWELL_MS)
    f.place(b, 0); f.place(a, BEYOND)
    await f.settle([a, b])
    expect(b.hears).toEqual([]) // dropped for distance: a dwell is now held against a
    f.send(a, { type: 'voice-leave' })
    f.place(a, INSIDE)
    await f.speak(a)
    f.place(a, INSIDE)
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id])
  })

  it('ignores a range that is not a number, and clamps one outside the slider', async () => {
    const f = fixture()
    const [a, b] = [f.join(), f.join()]
    await f.speak(a); await f.speak(b)
    f.place(a, 0); f.place(b, BEYOND)
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id]) // no range sent: the widest applies

    for (const bad of ['near', null, Number.NaN, {}, [5]]) f.send(b, { type: 'voice-range', m: bad })
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id])

    f.pass(VOICE_EARSHOT_DWELL_MS)
    f.send(b, { type: 'voice-range', m: -5_000 }) // clamps to the narrowest, never below
    await f.settle([a, b])
    expect(b.hears).toEqual([]) // at the narrowest range the far speaker falls away
    f.pass(VOICE_EARSHOT_DWELL_MS) // and comes back once near, after the dwell
    f.place(b, INSIDE)
    await f.settle([a, b])
    expect(b.hears).toEqual([a.id])
  })
})
