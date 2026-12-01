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
export { voiceOn } from './params'

/** Pilot cap: voice participants at once in one room (speakers and listeners). */
export const VOICE_PARTICIPANTS = 8

export type VoiceChannel = 'spatial' | 'global'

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
/** Message types allowed the larger budget above. */
export const VOICE_SDP_MESSAGES: ReadonlySet<string> = new Set(['voice-publish', 'voice-answer', 'voice-offer'])
/** TURN credential lifetime the room asks for, seconds. Refreshed before expiry while in voice. */
export const VOICE_TURN_TTL_S = 30 * 60
/** The browser asks for fresh TURN credentials this far into their lifetime. */
export const VOICE_TURN_REFRESH = 0.75

const encoder = new TextEncoder()

function boundedText(value: unknown, maxBytes: number): value is string {
  return typeof value === 'string' && value.length <= maxBytes && encoder.encode(value).length <= maxBytes
}

/** An SDP from a browser: bounded, and shaped like a session description. */
export function cleanSdp(value: unknown): string | null {
  return boundedText(value, MAX_VOICE_SDP_BYTES) && /^v=0\r?\n/.test(value) ? value : null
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
  const rawLines = sdp.split(/\r?\n/)
  if (endsWithLf && rawLines.at(-1) === '') rawLines.pop()
  let mediaIndex = -1
  for (let i = 0; i < rawLines.length; i++) {
    if (!rawLines[i].startsWith('m=')) continue
    if (mediaIndex >= 0 || !rawLines[i].startsWith('m=audio ')) return null
    mediaIndex = i
  }
  if (mediaIndex < 0) return null
  const mediaLines = rawLines.slice(mediaIndex)
  if (!mediaLines.some(line => line === `a=mid:${mid}`)) return null
  const opusPts = new Set<string>()
  for (const line of mediaLines) {
    const match = /^a=rtpmap:(\d+)\s+opus\/48000(?:\/\d+)?$/i.exec(line)
    if (match) opusPts.add(match[1])
  }
  if (!opusPts.size) return null

  const out: string[] = []
  let hasAs = false
  let firstAttrAt = -1
  const seenFmtp = new Set<string>()
  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i]
    if (i > mediaIndex) {
      if (firstAttrAt < 0 && line.startsWith('a=')) firstAttrAt = out.length
      const asMatch = /^b=AS:(\d+)$/i.exec(line)
      if (asMatch) {
        hasAs = true
        line = `b=AS:${Math.min(64, Number(asMatch[1]))}`
      } else {
        const fmtpMatch = /^a=fmtp:(\d+)\s+(.+)$/i.exec(line)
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
  const parts = params.split(';').map(p => p.trim()).filter(Boolean)
  const kept: string[] = []
  let bitrate = 48_000
  for (const part of parts) {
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
  return typeof value === 'string' && /^[A-Za-z0-9_#.-]{1,16}$/.test(value) ? value : null
}

/** A generation number the room issued. */
export function isVoiceGen(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** Up to `max` distinct small player ids. */
export function cleanIds(value: unknown, max = 64): number[] | null {
  if (!Array.isArray(value) || value.length > max) return null
  const ids = new Set<number>()
  for (const id of value) {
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
  const list = Array.isArray(raw) ? raw : []
  const out: VoiceIceServer[] = []
  for (const entry of list.slice(0, 8)) {
    if (!entry || typeof entry !== 'object') continue
    const e = entry as Record<string, unknown>
    const urls = (Array.isArray(e.urls) ? e.urls : [e.urls])
      .filter((u): u is string => typeof u === 'string' && /^(stun|turns?):[^\s]{1,200}$/.test(u) && !/:53(\?|$)/.test(u))
      .slice(0, 8)
    if (!urls.length) continue
    const server: VoiceIceServer = { urls }
    if (typeof e.username === 'string' && e.username.length <= 512) server.username = e.username
    if (typeof e.credential === 'string' && e.credential.length <= 512) server.credential = e.credential
    out.push(server)
  }
  return out
}
