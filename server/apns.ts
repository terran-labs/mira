/**
 * Sends an arrival alert (server/arrivalBell.ts, #900) through Apple's push service.
 *
 * Off unless the deployment holds Apple's push key as secrets: APNS_KEY (the .p8 file's text),
 * APNS_KEY_ID and APNS_TEAM_ID. Without all three apnsConfig returns null, the room offers no
 * bell and nothing here runs.
 *
 * The request is Apple's token-based one: a JWT signed ES256 with the key, reused for
 * JWT_REUSE_MS (Apple refuses a token older than an hour and asks that a new one be made no
 * more than once in twenty minutes), sent as a bearer on POST /3/device/<address>.
 */
import type { Arrival, Bell, BellRinger, Rung } from './arrivalBell'
import { filterName } from '../shared/chat'

export interface ApnsConfig { key: string; keyId: string; teamId: string }
export const JWT_REUSE_MS = 40 * 60_000
const HOST = 'https://api.push.apple.com'
const SANDBOX_HOST = 'https://api.sandbox.push.apple.com'
/** An undelivered alert is dropped by Apple after this long, s: a stale "someone landed" is noise. */
export const ALERT_LIFE_S = 10 * 60

export function apnsConfig(env: { APNS_KEY?: string; APNS_KEY_ID?: string; APNS_TEAM_ID?: string }): ApnsConfig | null {
  const key = env.APNS_KEY?.trim(), keyId = env.APNS_KEY_ID?.trim(), teamId = env.APNS_TEAM_ID?.trim()
  return key && keyId && teamId ? { key, keyId, teamId } : null
}

const b64url = (bytes: Uint8Array | string): string => {
  const raw = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes
  let s = ''
  for (const b of raw) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** The .p8 text (PEM, PKCS#8) as a signing key. */
export async function importApnsKey(pem: string): Promise<CryptoKey> {
  const body = pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '')
  const der = Uint8Array.from(atob(body), c => c.charCodeAt(0))
  return crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
}

/** WebCrypto's ECDSA signature is already the r||s form a JWT wants. */
export async function apnsJwt(cfg: ApnsConfig, nowMs: number, key?: CryptoKey): Promise<string> {
  const head = b64url(JSON.stringify({ alg: 'ES256', kid: cfg.keyId }))
  const claims = b64url(JSON.stringify({ iss: cfg.teamId, iat: Math.floor(nowMs / 1000) }))
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key ?? await importApnsKey(cfg.key), new TextEncoder().encode(`${head}.${claims}`))
  return `${head}.${claims}.${b64url(new Uint8Array(signed))}`
}

/** What the phone shows, and the room the tap opens (`mira.room`, read by the app). */
export function arrivalPayload(arrival: Arrival): object {
  const name = filterName(arrival.name).slice(0, 40)
  return {
    aps: { alert: { title: 'Mira', body: name ? `${name} just landed on your world.` : 'Someone just landed on your world.' }, sound: 'default', 'thread-id': arrival.room },
    mira: { room: arrival.room },
  }
}

export function arrivalRequest(bell: Bell, arrival: Arrival, jwt: string, nowMs: number): Request {
  return new Request(`${bell.sandbox ? SANDBOX_HOST : HOST}/3/device/${bell.device}`, {
    method: 'POST',
    headers: {
      authorization: `bearer ${jwt}`,
      'apns-topic': bell.app,
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'apns-expiration': String(Math.floor(nowMs / 1000) + ALERT_LIFE_S),
      // One world's arrivals replace each other on the lock screen instead of stacking.
      'apns-collapse-id': arrival.room.slice(0, 64),
      'content-type': 'application/json',
    },
    body: JSON.stringify(arrivalPayload(arrival)),
  })
}

/** Apple's answer as what to do with the request: 410, or a 400 naming the address, means gone. */
export async function rungOf(res: Response): Promise<Rung> {
  if (res.ok) return 'ok'
  if (res.status === 410) return 'gone'
  if (res.status === 400) {
    const reason = await res.json().then(j => (j as { reason?: unknown }).reason, () => undefined)
    if (reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic') return 'gone'
  }
  return 'failed'
}

/** The sender a room is given. Never throws: a failed alert never affects play. */
export function createBellRinger(cfg: ApnsConfig, fetcher: typeof fetch = fetch, now: () => number = Date.now): BellRinger {
  let key: Promise<CryptoKey> | null = null
  let jwt: { text: string; at: number } | null = null
  return async (bell, arrival) => {
    try {
      const at = now()
      if (!jwt || at - jwt.at >= JWT_REUSE_MS || at < jwt.at) jwt = { text: await apnsJwt(cfg, at, await (key ??= importApnsKey(cfg.key))), at }
      return await rungOf(await fetcher(arrivalRequest(bell, arrival, jwt.text, at)))
    } catch {
      key = null
      return 'failed'
    }
  }
}
