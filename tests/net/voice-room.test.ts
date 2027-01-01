/**
 * Room voice through the SFU (server/voice.ts) with a fake provider. Each test names a bug a
 * player would hit: someone outside voice (or in another room, or on an old connection)
 * reaching another player's audio, voice not ending when a player leaves, a muted player still
 * being sent, the host's off switch not ending voice, or a secret or SDP reaching the logs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { DEFAULT_VOICE_CHANNEL, MAX_VOICE_SDP_BYTES, type VoiceChannel, VOICE_PARTICIPANTS, voiceOn } from '../../shared/voice'
import { VOICE_CONNECT_CALL_MS, VoiceProviderError, type VoiceProvider } from '../../server/voiceProvider'
import { ICE_REFRESH_MS, VOICE_ANSWER_MS, VOICE_MICS_MS, VOICE_PUBLISH_MS } from '../../server/voice'

const SECRET_MARK = 'TURN-CREDENTIAL-SECRET'

class FakeSfu implements VoiceProvider {
  sessions = 0
  calls: { op: string; session?: string; args?: unknown; timeoutMs?: number }[] = []
  revoked: string[] = []
  failNext: string | null = null
  private mids = new Map<string, number>()

  private fail(op: string) {
    if (this.failNext === op) { this.failNext = null; throw new VoiceProviderError(op, 500) }
  }
  async newSession() {
    this.fail('session')
    const id = `session${String(++this.sessions).padStart(4, '0')}`
    this.calls.push({ op: 'session', session: id })
    return id
  }
  async publish(session: string, offer: string, mid: string, trackName: string) {
    this.fail('publish')
    this.calls.push({ op: 'publish', session, args: { mid, trackName } })
    return 'v=0\r\nsfu-answer'
  }
  async subscribe(session: string, tracks: { sessionId: string; trackName: string }[], timeoutMs?: number) {
    this.fail('subscribe')
    this.calls.push({ op: 'subscribe', session, args: tracks, ...(timeoutMs !== undefined ? { timeoutMs } : {}) })
    const n = (this.mids.get(session) ?? 0)
    this.mids.set(session, n + tracks.length)
    return { offer: 'v=0\r\nsfu-offer', tracks: tracks.map((t, i) => ({ mid: String(n + i + 1), sessionId: t.sessionId, trackName: t.trackName })) }
  }
  async renegotiate(session: string, answer: string) {
    this.fail('renegotiate')
    this.calls.push({ op: 'renegotiate', session, args: answer })
  }
  async close(session: string, mids: string[]) {
    this.calls.push({ op: 'close', session, args: mids })
  }
  async iceServers() {
    this.fail('turn')
    const username = `user${this.calls.length}`
    this.calls.push({ op: 'turn' })
    return { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }, { urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username, credential: SECRET_MARK }], username }
  }
  async revoke(username: string) { this.revoked.push(username) }
  ops(op: string) { return this.calls.filter(c => c.op === op) }
}

class TestPeer implements Peer {
  messages: ServerMessage[] = []
  inVoice = false
  channel: VoiceChannel = DEFAULT_VOICE_CHANNEL
  send(data: string | Uint8Array): void { if (typeof data === 'string') this.messages.push(JSON.parse(data)) }
  close(): void {}
  setVoiceState(ready: boolean, channel: VoiceChannel): void { this.inVoice = ready; this.channel = channel }
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.messages.filter((msg) => msg.type === type) as Extract<ServerMessage, { type: T }>[]
  }
  last<T extends ServerMessage['type']>(type: T) { return this.all(type).at(-1) }
  get id(): number { return this.all('welcome').at(-1)!.id }
  get gen(): number { return this.last('voice-session')!.gen }
}

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

const VALID_OFFER_SDP = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=sendonly\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1\r\n'

function fixture(name = 'voice-test', sfu: FakeSfu | null = new FakeSfu()) {
  let now = 100_000
  let room = new Room(name, { now: () => now, voice: sfu })
  const send = (peer: TestPeer, msg: object) => room.receive(peer, JSON.stringify(msg))
  const join = (resume?: string) => {
    const peer = new TestPeer()
    room.connect(peer)
    send(peer, { type: 'hello', v: PROTOCOL_VERSION, name: 'Driver', params: {}, resume })
    return peer
  }
  const voiceJoin = async (peer: TestPeer, listen = false) => { send(peer, { type: 'voice-join', ...(listen ? { listen } : {}) }); await flush() }
  const channel = (peer: TestPeer, ch: unknown) => { send(peer, { type: 'voice-channel', channel: ch }) }
  const publish = async (peer: TestPeer, gen = peer.gen, sdp = VALID_OFFER_SDP) => { send(peer, { type: 'voice-publish', gen, sdp, mid: '0' }); await flush() }
  /** Answer every SFU offer this peer has not answered yet. */
  const answerAll = async (peer: TestPeer) => {
    for (let i = 0; i < 10; i++) {
      const offers = peer.all('voice-offer')
      const answered = (peer as TestPeer & { answered?: number }).answered ?? 0
      if (offers.length <= answered) return
      ;(peer as TestPeer & { answered?: number }).answered = answered + 1
      send(peer, { type: 'voice-answer', gen: offers[answered].gen, sdp: 'v=0\r\nbrowser-answer' })
      await flush()
    }
  }
  const speak = async (peer: TestPeer) => { await voiceJoin(peer); await publish(peer) }
  const wake = (peers: TestPeer[]) => {
    const previous = room
    room = new Room(name, { now: () => now, voice: sfu })
    room.restore(previous.snapshot())
    for (const peer of peers) room.adopt(peer, previous.info(peer)!, previous.token(peer), false, undefined, peer.inVoice)
  }
  return {
    sfu: sfu!, join, send, voiceJoin, channel, publish, answerAll, speak, wake,
    advance: (ms: number) => { now += ms },
    disconnect: (peer: TestPeer) => room.disconnect(peer),
    switchVoice: (peer: TestPeer, value: boolean) => send(peer, { type: 'param', id: voiceOn.def.id, value }),
    get room() { return room },
  }
}

describe('room voice through the SFU', () => {
  let logs: string[]
  beforeEach(() => {
    logs = []
    vi.spyOn(console, 'log').mockImplementation((...a) => { logs.push(a.join(' ')) })
    vi.spyOn(console, 'error').mockImplementation((...a) => { logs.push(a.join(' ')) })
  })
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

  it('offers no voice and calls no provider where voice is not configured', async () => {
    const f = fixture('voice-test', null)
    const a = f.join()
    expect(a.all('welcome')[0].voice).toBeUndefined()
    await f.voiceJoin(a)
    expect(a.last('voice-end')).toEqual({ type: 'voice-end', reason: 'unavailable' })
    expect(a.all('voice-session')).toHaveLength(0)
  })

  it('offers voice in every room, the public one included, and creates nothing until a player joins', async () => {
    for (const name of ['lobby', 'voice-room']) {
      const f = fixture(name)
      const a = f.join(), b = f.join()
      expect(a.all('welcome')[0].voice).toBe(true)
      f.send(b, { type: 'ping', t: 0 })
      await flush()
      expect(f.sfu.calls).toHaveLength(0)
    }
  })

  it('connects two speakers through the SFU, each subscribed only to the other', async () => {
    const f = fixture()
    const a = f.join(), b = f.join()
    await f.speak(a)
    const session = a.last('voice-session')!
    expect(session.iceServers.some(s => s.username && s.credential)).toBe(true)
    expect(a.last('voice-answer')).toMatchObject({ gen: a.gen })
    await f.speak(b)
    await f.answerAll(a); await f.answerAll(b)
    const [sa, sb] = f.sfu.ops('session').map(c => c.session)
    // A's session subscribes to B's track and the reverse; nobody subscribes to itself.
    expect(f.sfu.ops('subscribe').map(c => [c.session, (c.args as { sessionId: string }[]).map(t => t.sessionId)])).toEqual(
      expect.arrayContaining([[sa, [sb]], [sb, [sa]]]))
    expect(a.last('voice-offer')!.tracks).toEqual([{ mid: expect.any(String), from: b.id }])
    expect(b.last('voice-offer')!.tracks).toEqual([{ mid: expect.any(String), from: a.id }])
    expect(f.sfu.ops('renegotiate').map(c => c.session).sort()).toEqual([sa, sb].sort())
    // Session ids never reach a browser.
    for (const peer of [a, b]) expect(JSON.stringify(peer.messages)).not.toMatch(/session0/)
  })

  it('ignores requests from players not in voice, from an old generation and from another room', async () => {
    const f = fixture('room-one')
    const other = fixture('room-two', f.sfu)
    const a = f.join(), b = f.join(), c = other.join()
    // Never joined: nothing reaches the provider.
    f.send(a, { type: 'voice-publish', gen: 1, sdp: 'v=0\r\nx', mid: '0' })
    f.send(a, { type: 'voice-answer', gen: 1, sdp: 'v=0\r\nx' })
    f.send(a, { type: 'voice-ice', gen: 1 })
    await flush()
    expect(f.sfu.calls).toHaveLength(0)
    await f.voiceJoin(a)
    const oldGen = a.gen
    f.send(a, { type: 'voice-leave' })
    await f.voiceJoin(a)
    expect(a.gen).not.toBe(oldGen)
    await f.publish(a, oldGen)
    expect(f.sfu.ops('publish')).toHaveLength(0)
    // B forging A's generation publishes nothing for A or for itself.
    await f.voiceJoin(b)
    f.send(b, { type: 'voice-publish', gen: a.gen, sdp: 'v=0\r\nx', mid: '0' })
    await flush()
    expect(f.sfu.ops('publish')).toHaveLength(0)
    // A generation from room one means nothing in room two.
    await other.voiceJoin(c)
    other.send(c, { type: 'voice-publish', gen: a.gen, sdp: 'v=0\r\nx', mid: '0' })
    await flush()
    expect(f.sfu.ops('publish')).toHaveLength(0)
    await f.publish(a)
    expect(f.sfu.ops('publish')).toHaveLength(1)
  })

  it('rejects malformed, video/multi-track, wrong-mid and oversized negotiation without calling the provider', async () => {
    const f = fixture()
    const a = f.join()
    await f.voiceJoin(a)
    await f.publish(a, a.gen, 'not sdp')
    await f.publish(a, a.gen, 'v=0\r\n' + 'a'.repeat(MAX_VOICE_SDP_BYTES))
    await f.publish(a, a.gen, 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:0\r\na=rtpmap:96 VP8/90000\r\n')
    await f.publish(a, a.gen, VALID_OFFER_SDP + 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:1\r\na=rtpmap:96 VP8/90000\r\n')
    await f.publish(a, a.gen, 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:9\r\na=rtpmap:111 opus/48000/2\r\n')
    await f.publish(a, a.gen, 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 0\r\na=mid:0\r\na=rtpmap:0 PCMU/8000\r\n')
    f.send(a, { type: 'voice-publish', gen: a.gen, sdp: VALID_OFFER_SDP, mid: '"><script>' })
    await flush()
    expect(f.sfu.ops('publish')).toHaveLength(0)
    // Caps stereo & inflated Opus bitrate to mono 48 kbit/s before reaching the SFU.
    const capturedOffers: string[] = []
    const origPublish = f.sfu.publish.bind(f.sfu)
    f.sfu.publish = async (session, offer, mid, trackName) => { capturedOffers.push(offer); return origPublish(session, offer, mid, trackName) }
    await f.publish(a, a.gen, 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nb=AS:512\r\na=mid:0\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 stereo=1;sprop-stereo=1;maxaveragebitrate=510000\r\n')
    await f.publish(a)
    expect(f.sfu.ops('publish')).toHaveLength(1)
    expect(capturedOffers[0]).toContain('b=AS:64')
    expect(capturedOffers[0]).toContain('stereo=0;sprop-stereo=0;maxaveragebitrate=48000')
  })

  it(`admits at most ${VOICE_PARTICIPANTS} players to voice`, async () => {
    const f = fixture()
    const peers = Array.from({ length: VOICE_PARTICIPANTS + 1 }, () => f.join())
    for (const p of peers) await f.voiceJoin(p, true)
    expect(peers.slice(0, -1).every(p => p.all('voice-session').length === 1)).toBe(true)
    expect(peers.at(-1)!.last('voice-end')).toEqual({ type: 'voice-end', reason: 'full' })
    expect(f.sfu.ops('session')).toHaveLength(VOICE_PARTICIPANTS)
  })

  it('ends a leaver\'s voice everywhere: subscribers drop it, its tracks close, its TURN credentials are revoked', async () => {
    for (const how of ['leave', 'disconnect'] as const) {
      const f = fixture()
      const a = f.join(), b = f.join()
      await f.speak(a); await f.speak(b)
      await f.answerAll(a); await f.answerAll(b)
      const midOfB = a.last('voice-offer')!.tracks[0].mid
      const sb = f.sfu.ops('session')[1].session
      if (how === 'leave') f.send(b, { type: 'voice-leave' }); else f.disconnect(b)
      await flush()
      expect(a.last('voice-ready')).toEqual({ type: 'voice-ready', from: b.id, enabled: false })
      expect(a.last('voice-drop')).toEqual({ type: 'voice-drop', gen: a.gen, mids: [midOfB] })
      expect(f.sfu.ops('close').some(c => c.session === sb)).toBe(true)
      expect(f.sfu.revoked.length).toBeGreaterThan(0)
      expect(b.inVoice).toBe(false)
      // B's old generation is dead.
      f.send(b, { type: 'voice-answer', gen: b.gen, sdp: 'v=0\r\nx' })
      await flush()
    }
  })

  it('stops sending a player\'s speech to a listener who muted them, and resumes on unmute', async () => {
    const f = fixture()
    const a = f.join(), b = f.join()
    await f.speak(a); await f.speak(b)
    await f.answerAll(a); await f.answerAll(b)
    const subscribes = f.sfu.ops('subscribe').length
    const mid = a.last('voice-offer')!.tracks[0].mid
    f.send(a, { type: 'voice-mutes', ids: [b.id] })
    await flush()
    expect(a.last('voice-drop')).toEqual({ type: 'voice-drop', gen: a.gen, mids: [mid] })
    expect(f.sfu.ops('subscribe')).toHaveLength(subscribes)
    // B still hears A: a mute is one listener's choice.
    expect(b.all('voice-drop')).toHaveLength(0)
    f.send(a, { type: 'voice-mutes', ids: [] })
    await flush()
    expect(f.sfu.ops('subscribe')).toHaveLength(subscribes + 1)
    expect(a.last('voice-offer')!.tracks[0].from).toBe(b.id)
  })

  it('lets only the host turn room voice off, and turning it off ends everyone\'s voice', async () => {
    const f = fixture()
    const host = f.join(), guest = f.join()
    await f.speak(host); await f.speak(guest)
    f.switchVoice(guest, false)
    await flush()
    expect(guest.all('voice-end')).toHaveLength(0)
    f.switchVoice(host, false)
    await flush()
    expect(host.last('voice-end')).toEqual({ type: 'voice-end', reason: 'off' })
    expect(guest.last('voice-end')).toEqual({ type: 'voice-end', reason: 'off' })
    const sessions = f.sfu.ops('session').length
    await f.voiceJoin(guest)
    expect(guest.last('voice-end')).toEqual({ type: 'voice-end', reason: 'off' })
    expect(f.sfu.ops('session')).toHaveLength(sessions)
  })

  it('fails closed on a provider error and logs no SDP, credential or session id', async () => {
    const f = fixture()
    const a = f.join(), b = f.join()
    await f.speak(a)
    f.sfu.failNext = 'publish'
    await f.speak(b)
    expect(b.last('voice-end')).toEqual({ type: 'voice-end', reason: 'error' })
    expect(a.last('voice-ready')).toEqual({ type: 'voice-ready', from: b.id, enabled: false })
    await f.speak(b)
    await f.answerAll(a); await f.answerAll(b)
    f.send(a, { type: 'voice-leave' })
    await flush()
    const text = logs.join('\n')
    expect(text).toMatch(/voice_error/)
    expect(text).toMatch(/voice_join/)
    for (const secret of [SECRET_MARK, 'v=0', 'session0', 'my-offer', 'browser-answer', 'turn:']) expect(text).not.toContain(secret)
  })

  it('ends voice when a browser never answers the SFU\'s offer', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const a = f.join(), b = f.join()
    await f.speak(a); await f.speak(b)
    await f.answerAll(a)
    // B never answers its offer.
    expect(b.all('voice-offer')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(VOICE_ANSWER_MS + 10)
    expect(b.last('voice-end')).toEqual({ type: 'voice-end', reason: 'timeout' })
    expect(a.last('voice-ready')).toEqual({ type: 'voice-ready', from: b.id, enabled: false })
  })

  it('tells a socket that was in voice before hibernation that its voice ended', async () => {
    const f = fixture()
    const a = f.join(), b = f.join()
    await f.speak(a)
    expect(a.inVoice).toBe(true)
    f.wake([a, b])
    expect(a.last('voice-end')).toEqual({ type: 'voice-end', reason: 'reset' })
    expect(a.inVoice).toBe(false)
    expect(b.all('voice-end')).toHaveLength(0)
    // The old generation does nothing in the woken room.
    await f.publish(a, a.gen)
    expect(f.sfu.ops('publish')).toHaveLength(1)
  })

  it('refreshes TURN credentials only for a member, on cooldown', async () => {
    const f = fixture()
    const a = f.join(), b = f.join()
    await f.voiceJoin(a)
    f.send(b, { type: 'voice-ice', gen: a.gen })
    f.send(a, { type: 'voice-ice', gen: a.gen })
    await flush()
    expect(a.all('voice-ice')).toHaveLength(0)
    f.advance(ICE_REFRESH_MS + 1000)
    f.send(a, { type: 'voice-ice', gen: a.gen })
    f.send(a, { type: 'voice-ice', gen: a.gen })
    await flush()
    expect(a.all('voice-ice')).toHaveLength(1)
    expect(b.all('voice-ice')).toHaveLength(0)
  })

  it('a listener publishes nothing and still hears speakers', async () => {
    const f = fixture()
    const talker = f.join(), listener = f.join()
    await f.speak(talker)
    await f.voiceJoin(listener, true)
    await f.publish(listener)
    expect(f.sfu.ops('publish')).toHaveLength(1)
    expect(listener.last('voice-offer')!.tracks[0].from).toBe(talker.id)
  })

  it('ends an ejected player\'s voice session, closes SFU tracks, revokes TURN, and frees the slot', async () => {
    const f = fixture()
    const host = f.join(), guest = f.join()
    await f.speak(host); await f.speak(guest)
    await f.answerAll(host); await f.answerAll(guest)
    const sg = f.sfu.ops('session')[1].session
    f.send(host, { type: 'eject', id: guest.id, banish: 'none' })
    await flush()
    expect(guest.inVoice).toBe(false)
    expect(f.room['voice'].size).toBe(1)
    expect(host.last('voice-ready')).toEqual({ type: 'voice-ready', from: guest.id, enabled: false })
    expect(f.sfu.ops('close').some(c => c.session === sg)).toBe(true)
    expect(f.sfu.revoked.length).toBeGreaterThan(0)
  })

  it('stops a room-muted speaker from broadcasting or joining as a speaker', async () => {
    const f = fixture('friends')
    const host = f.join(), guest = f.join()
    await f.speak(host); await f.speak(guest)
    f.send(host, { type: 'mute', id: guest.id, muted: true })
    await flush()
    expect(guest.last('voice-end')).toEqual({ type: 'voice-end', reason: 'off' })
    expect(host.last('voice-ready')).toEqual({ type: 'voice-ready', from: guest.id, enabled: false })
    await f.voiceJoin(guest)
    expect(guest.last('voice-end')).toEqual({ type: 'voice-end', reason: 'off' })
  })

  // The bug (#977): a join the room drops in silence leaves the player reading "On" with the microphone
  // open and nobody hearing it.
  it('answers every request to join, also past the limit and with the message budget spent', async () => {
    const f = fixture()
    const a = f.join()
    const answers = () => a.all('voice-session').length + a.all('voice-end').length
    for (let i = 1; i <= 8; i++) {
      f.advance(500) // off and on again, as fast as anyone taps
      await f.voiceJoin(a)
      expect(answers()).toBe(i)
      f.send(a, { type: 'voice-leave' })
    }
    expect(a.all('voice-end').length).toBeGreaterThan(0) // the limit on joins still holds
    f.advance(60_000)
    for (let i = 0; i < 200; i++) f.send(a, { type: 'ping', t: 0 })
    await f.voiceJoin(a)
    expect(answers()).toBe(9)
    expect(a.messages.at(-1)?.type).toBe('voice-session')
    // The microphone track that follows, and the answer to the other speakers', are not lost to a busy moment either.
    await f.publish(a)
    expect(a.all('voice-answer')).toHaveLength(1)
    await f.speak(f.join())
    const settled = f.sfu.ops('renegotiate').length
    for (let i = 0; i < 200; i++) f.send(a, { type: 'ping', t: 0 })
    await f.answerAll(a)
    expect(f.sfu.ops('renegotiate').length).toBeGreaterThan(settled)
  })

  it('does not answer a flood of joins one for one', async () => {
    const f = fixture()
    const a = f.join()
    for (let i = 0; i < 500; i++) f.send(a, { type: 'voice-join' })
    await flush()
    expect(a.all('voice-session').length + a.all('voice-end').length).toBeLessThan(10)
  })

  it('starts over when a player in voice asks to join again', async () => {
    const f = fixture()
    const a = f.join(), b = f.join()
    await f.speak(a); await f.speak(b)
    await f.answerAll(b)
    const old = a.gen, offers = b.all('voice-offer').length
    await f.speak(a)
    await f.answerAll(b)
    expect(a.gen).not.toBe(old)
    expect(f.room['voice'].size).toBe(2)
    expect(b.all('voice-offer').length).toBeGreaterThan(offers) // B is given A's new speech
  })

  it('times out a speaker slot that joins without publishing', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const a = f.join()
    await f.voiceJoin(a)
    expect(f.room['voice'].size).toBe(1)
    await vi.advanceTimersByTimeAsync(VOICE_PUBLISH_MS + 50)
    expect(a.last('voice-end')).toEqual({ type: 'voice-end', reason: 'timeout' })
    expect(f.room['voice'].size).toBe(0)
  })

  it('syncs each speaker channel only to opted-in peers and attributes changes to the real sender', async () => {
    const f = fixture('voice-room-one')
    const a = f.join(), b = f.join(), spectator = f.join()
    const otherRoom = fixture('voice-room-two', f.sfu)
    const c = otherRoom.join(), d = otherRoom.join()
    await otherRoom.voiceJoin(c, true)
    await otherRoom.voiceJoin(d, true)

    // Non-members cannot change or receive channels before opting in.
    f.channel(b, 'global')
    await f.voiceJoin(a, true)
    f.channel(a, 'global')
    expect(b.all('voice-channel')).toHaveLength(0)

    await f.voiceJoin(b, true)
    expect(b.messages.filter(msg => msg.type === 'voice-ready' || msg.type === 'voice-channel')).toEqual([
      { type: 'voice-ready', from: a.id, enabled: true },
      { type: 'voice-channel', from: a.id, channel: 'global' },
    ])
    expect(a.all('voice-channel')).toEqual([
      { type: 'voice-channel', from: a.id, channel: 'global' },
      { type: 'voice-channel', from: b.id, channel: 'spatial' },
    ])

    // Malformed, duplicate and non-member channel requests are ignored; forged `from` is attributed to the real sender.
    f.channel(a, 'GLOBAL')
    f.channel(a, { channel: 'spatial' })
    f.channel(a, 'global')
    f.channel(spectator, 'global')
    expect(b.all('voice-channel')).toHaveLength(1)
    f.send(a, { type: 'voice-channel', channel: 'spatial', from: spectator.id })
    expect(b.all('voice-channel').at(-1)).toEqual({ type: 'voice-channel', from: a.id, channel: 'spatial' })
    expect(spectator.all('voice-channel')).toHaveLength(0)
    expect(c.all('voice-channel')).toEqual([{ type: 'voice-channel', from: d.id, channel: 'spatial' }])
    expect(d.all('voice-channel')).toEqual([{ type: 'voice-channel', from: c.id, channel: 'spatial' }])
  })

  it('bounds repeated speaker channel changes and resets on opt-out or host disable', async () => {
    const f = fixture()
    const a = f.join(), b = f.join()
    await f.voiceJoin(a, true)
    await f.voiceJoin(b, true)

    for (let i = 0; i < 100; i++) f.channel(a, i % 2 ? 'spatial' : 'global')
    const relayed = b.all('voice-channel').length
    expect(relayed).toBeGreaterThan(1)
    expect(relayed).toBeLessThan(101)

    // Leaving voice resets channel to spatial, and refilled budget lets a fresh join advertise spatial cleanly.
    f.send(a, { type: 'voice-leave' })
    await flush()
    expect(a.channel).toBe('spatial')

    f.advance(5_000)
    await f.voiceJoin(a, true)
    expect(b.all('voice-channel').at(-1)).toEqual({ type: 'voice-channel', from: a.id, channel: 'spatial' })

    // Host turning room voice off resets every member's channel to spatial and ignores later channel changes.
    f.channel(a, 'global')
    f.channel(b, 'global')
    expect(a.channel).toBe('global')
    expect(b.channel).toBe('global')
    f.switchVoice(a, false)
    await flush()
    f.channel(b, 'global')
    expect(a.channel).toBe('spatial')
    expect(b.channel).toBe('spatial')
  })

  it('resets speaker channel on hibernation wake and on disconnect-reconnect', async () => {
    const f = fixture()
    const a = f.join('test-resume-token-for-a'), b = f.join()
    await f.voiceJoin(a, true)
    await f.voiceJoin(b, true)
    f.channel(a, 'global')
    expect(a.channel).toBe('global')
    expect(b.last('voice-channel')).toEqual({ type: 'voice-channel', from: a.id, channel: 'global' })

    // SFU sessions do not survive hibernation: wake resets channel back to spatial alongside voice-end.
    f.wake([a, b])
    expect(a.channel).toBe('spatial')
    expect(a.last('voice-end')).toEqual({ type: 'voice-end', reason: 'reset' })

    // Rejoining after wake advertises spatial, and setting global again resets to spatial across disconnect-reconnect.
    await f.voiceJoin(a, true)
    await f.voiceJoin(b, true)
    expect(b.last('voice-channel')).toEqual({ type: 'voice-channel', from: a.id, channel: 'spatial' })
    f.channel(a, 'global')
    expect(b.last('voice-channel')).toEqual({ type: 'voice-channel', from: a.id, channel: 'global' })

    f.disconnect(a)
    await flush()
    expect(a.channel).toBe('spatial')
    const resumed = f.join('test-resume-token-for-a')
    expect(resumed.id).toBe(a.id)
    await f.voiceJoin(resumed, true)
    expect(b.last('voice-channel')).toEqual({ type: 'voice-channel', from: resumed.id, channel: 'spatial' })
  })
  it('gives a newly-published speaker the connect subscribe timeout and wakes waiting listeners as soon as their transport connects (#1255)', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const ben = f.join(), ann = f.join()
    await f.speak(ben)
    await f.answerAll(ben)

    // Simulate Cloudflare SFU holding Ann's initial subscribe until Ann's ICE finishes (8 s),
    // while Ben's pulls of Ann return 'tracks' (not ready) immediately.
    let annConnected = false
    let resolveAnnSub!: () => void
    const annSubGate = new Promise<void>(r => { resolveAnnSub = r })
    const timeouts: { session: string; timeoutMs: number | undefined }[] = []
    const origSubscribe = f.sfu.subscribe.bind(f.sfu)
    f.sfu.subscribe = async (session, tracks, timeoutMs) => {
      timeouts.push({ session, timeoutMs })
      if (session === 'session0002' && !annConnected) await annSubGate
      if (tracks.some(t => t.sessionId === 'session0002') && !annConnected) throw new VoiceProviderError('subscribe', 200, 'tracks')
      return origSubscribe(session, tracks, timeoutMs)
    }

    await f.speak(ann)
    // Advance 8 seconds while Ann is still ICE-connecting: Ben enters backoff, Ann stays alive.
    await vi.advanceTimersByTimeAsync(8_000)
    expect(ann.all('voice-end')).toHaveLength(0)
    expect(ben.all('voice-offer')).toHaveLength(0)
    expect(timeouts.find(t => t.session === 'session0002')?.timeoutMs).toBe(VOICE_CONNECT_CALL_MS)

    // Ann finishes ICE: her held subscribe resolves and immediately wakes Ben without waiting for the next timer tick.
    annConnected = true
    resolveAnnSub()
    await flush()
    await f.answerAll(ann)
    await f.answerAll(ben)
    expect(ben.all('voice-offer').at(-1)?.tracks).toEqual([{ mid: expect.any(String), from: ann.id }])
    expect(ann.all('voice-offer').at(-1)?.tracks).toEqual([{ mid: expect.any(String), from: ben.id }])
    expect(ann.all('voice-end')).toHaveLength(0)
    expect(ben.all('voice-end')).toHaveLength(0)
  })
})

// A paused player's name tag says whether their microphone is open (#966), so the room must know.
// The bugs: an open microphone shown as off, or one that closed still shown as open.
describe('the room knows whose microphone is open', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })
  const mic = (f: ReturnType<typeof fixture>, peer: TestPeer, open: unknown) => f.send(peer, { type: 'voice-mic', open })
  const settle = () => vi.advanceTimersByTimeAsync(VOICE_MICS_MS + 1)

  it('tells everyone in the room, in voice or not, and again on every change', async () => {
    const f = fixture()
    const a = f.join(), b = f.join(), outside = f.join()
    await f.voiceJoin(a); await f.voiceJoin(b)
    mic(f, a, true); mic(f, b, false)
    await settle()
    for (const peer of [a, b, outside]) expect(peer.last('voice-mics')).toEqual({ type: 'voice-mics', open: [a.id], off: [b.id] })
    mic(f, a, false); mic(f, b, true)
    await settle()
    expect(outside.last('voice-mics')).toEqual({ type: 'voice-mics', open: [b.id], off: [a.id] })
  })

  it('forgets a player who leaves voice or whose connection drops', async () => {
    const f = fixture()
    const a = f.join(), b = f.join(), outside = f.join()
    await f.voiceJoin(a); await f.voiceJoin(b)
    mic(f, a, true); mic(f, b, true)
    await settle()
    f.send(a, { type: 'voice-leave' })
    await settle()
    expect(outside.last('voice-mics')).toEqual({ type: 'voice-mics', open: [b.id], off: [] })
    f.disconnect(b)
    await settle()
    expect(outside.last('voice-mics')).toEqual({ type: 'voice-mics', open: [], off: [] })
  })

  it('takes no word from a player who only listens, is not in voice, or sends nonsense', async () => {
    const f = fixture()
    const a = f.join(), listener = f.join(), outside = f.join()
    await f.voiceJoin(a); await f.voiceJoin(listener, true)
    mic(f, listener, true); mic(f, outside, true); mic(f, a, 'yes')
    await settle()
    for (const peer of [a, listener, outside]) expect(peer.all('voice-mics')).toEqual([])
  })

  it('tells a newcomer who arrives after the last change', async () => {
    const f = fixture()
    const a = f.join()
    await f.voiceJoin(a)
    mic(f, a, true)
    await settle()
    expect(f.join().last('voice-mics')).toEqual({ type: 'voice-mics', open: [a.id], off: [] })
  })

  it('clears the list after hibernation, when nobody is in voice any more', async () => {
    const f = fixture()
    const a = f.join(), b = f.join()
    await f.speak(a)
    mic(f, a, true)
    await settle()
    expect(b.last('voice-mics')!.open).toEqual([a.id])
    f.wake([a, b])
    for (const peer of [a, b]) expect(peer.last('voice-mics')).toEqual({ type: 'voice-mics', open: [], off: [] })
  })

  // However fast mute is tapped, the last word stands, and the room is not flooded with lists.
  it('keeps the last word of a player tapping mute past any message budget', async () => {
    const f = fixture()
    const a = f.join(), b = f.join()
    await f.voiceJoin(a)
    for (let i = 0; i < 500; i++) mic(f, a, i % 2 === 0)
    await settle()
    expect(b.all('voice-mics')).toEqual([{ type: 'voice-mics', open: [], off: [a.id] }])
  })
})
