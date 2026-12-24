/**
 * Edge security, cache-control, path-traversal, open-redirect, and frozen /v/ isolation invariants
 * for `server/worker.ts`.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import worker, { forgetOwnVersion, hasUnsafePath, type FrozenBucket } from '../../server/worker'

function makeEnv(options: { redirectTo?: string } = {}) {
  const assetPaths: string[] = []
  const r2Keys: string[] = []
  const files: Record<string, { body: string; type: string }> = {
    '/index.html': { body: '<!doctype html><title>Mira</title>', type: 'text/html; charset=utf-8' },
    '/build.json': { body: JSON.stringify({ version: 'v26.12.2202' }), type: 'application/json' },
    '/assets/index-AbCd1234.js': { body: 'console.log(1)', type: 'text/javascript; charset=utf-8' },
    '/assets/vehicles/cyber.AbCd1234.glb': { body: 'glb', type: 'model/gltf-binary' },
    '/assets/terrain/alpine.AbCd1234.ktx2': { body: 'ktx2', type: 'image/ktx2' },
    '/v/versions.json': { body: JSON.stringify({ versions: ['26.12.1315', '26.12.2202'] }), type: 'application/json' },
  }
  const r2Objects: Record<string, { body: string; type: string }> = {
    'v/26.12.1315/index.html': { body: '<!doctype html><title>1315</title>', type: 'text/html; charset=utf-8' },
    'v/26.12.1315/build.json': { body: JSON.stringify({ version: 'v26.12.1315' }), type: 'application/json' },
    'v/26.12.1315/assets/terrain/alpine.EfGh5678.ktx2': { body: 'old-ktx2', type: 'image/ktx2' },
    'v/26.12.2200/secret.txt': { body: 'SECRET_OTHER_VERSION', type: 'text/plain' },
  }

  const ASSETS = {
    async fetch(req: Request): Promise<Response> {
      const p = new URL(req.url).pathname
      assetPaths.push(p)
      if (options.redirectTo && p === '/redirect-test') {
        return new Response(null, { status: 302, headers: { location: options.redirectTo } })
      }
      const key = p === '/' ? '/index.html' : p
      const item = files[key]
      if (!item) return new Response('not found', { status: 404 })
      return new Response(req.method === 'HEAD' ? null : item.body, { headers: { 'content-type': item.type } })
    },
  }

  const meta = (key: string) => ({
    size: r2Objects[key].body.length,
    httpEtag: `"${key}"`,
    writeHttpMetadata: (h: Headers) => h.set('content-type', r2Objects[key].type),
  })
  const FROZEN: FrozenBucket = {
    async head(key) {
      r2Keys.push(key)
      return r2Objects[key] ? meta(key) : null
    },
    async get(key) {
      r2Keys.push(key)
      return r2Objects[key] ? { ...meta(key), body: new Response(r2Objects[key].body).body! } : null
    },
  }

  return { env: { ASSETS, FROZEN } as never, assetPaths, r2Keys }
}

const call = (env: never, path: string, init: RequestInit = {}) =>
  worker.fetch(new Request(`https://mira.cc${path}`, init), env)

beforeEach(() => forgetOwnVersion())

describe('hasUnsafePath', () => {
  it('rejects traversal, double slashes, encoded slashes/backslashes/nulls, and malformed percent escapes', () => {
    for (const bad of [
      '//evil.com',
      '//evil.com/',
      '///evil.com/index.html',
      '/%2f%2fevil.com',
      '/%2Fevil.com',
      '/%5cevil.com',
      '/\\evil.com',
      '/v/26.12.1315/%2e%2e/26.12.2200/secret.txt',
      '/v/26.12.1315/..%2f26.12.2200/secret.txt',
      '/v/26.12.1315/%2e%2e%2fsecret.txt',
      '/v/26.12.1315/./build.json',
      '/v/26.12.1315/.',
      '/v/26.12.2202/assets/%00index.js',
      '/v/26.12.2202/%ZZbad',
      '/assets/..%2fbuild.json',
    ]) {
      expect(hasUnsafePath(bad), bad).toBe(true)
    }
  })

  it('allows normal canonical paths including dotted version and asset names', () => {
    for (const ok of [
      '/',
      '/index.html',
      '/build.json',
      '/v/versions.json',
      '/v/26.12.2202/build.json',
      '/assets/index-AbCd1234.js',
      '/assets/vehicles/cyber.AbCd1234.glb',
      '/assets/terrain/alpine.AbCd1234.ktx2',
      '/brand/share-58ea3b8e.png',
      '/brand/mira3-install1.webmanifest',
      '/privacy/',
    ]) {
      expect(hasUnsafePath(ok), ok).toBe(false)
    }
  })
})

describe('Worker edge hardening and cache-control headers', () => {
  it('sets explicit no-store/no-cache on HTML and /build.json and immutable on hashed assets', async () => {
    const { env } = makeEnv()

    const root = await call(env, '/')
    expect(root.status).toBe(200)
    expect(root.headers.get('cache-control')).toBe('no-store')
    expect(root.headers.get('x-content-type-options')).toBe('nosniff')
    expect(root.headers.get('x-frame-options')).toBe('DENY')
    expect(root.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')

    const index = await call(env, '/index.html')
    expect(index.headers.get('cache-control')).toBe('no-store')

    const buildLatest = await call(env, '/build.json')
    expect(buildLatest.headers.get('cache-control')).toBe('no-store')

    const buildOwnRouted = await call(env, '/build.json', { headers: { Referer: 'https://mira.cc/?v=26.12.2202' } })
    expect(buildOwnRouted.headers.get('cache-control')).toBe('no-cache')
    expect(buildOwnRouted.headers.get('vary')).toContain('Referer')

    const hashedJs = await call(env, '/assets/index-AbCd1234.js')
    expect(hashedJs.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')

    const ownDirectJs = await call(env, '/v/26.12.2202/assets/index-AbCd1234.js')
    expect(ownDirectJs.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')

    const hashedGlb = await call(env, '/assets/vehicles/cyber.AbCd1234.glb')
    expect(hashedGlb.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')

    const r2Ktx2 = await call(env, '/assets/terrain/alpine.EfGh5678.ktx2', { headers: { Referer: 'https://mira.cc/?v=26.12.1315' } })
    expect(r2Ktx2.status).toBe(200)
    expect(r2Ktx2.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')

    const privacy = await call(env, '/privacy')
    expect(privacy.status).toBe(200)
    expect(privacy.headers.get('cache-control')).toBe('no-cache')

    const sitemap = await call(env, '/sitemap.xml')
    expect(sitemap.status).toBe(200)
    expect(sitemap.headers.get('cache-control')).toBe('no-cache')
  })

  it('rejects double-slash, encoded-slash, traversal, null-byte, and malformed paths with 400 before touching ASSETS or FROZEN', async () => {
    const { env, assetPaths, r2Keys } = makeEnv()
    for (const path of [
      '//evil.com',
      '//evil.com/',
      '///evil.com/index.html',
      '/%2f%2fevil.com',
      '/%5cevil.com',
      '/v/26.12.1315/..%2f26.12.2200/secret.txt',
      '/v/26.12.1315/%2e%2e%2foutside.txt',
      '/v/26.12.2202/%2f%2fevil.com',
      '/v/26.12.2202/%5cbuild.json',
      '/v/26.12.2202/assets/%00index.js',
      '/v/26.12.2202/%ZZbad',
      '/assets/..%2fbuild.json',
    ]) {
      const res = await call(env, path, { headers: { Referer: 'https://mira.cc/?v=26.12.1315' } })
      expect(res.status, path).toBe(400)
      expect(res.headers.get('cache-control'), path).toBe('no-store')
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff')
    }
    expect(assetPaths).toEqual([])
    expect(r2Keys).toEqual([])
  })

  it('isolates malformed /v/ paths as 404 without forwarding to ASSETS', async () => {
    const { env, assetPaths, r2Keys } = makeEnv()
    for (const path of ['/v', '/v/', '/v/notaversion/build.json', '/v/26.12.1315', '/v/26.12.1315/']) {
      const res = await call(env, path)
      expect(res.status, path).toBe(404)
      expect(res.headers.get('cache-control'), path).toBe('no-store')
    }
    expect(assetPaths).toEqual([])
    expect(r2Keys).toEqual([])
  })

  it('blocks protocol-relative and cross-origin open redirects from upstream ASSETS', async () => {
    for (const badLocation of ['//evil.com/phish', 'https://evil.com/phish', '\\\\evil.com']) {
      const { env } = makeEnv({ redirectTo: badLocation })
      const res = await call(env, '/redirect-test')
      expect(res.status, badLocation).toBe(400)
      expect(res.headers.get('location'), badLocation).toBeNull()
    }
    const { env: sameOriginEnv } = makeEnv({ redirectTo: '/privacy/' })
    const ok = await call(sameOriginEnv, '/redirect-test')
    expect(ok.status).toBe(302)
    expect(ok.headers.get('location')).toBe('/privacy/')
  })
})
