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
 * this listener has muted. One negotiation at a time per member (busy), so a browser never
 * has two offers in flight; a pump runs again whenever membership, publication or mutes
 * change. Leaving, a dropped socket, a host turning room voice off, or any provider failure
 * ends that member's voice: its subscribers drop its track and its own tracks are closed.
 *
 * Logs carry the room tag, small player ids, stable reasons and provider status codes only:
 * never an SDP, a credential, a session id or an address.
 */
import { ChatBucket } from '../shared/chat'
import { type ServerMessage } from '../shared/protocol'
import {
  cleanIds, cleanMid, cleanSdp, DEFAULT_VOICE_CHANNEL, isVoiceChannel, isVoiceGen, MAX_VOICE_JSON_BYTES,
  type VoiceChannel, type VoiceEndReason, VOICE_PARTICIPANTS, VOICE_TURN_TTL_S,
} from '../shared/voice'
import type { Peer } from './room'
import { logEvent } from './log'
import { VoiceProviderError, type VoiceProvider } from './voiceProvider'

// Voice requests are few: a join, a publish, an answer per subscription change, a channel or
// mute change. The bucket stops a flood without touching ordinary use.
const VOICE_BURST = 24
const VOICE_REFILL_S = 0.25
/** A browser has this long to answer an SFU offer. */
export const VOICE_ANSWER_MS = 10_000
/** A subscription the SFU could not give yet is retried after this long, a few times. */
export const VOICE_RETRY_MS = 1_500
const VOICE_RETRIES = 5
/** TURN refreshes one member may ask for, at most one per this many ms. */
const ICE_REFRESH_MS = 60_000
/** The one track a member publishes. */
const TRACK = 'mic'

export interface VoicePlayer {
  info: { id: number }
  heldUntil: number
  voiceChannel: VoiceChannel
  voiceBudget: ChatBucket | null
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
  /** Subscriptions, by speaker id: the mid on this session and the speaker's generation. */
  subs: Map<number, { mid: string; gen: number }>
  busy: boolean
  awaiting: { resolve(sdp: string): void; reject(error: Error): void } | null
  mutes: Set<number>
  misses: Map<number, number>
  retry: ReturnType<typeof setTimeout> | null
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
  ) {}

  /** Voice is configured on this server (the welcome's `voice`). */
  get configured(): boolean { return this.provider !== null }

  /** Players in voice now (joining or live). */
  get size(): number { return this.members.size }

  inVoice(player: VoicePlayer): boolean { return this.members.has(player) }

  join(peer: Peer, player: VoicePlayer, listen: unknown): void {
    if (this.members.has(player)) { this.rejected++; return }
    if (!this.takeBudget(player)) return
    if (!this.provider || !this.allowed()) { sendTo(peer, { type: 'voice-end', reason: this.provider ? 'off' : 'unavailable' }); return }
    if (this.members.size >= VOICE_PARTICIPANTS) { sendTo(peer, { type: 'voice-end', reason: 'full' }); return }
    const member: Member = {
      peer, player, gen: this.nextGen++, listen: listen === true, joinedAt: this.now(), sessionId: null, turnUsers: [], iceAt: this.now(),
      pubMid: null, ready: false, subs: new Map(), busy: true, awaiting: null, mutes: new Set(), misses: new Map(), retry: null,
    }
    this.members.set(player, member)
    player.voiceChannel = DEFAULT_VOICE_CHANNEL
    peer.setVoiceState?.(true, player.voiceChannel)
    void this.open(member)
  }

  private async open(m: Member): Promise<void> {
    const provider = this.provider!
    let sessionId: string, ice: Awaited<ReturnType<VoiceProvider['iceServers']>>
    try {
      [sessionId, ice] = await Promise.all([provider.newSession(), provider.iceServers(VOICE_TURN_TTL_S)])
    } catch (error) {
      this.fail(m, error)
      return
    }
    if (ice.username) m.turnUsers.push(ice.username)
    m.sessionId = sessionId
    if (!this.current(m)) { this.release(m); return }
    m.busy = false
    sendTo(m.peer, { type: 'voice-session', gen: m.gen, iceServers: ice.iceServers, ttl: VOICE_TURN_TTL_S })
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
  }

  publish(player: VoicePlayer, gen: unknown, sdp: unknown, mid: unknown): void {
    const m = this.member(player, gen)
    if (!m) return
    const offer = cleanSdp(sdp), cleanedMid = cleanMid(mid)
    if (m.listen || m.pubMid !== null || m.busy || m.sessionId === null || !offer || !cleanedMid) { this.rejected++; return }
    if (!this.takeBudget(player)) return
    m.busy = true
    void (async () => {
      let answer: string
      try {
        answer = await this.provider!.publish(m.sessionId!, offer, cleanedMid, TRACK)
      } catch (error) {
        this.fail(m, error)
        return
      }
      if (!this.current(m)) return
      m.pubMid = cleanedMid
      m.busy = false
      m.ready = true
      sendTo(m.peer, { type: 'voice-answer', gen: m.gen, sdp: answer })
      for (const other of this.members.values()) this.pump(other)
    })()
  }

  answer(player: VoicePlayer, gen: unknown, sdp: unknown): void {
    const m = this.member(player, gen)
    if (!m) return
    const answer = cleanSdp(sdp)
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
    void this.provider!.iceServers(VOICE_TURN_TTL_S).then(ice => {
      if (ice.username) m.turnUsers.push(ice.username)
      if (!this.current(m)) { this.release(m); return }
      sendTo(m.peer, { type: 'voice-ice', gen: m.gen, iceServers: ice.iceServers, ttl: VOICE_TURN_TTL_S })
    }, error => this.fail(m, error))
  }

  setMutes(player: VoicePlayer, ids: unknown): void {
    const m = this.members.get(player)
    const list = cleanIds(ids)
    if (!m || !list) { this.rejected++; return }
    if (!this.takeBudget(player)) return
    m.mutes = new Set(list)
    this.pump(m)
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

  /** One negotiation at a time: drop what should not be heard, then add what should. */
  private pump(m: Member): void {
    if (!this.current(m) || m.busy || !m.ready || m.sessionId === null) return
    const speakers = new Map<number, Member>()
    for (const other of this.members.values()) {
      if (other === m || other.pubMid === null || other.sessionId === null || other.player.heldUntil) continue
      if (m.mutes.has(other.player.info.id)) continue
      speakers.set(other.player.info.id, other)
    }
    const drop: string[] = []
    for (const [id, sub] of m.subs) {
      if (speakers.get(id)?.gen !== sub.gen) { drop.push(sub.mid); m.subs.delete(id) }
    }
    if (drop.length) {
      sendTo(m.peer, { type: 'voice-drop', gen: m.gen, mids: drop })
      m.busy = true
      void this.provider!.close(m.sessionId, drop).catch(error => this.note('close', error)).finally(() => {
        if (!this.current(m)) return
        m.busy = false
        this.pump(m)
      })
      return
    }
    const want = [...speakers.values()].filter(s => !m.subs.has(s.player.info.id) && (m.misses.get(s.player.info.id) ?? 0) < VOICE_RETRIES)
    if (want.length) void this.subscribe(m, want)
  }

  private async subscribe(m: Member, speakers: Member[]): Promise<void> {
    m.busy = true
    let result: Awaited<ReturnType<VoiceProvider['subscribe']>>
    try {
      result = await this.provider!.subscribe(m.sessionId!, speakers.map(s => ({ sessionId: s.sessionId!, trackName: TRACK })))
    } catch (error) {
      if (!this.current(m)) return
      if (error instanceof VoiceProviderError && error.op === 'subscribe' && error.code === 'tracks') {
        // Not available yet (a speaker still connecting): try again shortly.
        for (const s of speakers) m.misses.set(s.player.info.id, (m.misses.get(s.player.info.id) ?? 0) + 1)
        m.busy = false
        this.retryLater(m)
        return
      }
      this.fail(m, error)
      return
    }
    if (!this.current(m)) return
    const bySession = new Map(speakers.map(s => [s.sessionId!, s]))
    const tracks: { mid: string; from: number }[] = []
    for (const t of result.tracks) {
      const s = bySession.get(t.sessionId)
      if (!s) continue
      m.subs.set(s.player.info.id, { mid: t.mid, gen: s.gen })
      m.misses.delete(s.player.info.id)
      tracks.push({ mid: t.mid, from: s.player.info.id })
    }
    for (const s of speakers) if (!tracks.some(t => t.from === s.player.info.id)) m.misses.set(s.player.info.id, (m.misses.get(s.player.info.id) ?? 0) + 1)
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
      this.fail(m, error)
      return
    }
    if (!this.current(m)) return
    m.busy = false
    if ([...m.misses.values()].some(n => n < VOICE_RETRIES)) this.retryLater(m)
    this.pump(m)
  }

  private retryLater(m: Member): void {
    if (m.retry) return
    m.retry = setTimeout(() => { m.retry = null; this.pump(m) }, VOICE_RETRY_MS)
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
    if (m.retry) clearTimeout(m.retry)
    m.retry = null
    m.awaiting?.reject(new VoiceProviderError('answer', 0, 'ended'))
    m.awaiting = null
    m.player.voiceChannel = DEFAULT_VOICE_CHANNEL
    m.peer.setVoiceState?.(false, DEFAULT_VOICE_CHANNEL)
    if (reason) sendTo(m.peer, { type: 'voice-end', reason })
    logEvent('voice_leave', { room: this.tag, player: m.player.info.id, why, seconds: Math.round((this.now() - m.joinedAt) / 1000), members: this.members.size })
    for (const other of this.members.values()) {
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
    m.subs.clear()
    if (m.sessionId && mids.length) void provider.close(m.sessionId, mids).catch(error => this.note('close', error))
    for (const user of m.turnUsers.splice(0)) void provider.revoke(user).catch(error => this.note('revoke', error))
  }
}
