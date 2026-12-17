/**
 * /webgpu-present-test.html, the standalone WebGPU present test, at its own .html address.
 * Bugs caught: the page answering 307 (Workers Assets' default html_handling redirects /name.html
 * to /name), which the release guard rejects as not the release's file (v26.11.2404 staging); and
 * a frozen page asking for it getting another version's copy.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import worker, { type FrozenBucket, forgetOwnVersion } from '../../server/worker'

const PAGE = '<!doctype html><title>WebGPU present test</title>'
const GAME = '<!doctype html><title>Mira</title>'
const FORGE = '<!doctype html><title>SolarForge</title>'
const creationDir = '/assets/creation-' + 'a'.repeat(40)
/** Static assets as the default html_handling answers them: name.html redirects, name serves it. */
const ASSETS = {
  async fetch(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname
    const html = (body: string) => new Response(req.method === 'HEAD' ? null : body, { headers: { 'content-type': 'text/html' } })
    if (path === '/' || path === '/index.html') return html(GAME)
    if (path === '/forge') return html(FORGE)
    if (path === '/forge.html') return new Response(null, { status: 307, headers: { location: '/forge' } })
    if ([creationDir + '/lab', creationDir + '/vehicle-lab'].includes(path)) return new Response(path)
    if (path === '/webgpu-present-test.html') return new Response(null, { status: 307, headers: { location: '/webgpu-present-test' } })
    if (path === '/webgpu-present-test') {
      if (req.headers.get('If-None-Match') === '"page"') return new Response(null, { status: 304, headers: { etag: '"page"' } })
      return new Response(req.method === 'HEAD' ? null : PAGE, { headers: { 'content-type': 'text/html', etag: '"page"', 'cache-control': 'public, max-age=0, must-revalidate' } })
    }
    if (path === '/build.json') return new Response(JSON.stringify({ version: 'v26.11.2405' }))
    if (path === '/v/versions.json') return new Response(JSON.stringify({ versions: ['26.11.2404', '26.11.2405'] }))
    return new Response('not found', { status: 404 })
  },
}
const frozenPages: Record<string, string> = {
  'v/26.11.2404/webgpu-present-test.html': 'old page!',
  'v/26.11.2404/index.html': 'old game',
  'v/26.11.2403/forge.html': 'old Forge',
}
const frozenMeta = (body: string) => ({ size: body.length, httpEtag: '"old"', writeHttpMetadata: (h: Headers) => h.set('content-type', 'text/html') })
const R2: FrozenBucket = {
  async head(key) {
    const body = frozenPages[key]
    return body ? frozenMeta(body) : null
  },
  async get(key) {
    const body = frozenPages[key]
    return body ? { ...frozenMeta(body), body: new Response(body).body! } : null
  },
}
const env = { ASSETS, FROZEN: R2 } as never
const get = (path: string, headers: Record<string, string> = {}, method = 'GET') => worker.fetch(new Request(`https://mira.cc${path}`, { method, headers }), env)

beforeEach(() => forgetOwnVersion())
describe('standalone Forge routing', () => {
  it.each(['/forge', '/forge/', '/forge.html', '/?forge=audio', '/index.html?forge=planets'])(
    'serves %s as a standalone page for GET and HEAD',
    async path => {
      const page = await get(path)
      expect(page.status).toBe(200)
      expect(page.headers.get('content-type')).toMatch(/^text\/html/)
      expect(page.headers.get('cache-control')).toBe('no-store')
      expect(page.headers.get('x-frame-options')).toBe('SAMEORIGIN')
      expect(page.headers.get('location')).toBeNull()
      expect(await page.text()).toBe(FORGE)
      const head = await get(path, {}, 'HEAD')
      expect(head.status).toBe(200)
      expect(head.headers.get('cache-control')).toBe('no-store')
      expect(await head.text()).toBe('')
    },
  )

  it('keeps ordinary game addresses on the game document', async () => {
    expect(await (await get('/')).text()).toBe(GAME)
    expect(await (await get('/index.html?planet=alpine')).text()).toBe(GAME)
    expect(await (await get('/?forge=audio', {}, 'POST')).text()).toBe(GAME)
  })

  it.each(['/forge?v=v26.11.2403', '/v/26.11.2403/forge.html', '/?forge=audio&v=26.11.2403'])(
    'uses the selected build for %s',
    async path => {
      const page = await get(path)
      expect(page.headers.get('x-syn3h-version')).toBe('26.11.2403')
      expect(page.headers.get('cache-control')).toBe('no-store')
      expect(await page.text()).toBe('old Forge')
    },
  )

  it('falls back to the pinned game only on legacy links to releases predating standalone Forge', async () => {
    for (const path of ['/?forge=audio&v=26.11.2404', '/v/26.11.2404/?forge=audio']) {
      const page = await get(path)
      expect(page.headers.get('x-syn3h-version')).toBe('26.11.2404')
      expect(await page.text()).toBe('old game')
    }
    expect((await get('/forge?v=26.11.2404')).status).toBe(404)
    expect((await get('/forge?v=invalid')).status).toBe(404)
    expect((await get('/v/26.11.2403/forge?v=26.11.2405')).status).toBe(404)
  })
})

it.each(['lab', 'vehicle-lab'])('serves the %s document at the requested current and pinned build addresses', async name => {
  const path = creationDir + '/' + name
  for (const prefix of ['', '/v/26.11.2405']) {
    const response = await get(prefix + path + '.html')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toMatch(/^text\/html/)
    expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    expect(await response.text()).toBe(path)
  }
})
describe('the WebGPU present test page', () => {
  it('is a 200 text/html at its .html address, with the asset\'s caching, never a redirect', async () => {
    const r = await get('/webgpu-present-test.html')
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toMatch(/^text\/html/)
    expect(r.headers.get('x-frame-options')).toBe('DENY')
    expect(r.headers.get('etag')).toBe('"page"'); expect(r.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
    expect(await r.text()).toBe(PAGE)
    expect((await get('/webgpu-present-test.html', { 'If-None-Match': '"page"' })).status).toBe(304)
    expect((await get('/webgpu-present-test.html', {}, 'HEAD')).status).toBe(200)
  })
  it('is each release\'s own file when that release\'s page asks for it', async () => {
    const own = await get('/webgpu-present-test.html', { Referer: 'https://mira.cc/?v=26.11.2405' })
    expect(own.status).toBe(200); expect(own.headers.get('x-syn3h-version')).toBe('26.11.2405'); expect(await own.text()).toBe(PAGE)
    const old = await get('/webgpu-present-test.html', { Referer: 'https://mira.cc/?v=26.11.2404' })
    expect(old.status).toBe(200); expect(old.headers.get('x-syn3h-version')).toBe('26.11.2404'); expect(await old.text()).toBe('old page!')
  })
  it('changes no other address', async () => {
    expect((await get('/no-such-page.html')).status).toBe(404)
    expect((await get('/webgpu-present-test')).status).toBe(200)
  })
})
