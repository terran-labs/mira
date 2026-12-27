/**
 * Room voice through Cloudflare Realtime SFU (shared/voice.ts, docs/voice-spike.md Phase 2).
 *
 * The room is the only party that talks to the SFU. A browser asks to join; the room checks
 * that voice is allowed here and that the pilot cap has room, makes an SFU session and short
 * TURN credentials, and binds both to this player's membership under a fresh generation
 * number. From then on the browser can only: publish its one microphone track (once), answer
 * the SFU's subscription offers, ask for fresh TURN credentials, pick a channel, say whom it
 * has muted, and leave. Session ids and track names never leave the server. A request whose
 * generation is not this player's current one (an old join, a rejoined socket, another room)
 * is ignored.
 *
 * Subscriptions are the room's choice: every other member's published track, less the ones
 * this listener has muted and the Nearby speakers out of their earshot (#856). One negotiation
 * at a time per member (busy), so a browser never has two offers in flight; a pump runs again
 * whenever membership, publication, mutes, channel or range change, and as players move.
 * Leaving, a dropped socket, a host turning room voice off, or any provider failure ends that
 * member's voice: its subscribers drop its track and its own tracks are closed.
 *
 * Logs carry the room tag, small player ids, stable reasons and provider status codes only:
 * never an SDP, a credential, a session id or an address.
 */
import { ChatBucket } from '../shared/chat'
import { type ServerMessage } from '../shared/protocol'
import {
  cleanIds, cleanMid, cleanPublishSdp, cleanSdp, DEFAULT_VOICE_CHANNEL, isVoiceChannel, isVoiceGen, MAX_VOICE_JSON_BYTES,
  type VoiceChannel, type VoiceEndReason, VOICE_PARTICIPANTS, VOICE_TURN_TTL_S,
  cleanVoiceRange, VOICE_EARSHOT_ADD_M, VOICE_EARSHOT_DROP_M, VOICE_EARSHOT_LINGER_MS, VOICE_EARSHOT_SWEEP_MS,
} from '../shared/voice'
import type { Peer } from './room'
import { logEvent } from './log'
import { VOICE_CONNECT_CALL_MS, VoiceProviderError, type VoiceProvider } from './voiceProvider'

// Voice requests are few: a join, a publish, an answer per subscription change, a channel or
// mute change. The bucket stops a flood without touching ordinary use.
const VOICE_BURST = 24
const VOICE_REFILL_S = 0.25
const VOICE_JOIN_BURST = 3
const VOICE_JOIN_REFILL_S = 4
/** A join over the limit is answered at most this often: sooner than anyone can tap voice off and on again. */
const VOICE_REFUSE_MS = 250
/** A browser has this long to publish its mic track after receiving voice-session. */
export const VOICE_PUBLISH_MS = 15_000
/** A browser has this long to answer an SFU offer. */
export const VOICE_ANSWER_MS = 10_000
/** A speaker the SFU has nothing from yet is still connecting. They are asked for again on turns of a timer this long. */
export const VOICE_RETRY_MS = 500
/**
 * Turns to wait after each early miss (#937, #1255). The first is short (0.5 s) so a fast join
 * or renewal recovers promptly instead of waiting 1.5 s (2.3 s vs 0.9 s without a miss, #937);
 * the ramp covers 4 s, 8 s, 15 s and 25 s slow-network handshakes with low latency before
 * settling to six-second turns.
 */
const VOICE_QUICK_TURNS = [1, 2, 3, 3, 4, 4, 4, 6, 6, 6, 8, 8]
/**
 * After those a speaker is asked for every six seconds, for about two minutes total: on a slow
 * network a browser needs longer than the quick tries, and giving up early leaves its player
 * silent here for good (#1255). One that cannot connect at all finds out for itself, and joins again.
 */
export const VOICE_SLOW_TURNS = 12
export const VOICE_TRIES = VOICE_QUICK_TURNS.length + 18
/** Microphone changes are gathered this long into one list for the room, so tapping mute cannot flood it. */
export const VOICE_MICS_MS = 100
/** TURN refreshes one member may ask for, at most one per this many ms. */
export const ICE_REFRESH_MS = 300_000
/** The one track a member publishes. */
const TRACK = 'mic'

export interface VoicePlayer {
  info: { id: number; muted?: boolean }
  heldUntil: number
  voiceChannel: VoiceChannel
  voiceBudget: ChatBucket | null
  voiceJoinBudget?: ChatBucket | null
  /** When a join over the limit was last answered. */
  voiceRefusedAt?: number
}

interface Member {
  peer: Peer
  player: VoicePlayer
  gen: number
  listen: boolean
  joinedAt: number
  sessionId: string | null
  turnUsers: string[]
  iceAt: number
  /** The browser's mid for its published track, once the SFU accepted it. */
  pubMid: string | null
  /** Takes subscription offers: published, or a listener with a session. */
  ready: boolean
  /** Proven connected to the SFU: either their own subscribe succeeded or another member received their track (#1255). */
  connected: boolean
  /** Subscriptions, by speaker id: the mid on this session, the speaker's generation, and since when they have been out of earshot (#856). */
  subs: Map<number, { mid: string; gen: number; farSince?: number }>
  busy: boolean
  awaiting: { resolve(sdp: string): void; reject(error: Error): void } | null
  mutes: Set<number>
  /** How far this listener hears Nearby speakers, metres (#856): no limit until the browser says. */
  range: number
  /** Speakers the SFU had nothing from yet, by id: tries so far, and turns of the retry timer left before the next (#856, #1255). */
  misses: Map<number, { gen: number; count: number; wait: number }>
  retry: ReturnType<typeof setTimeout> | null
  pubTimer: ReturnType<typeof setTimeout> | null
  /** Whether their own microphone is open, as their browser last said. Null: it has not (#966). */
  micOpen: boolean | null
}

function sendTo(peer: Peer, message: ServerMessage): boolean {
  const text = JSON.stringify(message)
  if (text.length > MAX_VOICE_JSON_BYTES) return false
  peer.send(text)
  return true
}

/** A relay sees only the human connections in its own room. */
export class RoomVoice {
  private readonly members = new Map<VoicePlayer, Member>()
  /** Generations start at a random point, so one never matches across rooms or wakes. */
  private nextGen = 1 + Math.floor(Math.random() * 1e9)
  /** Requests ignored as stale, foreign or malformed, for tests and diagnostics. */
  rejected = 0

  constructor(
    private readonly provider: VoiceProvider | null,
    private readonly allowed: () => boolean,
    private readonly now: () => number,
    private readonly tag: string,
    private readonly track: (p: Promise<unknown>) => void = p => { void p },
    /** Send to everyone in the room, in voice or not. */
    private readonly tellRoom: (message: ServerMessage) => void = () => {},
    /** Metres between two players the short way round the world, or null when either position is unknown (#856). Absent: no earshot rule. */
    private readonly distance: ((a: VoicePlayer, b: VoicePlayer) => number | null) | null = null,
  ) {}
  private sweptAt = -Infinity

  /** Voice is configured on this server (the welcome's `voice`). */
  get configured(): boolean { return this.provider !== null }

  /** Players in voice now (joining or live). */
  get size(): number { return this.members.size }

  inVoice(player: VoicePlayer): boolean { return this.members.has(player) }

  join(peer: Peer, player: VoicePlayer, listen: unknown): void {
    // Every join a person can make is answered, or the browser would wait for a voice that never comes (#977).
    // A second join means the browser started over without a leave: so does the room.
    if (this.members.has(player)) this.leave(player)
    // Over the limit the answer is an error, which the browser retries after a wait.
    if (!this.takeBudget(player) || !this.takeJoinBudget(player)) {
      this.rejected++
      const now = this.now()
      if (now - (player.voiceRefusedAt ?? -Infinity) < VOICE_REFUSE_MS) return
      player.voiceRefusedAt = now
      sendTo(peer, { type: 'voice-end', reason: 'error' })
      return
    }
    if (!this.provider || !this.allowed()) { sendTo(peer, { type: 'voice-end', reason: this.provider ? 'off' : 'unavailable' }); return }
    if (player.info.muted && listen !== true) { sendTo(peer, { type: 'voice-end', reason: 'off' }); return }
    if (this.members.size >= VOICE_PARTICIPANTS) { sendTo(peer, { type: 'voice-end', reason: 'full' }); return }
    const member: Member = {
      peer, player, gen: this.nextGen++, listen: listen === true, joinedAt: this.now(), sessionId: null, turnUsers: [], iceAt: this.now(),
      pubMid: null, ready: false, connected: false, subs: new Map(), busy: true, awaiting: null, mutes: new Set(), range: Infinity, misses: new Map(), retry: null, pubTimer: null, micOpen: null,
    }
    this.members.set(player, member)
    player.voiceChannel = DEFAULT_VOICE_CHANNEL
    peer.setVoiceState?.(true, player.voiceChannel)
    this.track(this.open(member))
  }

  private async open(m: Member): Promise<void> {
    const provider = this.provider!
    const [sessionRes, iceRes] = await Promise.allSettled([provider.newSession(), provider.iceServers(VOICE_TURN_TTL_S)])
    const ice = iceRes.status === 'fulfilled' ? iceRes.value : null
    if (ice?.username) m.turnUsers.push(ice.username)
    if (sessionRes.status !== 'fulfilled' || !ice) {
      this.fail(m, sessionRes.status === 'rejected' ? sessionRes.reason : (iceRes as PromiseRejectedResult).reason)
      return
    }
    m.sessionId = sessionRes.value
    if (!this.current(m)) { this.release(m); return }
    m.busy = false
    if (!sendTo(m.peer, { type: 'voice-session', gen: m.gen, iceServers: ice.iceServers, ttl: VOICE_TURN_TTL_S, ...(this.distance ? { earshot: true as const } : {}) })) {
      this.fail(m, new VoiceProviderError('session', 200, 'size'))
      return
    }
    logEvent('voice_join', { room: this.tag, player: m.player.info.id, listen: m.listen, members: this.members.size })
    // Who else is here, both ways.
    for (const other of this.members.values()) {
      if (other === m || other.sessionId === null) continue
      sendTo(other.peer, { type: 'voice-ready', from: m.player.info.id, enabled: true })
      sendTo(other.peer, { type: 'voice-channel', from: m.player.info.id, channel: m.player.voiceChannel })
      sendTo(m.peer, { type: 'voice-ready', from: other.player.info.id, enabled: true })
      sendTo(m.peer, { type: 'voice-channel', from: other.player.info.id, channel: other.player.voiceChannel })
    }
    if (m.listen) { m.ready = true; this.pump(m) }
    else {
      m.pubTimer = setTimeout(() => {
        m.pubTimer = null
        if (this.current(m) && m.pubMid === null) this.end(m, 'timeout', 'publish_timeout')
      }, VOICE_PUBLISH_MS)
    }
  }

  publish(player: VoicePlayer, gen: unknown, sdp: unknown, mid: unknown): void {
    const m = this.member(player, gen)
    if (!m) return
    // The cheap refusals and the budget come before any description is read.
    if (player.info.muted || m.listen || m.pubMid !== null || m.busy || m.sessionId === null || !this.takeBudget(player)) { this.rejected++; return }
    const cleanedMid = cleanMid(mid)
    const offer = cleanedMid ? cleanPublishSdp(sdp, cleanedMid) : null
    if (!offer || !cleanedMid) { this.rejected++; return }
    if (m.pubTimer) { clearTimeout(m.pubTimer); m.pubTimer = null }
    m.busy = true
    this.track((async () => {
      let answer: string
      try {
        answer = await this.provider!.publish(m.sessionId!, offer, cleanedMid, TRACK)
      } catch (error) {
        this.fail(m, error)
        return
      }
      if (!this.current(m)) {
        this.track(this.provider!.close(m.sessionId!, [cleanedMid]).catch(error => this.note('close', error)))
        return
      }
      m.pubMid = cleanedMid
      m.busy = false
      m.ready = true
      if (!sendTo(m.peer, { type: 'voice-answer', gen: m.gen, sdp: answer })) {
        this.fail(m, new VoiceProviderError('publish', 200, 'size'))
        return
      }
      for (const other of this.members.values()) this.pump(other)
    })())
  }

  answer(player: VoicePlayer, gen: unknown, sdp: unknown): void {
    const m = this.member(player, gen)
    if (!m) return
    const answer = m.awaiting ? cleanSdp(sdp) : null
    if (!m.awaiting || !answer) { this.rejected++; return }
    const waiting = m.awaiting
    m.awaiting = null
    waiting.resolve(answer)
  }

  refreshIce(player: VoicePlayer, gen: unknown): void {
    const m = this.member(player, gen)
    if (!m || m.sessionId === null) return
    if (this.now() - m.iceAt < ICE_REFRESH_MS || !this.takeBudget(player)) { this.rejected++; return }
    m.iceAt = this.now()
    this.track(this.provider!.iceServers(VOICE_TURN_TTL_S).then(ice => {
      if (ice.username) m.turnUsers.push(ice.username)
      if (!this.current(m)) { this.release(m); return }
      while (m.turnUsers.length > 2) {
        const stale = m.turnUsers.shift()!
        this.track(this.provider!.revoke(stale).catch(error => this.note('revoke', error)))
      }
      sendTo(m.peer, { type: 'voice-ice', gen: m.gen, iceServers: ice.iceServers, ttl: VOICE_TURN_TTL_S })
    }, error => this.fail(m, error)))
  }

  setMutes(player: VoicePlayer, ids: unknown): void {
    const m = this.members.get(player)
    const list = cleanIds(ids)
    if (!m || !list) { this.rejected++; return }
    const next = new Set(list)
    // The browser repeats its list (VOICE_REPEAT_MS): one the room already holds costs nothing.
    if (next.size === m.mutes.size && list.every(id => m.mutes.has(id))) return
    if (!this.takeBudget(player)) return
    for (const id of m.mutes) if (!next.has(id)) m.misses.delete(id)
    m.mutes = next
    this.pump(m)
  }

  /** The listener's own voice range: the room stops sending Nearby speakers beyond it (#856). */
  setRange(player: VoicePlayer, metres: unknown): void {
    const m = this.members.get(player)
    const range = cleanVoiceRange(metres)
    if (!m || range === null) { this.rejected++; return }
    // A repeat of the range the room already holds costs nothing, so resending it is always safe.
    if (range === m.range) return
    if (!this.takeBudget(player)) return
    m.range = range
    this.pump(m)
  }

  /** A player moved: look again at who is in earshot, at most once per sweep interval. Costs nothing with nobody in voice. */
  moved(): void {
    if (!this.distance || this.members.size < 2) return
    const now = this.now()
    if (now - this.sweptAt < VOICE_EARSHOT_SWEEP_MS) return
    this.sweptAt = now
    for (const m of this.members.values()) this.pump(m)
  }

  /**
   * Whether the room forwards this speaker to this listener by distance. Everyone reaches
   * everyone, and an unknown position is in earshot, so missing data never silences anyone. A
   * speaker already forwarded stays until they have been well past the edge for
   * VOICE_EARSHOT_LINGER_MS without a break; one who is not is added as soon as they are near.
   *
   * The distance is the straight line between the two vehicles, height included, the short way
   * round the world. The listener's browser fades the voice from its camera instead, and sends
   * a range that reaches from the vehicle past the camera (voiceReach in shared/voice.ts).
   */
  private inEarshot(m: Member, speaker: Member): boolean {
    const held = m.subs.get(speaker.player.info.id)
    const metres = this.distance && speaker.player.voiceChannel === 'spatial' ? this.distance(m.player, speaker.player) : null
    if (metres === null || metres <= m.range + (held ? VOICE_EARSHOT_DROP_M : VOICE_EARSHOT_ADD_M)) {
      if (held) held.farSince = undefined
      return true
    }
    if (!held) return false
    held.farSince ??= this.now()
    return this.now() - held.farSince < VOICE_EARSHOT_LINGER_MS
  }

  muteChanged(player: VoicePlayer): void {
    const m = this.members.get(player)
    if (!m) return
    if (player.info.muted && !m.listen) this.end(m, 'off', 'muted')
  }

  setChannel(peer: Peer, player: VoicePlayer, channel: unknown): void {
    const m = this.members.get(player)
    if (!m || !this.allowed() || !isVoiceChannel(channel) || player.voiceChannel === channel) return
    if (!this.takeBudget(player)) return
    player.voiceChannel = channel
    peer.setVoiceState?.(true, channel)
    for (const other of this.members.values()) {
      if (other === m || other.sessionId !== null) sendTo(other.peer, { type: 'voice-channel', from: player.info.id, channel })
    }
    // Everyone reaches listeners out of earshot too; back on Nearby they fall away again.
    if (this.distance) for (const other of this.members.values()) if (other !== m) this.pump(other)
  }

  /**
   * The player's own microphone opened or closed: everyone in the room may see which (#966).
   * Never refused for rate, like leaving: a dropped word would leave a closed microphone shown
   * as open, or worse. The room hears at most one list per VOICE_MICS_MS.
   */
  setMic(player: VoicePlayer, open: unknown): void {
    const m = this.members.get(player)
    if (!m || m.listen || typeof open !== 'boolean') { this.rejected++; return }
    if (m.micOpen === open) return
    m.micOpen = open
    this.micsChanged()
  }

  private micsTimer: ReturnType<typeof setTimeout> | null = null
  private micsChanged(): void {
    this.micsTimer ??= setTimeout(() => { this.micsTimer = null; this.tellRoom(this.mics()) }, VOICE_MICS_MS)
  }
  private mics(): Extract<ServerMessage, { type: 'voice-mics' }> {
    const open: number[] = [], off: number[] = []
    for (const m of this.members.values()) if (m.micOpen !== null) (m.micOpen ? open : off).push(m.player.info.id)
    return { type: 'voice-mics', open, off }
  }
  /** Someone arrived: tell them whose microphone is open, if anyone has said. */
  welcome(peer: Peer): void {
    const mics = this.mics()
    if (mics.open.length || mics.off.length) sendTo(peer, mics)
  }

  /** The player left voice, dropped, rejoined elsewhere or was removed. Never rate limited. */
  leave(player: VoicePlayer, reason?: VoiceEndReason): void {
    const m = this.members.get(player)
    if (!m) return
    this.end(m, reason, 'left')
  }

  /** The host turned room voice off, or the server's switch did: everyone out. */
  disableAll(): void {
    for (const m of [...this.members.values()]) this.end(m, 'off', 'off')
  }

  /** Consent does not survive hibernation: the members and their SFU sessions are gone. */
  restoreState(peer: Peer, player: VoicePlayer, wasInVoice: boolean): void {
    player.voiceChannel = DEFAULT_VOICE_CHANNEL
    // Nobody is in voice after a wake: what this browser was told about microphones is over.
    if (this.configured) sendTo(peer, this.mics())
    if (!wasInVoice) return
    peer.setVoiceState?.(false, DEFAULT_VOICE_CHANNEL)
    sendTo(peer, { type: 'voice-end', reason: 'reset' })
  }

  private member(player: VoicePlayer, gen: unknown): Member | null {
    const m = this.members.get(player)
    if (!m || !isVoiceGen(gen) || m.gen !== gen) { this.rejected++; return null }
    return m
  }

  private current(m: Member): boolean {
    return this.members.get(m.player) === m
  }

  private takeBudget(player: VoicePlayer): boolean {
    const now = this.now()
    player.voiceBudget ??= new ChatBucket(VOICE_BURST, VOICE_REFILL_S, now)
    return player.voiceBudget.take(now)
  }

  private takeJoinBudget(player: VoicePlayer): boolean {
    const now = this.now()
    player.voiceJoinBudget ??= new ChatBucket(VOICE_JOIN_BURST, VOICE_JOIN_REFILL_S, now)
    return player.voiceJoinBudget.take(now)
  }

  private bumpMiss(m: Member, speaker: Member): void {
    const id = speaker.player.info.id
    const prev = m.misses.get(id)
    const count = prev && prev.gen === speaker.gen ? prev.count + 1 : 1
    m.misses.set(id, { gen: speaker.gen, count, wait: VOICE_QUICK_TURNS[count - 1] ?? VOICE_SLOW_TURNS })
  }

  /**
   * This member's WebRTC transport just completed its first SFU subscription or delivered a track,
   * proving ICE/DTLS is up (#1255). Wake any listener waiting on a retry backoff for them so they
   * hear the slow-connecting friend immediately rather than waiting for the next slow turn.
   */
  private markConnected(m: Member): void {
    if (m.connected) return
    m.connected = true
    if (m.pubMid === null) return
    const id = m.player.info.id
    for (const other of this.members.values()) {
      if (other === m) continue
      const miss = other.misses.get(id)
      if (!miss || miss.gen !== m.gen || miss.count >= VOICE_TRIES || miss.wait <= 0) continue
      miss.wait = 0
      this.pump(other)
    }
  }

  /** One negotiation at a time: drop what should not be heard, then add what should. */
  private pump(m: Member): void {
    if (!this.current(m) || m.busy || !m.ready || m.sessionId === null) return
    const speakers = new Map<number, Member>()
    for (const other of this.members.values()) {
      if (other === m || other.pubMid === null || other.sessionId === null || other.player.heldUntil || other.player.info.muted) continue
      if (m.mutes.has(other.player.info.id)) continue
      // Out of earshot also forgets failed attempts, so someone who comes back is tried afresh.
      if (!this.inEarshot(m, other)) { m.misses.delete(other.player.info.id); continue }
      speakers.set(other.player.info.id, other)
    }
    const drop: string[] = []
    for (const [id, sub] of m.subs) {
      if (speakers.get(id)?.gen !== sub.gen) { drop.push(sub.mid); m.subs.delete(id) }
    }
    if (drop.length) {
      sendTo(m.peer, { type: 'voice-drop', gen: m.gen, mids: drop })
      m.busy = true
      this.track(this.provider!.close(m.sessionId, drop).catch(error => this.note('close', error)).finally(() => {
        if (!this.current(m)) return
        m.busy = false
        this.pump(m)
      }))
      return
    }
    // Someone the relay had nothing from yet is still connecting, and only turns of the retry timer
    // bring their next try closer. A pump for any other reason must not: the earshot sweep alone
    // pumps every second, and would spend the tries before they could connect (#856).
    const want: Member[] = []
    let waiting = false
    for (const [id, s] of speakers) {
      if (m.subs.has(id)) continue
      const miss = m.misses.get(id)
      if (miss?.gen !== s.gen) want.push(s)
      else if (miss.count < VOICE_TRIES) { if (miss.wait <= 0) want.push(s); else waiting = true }
    }
    if (want.length) this.track(this.subscribe(m, want))
    else if (waiting) this.retryLater(m)
  }

  private async subscribe(m: Member, speakers: Member[]): Promise<void> {
    m.busy = true
    const timeoutMs = !m.listen && !m.connected ? VOICE_CONNECT_CALL_MS : undefined
    let result: Awaited<ReturnType<VoiceProvider['subscribe']>>
    try {
      result = await this.provider!.subscribe(m.sessionId!, speakers.map(s => ({ sessionId: s.sessionId!, trackName: TRACK })), timeoutMs)
    } catch (error) {
      if (!this.current(m)) return
      if (error instanceof VoiceProviderError && error.op === 'subscribe' && error.code === 'tracks') {
        // Not available yet (a speaker still connecting): the pump arranges the next try.
        for (const s of speakers) this.bumpMiss(m, s)
        m.busy = false
        this.pump(m)
        return
      }
      this.fail(m, error)
      return
    }
    if (!this.current(m)) {
      const staleMids = result.tracks.map(t => t.mid)
      if (staleMids.length) this.track(this.provider!.close(m.sessionId!, staleMids).catch(error => this.note('close', error)))
      return
    }
    const bySession = new Map(speakers.map(s => [s.sessionId!, s]))
    const tracks: { mid: string; from: number }[] = []
    const newlyConnected: Member[] = []
    for (const t of result.tracks) {
      const s = bySession.get(t.sessionId)
      if (!s) continue
      m.subs.set(s.player.info.id, { mid: t.mid, gen: s.gen })
      m.misses.delete(s.player.info.id)
      if (!s.connected) newlyConnected.push(s)
      tracks.push({ mid: t.mid, from: s.player.info.id })
    }
    for (const s of speakers) if (!tracks.some(t => t.from === s.player.info.id)) this.bumpMiss(m, s)
    if (!tracks.length) {
      m.busy = false
      this.pump(m)
      return
    }
    // Both m's session and every delivered speaker now have live SFU media paths: wake listeners
    // waiting on retry timers for them immediately.
    this.markConnected(m)
    for (const s of newlyConnected) this.markConnected(s)
    if (!sendTo(m.peer, { type: 'voice-offer', gen: m.gen, sdp: result.offer, tracks })) { this.fail(m, new VoiceProviderError('offer', 200, 'size')); return }
    let answer: string
    try {
      answer = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => { m.awaiting = null; reject(new VoiceProviderError('answer', 0, 'timeout')) }, VOICE_ANSWER_MS)
        m.awaiting = {
          resolve: sdp => { clearTimeout(timer); resolve(sdp) },
          reject: error => { clearTimeout(timer); reject(error) },
        }
      })
      if (!this.current(m)) return
      await this.provider!.renegotiate(m.sessionId!, answer)
    } catch (error) {
      if (!this.current(m) && error instanceof VoiceProviderError && error.code === 'ended') return
      this.fail(m, error)
      return
    }
    if (!this.current(m)) return
    m.busy = false
    this.pump(m)
  }

  private retryLater(m: Member): void {
    if (m.retry) return
    m.retry = setTimeout(() => {
      m.retry = null
      for (const miss of m.misses.values()) miss.wait--
      this.pump(m)
    }, VOICE_RETRY_MS)
  }

  private fail(m: Member, error: unknown): void {
    this.note(error instanceof VoiceProviderError ? error.op : 'unknown', error)
    if (!this.current(m)) { this.release(m); return }
    const timeout = error instanceof VoiceProviderError && error.code === 'timeout'
    this.end(m, timeout ? 'timeout' : 'error', timeout ? 'timeout' : 'error')
  }

  private note(op: string, error: unknown): void {
    const e = error instanceof VoiceProviderError ? error : null
    // Closing tracks of a session the browser already ended answers 410: expected, not an error.
    if (e?.op === 'close' && e.status === 410) return
    logEvent('voice_error', { room: this.tag, op: e?.op ?? op, status: e?.status ?? null, code: e?.code ?? null })
  }

  private end(m: Member, reason: VoiceEndReason | undefined, why: string): void {
    if (!this.current(m)) return
    this.members.delete(m.player)
    if (m.pubTimer) clearTimeout(m.pubTimer)
    m.pubTimer = null
    if (m.retry) clearTimeout(m.retry)
    m.retry = null
    m.awaiting?.reject(new VoiceProviderError('answer', 0, 'ended'))
    m.awaiting = null
    m.player.voiceChannel = DEFAULT_VOICE_CHANNEL
    m.peer.setVoiceState?.(false, DEFAULT_VOICE_CHANNEL)
    if (reason) sendTo(m.peer, { type: 'voice-end', reason })
    if (m.micOpen !== null) this.micsChanged()
    logEvent('voice_leave', { room: this.tag, player: m.player.info.id, why, seconds: Math.round((this.now() - m.joinedAt) / 1000), members: this.members.size })
    for (const other of this.members.values()) {
      other.misses.delete(m.player.info.id)
      if (other.sessionId !== null) sendTo(other.peer, { type: 'voice-ready', from: m.player.info.id, enabled: false })
      this.pump(other)
    }
    this.release(m)
  }

  /** Close what this member held at the SFU and revoke its TURN credentials. Best effort. */
  private release(m: Member): void {
    const provider = this.provider
    if (!provider) return
    const mids = [...(m.pubMid ? [m.pubMid] : []), ...[...m.subs.values()].map(s => s.mid)]
    m.pubMid = null
    m.subs.clear()
    if (m.sessionId && mids.length) this.track(provider.close(m.sessionId, mids).catch(error => this.note('close', error)))
    for (const user of m.turnUsers.splice(0)) this.track(provider.revoke(user).catch(error => this.note('revoke', error)))
  }
}
