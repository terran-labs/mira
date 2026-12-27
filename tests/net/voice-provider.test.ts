/**
 * The Worker's Cloudflare Realtime client (server/voiceProvider.ts). Bugs caught: voice offered
 * with a missing secret or with the operator's switch off, the app secret sent to the wrong
 * place, a provider error message carrying a secret or SDP into the logs, and TURN entries a
 * browser cannot use (port 53) or extra fields passing through to players.
 */
import { describe, expect, it, vi } from 'vitest'
import { CloudflareRealtime, VOICE_CONNECT_CALL_MS, voiceConfig, VoiceProviderError } from '../../server/voiceProvider'
import { cleanIceServers } from '../../shared/voice'

const env = {
  VOICE_SFU_APP_ID: 'app0123456789abcdef',
  VOICE_SFU_APP_SECRET: 'APP-SECRET-VALUE',
  VOICE_TURN_KEY_ID: 'turn0123456789abcdef',
  VOICE_TURN_KEY_TOKEN: 'TURN-TOKEN-VALUE',
}

function recorder(respond: (url: string, init: RequestInit) => { status?: number; body: unknown }) {
  const seen: { url: string; method?: string; auth?: string; body?: unknown }[] = []
  const fetcher = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    const headers = init.headers as Record<string, string>
    seen.push({ url, method: init.method, auth: headers.Authorization, body: init.body ? JSON.parse(String(init.body)) : undefined })
    const { status = 200, body } = respond(url, init)
    return new Response(body === undefined ? null : JSON.stringify(body), { status })
  }) as typeof fetch
  return { seen, fetcher }
}

describe('voice provider', () => {
  it('is configured only with all four values and the switch not off', () => {
    expect(voiceConfig(env)).not.toBeNull()
    expect(voiceConfig({ ...env, VOICE: 'on' })).not.toBeNull()
    expect(voiceConfig({ ...env, VOICE: 'off' })).toBeNull()
    expect(voiceConfig({ ...env, VOICE: 'OFF' })).toBeNull()
    for (const key of Object.keys(env)) expect(voiceConfig({ ...env, [key]: '' })).toBeNull()
  })

  it('sends the app secret only to the SFU and the TURN token only to TURN', async () => {
    const { seen, fetcher } = recorder(url => url.includes('/turn/')
      ? { status: 201, body: { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] }, { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp', 'turn:turn.cloudflare.com:53?transport=udp'], username: 'u1', credential: 'c1', extra: 'x' }] } }
      : url.endsWith('/sessions/new') ? { status: 201, body: { sessionId: 'abcdef0123456789' } }
      : { body: { sessionDescription: { type: 'answer', sdp: 'v=0\r\nanswer' }, tracks: [{ mid: '0', trackName: 'mic' }] } })
    const sfu = new CloudflareRealtime(voiceConfig(env)!, fetcher)
    expect(await sfu.newSession()).toBe('abcdef0123456789')
    expect(await sfu.publish('abcdef0123456789', 'v=0\r\noffer', '0', 'mic')).toBe('v=0\r\nanswer')
    const ice = await sfu.iceServers(3600)
    expect(ice.username).toBe('u1')
    // Port 53 is dropped, unknown fields do not pass.
    expect(JSON.stringify(ice.iceServers)).not.toMatch(/:53|extra/)
    for (const call of seen) {
      if (call.url.includes('/turn/')) expect(call.auth).toBe('Bearer TURN-TOKEN-VALUE')
      else expect(call.auth).toBe('Bearer APP-SECRET-VALUE')
      expect(call.url.startsWith('https://rtc.live.cloudflare.com/v1/')).toBe(true)
    }
    expect(seen[1].body).toEqual({ sessionDescription: { type: 'offer', sdp: 'v=0\r\noffer' }, tracks: [{ location: 'local', mid: '0', trackName: 'mic' }] })
  })

  it('reports a failure by operation and status only', async () => {
    const { fetcher } = recorder(() => ({ status: 403, body: { errorCode: 'forbidden', errorDescription: 'APP-SECRET-VALUE v=0' } }))
    const sfu = new CloudflareRealtime(voiceConfig(env)!, fetcher)
    const error = await sfu.publish('abcdef0123456789', 'v=0\r\noffer', '0', 'mic').catch(e => e)
    expect(error).toBeInstanceOf(VoiceProviderError)
    expect(error.message).not.toMatch(/SECRET|v=0|offer/)
    expect(error).toMatchObject({ op: 'publish', status: 403 })
  })

  it('treats a subscription the SFU could not give as retryable, not as a broken session', async () => {
    const { fetcher } = recorder(() => ({ body: { requiresImmediateRenegotiation: false, tracks: [{ trackName: 'mic', sessionId: 'x', errorCode: 'not_found' }] } }))
    const sfu = new CloudflareRealtime(voiceConfig(env)!, fetcher)
    await expect(sfu.subscribe('abcdef0123456789', [{ sessionId: 'x', trackName: 'mic' }])).rejects.toMatchObject({ op: 'subscribe', code: 'tracks' })
  })

  it('keeps only usable ICE entries', () => {
    expect(cleanIceServers([{ urls: 'javascript:alert(1)' }, { urls: ['turn:a:3478'], username: 'u', credential: 'c' }, 'junk'])).toEqual([{ urls: ['turn:a:3478'], username: 'u', credential: 'c' }])
  })

  it('honours an extended subscribe timeout for slow-connecting speakers and reports abort as timeout (#1255)', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = ((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
      })) as typeof fetch
      const sfu = new CloudflareRealtime(voiceConfig(env)!, fetcher)
      const pending = sfu.subscribe('abcdef0123456789', [{ sessionId: 'other0123456789', trackName: 'mic' }], VOICE_CONNECT_CALL_MS)
      let settled: unknown = null
      void pending.catch(e => { settled = e })
      await vi.advanceTimersByTimeAsync(25_000)
      expect(settled).toBeNull()
      await vi.advanceTimersByTimeAsync(VOICE_CONNECT_CALL_MS - 25_000 + 10)
      expect(settled).toBeInstanceOf(VoiceProviderError)
      expect(settled).toMatchObject({ op: 'subscribe', status: 0, code: 'timeout' })
    } finally {
      vi.useRealTimers()
    }
  })
})
