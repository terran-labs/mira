import { describe, expect, it } from 'vitest'
import worker, { forgetOverflowCache } from '../../server/worker'
import { parseRequestUrl, roomName } from '../../server/util'

function mockEnv() {
  const registryFetch = async (req: Request) => {
    const u = new URL(req.url)
    if (u.pathname === '/overflow') {
      if (req.method === 'POST') {
        const body = await req.json() as { on: boolean }
        return Response.json({ on: body.on })
      }
      return Response.json({ on: false })
    }
    if (u.pathname === '/totals') return Response.json({ rooms: 0, players: 0 })
    if (u.pathname === '/public-worlds') return Response.json({ code: 'invalid-proposal' }, { status: 400 })
    return new Response(null, { status: 404 })
  }
  return {
    PUBLIC_OVERFLOW: 'runtime',
    OVERFLOW_TOKEN: 'test-overflow-secret',
    ROOMS: {
      idFromName: (name: string) => ({ name }),
      get: () => ({ fetch: registryFetch }),
    },
    ASSETS: {
      fetch: async (req: Request) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method Not Allowed', { status: 405 })
        const u = new URL(req.url)
        if (u.pathname === '/build.json') return Response.json({ version: '26.12.2116' })
        if (u.pathname === '/v/versions.json') return Response.json({ versions: ['26.12.2116'] })
        return new Response('not found', { status: 404 })
      },
    },
  } as unknown as Parameters<typeof worker.fetch>[1]
}

describe('worker HTTP and URL adversarial resilience', () => {
  it('caps POST /overflow body size to 256 bytes (413) while keeping valid toggles working', async () => {
    forgetOverflowCache()
    const env = mockEnv()
    const auth = { Authorization: 'Bearer test-overflow-secret', 'content-type': 'application/json' }

    const big = await worker.fetch(new Request('https://mira.cc/overflow', {
      method: 'POST', headers: auth, body: JSON.stringify({ on: true, pad: 'A'.repeat(1024) }),
    }), env)
    expect(big.status).toBe(413)

    const bad = await worker.fetch(new Request('https://mira.cc/overflow', {
      method: 'POST', headers: auth, body: '{bad',
    }), env)
    expect(bad.status).toBe(400)

    const ok = await worker.fetch(new Request('https://mira.cc/overflow', {
      method: 'POST', headers: auth, body: JSON.stringify({ on: true }),
    }), env)
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ master: true, on: true })
  })

  it('returns clean 4xx responses on traversal, malformed percent-encoding, bad methods, CSRF, and non-upgrade /ws', async () => {
    const env = mockEnv()
    for (const path of ['/%GG', '/%c0%af', '/v/26.12.2116/%2e%2e/%2e%2e/secret', '/?v=%GG']) {
      const res = await worker.fetch(new Request(`https://mira.cc${path}`), env)
      expect([400, 404]).toContain(res.status)
    }
    expect((await worker.fetch(new Request('https://mira.cc/ws?room=test'), env)).status).toBe(426)
    expect((await worker.fetch(new Request('https://mira.cc/ws?room=test', { headers: { Upgrade: 'websocket', Origin: 'https://evil.example' } }), env)).status).toBe(403)
    expect((await worker.fetch(new Request('https://mira.cc/public-worlds', { method: 'DELETE' }), env)).status).toBe(405)
    expect((await worker.fetch(new Request('https://mira.cc/public-worlds', { method: 'POST', body: 'A'.repeat(2048) }), env)).status).toBe(400)
    expect((await worker.fetch(new Request('https://mira.cc/status', { method: 'PATCH' }), env)).status).toBe(405)
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined()
  })

  it('safely parses malformed request URLs and slugs hostile room names', () => {
    expect(parseRequestUrl('http://[::1')).toBeNull()
    expect(roomName('../../etc/passwd')).toBe('etc-passwd')
    expect(roomName('__proto__')).toBe('__proto__')
    expect(roomName('   ')).toBe('lobby')
  })
})
