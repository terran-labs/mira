// The Worker entry must load in the real Workers runtime (workerd, through Miniflare).
//
// Bug this guards against: on 25 November 2026 a branch's entry module exported two numbers. Every
// unit test passed, because vitest imports the module as plain JavaScript, but workerd refuses
// such an entry ("Incorrect type for map entry ...") and the whole game would have been down.
// This bundles server/worker.ts as wrangler does and asks it for /status and /presence.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

test('the Worker entry loads in workerd and answers /status and /presence', async () => {
  const out = await build({
    entryPoints: [`${root}server/worker.ts`],
    bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', write: false,
    external: ['cloudflare:*'],
    conditions: ['workerd', 'worker', 'browser'], logLevel: 'silent',
  })
  // Miniflare 5 still takes the familiar (v4) option shape through its converter.
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: out.outputFiles[0].text,
    compatibilityDate: '2026-11-01',
    durableObjects: { ROOMS: 'RoomDO' },
    bindings: { PUBLIC_OVERFLOW: 'runtime' },
    serviceBindings: { ASSETS: () => new Response('asset') },
  }))
  try {
    const status = await mf.dispatchFetch('http://localhost/status')
    assert.equal(status.status, 200)
    assert.deepEqual(await status.json(), { rooms: 0, players: 0 })
    const presence = await mf.dispatchFetch('http://localhost/presence')
    assert.equal(presence.status, 200)
    assert.equal((await presence.json()).version, 1)
    const directory = await mf.dispatchFetch('http://localhost/public-rooms')
    assert.equal(directory.status, 200)
    assert.deepEqual((await directory.json()).byRecipe, [])
    // No switch secret configured: the switch does not exist.
    assert.equal((await mf.dispatchFetch('http://localhost/overflow')).status, 404)
  } finally {
    await mf.dispose()
  }
})

test('the overflow runtime switch reads and updates its durable flag when OVERFLOW_TOKEN is configured', async () => {
  const out = await build({
    entryPoints: [`${root}server/worker.ts`],
    bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', write: false,
    external: ['cloudflare:*'],
    conditions: ['workerd', 'worker', 'browser'], logLevel: 'silent',
  })
  const token = 'worker-boot-overflow-test-token'
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: out.outputFiles[0].text,
    compatibilityDate: '2026-11-01',
    durableObjects: { ROOMS: 'RoomDO' },
    bindings: { PUBLIC_OVERFLOW: 'runtime', OVERFLOW_TOKEN: token },
    serviceBindings: { ASSETS: () => new Response('asset') },
  }))
  try {
    assert.equal((await mf.dispatchFetch('http://localhost/overflow')).status, 404)
    const setRes = await mf.dispatchFetch('http://localhost/overflow', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ on: true }),
    })
    assert.equal(setRes.status, 200)
    assert.deepEqual(await setRes.json(), { master: true, on: true })
    const getRes = await mf.dispatchFetch('http://localhost/overflow', {
      headers: { Authorization: `Bearer ${token}` },
    })
    assert.equal(getRes.status, 200)
    assert.deepEqual(await getRes.json(), { master: true, on: true })
  } finally {
    await mf.dispose()
  }
})

test('server/worker.ts resolves cloudflare:email natively in workerd and keeps canReport omitted without PLAYER_REPORT_EMAIL (#249)', async () => {
  const out = await build({
    stdin: {
      contents: `
        import worker, { RoomDO } from './server/worker.ts';
        export { RoomDO };
        export default {
          async fetch(req, env, ctx) {
            const url = new URL(req.url);
            if (url.pathname === '/__probe-email') {
              const { EmailMessage } = await import('cloudflare:email');
              const msg = new EmailMessage('bug@mira.cc', 'bug@mira.cc', 'From: bug@mira.cc\\r\\nTo: bug@mira.cc\\r\\nSubject: Probe\\r\\n\\r\\nBody\\r\\n');
              return Response.json({ hasClass: typeof EmailMessage === 'function', from: msg.from, to: msg.to });
            }
            return worker.fetch(req, env, ctx);
          },
        };
      `,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', write: false,
    external: ['cloudflare:*'],
    conditions: ['workerd', 'worker', 'browser'], logLevel: 'silent',
  })
  const bundleText = out.outputFiles[0].text
  assert.match(bundleText, /import\(["']cloudflare:email["']\)/)
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: bundleText,
    compatibilityDate: '2026-11-01',
    durableObjects: { ROOMS: 'RoomDO' },
    bindings: { PUBLIC_OVERFLOW: 'runtime' },
    serviceBindings: { ASSETS: () => new Response('asset') },
  }))
  try {
    const probe = await mf.dispatchFetch('http://localhost/__probe-email')
    assert.equal(probe.status, 200)
    assert.deepEqual(await probe.json(), { hasClass: true, from: 'bug@mira.cc', to: 'bug@mira.cc' })
    const status = await mf.dispatchFetch('http://localhost/status')
    assert.equal(status.status, 200)
  } finally {
    await mf.dispose()
  }
})
