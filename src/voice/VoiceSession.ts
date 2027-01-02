/**
 * One player's voice connection: one RTCPeerConnection to Cloudflare Realtime SFU through the
 * room (shared/voice.ts, server/voice.ts). Only enable() asks for the microphone, and nothing
 * makes a peer connection before the room grants a session. The room drives negotiation; this
 * side runs every step through one queue, so an answer and an offer never overlap.
 *
 *   enable()        capture (in the tap's own stack), then ask the room to join
 *   voice-session   make the connection with the room's ICE servers, offer the mic track
 *   voice-answer    the SFU's answer to that offer
 *   voice-offer     the SFU adds subscriptions; each mid is one speaker; answer it
 *   voice-drop      subscriptions closed by the room
 *   voice-ice       fresh TURN credentials, applied with setConfiguration
 *   voice-end       the room ended voice
 *
 * Mute disables the microphone track: the sender keeps the publication alive with silence and
 * no microphone audio leaves the device.
 */
import { withOpusDtx } from './dtx'
import { beginMicrophoneSession } from '../audio/audioSession'
import { failureName, type CaptureFailure } from './captureFailure'
import type { ClientMessage, ServerMessage } from '../../shared/protocol'
import { VOICE_JOIN_ANSWER_MS, VOICE_TURN_REFRESH, type VoiceEndReason, type VoiceIceServer } from '../../shared/voice'

export interface VoiceState {
  readonly status: 'off' | 'requesting' | 'live' | 'error'
  readonly failure?: CaptureFailure
  readonly ended?: VoiceEndReason
  readonly muted: boolean
  readonly speaking: boolean
  /** Live here, but the room has not taken this player's speech yet (#977), or this browser has not
   *  reached the voice server (#1946): nobody hears them. */
  readonly waiting?: boolean
}

export type VoiceServerMessage = Extract<ServerMessage, { type: 'voice-session' | 'voice-answer' | 'voice-offer' | 'voice-drop' | 'voice-ice' | 'voice-end' }>

/** A microphone the browser offers: its id and the name the browser gives it. Shown only to the player, never sent. */
export interface VoiceInput { id: string; label: string }

export interface VoiceSessionOptions {
  /** The microphone the player last chose on this device, if it is still there (#855). */
  inputId?: string
  echoCancellation?: boolean
  listenOnly?: boolean
  /**
   * Start with the microphone muted: a player who muted and then dropped comes back muted (#853).
   * It holds from the first moment, so the captured track is never live before the mute applies.
   */
  muted?: boolean
  /** Field diagnostic (?voicerelay=1): only TURN relay candidates, to prove the relay path. */
  relayOnly?: boolean
  /** False (?voicedtx=0) keeps a packet every 20 ms through silence. Left out, silence is nearly free (#857). */
  dtx?: boolean
  send(message: ClientMessage): void
  onRemoteAudio(peerId: number, stream: MediaStream | null): void
  onState(state: VoiceState): void
  audioContext?: AudioContext
}

export interface VoiceMicSettings {
  echoCancellation?: boolean | 'all' | 'remote-only'
  noiseSuppression?: boolean
  autoGainControl?: boolean
  sampleRate?: number
}

type CandidateType = 'host' | 'srflx' | 'prflx' | 'relay'

export interface VoiceCandidateTypes {
  local?: CandidateType
  remote?: CandidateType
}

function candidateType(value: unknown): CandidateType | undefined {
  if (value === 'host' || value === 'srflx' || value === 'prflx' || value === 'relay') return value
}

const connectionStates = new Set<string>(['new', 'connecting', 'connected', 'disconnected', 'failed', 'closed'])
const iceStates = new Set<string>(['new', 'checking', 'connected', 'completed', 'disconnected', 'failed', 'closed'])
const signalingStates = new Set<string>(['stable', 'have-local-offer', 'have-remote-offer', 'have-local-pranswer', 'have-remote-pranswer', 'closed'])

function label(value: string | null | undefined, allowed: ReadonlySet<string>): string {
  return value && allowed.has(value) ? value : 'unavailable'
}

/** Byte and packet counters for the audio this connection sent and received (diagnostics, tests). */
export interface VoiceFlow {
  bytesSent: number
  packetsSent: number
  bytesReceived: number
  packetsReceived: number
}

export class VoiceSession {
  private current: VoiceState = { status: 'off', muted: false, speaking: false }
  private disposed = false
  private generation = 0
  private joined = false
  private pending?: Promise<boolean>
  private stream?: MediaStream
  private connection?: RTCPeerConnection
  /** The room's generation for this join, from voice-session. */
  private gen = 0
  /** The room applies earshot and takes this listener's voice range (#856). An older room does not know the message. */
  private takesRange = false
  get earshot(): boolean { return this.takesRange }
  private queue: Promise<void> = Promise.resolve()
  /** Subscription mids and whose speech each carries. */
  private readonly mids = new Map<string, number>()
  private readonly playing = new Set<number>()
  private refresh?: ReturnType<typeof setTimeout>
  private answerDue?: ReturnType<typeof setTimeout>
  /** The room has answered for the connection of now. */
  private roomAnswered = false
  private releaseAudioSession?: () => void
  private stopMeter?: () => void
  /** The publication's sender, kept so the microphone can be swapped without renegotiating (#855). */
  private sender?: RTCRtpSender
  private inputRms: number | undefined = 0
  private readonly counts = { offers: 0, answers: 0, drops: 0, refreshes: 0, failures: 0 }
  private answerSize = 0
  /** Size of the last answer sent to the room, in characters (SDP is ASCII): it grows with every subscription the room re-adds (#937). */
  get answerBytes(): number { return this.answerSize }

  constructor(private readonly options: VoiceSessionOptions) {
    if (options.muted && !options.listenOnly) this.current = { ...this.current, muted: true }
  }

  get state(): VoiceState { return this.current }

  /** The peer connection exists (tests: voice off never makes one). */
  get hasConnection(): boolean { return this.connection !== undefined }

  get hasConnectedPeer(): boolean {
    const c = this.connection
    return !!c && (c.connectionState === 'connected' || c.iceConnectionState === 'connected' || c.iceConnectionState === 'completed')
  }

  connectionSummary(): string {
    const c = this.connection
    return [
      `SFU · speakers ${this.mids.size} · playing ${this.playing.size}`,
      `Offers ${this.counts.offers} · answers ${this.counts.answers} · drops ${this.counts.drops} · TURN refreshes ${this.counts.refreshes}`,
      c ? `connection ${label(c.connectionState, connectionStates)} · ICE ${label(c.iceConnectionState, iceStates)} · signaling ${label(c.signalingState, signalingStates)}` : 'No connection',
      ...(this.counts.failures ? [`Negotiation failures ${this.counts.failures}`] : []),
    ].join('\n')
  }

  private hasPeerMid(id: number): boolean {
    for (const peer of this.mids.values()) if (peer === id) return true
    return false
  }

  private liveAudioTrack(): MediaStreamTrack | undefined {
    const tracks = this.stream?.getAudioTracks()
    if (!tracks) return undefined
    for (let i = 0; i < tracks.length; i++) if (tracks[i].readyState === 'live') return tracks[i]
    return undefined
  }

  /**
   * The microphone's level right now, RMS 0 to 1, for the meter in the Voice tab. Zero while muted.
   * Undefined when it cannot be read: it is measured on the game's audio clock, which stops while
   * the game's own sound is muted (#980). The microphone goes on working then.
   */
  get level(): number | undefined { return this.current.muted ? 0 : this.inputRms }

  /** The id of the microphone in use, where the browser reports one. */
  get inputId(): string | undefined {
    const id = this.liveAudioTrack()?.getSettings?.().deviceId
    return typeof id === 'string' && id ? id : undefined
  }

  /** The microphones the browser offers. Names are only filled in once capture is allowed. */
  async inputs(): Promise<VoiceInput[]> {
    try {
      const all = await navigator.mediaDevices.enumerateDevices()
      const out: VoiceInput[] = []
      for (const device of all) if (device.kind === 'audioinput' && device.deviceId) out.push({ id: device.deviceId, label: device.label })
      return out
    } catch {
      return []
    }
  }

  /**
   * Switch microphones without leaving voice (#855): open the chosen one, hand its track to the
   * existing publication, then release the old one. The mute carries over. False leaves
   * everything as it was.
   */
  async setInput(deviceId: string): Promise<boolean> {
    if (this.disposed || this.options.listenOnly || this.current.status !== 'live' || !this.stream || this.switching) return false
    const generation = this.generation
    // Some browsers allow one capture at a time and end the microphone in use when a second
    // opens. While the switch is in flight that is not the microphone being lost, so the watcher
    // stands down; the stream left in use is checked once the switch settles.
    this.switching = true
    try {
      return await this.switchInput(deviceId, generation)
    } finally {
      this.switching = false
      const tracks = this.stream?.getAudioTracks() ?? []
      if (generation === this.generation && !this.disposed && tracks.length > 0 && tracks.every(track => track.readyState === 'ended')) this.leaveWithError('Track ended')
    }
  }
  private switching = false
  /** Settles a microphone handover under way (handTo). */
  private abandon?: () => void

  /**
   * Hand the sender another microphone. A browser may never settle this once the connection is
   * closed, so dropConnection() does: whoever waits then finds the sender replaced, and stops
   * the microphone it was bringing.
   */
  private handTo(sender: RTCRtpSender | undefined, track: MediaStreamTrack): Promise<void> {
    if (!sender) return Promise.resolve()
    return new Promise((resolve, reject) => {
      this.abandon = () => resolve()
      sender.replaceTrack(track).then(resolve, reject)
    })
  }


  private async switchInput(deviceId: string, generation: number): Promise<boolean> {
    let next: MediaStream
    try {
      next = await navigator.mediaDevices.getUserMedia({ audio: { ...this.constraints(), deviceId: { exact: deviceId } } })
    } catch {
      return false
    }
    const stop = () => { for (const track of next.getTracks()) track.stop() }
    const track = next.getAudioTracks().find(t => t.readyState === 'live')
    if (generation !== this.generation || !track) { stop(); return false }
    track.enabled = !this.current.muted
    const sender = this.sender
    try {
      await this.handTo(sender, track)
    } catch {
      stop()
      return false
    }
    // Voice ended, or its connection was replaced and carries the microphone before.
    if (generation !== this.generation || sender !== this.sender) { stop(); return false }
    const old = this.stream
    // The new microphone ended while it was being handed over (unplugged at that moment): nobody
    // was watching it yet. Put the one before back, so voice is never live and silent.
    if (track.readyState !== 'live') {
      const before = old?.getAudioTracks().find(t => t.readyState === 'live')
      if (before) await this.handTo(sender, before).catch(() => {})
      stop()
      return false
    }
    this.stream = next
    // A mute tapped while the switch was in flight reached only the old track: apply it to this one.
    track.enabled = !this.current.muted
    this.watch(next)
    for (const t of old?.getTracks() ?? []) t.stop()
    this.stopMeter?.()
    this.startMeter(next)
    return true
  }

  private constraints(): MediaTrackConstraints {
    return { echoCancellation: this.options.echoCancellation ?? true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
  }

  /** Voice ends if every track of the stream in use ends (unplugged, or taken by the system). */
  private watch(stream: MediaStream): void {
    const tracks = stream.getAudioTracks()
    for (const track of tracks) {
      track.addEventListener('ended', () => {
        if (this.switching) return
        if (this.stream === stream && tracks.every(track => track.readyState === 'ended')) this.leaveWithError('Track ended')
      }, { once: true })
    }
  }

  micSettings(): VoiceMicSettings | undefined {
    const settings = this.liveAudioTrack()?.getSettings?.()
    if (!settings) return
    const { noiseSuppression, autoGainControl, sampleRate } = settings
    const echoCancellation: unknown = settings.echoCancellation
    return {
      echoCancellation: typeof echoCancellation === 'boolean' ||
        echoCancellation === 'all' || echoCancellation === 'remote-only' ? echoCancellation : undefined,
      noiseSuppression: typeof noiseSuppression === 'boolean' ? noiseSuppression : undefined,
      autoGainControl: typeof autoGainControl === 'boolean' ? autoGainControl : undefined,
      sampleRate: typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate > 0
        ? sampleRate : undefined,
    }
  }

  async selectedCandidateTypes(): Promise<VoiceCandidateTypes[]> {
    const connection = this.connection
    if (!connection) return []
    try {
      const stats = await connection.getStats()
      const selected: VoiceCandidateTypes[] = []
      const addPair = (pair: { localCandidateId: string; remoteCandidateId: string }) => {
        const local = candidateType(stats.get(pair.localCandidateId)?.candidateType)
        const remote = candidateType(stats.get(pair.remoteCandidateId)?.candidateType)
        if (local || remote) selected.push({ local, remote })
      }
      stats.forEach(report => {
        if (report.type !== 'transport' || !report.selectedCandidatePairId) return
        const pair = stats.get(report.selectedCandidatePairId)
        if (pair?.type === 'candidate-pair') addPair(pair)
      })
      if (!selected.length) stats.forEach(pair => { if (pair.type === 'candidate-pair' && pair.selected === true) addPair(pair) })
      return selected
    } catch {
      return []
    }
  }

  /** Audio RTP counters, summed over the connection (no addresses or ids). */
  async flow(): Promise<VoiceFlow> {
    const out: VoiceFlow = { bytesSent: 0, packetsSent: 0, bytesReceived: 0, packetsReceived: 0 }
    const connection = this.connection
    if (!connection) return out
    try {
      const stats = await connection.getStats()
      stats.forEach(r => {
        if (r.kind !== 'audio') return
        if (r.type === 'outbound-rtp') { out.bytesSent += r.bytesSent ?? 0; out.packetsSent += r.packetsSent ?? 0 }
        if (r.type === 'inbound-rtp') { out.bytesReceived += r.bytesReceived ?? 0; out.packetsReceived += r.packetsReceived ?? 0 }
      })
    } catch { /* closed */ }
    return out
  }

  enable(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false)
    if (this.current.status === 'live') return Promise.resolve(true)
    if (this.pending) return this.pending
    const generation = ++this.generation
    if (typeof RTCPeerConnection !== 'function') return Promise.resolve(this.fail('WebRTC unavailable'))
    if (this.options.listenOnly) return Promise.resolve(this.join(generation))
    this.update({ status: 'requesting', failure: undefined, ended: undefined })
    // Invoke capture in the click handler's stack, before any promise continuation.
    const request = this.capture(generation)
    if (generation === this.generation) this.pending = request
    return request
  }

  /** Leave voice: tell the room (when `notify` is true), close the connection, release the microphone. */
  disable(notify = true): void {
    if (notify && this.joined) this.options.send({ type: 'voice-leave' })
    this.reset('off')
  }

  dispose(notify = true): void {
    this.disable(notify)
    this.disposed = true
  }

  setMuted(muted: boolean): void {
    if (this.disposed || this.options.listenOnly) return
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = !muted
    this.update({ muted, speaking: muted ? false : this.current.speaking })
  }

  /** A message from the room for this player's voice. */
  receive(msg: VoiceServerMessage): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (msg.type === 'voice-end') {
      this.reset(msg.reason === 'off' ? 'off' : 'error', undefined, msg.reason)
      return Promise.resolve()
    }
    if (this.current.status !== 'live') return Promise.resolve()
    if (msg.type === 'voice-session') {
      if (msg.gen === this.gen) return Promise.resolve()
      // The room holds one join per player, the newest. A session already here was the late answer
      // to a join this browser had given up, and nothing published on it would be heard: start over.
      if (this.gen) this.dropConnection()
      this.gen = msg.gen
      this.takesRange = msg.earshot === true
      this.awaitRoom()
    } else if (msg.gen !== this.gen) return Promise.resolve()
    const generation = this.generation, gen = this.gen
    const stale = () => generation !== this.generation || gen !== this.gen
    this.queue = this.queue.then(async () => {
      if (stale()) return
      await this.step(msg)
    }).catch(() => {
      if (stale()) return
      this.counts.failures++
      this.leaveWithError('Negotiation failed')
    })
    return this.queue
  }

  /** A description from the relay, as this browser should read it. */
  private remote(sdp: string): string { return this.options.dtx === false ? sdp : withOpusDtx(sdp) }

  private async step(msg: VoiceServerMessage): Promise<void> {
    switch (msg.type) {
      case 'voice-session': {
        const connection = this.connect(msg.iceServers)
        this.scheduleRefresh(msg.ttl)
        if (this.options.listenOnly) this.answered()
        const track = this.liveAudioTrack()
        if (!track) return // Listening only: the SFU's first subscription offer starts the connection.
        const transceiver = connection.addTransceiver(track, { direction: 'sendonly', streams: [this.stream!] })
        this.sender = transceiver.sender
        const offer = await connection.createOffer()
        if (!this.isCurrent(connection)) return
        await connection.setLocalDescription(offer)
        if (!this.isCurrent(connection) || !transceiver.mid || !connection.localDescription) throw new Error('no mid')
        this.options.send({ type: 'voice-publish', gen: this.gen, sdp: connection.localDescription.sdp, mid: transceiver.mid })
        return
      }
      case 'voice-answer': {
        const connection = this.connection
        if (!connection) return
        if (connection.signalingState === 'have-local-offer') {
          await connection.setRemoteDescription({ type: 'answer', sdp: this.remote(msg.sdp) })
          if (!this.isCurrent(connection)) return
        }
        this.answered()
        return
      }
      case 'voice-offer': {
        const connection = this.connection
        if (!connection) return
        this.counts.offers++
        for (const { mid, from } of msg.tracks) this.mids.set(mid, from)
        if (connection.signalingState === 'have-local-offer') {
          await connection.setLocalDescription({ type: 'rollback' })
          if (!this.isCurrent(connection)) return
        }
        await connection.setRemoteDescription({ type: 'offer', sdp: this.remote(msg.sdp) })
        if (!this.isCurrent(connection)) return
        const answer = await connection.createAnswer()
        if (!this.isCurrent(connection)) return
        await connection.setLocalDescription(answer)
        if (!this.isCurrent(connection) || !connection.localDescription) return
        this.counts.answers++
        this.answerSize = connection.localDescription.sdp.length
        this.options.send({ type: 'voice-answer', gen: this.gen, sdp: connection.localDescription.sdp })
        return
      }
      case 'voice-drop':
        for (const mid of msg.mids) {
          const id = this.mids.get(mid)
          this.mids.delete(mid)
          this.counts.drops++
          if (id !== undefined && !this.hasPeerMid(id) && this.playing.delete(id)) this.options.onRemoteAudio(id, null)
        }
        return
      case 'voice-ice': {
        const connection = this.connection
        if (!connection) return
        this.counts.refreshes++
        try {
          connection.setConfiguration({
            iceServers: msg.iceServers,
            bundlePolicy: 'max-bundle',
            ...(this.options.relayOnly ? { iceTransportPolicy: 'relay' as const } : {}),
          })
        } catch {
          // Some browsers reject setConfiguration changes mid-call; keep existing connection alive.
        }
        this.scheduleRefresh(msg.ttl)
        return
      }
    }
  }

  private connect(iceServers: VoiceIceServer[]): RTCPeerConnection {
    const connection = new RTCPeerConnection({
      iceServers, bundlePolicy: 'max-bundle',
      ...(this.options.relayOnly ? { iceTransportPolicy: 'relay' as const } : {}),
    })
    this.connection = connection
    this.roomAnswered = false
    connection.ontrack = ({ track, transceiver }) => {
      if (!this.isCurrent(connection) || track.kind !== 'audio') return
      const id = transceiver.mid === null ? undefined : this.mids.get(transceiver.mid)
      if (id === undefined) return
      this.playing.add(id)
      this.options.onRemoteAudio(id, new MediaStream([track]))
    }
    const check = () => {
      if (!this.isCurrent(connection)) return
      if (connection.connectionState === 'failed' || connection.iceConnectionState === 'failed') {
        this.counts.failures++
        this.leaveWithError('Connection failed')
      } else this.settle()
    }
    connection.onconnectionstatechange = check
    connection.oniceconnectionstatechange = check
    return connection
  }

  private scheduleRefresh(ttlSeconds: number): void {
    clearTimeout(this.refresh)
    // Cap TTL to 24h so ms stays well under the 32-bit signed setTimeout overflow limit (2^31 - 1 ms).
    const safeTtl = Number.isFinite(ttlSeconds) ? Math.min(86_400, Math.max(60, ttlSeconds)) : 300
    const ms = safeTtl * 1000 * VOICE_TURN_REFRESH
    const gen = this.gen
    this.refresh = setTimeout(() => {
      if (this.gen === gen && this.current.status === 'live') this.options.send({ type: 'voice-ice', gen })
    }, ms)
  }

  private isCurrent(connection: RTCPeerConnection): boolean {
    return this.connection === connection && this.current.status === 'live'
  }

  private async capture(generation: number): Promise<boolean> {
    if (generation !== this.generation) return false
    try {
      if (typeof navigator.mediaDevices?.getUserMedia !== 'function') return this.fail('Capture API unavailable')
      this.releaseAudioSession = beginMicrophoneSession()
      // The remembered microphone is a preference: if it is gone the browser picks another.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...this.constraints(), ...(this.options.inputId ? { deviceId: { ideal: this.options.inputId } } : {}) },
      })
      if (generation !== this.generation) {
        // A grant that arrives after leaving stops at once.
        for (const track of stream.getTracks()) track.stop()
        return false
      }
      this.stream = stream
      const tracks = stream.getAudioTracks()
      if (!tracks.some(track => track.readyState === 'live')) return this.fail('No live track')
      for (const track of tracks) track.enabled = !this.current.muted
      this.watch(stream)
      this.startMeter(stream)
      return this.join(generation)
    } catch (error) {
      if (generation === this.generation) this.fail(failureName(error))
      return false
    }
  }

  private join(generation: number): boolean {
    if (generation !== this.generation) return false
    this.pending = undefined
    this.joined = true
    this.update({ status: 'live', failure: undefined, ended: undefined, waiting: true })
    this.options.send({ type: 'voice-join', ...(this.options.listenOnly ? { listen: true } : {}) })
    this.awaitRoom()
    return true
  }

  /**
   * The room owes an answer: first to the join, then to the microphone track offered after it.
   * Until both have come nobody can hear this player, so voice is not on yet (`waiting`), and an
   * answer that never comes ends the attempt instead of leaving them talking to nobody (#977).
   */
  private awaitRoom(): void {
    clearTimeout(this.answerDue)
    this.answerDue = setTimeout(() => {
      this.options.send({ type: 'voice-leave' })
      this.reset('error', undefined, 'timeout')
    }, VOICE_JOIN_ANSWER_MS)
  }

  /** The room takes this player's speech, or needs none from a listener. */
  private answered(): void {
    clearTimeout(this.answerDue)
    this.answerDue = undefined
    this.roomAnswered = true
    this.settle()
  }

  /**
   * Voice is on once the room has answered and this browser has reached the voice server. On a slow
   * network the second can take many seconds more, and until then nobody hears this player (#1946).
   * A listener has nothing to send, and no connection until somebody else speaks.
   */
  private settle(): void {
    if (this.roomAnswered && (this.options.listenOnly || this.hasConnectedPeer)) this.update({ waiting: false })
  }

  private fail(failure: CaptureFailure): false {
    this.reset('error', failure)
    return false
  }

  private leaveWithError(failure: CaptureFailure): void {
    if (this.joined) this.options.send({ type: 'voice-leave' })
    this.fail(failure)
  }

  private reset(status: 'off' | 'error', failure?: CaptureFailure, ended?: VoiceEndReason): void {
    ++this.generation
    this.joined = false
    this.pending = undefined
    this.gen = 0
    this.takesRange = false
    clearTimeout(this.answerDue)
    this.answerDue = undefined
    const stream = this.stream
    this.stream = undefined
    for (const track of stream?.getTracks() ?? []) track.stop()
    this.releaseAudioSession?.()
    this.releaseAudioSession = undefined
    this.stopMeter?.()
    this.stopMeter = undefined
    this.inputRms = 0
    this.dropConnection()
    this.update({ status, failure, ended, speaking: false, waiting: false })
  }

  /** Close the connection, and forget what was sent and heard on it. The microphone stays as it is. */
  private dropConnection(): void {
    this.queue = Promise.resolve()
    clearTimeout(this.refresh)
    this.refresh = undefined
    this.sender = undefined
    this.abandon?.()
    this.abandon = undefined
    this.answerSize = 0
    const connection = this.connection
    this.connection = undefined
    if (connection) {
      connection.ontrack = null
      connection.onconnectionstatechange = null
      connection.oniceconnectionstatechange = null
      connection.close()
    }
    this.mids.clear()
    for (const id of this.playing) this.options.onRemoteAudio(id, null)
    this.playing.clear()
  }

  private startMeter(stream: MediaStream): void {
    const shared = this.options.audioContext
    let context: AudioContext | undefined
    let source: MediaStreamAudioSourceNode | undefined
    try {
      context = shared ?? new AudioContext()
      source = context.createMediaStreamSource(stream)
      const analyser = context.createAnalyser()
      // Leave the analyser disconnected from the speakers. This is only a local indicator.
      source.connect(analyser)
      if (!shared && context.state === 'suspended') void context.resume().catch(() => {})
      const clock = context
      const samples = new Float32Array(analyser.fftSize)
      const speechEnergyThreshold = 0.025 * 0.025 * samples.length
      let lastSpeech = -Infinity
      const timer = setInterval(() => {
        if (this.current.muted) {
          lastSpeech = -Infinity
          this.inputRms = 0
          return
        }
        // A stopped analyser keeps handing back its last block, which would freeze the mark on or off.
        if (clock.state !== 'running') {
          lastSpeech = -Infinity
          this.inputRms = undefined
          if (this.current.speaking) this.update({ speaking: false })
          return
        }
        analyser.getFloatTimeDomainData(samples)
        let energy = 0
        for (let i = 0; i < samples.length; i++) {
          const s = samples[i]
          energy += s * s
        }
        this.inputRms = Math.sqrt(energy / samples.length)
        const now = performance.now()
        if (energy >= speechEnergyThreshold) lastSpeech = now
        const speaking = lastSpeech === now || (this.current.speaking && now - lastSpeech < 200)
        if (speaking !== this.current.speaking) this.update({ speaking })
      }, 50)
      this.stopMeter = () => {
        clearInterval(timer)
        source?.disconnect()
        if (!shared) void context?.close().catch(() => {})
      }
    } catch {
      source?.disconnect()
      if (!shared) void context?.close().catch(() => {})
    }
  }

  private update(patch: Partial<VoiceState>): void {
    const next = { ...this.current, ...patch }
    if (next.status === this.current.status && next.muted === this.current.muted &&
        next.speaking === this.current.speaking && next.failure === this.current.failure && next.ended === this.current.ended &&
        !next.waiting === !this.current.waiting) return
    this.current = next
    this.options.onState(next)
  }
}
