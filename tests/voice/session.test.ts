/**
 * The browser side of SFU voice (src/voice/VoiceSession.ts) with a fake RTCPeerConnection.
 * Bugs caught: the microphone requested or a connection made before the player turns voice
 * on, audio still leaving a muted microphone, a late permission grant leaving the mic open,
 * speech left playing or a connection left open after leaving, a stale room message acting on
 * a new join, and the Safari audio session not restored.
 */
import { declareAudioSession } from '../../src/audio/audioSession'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceSession, type VoiceSessionOptions } from '../../src/voice/VoiceSession'
import type { ClientMessage } from '../../shared/protocol'
import { VOICE_JOIN_ANSWER_MS } from '../../shared/voice'

class Track extends EventTarget {
  kind = 'audio'
  enabled = true
  readyState = 'live'
  stop = vi.fn(() => { this.readyState = 'ended' })
}

class Stream {
  constructor(private tracks: Track[]) {}
  getTracks = () => this.tracks
  getAudioTracks = () => this.tracks
}

class Peer {
  static instances: Peer[] = []
  signalingState = 'stable'
  connectionState = 'new'
  iceConnectionState = 'new'
  localDescription: RTCSessionDescriptionInit | null = null
  ontrack: ((event: { track: Track; transceiver: { mid: string | null } }) => void) | null = null
  onconnectionstatechange: (() => void) | null = null
  oniceconnectionstatechange: (() => void) | null = null
  config: RTCConfiguration
  log: string[] = []
  constructor(config: RTCConfiguration) { this.config = config; Peer.instances.push(this) }
  sender = { replaceTrack: vi.fn(async (_track: unknown) => {}) }
  addTransceiver = vi.fn((_track: unknown, _options: RTCRtpTransceiverInit) => ({ mid: '0', sender: this.sender }))
  close = vi.fn()
  getConfiguration = () => this.config
  setConfiguration = vi.fn((config: RTCConfiguration) => { this.config = config })
  createOffer = vi.fn(async () => { this.log.push('createOffer'); return { type: 'offer', sdp: 'v=0\r\nlocal-offer' } })
  createAnswer = vi.fn(async () => { this.log.push('createAnswer'); return { type: 'answer', sdp: 'v=0\r\nlocal-answer' } })
  setLocalDescription = vi.fn(async (d: RTCSessionDescriptionInit) => {
    this.log.push(`local:${d.type}`)
    if (d.type === 'rollback') {
      this.localDescription = null
      this.signalingState = 'stable'
      return
    }
    this.localDescription = d
    this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable'
  })
  setRemoteDescription = vi.fn(async (d: RTCSessionDescriptionInit) => {
    this.log.push(`remote:${d.type}`)
    this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable'
  })
}

/** The browser reaches the voice server. */
function connect(peer = Peer.instances.at(-1)!) {
  peer.connectionState = 'connected'
  peer.onconnectionstatechange?.()
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

const ICE = [{ urls: ['turn:turn.example:3478'], username: 'u', credential: 'c' }]
const session = (gen: number) => ({ type: 'voice-session', gen, iceServers: ICE, ttl: 3600 }) as const
const accepted = (gen: number) => ({ type: 'voice-answer', gen, sdp: 'v=0\r\nsfu-answer' }) as const
const offer = (gen: number, tracks: { mid: string; from: number }[]) => ({ type: 'voice-offer', gen, sdp: 'v=0\r\nsfu-offer', tracks }) as const

describe('VoiceSession through the SFU', () => {
  let track: Track
  let getUserMedia: ReturnType<typeof vi.fn<() => Promise<Stream>>>
  const sessions: VoiceSession[] = []

  function setup(extra: Partial<VoiceSessionOptions> = {}) {
    const sent: ClientMessage[] = []
    const onRemoteAudio = vi.fn()
    const onState = vi.fn()
    const voice = new VoiceSession({ send: m => sent.push(m), onRemoteAudio, onState, ...extra })
    sessions.push(voice)
    return { voice, sent, onRemoteAudio, onState }
  }

  beforeEach(() => {
    Peer.instances = []
    track = new Track()
    getUserMedia = vi.fn(async () => new Stream([track]))
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
    vi.stubGlobal('RTCPeerConnection', Peer)
    vi.stubGlobal('MediaStream', Stream)
    vi.stubGlobal('AudioContext', undefined)
  })

  afterEach(() => {
    for (const s of sessions.splice(0)) s.dispose()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('while off, asks for no microphone, makes no connection and sends nothing, whatever the room says', async () => {
    const { voice, sent } = setup()
    await voice.receive(session(5))
    await voice.receive(offer(5, [{ mid: '1', from: 2 }]))
    await voice.receive({ type: 'voice-ice', gen: 5, iceServers: ICE, ttl: 3600 })
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(Peer.instances).toHaveLength(0)
    expect(sent).toEqual([])
    expect(voice.hasConnection).toBe(false)
  })

  it('captures in the tap, joins, then publishes one mono track on one connection with the room\'s ICE servers', async () => {
    const { voice, sent } = setup()
    const attempt = voice.enable()
    expect(getUserMedia).toHaveBeenCalledOnce() // in the tap's own stack
    expect(getUserMedia.mock.calls[0]).toEqual([{ audio: expect.objectContaining({ echoCancellation: true, channelCount: 1 }) }])
    expect(await attempt).toBe(true)
    expect(sent).toEqual([{ type: 'voice-join' }])
    expect(Peer.instances).toHaveLength(0)
    await voice.receive(session(7))
    const [peer] = Peer.instances
    expect(Peer.instances).toHaveLength(1)
    expect(peer.config.iceServers).toEqual(ICE)
    expect(peer.config.iceTransportPolicy).toBeUndefined()
    expect(peer.addTransceiver).toHaveBeenCalledExactlyOnceWith(track, expect.objectContaining({ direction: 'sendonly' }))
    expect(sent.at(-1)).toEqual({ type: 'voice-publish', gen: 7, sdp: 'v=0\r\nlocal-offer', mid: '0' })
  })

  it('plays each subscription as its speaker and answers the SFU after its own offer, never overlapping', async () => {
    const { voice, sent, onRemoteAudio } = setup()
    await voice.enable()
    // The session, the publish answer and a subscription offer arrive back to back.
    void voice.receive(session(7))
    void voice.receive({ type: 'voice-answer', gen: 7, sdp: 'v=0\r\nsfu-answer' })
    await voice.receive(offer(7, [{ mid: '3', from: 42 }]))
    const [peer] = Peer.instances
    expect(peer.log).toEqual(['createOffer', 'local:offer', 'remote:answer', 'remote:offer', 'createAnswer', 'local:answer'])
    expect(sent.at(-1)).toEqual({ type: 'voice-answer', gen: 7, sdp: 'v=0\r\nlocal-answer' })
    peer.ontrack!({ track: new Track(), transceiver: { mid: '3' } })
    expect(onRemoteAudio).toHaveBeenCalledWith(42, expect.any(Stream))
    // A track on an unknown mid plays as nobody.
    peer.ontrack!({ track: new Track(), transceiver: { mid: '9' } })
    expect(onRemoteAudio).toHaveBeenCalledTimes(1)
    await voice.receive({ type: 'voice-drop', gen: 7, mids: ['3'] })
    expect(onRemoteAudio).toHaveBeenLastCalledWith(42, null)
  })

  // Only a newer voice-session starts over: see 'follows the newest session' below.
  it('ignores what the room says about an earlier session', async () => {
    const { voice, sent } = setup()
    await voice.enable()
    await voice.receive(session(7))
    const before = sent.length
    await voice.receive(offer(6, [{ mid: '1', from: 2 }]))
    expect(Peer.instances).toHaveLength(1)
    expect(Peer.instances[0].setRemoteDescription).not.toHaveBeenCalled()
    expect(sent).toHaveLength(before)
  })

  it('mutes by disabling the microphone track, including a mute chosen during the permission prompt', async () => {
    const { voice } = setup()
    const request = voice.enable()
    voice.setMuted(true)
    expect(await request).toBe(true)
    expect(track.enabled).toBe(false)
    expect(voice.state.speaking).toBe(false)
    voice.setMuted(false)
    expect(track.enabled).toBe(true)
  })

  it('leaving tells the room, closes the connection, stops the microphone and silences every speaker', async () => {
    const { voice, sent, onRemoteAudio } = setup()
    await voice.enable()
    await voice.receive(session(7))
    await voice.receive(offer(7, [{ mid: '1', from: 2 }]))
    const [peer] = Peer.instances
    peer.ontrack!({ track: new Track(), transceiver: { mid: '1' } })
    voice.disable()
    expect(sent.at(-1)).toEqual({ type: 'voice-leave' })
    expect(peer.close).toHaveBeenCalledOnce()
    expect(track.stop).toHaveBeenCalledOnce()
    expect(onRemoteAudio).toHaveBeenLastCalledWith(2, null)
    expect(voice.state.status).toBe('off')
    expect(voice.hasConnection).toBe(false)
  })

  it('cleans up when the room ends voice', async () => {
    const { voice, onRemoteAudio } = setup()
    await voice.enable()
    await voice.receive(session(7))
    await voice.receive(offer(7, [{ mid: '1', from: 2 }]))
    const [peer] = Peer.instances
    peer.ontrack!({ track: new Track(), transceiver: { mid: '1' } })
    await voice.receive({ type: 'voice-end', reason: 'off' })
    expect(peer.close).toHaveBeenCalledOnce()
    expect(track.stop).toHaveBeenCalledOnce()
    expect(onRemoteAudio).toHaveBeenLastCalledWith(2, null)
    expect(voice.state).toMatchObject({ status: 'off', ended: 'off' })
  })

  it('stops a microphone granted after the player already left, and joins nothing', async () => {
    const { voice, sent } = setup()
    const late = deferred<Stream>()
    getUserMedia.mockReturnValueOnce(late.promise)
    const request = voice.enable()
    voice.disable()
    late.resolve(new Stream([track]))
    expect(await request).toBe(false)
    expect(track.stop).toHaveBeenCalledOnce()
    expect(sent.some(m => m.type === 'voice-join')).toBe(false)
    expect(Peer.instances).toHaveLength(0)
  })

  it('reports a denied microphone and asks again only on an explicit enable', async () => {
    const { voice, sent } = setup()
    getUserMedia.mockRejectedValueOnce(new DOMException('private device label', 'NotAllowedError'))
    expect(await voice.enable()).toBe(false)
    expect(voice.state).toMatchObject({ status: 'error', failure: 'NotAllowedError' })
    expect(sent).toEqual([])
    expect(getUserMedia).toHaveBeenCalledOnce()
    expect(await voice.enable()).toBe(true)
    expect(getUserMedia).toHaveBeenCalledTimes(2)
  })

  it('listening only never asks for the microphone and publishes nothing', async () => {
    const { voice, sent } = setup({ listenOnly: true })
    expect(await voice.enable()).toBe(true)
    expect(sent).toEqual([{ type: 'voice-join', listen: true }])
    await voice.receive(session(3))
    await voice.receive(offer(3, [{ mid: '0', from: 9 }]))
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(Peer.instances[0].addTransceiver).not.toHaveBeenCalled()
    expect(sent.some(m => m.type === 'voice-publish')).toBe(false)
    expect(sent.at(-1)).toMatchObject({ type: 'voice-answer', gen: 3 })
  })

  it('forces the relay path under the relay switch and applies fresh TURN credentials before expiry', async () => {
    vi.useFakeTimers()
    const { voice, sent } = setup({ relayOnly: true })
    await voice.enable()
    await voice.receive(session(4))
    await voice.receive(accepted(4))
    const [peer] = Peer.instances
    expect(peer.config.iceTransportPolicy).toBe('relay')
    await vi.advanceTimersByTimeAsync(3600 * 1000)
    expect(sent.filter(m => m.type === 'voice-ice')).toEqual([{ type: 'voice-ice', gen: 4 }])
    const fresh = [{ urls: ['turn:turn.example:443'], username: 'u2', credential: 'c2' }]
    await voice.receive({ type: 'voice-ice', gen: 4, iceServers: fresh, ttl: 3600 })
    expect(peer.setConfiguration).toHaveBeenCalledWith(expect.objectContaining({ iceServers: fresh, iceTransportPolicy: 'relay' }))
  })

  it('leaves voice if the microphone disappears', async () => {
    const { voice, sent } = setup()
    await voice.enable()
    await voice.receive(session(7))
    track.readyState = 'ended'
    track.dispatchEvent(new Event('ended'))
    expect(voice.state.status).toBe('error')
    expect(Peer.instances[0].close).toHaveBeenCalledOnce()
    expect(sent.some(m => m.type === 'voice-leave')).toBe(true)
  })

  // A join the room never answers (#977). The bug: voice reads as on, with the microphone open and
  // nobody hearing it, until the player turns it off and on again.
  it('waits for the room\'s answer, and lets the microphone go when none comes', async () => {
    vi.useFakeTimers()
    const { voice, sent } = setup()
    await voice.enable()
    expect(voice.state).toMatchObject({ status: 'live', waiting: true })
    await vi.advanceTimersByTimeAsync(VOICE_JOIN_ANSWER_MS + 50)
    expect(voice.state).toMatchObject({ status: 'error', ended: 'timeout', waiting: false })
    expect(track.stop).toHaveBeenCalled()
    expect(sent.at(-1)).toEqual({ type: 'voice-leave' })
  })

  // The same bug one message later: a session granted, and the microphone track offered to it lost.
  it('is on only once the room has taken the microphone track, and lets the microphone go when it never does', async () => {
    vi.useFakeTimers()
    const { voice, sent } = setup()
    await voice.enable()
    await voice.receive(session(7))
    expect(voice.state).toMatchObject({ status: 'live', waiting: true })
    await vi.advanceTimersByTimeAsync(VOICE_JOIN_ANSWER_MS + 50)
    expect(voice.state).toMatchObject({ status: 'error', ended: 'timeout' })
    expect(track.stop).toHaveBeenCalled()
    expect(sent.at(-1)).toEqual({ type: 'voice-leave' })
  })

  it('stops waiting once the room has answered, and is not given up later', async () => {
    vi.useFakeTimers()
    const speaker = setup(), listener = setup({ listenOnly: true })
    for (const { voice } of [speaker, listener]) { await voice.enable(); await voice.receive(session(7)) }
    await speaker.voice.receive(accepted(7))
    connect(Peer.instances[0])
    for (const { voice } of [speaker, listener]) expect(voice.state).toMatchObject({ status: 'live', waiting: false })
    await vi.advanceTimersByTimeAsync(VOICE_JOIN_ANSWER_MS * 2)
    for (const { voice } of [speaker, listener]) expect(voice.state.status).toBe('live')
  })

  // The bug (#1946): on a slow network voice read as on for as long as the browser was still reaching
  // the voice server, and the player talked to nobody.
  it('waits for the connection too, whichever comes first', async () => {
    vi.useFakeTimers()
    const { voice } = setup()
    await voice.enable()
    await voice.receive(session(7))
    await voice.receive(accepted(7))
    await vi.advanceTimersByTimeAsync(VOICE_JOIN_ANSWER_MS * 3)
    expect(voice.state).toMatchObject({ status: 'live', waiting: true })
    connect()
    expect(voice.state).toMatchObject({ status: 'live', waiting: false })

    const early = setup().voice
    await early.enable()
    await early.receive(session(8))
    connect()
    expect(early.state).toMatchObject({ status: 'live', waiting: true })
    await early.receive(accepted(8))
    expect(early.state).toMatchObject({ status: 'live', waiting: false })
  })

  // The room's answer to a join given up long ago can arrive after the next join was sent. The bug:
  // it was taken for the new one, and the microphone went to a session the room had closed.
  it('follows the newest session when a late one arrives first', async () => {
    for (const together of [false, true]) {
      Peer.instances = []
      const { voice, sent } = setup()
      await voice.enable()
      const late = voice.receive(session(7))
      if (!together) await late
      await voice.receive(session(8))
      expect(sent.at(-1)).toMatchObject({ type: 'voice-publish', gen: 8 })
      for (const old of Peer.instances.slice(0, -1)) expect(old.close).toHaveBeenCalledOnce()
      await voice.receive(accepted(8))
      connect()
      expect(voice.state).toMatchObject({ status: 'live', waiting: false })
      expect(Peer.instances.at(-1)!.close).not.toHaveBeenCalled()
    }
  })

  // The level is read on the game's audio clock, which stops while the game is muted (#980). The bug:
  // the chip stuck on "Speaking" for a silent player, and a meter stuck where it was.
  it('stops marking speech while the game\'s audio clock is stopped, and marks it again after', async () => {
    vi.useFakeTimers()
    const node = { connect() {}, disconnect() {} }
    const clock = {
      state: 'running', createMediaStreamSource: () => node,
      createAnalyser: () => ({ ...node, fftSize: 256, getFloatTimeDomainData: (samples: Float32Array) => { samples.fill(0.5) } }),
    }
    const { voice } = setup({ audioContext: clock as unknown as AudioContext })
    await voice.enable()
    await voice.receive(session(7))
    await vi.advanceTimersByTimeAsync(250)
    expect(voice.state.speaking).toBe(true)
    expect(voice.level).toBeGreaterThan(0)
    clock.state = 'suspended'
    await vi.advanceTimersByTimeAsync(250)
    expect(voice.state.speaking).toBe(false)
    expect(voice.level).toBeUndefined()
    clock.state = 'running'
    await vi.advanceTimersByTimeAsync(250)
    expect(voice.state.speaking).toBe(true)
  })

  // Switching microphones (#855). Bugs caught: the old microphone left open, a second connection or
  // a renegotiation for a swap, a mute lost in the swap, and a failed swap ending voice.
  it('switches microphones on the same connection, releases the old one and keeps the mute', async () => {
    const { voice, sent } = setup()
    await voice.enable()
    await voice.receive(session(1))
    voice.setMuted(true)
    const second = new Track()
    getUserMedia.mockResolvedValueOnce(new Stream([second]))
    const offersBefore = Peer.instances[0].createOffer.mock.calls.length
    expect(await voice.setInput('headset')).toBe(true)
    expect(Peer.instances).toHaveLength(1)
    expect(Peer.instances[0].sender.replaceTrack).toHaveBeenCalledWith(second)
    expect(Peer.instances[0].createOffer.mock.calls.length).toBe(offersBefore)
    expect(track.stop).toHaveBeenCalled()
    expect(second.stop).not.toHaveBeenCalled()
    expect(second.enabled).toBe(false)
    expect(voice.state.status).toBe('live')
    expect(sent.filter(m => m.type === 'voice-leave')).toEqual([])
    // The old microphone ending now (it was stopped) must not end voice.
    track.dispatchEvent(new Event('ended'))
    expect(voice.state.status).toBe('live')
    voice.disable()
    expect(second.stop).toHaveBeenCalled()
  })

  // The bug: a mute tapped while the new microphone was opening reached only the old track, and
  // the new one went live with the player believing the microphone was off.
  it('a mute tapped during the switch holds on the new microphone', async () => {
    const { voice } = setup()
    await voice.enable()
    await voice.receive(session(1))
    const second = new Track()
    const opening = deferred<Stream>()
    getUserMedia.mockReturnValueOnce(opening.promise)
    const switching = voice.setInput('headset')
    voice.setMuted(true) // while the browser is still opening the new microphone
    opening.resolve(new Stream([second]))
    expect(await switching).toBe(true)
    expect(second.enabled).toBe(false)
    expect(voice.state.muted).toBe(true)
  })

  it('a mute tapped while the new track is being handed over holds too', async () => {
    const { voice } = setup()
    await voice.enable()
    await voice.receive(session(1))
    const second = new Track()
    getUserMedia.mockResolvedValueOnce(new Stream([second]))
    const handing = deferred<void>()
    Peer.instances[0].sender.replaceTrack.mockImplementationOnce(() => handing.promise)
    const switching = voice.setInput('headset')
    for (let i = 0; i < 10; i++) await Promise.resolve() // let the switch reach the handover
    voice.setMuted(true)
    handing.resolve()
    expect(await switching).toBe(true)
    expect(second.enabled).toBe(false)
  })

  // A connection that closes while a new microphone is handed to it may never say that it is done.
  // The bugs: that microphone open after voice was turned off, and one left open or in use beside a
  // connection that carries the other.
  it('leaves no microphone behind when the connection goes away in the middle of a switch', async () => {
    for (const gone of ['voice off', 'replaced'] as const) {
      Peer.instances = []
      track = new Track()
      const { voice } = setup()
      await voice.enable()
      await voice.receive(session(1))
      const second = new Track()
      getUserMedia.mockResolvedValueOnce(new Stream([second]))
      Peer.instances[0].sender.replaceTrack.mockImplementationOnce(() => new Promise<void>(() => {}))
      const switching = voice.setInput('headset')
      for (let i = 0; i < 10; i++) await Promise.resolve() // let the switch reach the handover
      if (gone === 'voice off') voice.disable()
      else await voice.receive(session(2))
      // The browser never settles the handover of a closed connection: the switch ends all the same.
      expect(await switching).toBe(false)
      expect(second.stop).toHaveBeenCalled()
      if (gone === 'voice off') { expect(track.stop).toHaveBeenCalled(); continue }
      expect(track.stop).not.toHaveBeenCalled()
      expect(Peer.instances.at(-1)!.addTransceiver).toHaveBeenCalledWith(track, expect.anything())
      // Nor does it stay blind to the microphone in use: unplugged later, voice says so.
      track.readyState = 'ended'
      track.dispatchEvent(new Event('ended'))
      expect(voice.state.status).toBe('error')
    }
  })

  it('keeps the microphone in use when the chosen one cannot be opened', async () => {
    const { voice } = setup()
    await voice.enable()
    await voice.receive(session(1))
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('gone'), { name: 'NotFoundError' }))
    expect(await voice.setInput('missing')).toBe(false)
    expect(track.stop).not.toHaveBeenCalled()
    expect(Peer.instances[0].sender.replaceTrack).not.toHaveBeenCalled()
    expect(voice.state.status).toBe('live')
  })

  it('stops a microphone that opens after the player left voice during the switch', async () => {
    const { voice } = setup()
    await voice.enable()
    await voice.receive(session(1))
    const late = deferred<Stream>()
    const second = new Track()
    getUserMedia.mockReturnValueOnce(late.promise)
    const switching = voice.setInput('headset')
    voice.disable()
    late.resolve(new Stream([second]))
    expect(await switching).toBe(false)
    expect(second.stop).toHaveBeenCalled()
  })

  // A browser that allows one capture at a time ends the microphone in use when the second opens.
  // The bug: that ending read as "microphone lost", voice dropped and the switch never took.
  it('survives a browser that ends the old microphone as the new one opens', async () => {
    const { voice, sent } = setup()
    await voice.enable()
    await voice.receive(session(1))
    const second = new Track()
    getUserMedia.mockImplementationOnce(async () => {
      track.readyState = 'ended'
      track.dispatchEvent(new Event('ended'))
      return new Stream([second])
    })
    expect(await voice.setInput('headset')).toBe(true)
    expect(voice.state.status).toBe('live')
    expect(sent.filter(m => m.type === 'voice-leave')).toEqual([])
    expect(Peer.instances[0].sender.replaceTrack).toHaveBeenCalledWith(second)
  })

  // The bug: voice shown as live while sending nothing, because nobody watched the new track yet.
  it('keeps the microphone before when the new one dies while it is handed over', async () => {
    const { voice } = setup()
    await voice.enable()
    await voice.receive(session(1))
    const second = new Track()
    getUserMedia.mockResolvedValueOnce(new Stream([second]))
    Peer.instances[0].sender.replaceTrack.mockImplementationOnce(async () => { second.readyState = 'ended' })
    expect(await voice.setInput('headset')).toBe(false)
    expect(Peer.instances[0].sender.replaceTrack).toHaveBeenLastCalledWith(track)
    expect(track.stop).not.toHaveBeenCalled()
    expect(second.stop).toHaveBeenCalled()
    expect(voice.state.status).toBe('live')
  })

  it('ends voice when the old microphone was taken and the new one could not be used either', async () => {
    const { voice } = setup()
    await voice.enable()
    await voice.receive(session(1))
    getUserMedia.mockImplementationOnce(async () => {
      track.readyState = 'ended'
      track.dispatchEvent(new Event('ended'))
      throw Object.assign(new Error('busy'), { name: 'NotReadableError' })
    })
    expect(await voice.setInput('headset')).toBe(false)
    expect(voice.state.status).toBe('error')
  })

  it('enters a capture-compatible Safari session before the mic request and restores the game setting', async () => {
    const audioSession = { type: 'playback' }
    Object.assign(navigator, { audioSession })
    const { voice } = setup()
    getUserMedia.mockImplementation(async () => {
      if (audioSession.type !== 'play-and-record') throw new DOMException('', 'InvalidStateError')
      return new Stream([track])
    })
    expect(await voice.enable()).toBe(true)
    declareAudioSession(false)
    expect(audioSession.type).toBe('play-and-record')
    voice.disable()
    expect(audioSession.type).toBe('auto')
    declareAudioSession(true)
    getUserMedia.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'))
    expect(await voice.enable()).toBe(false)
    expect(audioSession.type).toBe('playback')
  })

  it('recovers cleanly from NotFoundError and AbortError and allows immediate retry', async () => {
    const { voice, sent } = setup()
    getUserMedia.mockRejectedValueOnce(new DOMException('No mic', 'NotFoundError'))
    expect(await voice.enable()).toBe(false)
    expect(voice.state).toMatchObject({ status: 'error', failure: 'NotFoundError' })
    expect(sent).toEqual([])

    getUserMedia.mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'))
    expect(await voice.enable()).toBe(false)
    expect(voice.state).toMatchObject({ status: 'error', failure: 'AbortError' })
    expect(sent).toEqual([])

    expect(await voice.enable()).toBe(true)
    expect(voice.state.status).toBe('live')
    expect(sent).toEqual([{ type: 'voice-join' }])
  })

  it('rolls back local offer cleanly on offer/answer glare when voice-offer arrives before voice-answer', async () => {
    const { voice, sent } = setup()
    await voice.enable()
    await voice.receive(session(9))
    const [peer] = Peer.instances
    expect(peer.signalingState).toBe('have-local-offer')

    await voice.receive(offer(9, [{ mid: '2', from: 11 }]))
    expect(peer.log).toEqual(['createOffer', 'local:offer', 'local:rollback', 'remote:offer', 'createAnswer', 'local:answer'])
    expect(voice.state.status).toBe('live')
    expect(sent.at(-1)).toEqual({ type: 'voice-answer', gen: 9, sdp: 'v=0\r\nlocal-answer' })
  })

  it('asks the browser to go quiet in silence in every description from the relay, unless told not to (#857)', async () => {
    const opus = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10'
    for (const [dtx, flagged] of [[undefined, true], [false, false]] as const) {
      const { voice } = setup({ dtx })
      await voice.enable()
      await voice.receive(session(9))
      await voice.receive({ ...accepted(9), sdp: opus })
      await voice.receive({ ...offer(9, [{ mid: '1', from: 11 }]), sdp: opus })
      const read = Peer.instances.at(-1)!.setRemoteDescription.mock.calls.map(([d]) => [d.type, d.sdp!.includes('usedtx=1')])
      expect(read).toEqual([['answer', flagged], ['offer', flagged]])
    }
  })

  it('emits a single atomic error transition on ICE failure and skips voice-leave when disposed with notify=false', async () => {
    const { voice, sent, onState } = setup()
    await voice.enable()
    await voice.receive(session(11))
    onState.mockClear()

    const [peer] = Peer.instances
    peer.iceConnectionState = 'failed'
    peer.oniceconnectionstatechange?.()

    // Single atomic error update (no intermediate status='off' flicker) and one voice-leave.
    expect(onState).toHaveBeenCalledTimes(1)
    expect(onState).toHaveBeenCalledWith(expect.objectContaining({ status: 'error', failure: 'Connection failed' }))
    expect(sent.filter(m => m.type === 'voice-leave')).toHaveLength(1)
    expect(peer.close).toHaveBeenCalledOnce()
    expect(track.stop).toHaveBeenCalledOnce()

    // Re-enable then dispose with notify=false (e.g. dead socket on detach): sends zero voice-leave.
    track = new Track()
    getUserMedia.mockResolvedValueOnce(new Stream([track]))
    expect(await voice.enable()).toBe(true)
    const leavesBefore = sent.filter(m => m.type === 'voice-leave').length
    voice.dispose(false)
    expect(sent.filter(m => m.type === 'voice-leave')).toHaveLength(leavesBefore)
    expect(track.stop).toHaveBeenCalledOnce()
  })
})
