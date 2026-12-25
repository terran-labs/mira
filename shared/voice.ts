/**
 * Room voice through Cloudflare Realtime SFU (docs/voice-spike.md, Phase 2).
 *
 * Every voice participant has one RTCPeerConnection to the SFU: at most one mono Opus
 * publication (none when listening only) and one subscription per other speaker. The room
 * server holds the SFU app secret and makes every SFU call itself; a browser never learns a
 * session id or track name and never sees another player's network address. Each join gets
 * a fresh generation number from the room; every request names it, and a request from an
 * older generation, another room or another connection is ignored.
 *
 * Voice is off by default: nothing asks for the microphone or makes a peer connection until
 * the player turns voice on.
 */
import { voiceRange } from './params'
export { voiceOn } from './params'

/** Pilot cap: voice participants at once in one room (speakers and listeners). */
export const VOICE_PARTICIPANTS = 8

export type VoiceChannel = 'spatial' | 'global'

/**
 * Earshot (#856). The room forwards a Nearby speaker to a listener only inside that listener's
 * voice range plus a margin; beyond it the listener would play them at zero. A subscription
 * starts inside range + VOICE_EARSHOT_ADD_M and ends beyond range + VOICE_EARSHOT_DROP_M, so a
 * player driving along the edge does not flap. A speaker on Everyone always reaches everyone,
 * and a position the room does not know counts as in earshot.
 */
export const VOICE_EARSHOT_ADD_M = 60
export const VOICE_EARSHOT_DROP_M = 260
/**
 * The room changes its mind about a pair for distance at most once in this long, in either
 * direction: a speaker dropped from a listener is not added again within it, and one just added
 * is not dropped within it. A drop and an add are each a relay call and a renegotiation on the
 * listener's browser, so a client that reports positions or ranges either side of the edge on
 * alternate sweeps, or flips between Nearby and Everyone while far away, would otherwise cost
 * every listener one of each per second. The cost to honest players is a fast jet that leaves a
 * listener's earshot and turns straight back: it can pass silent for up to this long, which is
 * why the dwell is short. A ground vehicle cannot cross the band between the two thresholds and
 * back this fast. A speaker on Everyone is still added at once.
 */
export const VOICE_EARSHOT_DWELL_MS = 4_000
/** The room looks again at who is in earshot at most this often, as players move. */
export const VOICE_EARSHOT_SWEEP_MS = 1_000
/** The widest range a listener may ask for: the top of the client's own slider. Used until the listener says otherwise. */
export const VOICE_RANGE_MAX_M = voiceRange.def.max ?? 1600

/** A listener's voice range in metres as the room accepts it: finite, clamped to the slider's bounds. */
export function cleanVoiceRange(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.min(VOICE_RANGE_MAX_M, Math.max(voiceRange.def.min ?? 0, value))
}

export const DEFAULT_VOICE_CHANNEL: VoiceChannel = 'spatial'

export function isVoiceChannel(value: unknown): value is VoiceChannel {
  return value === 'spatial' || value === 'global'
}

/** One ICE server as the browser takes it (RTCIceServer). Only TURN entries carry credentials. */
export interface VoiceIceServer {
  urls: string[]
  username?: string
  credential?: string
}

/** Why the room ended a player's voice. Stable codes, shown to the player as a short line. */
export type VoiceEndReason = 'off' | 'full' | 'unavailable' | 'error' | 'reset' | 'timeout'

/** Largest SDP the room accepts from a browser or forwards to one. An audio-only offer with
 *  eight subscriptions is a few kilobytes; this leaves room for churned transceivers. */
export const MAX_VOICE_SDP_BYTES = 20_000
/** Voice negotiation frames may exceed the ordinary JSON budget, up to this many characters (including JSON escapes). */
export const MAX_VOICE_JSON_BYTES = MAX_VOICE_SDP_BYTES + 8_192
/**
 * Renewing a grown connection (#937). Each time the room stops sending a speaker and starts
 * again (a per-player mute lifted, a return to earshot), the listener's connection gains a media
 * slot the media service never reuses, about 570 bytes of answer each (measured on beta: 3,139
 * bytes at the start, 20,134 after 30 returns). An answer over MAX_VOICE_SDP_BYTES is refused and
 * that listener's voice ends. So the browser starts a fresh voice session before it gets there:
 * past the soft mark as soon as nobody is heard speaking, past the hard mark at once, since a
 * moment's gap beats a dropped voice. Never within VOICE_RENEW_MIN_AGE_MS of a join or a return,
 * so one renewal cannot chain into the next.
 */
export const VOICE_RENEW_SOFT_BYTES = Math.round(MAX_VOICE_SDP_BYTES * 0.6)
export const VOICE_RENEW_HARD_BYTES = Math.round(MAX_VOICE_SDP_BYTES * 0.85)
export const VOICE_RENEW_MIN_AGE_MS = 10_000
/** A renewal that has not come back live in this long stops being hidden: the control shows what is true again. */
export const VOICE_RENEW_COVER_MS = 8_000
/**
 * A player who leaves voice stays in the others' voice lists for this long, so one whose
 * connection renews (a leave and a join within a second or two) does not blink out and back.
 */
export const VOICE_ROSTER_GRACE_MS = 3_000
/**
 * A browser waits this long for the room to answer voice-join, and as long again for the answer to
 * the microphone track it then offers, before it gives the join up and tries again (#977). The room
 * itself waits up to 10 s for the voice provider each time (server/voiceProvider.ts), so this is
 * longer: a slow answer still counts.
 */
export const VOICE_JOIN_ANSWER_MS = 13_000
/** Message types allowed the larger budget above. */
export const VOICE_SDP_MESSAGES: ReadonlySet<string> = new Set(['voice-publish', 'voice-answer', 'voice-offer'])
/** TURN credential lifetime the room asks for, seconds. Refreshed before expiry while in voice. */
export const VOICE_TURN_TTL_S = 30 * 60
/** The browser asks for fresh TURN credentials this far into their lifetime. */
export const VOICE_TURN_REFRESH = 0.75

const encoder = new TextEncoder()
const SDP_START = /^v=0\r?\n/
const LINE_SPLIT = /\r?\n/
const RTPMAP_OPUS = /^a=rtpmap:(\d+)\s+opus\/48000(?:\/\d+)?$/i
const BANDWIDTH_AS = /^b=AS:(\d+)$/i
const FMTP_LINE = /^a=fmtp:(\d+)\s+(.+)$/i
const MID_PATTERN = /^[A-Za-z0-9_#.-]{1,16}$/
const ICE_URL_PATTERN = /^(stun|turns?):[^\s\u0000-\u001f\u007f]{1,200}$/
const ICE_PORT53 = /:53(\?|$)/

function boundedText(value: unknown, maxBytes: number): value is string {
  return typeof value === 'string' && value.length <= maxBytes && encoder.encode(value).length <= maxBytes
}

/** An SDP from a browser: bounded, and shaped like a session description. */
export function cleanSdp(value: unknown): string | null {
  return boundedText(value, MAX_VOICE_SDP_BYTES) && !value.includes('\0') && !/\r(?!\n)/.test(value) && SDP_START.test(value) ? value : null
}

/**
 * A browser's `voice-publish` SDP offer: exactly one `m=audio` section matching `mid`, offering
 * Opus at 48 kHz, and clamped to mono 48 kbit/s (`b=AS:64`, `maxaveragebitrate=48000`, `stereo=0`)
 * so a modified client cannot push high-bitrate video or stereo egress through the SFU.
 */
export function cleanPublishSdp(value: unknown, mid: string): string | null {
  const sdp = cleanSdp(value)
  if (!sdp || !mid) return null
  const endsWithCrLf = sdp.endsWith('\r\n')
  const endsWithLf = sdp.endsWith('\n')
  const rawLines = sdp.split(LINE_SPLIT)
  if (endsWithLf && rawLines[rawLines.length - 1] === '') rawLines.pop()
  let mediaIndex = -1
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]
    if (!line.startsWith('m=')) continue
    if (mediaIndex >= 0 || !line.startsWith('m=audio ')) return null
    mediaIndex = i
  }
  if (mediaIndex < 0) return null
  const expectedMid = `a=mid:${mid}`
  let hasMid = false
  const opusPts = new Set<string>()
  for (let i = mediaIndex; i < rawLines.length; i++) {
    const line = rawLines[i]
    if (line === expectedMid) { hasMid = true; continue }
    const match = RTPMAP_OPUS.exec(line)
    if (match) opusPts.add(match[1])
  }
  if (!hasMid || !opusPts.size) return null

  const out: string[] = []
  let hasAs = false
  let firstAttrAt = -1
  const seenFmtp = new Set<string>()
  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i]
    if (i > mediaIndex) {
      if (firstAttrAt < 0 && line.startsWith('a=')) firstAttrAt = out.length
      const asMatch = BANDWIDTH_AS.exec(line)
      if (asMatch) {
        hasAs = true
        line = `b=AS:${Math.min(64, Number(asMatch[1]))}`
      } else {
        const fmtpMatch = FMTP_LINE.exec(line)
        if (fmtpMatch && opusPts.has(fmtpMatch[1])) {
          seenFmtp.add(fmtpMatch[1])
          line = `a=fmtp:${fmtpMatch[1]} ${clampOpusFmtp(fmtpMatch[2])}`
        }
      }
    }
    out.push(line)
  }
  if (!hasAs) {
    const at = firstAttrAt >= 0 ? firstAttrAt : out.length
    out.splice(at, 0, 'b=AS:64')
  }
  for (const pt of opusPts) {
    if (!seenFmtp.has(pt)) out.push(`a=fmtp:${pt} minptime=10;useinbandfec=1;stereo=0;sprop-stereo=0;maxaveragebitrate=48000`)
  }
  const joined = out.join('\r\n') + (endsWithCrLf || endsWithLf ? '\r\n' : '')
  return encoder.encode(joined).length <= MAX_VOICE_SDP_BYTES ? joined : null
}

function clampOpusFmtp(params: string): string {
  const parts = params.split(';')
  const kept: string[] = []
  let bitrate = 48_000
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i].trim()
    if (!part) continue
    const eq = part.indexOf('=')
    const key = (eq >= 0 ? part.slice(0, eq) : part).trim().toLowerCase()
    const val = eq >= 0 ? Number(part.slice(eq + 1).trim()) : NaN
    if (key === 'stereo' || key === 'sprop-stereo') continue
    if (key === 'maxaveragebitrate') {
      if (Number.isFinite(val) && val > 0) bitrate = Math.min(bitrate, Math.round(val))
      continue
    }
    kept.push(part)
  }
  kept.push('stereo=0', 'sprop-stereo=0', `maxaveragebitrate=${bitrate}`)
  return kept.join(';')
}

/** A media id as the browser reports it: short, printable. */
export function cleanMid(value: unknown): string | null {
  return typeof value === 'string' && MID_PATTERN.test(value) ? value : null
}

/** A generation number the room issued. */
export function isVoiceGen(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** Up to `max` distinct small player ids. */
export function cleanIds(value: unknown, max = 64): number[] | null {
  if (!Array.isArray(value) || value.length > max) return null
  const ids = new Set<number>()
  for (let i = 0; i < value.length; i++) {
    const id = value[i]
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) return null
    ids.add(id)
  }
  return [...ids]
}

/**
 * TURN and STUN servers from Cloudflare's generate-ice-servers answer, rebuilt so only URLs,
 * a username and a credential pass. Port 53 is dropped (browsers block it, and a dead URL
 * slows gathering).
 */
export function cleanIceServers(raw: unknown): VoiceIceServer[] {
  if (!Array.isArray(raw)) return []
  const out: VoiceIceServer[] = []
  const limit = Math.min(8, raw.length)
  for (let i = 0; i < limit; i++) {
    const entry = raw[i]
    if (!entry || typeof entry !== 'object') continue
    const e = entry as Record<string, unknown>
    const rawUrls = Array.isArray(e.urls) ? e.urls : [e.urls]
    const urls: string[] = []
    for (let j = 0; j < rawUrls.length && urls.length < 8; j++) {
      const u = rawUrls[j]
      if (typeof u === 'string' && ICE_URL_PATTERN.test(u) && !ICE_PORT53.test(u)) urls.push(u)
    }
    if (!urls.length) continue
    const server: VoiceIceServer = { urls }
    if (typeof e.username === 'string' && e.username.length <= 512) server.username = e.username
    if (typeof e.credential === 'string' && e.credential.length <= 512) server.credential = e.credential
    out.push(server)
  }
  return out
}
