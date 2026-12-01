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
/** Voice negotiation frames may exceed the ordinary JSON budget, up to this many characters. */
export const MAX_VOICE_JSON_BYTES = MAX_VOICE_SDP_BYTES + 2_048
/** Message types allowed the larger budget above. */
export const VOICE_SDP_MESSAGES: ReadonlySet<string> = new Set(['voice-publish', 'voice-answer', 'voice-offer'])
/** TURN credential lifetime the room asks for, seconds. Cloudflare allows 48 hours. */
export const VOICE_TURN_TTL_S = 4 * 60 * 60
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
