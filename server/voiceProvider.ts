/**
 * The room server's client for Cloudflare Realtime: SFU sessions and tracks, and TURN
 * credentials. The app secret and TURN key token stay here; nothing a browser sends names a
 * session or a track (server/voice.ts maps them). No SDP, credential or address is logged:
 * a failure carries only the operation and the HTTP status (VoiceProviderError).
 */
import { cleanIceServers, type VoiceIceServer } from '../shared/voice'

export interface VoiceSubscription {
  mid: string
  sessionId: string
  trackName: string
}

/** What the room needs from an SFU. Tests supply a fake. */
export interface VoiceProvider {
  newSession(): Promise<string>
  /** Publish the browser's local track `mid` as `trackName`; returns the SFU's answer. */
  publish(sessionId: string, offer: string, mid: string, trackName: string): Promise<string>
  /** Subscribe to remote tracks; returns the SFU's offer and the mid given each track. */
  subscribe(sessionId: string, tracks: { sessionId: string; trackName: string }[], timeoutMs?: number): Promise<{ offer: string; tracks: VoiceSubscription[] }>
  renegotiate(sessionId: string, answer: string): Promise<void>
  /** Close tracks by mid without an SDP exchange. */
  close(sessionId: string, mids: string[]): Promise<void>
  /** Short-lived TURN (and STUN) servers for one participant, and the TURN username to revoke. */
  iceServers(ttlSeconds: number): Promise<{ iceServers: VoiceIceServer[]; username: string | null }>
  revoke(username: string): Promise<void>
}

export interface VoiceConfig {
  appId: string
  appSecret: string
  turnKeyId: string
  turnKeyToken: string
}

/** A failed provider call: the operation and HTTP status only, safe to log. */
export class VoiceProviderError extends Error {
  constructor(readonly op: string, readonly status: number, readonly code?: string) {
    super(`voice ${op} failed (${status}${code ? ` ${code}` : ''})`)
    this.name = 'VoiceProviderError'
  }
}

const ID = /^[A-Za-z0-9_-]{8,128}$/
const RTC = 'https://rtc.live.cloudflare.com/v1'
/** No provider call may hold a negotiation longer than this. */
const CALL_MS = 10_000
/**
 * A newly-published speaker's first subscription can be held by the SFU until their browser
 * finishes ICE/DTLS (#1255). Aborting at 10 s tears down their session mid-handshake on slow
 * relay/cellular paths; allow past Cloudflare's 30 s inactivity window instead.
 */
export const VOICE_CONNECT_CALL_MS = 35_000

/**
 * The four values the Worker needs, from its environment, or null when any is missing or the
 * VOICE switch says off. Values are checked for shape only; they are never logged.
 */
export function voiceConfig(env: Record<string, unknown>): VoiceConfig | null {
  if (String(env.VOICE ?? 'on').toLowerCase() === 'off') return null
  const appId = env.VOICE_SFU_APP_ID, appSecret = env.VOICE_SFU_APP_SECRET
  const turnKeyId = env.VOICE_TURN_KEY_ID, turnKeyToken = env.VOICE_TURN_KEY_TOKEN
  const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length < 1024
  if (!text(appId) || !text(appSecret) || !text(turnKeyId) || !text(turnKeyToken)) return null
  if (!ID.test(appId.trim()) || !ID.test(turnKeyId.trim())) return null
  return { appId: appId.trim(), appSecret: appSecret.trim(), turnKeyId: turnKeyId.trim(), turnKeyToken: turnKeyToken.trim() }
}

export class CloudflareRealtime implements VoiceProvider {
  constructor(private readonly config: VoiceConfig, private readonly fetcher: typeof fetch = (...a) => fetch(...a)) {}

  private async call(op: string, method: string, url: string, token: string, body?: unknown, timeoutMs = CALL_MS): Promise<unknown> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let response: Response
    let text = ''
    try {
      response = await this.fetcher(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      })
      text = await response.text().catch(() => '')
    } catch {
      throw new VoiceProviderError(op, 0, controller.signal.aborted ? 'timeout' : undefined)
    } finally {
      clearTimeout(timer)
    }
    let json: unknown = null
    try { json = text ? JSON.parse(text) : null } catch { /* not JSON */ }
    const rawCode = json && typeof json === 'object' && typeof (json as { errorCode?: unknown }).errorCode === 'string'
      ? (json as { errorCode: string }).errorCode.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 40) : undefined
    const code = rawCode || undefined
    if (!response.ok || code) throw new VoiceProviderError(op, response.status, code)
    return json
  }

  private sfu(path: string): string {
    return `${RTC}/apps/${encodeURIComponent(this.config.appId)}${path}`
  }

  async newSession(): Promise<string> {
    const json = await this.call('session', 'POST', this.sfu('/sessions/new'), this.config.appSecret) as { sessionId?: unknown } | null
    const id = json?.sessionId
    if (typeof id !== 'string' || !ID.test(id)) throw new VoiceProviderError('session', 200, 'shape')
    return id
  }

  async publish(sessionId: string, offer: string, mid: string, trackName: string): Promise<string> {
    const json = await this.call('publish', 'POST', this.sfu(`/sessions/${encodeURIComponent(sessionId)}/tracks/new`), this.config.appSecret, {
      sessionDescription: { type: 'offer', sdp: offer },
      tracks: [{ location: 'local', mid, trackName }],
    }) as TracksResponse | null
    trackError('publish', json)
    const sdp = json?.sessionDescription?.sdp
    if (json?.sessionDescription?.type !== 'answer' || typeof sdp !== 'string') throw new VoiceProviderError('publish', 200, 'shape')
    return sdp
  }

  async subscribe(sessionId: string, tracks: { sessionId: string; trackName: string }[], timeoutMs?: number): Promise<{ offer: string; tracks: VoiceSubscription[] }> {
    const json = await this.call('subscribe', 'POST', this.sfu(`/sessions/${encodeURIComponent(sessionId)}/tracks/new`), this.config.appSecret, {
      tracks: tracks.map(t => ({ location: 'remote', sessionId: t.sessionId, trackName: t.trackName })),
    }, timeoutMs) as TracksResponse | null
    const sdp = json?.sessionDescription?.sdp
    const out: VoiceSubscription[] = []
    if (Array.isArray(json?.tracks)) {
      for (const t of json.tracks) {
        // A track the SFU could not give (not yet published, gone) is left out; the room retries.
        if (!t || typeof t !== 'object' || t.errorCode || typeof t.mid !== 'string' || typeof t.sessionId !== 'string' || typeof t.trackName !== 'string') continue
        out.push({ mid: t.mid, sessionId: t.sessionId, trackName: t.trackName })
      }
    }
    if (!out.length) throw new VoiceProviderError('subscribe', 200, 'tracks')
    if (json?.sessionDescription?.type !== 'offer' || typeof sdp !== 'string') throw new VoiceProviderError('subscribe', 200, 'shape')
    return { offer: sdp, tracks: out }
  }

  async renegotiate(sessionId: string, answer: string): Promise<void> {
    await this.call('renegotiate', 'PUT', this.sfu(`/sessions/${encodeURIComponent(sessionId)}/renegotiate`), this.config.appSecret, {
      sessionDescription: { type: 'answer', sdp: answer },
    })
  }

  async close(sessionId: string, mids: string[]): Promise<void> {
    if (!mids.length) return
    await this.call('close', 'PUT', this.sfu(`/sessions/${encodeURIComponent(sessionId)}/tracks/close`), this.config.appSecret, {
      tracks: mids.map(mid => ({ mid })), force: true,
    })
  }

  async iceServers(ttlSeconds: number): Promise<{ iceServers: VoiceIceServer[]; username: string | null }> {
    const json = await this.call('turn', 'POST', `${RTC}/turn/keys/${encodeURIComponent(this.config.turnKeyId)}/credentials/generate-ice-servers`,
      this.config.turnKeyToken, { ttl: ttlSeconds }) as { iceServers?: unknown } | null
    const iceServers = cleanIceServers(json?.iceServers)
    if (!iceServers.some(s => s.username && s.credential)) throw new VoiceProviderError('turn', 200, 'shape')
    return { iceServers, username: iceServers.find(s => s.username)?.username ?? null }
  }

  async revoke(username: string): Promise<void> {
    await this.call('revoke', 'POST', `${RTC}/turn/keys/${encodeURIComponent(this.config.turnKeyId)}/credentials/${encodeURIComponent(username)}/revoke`,
      this.config.turnKeyToken)
  }
}

interface TracksResponse {
  errorCode?: string
  requiresImmediateRenegotiation?: boolean
  sessionDescription?: { type?: string; sdp?: unknown }
  tracks?: { mid?: unknown; sessionId?: unknown; trackName?: unknown; errorCode?: unknown }[]
}

function trackError(op: string, json: TracksResponse | null): void {
  const failed = Array.isArray(json?.tracks) ? json.tracks.find(t => t && typeof t === 'object' && t.errorCode) : undefined
  if (failed) throw new VoiceProviderError(op, 200, String(failed.errorCode).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 40))
}
