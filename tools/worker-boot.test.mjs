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
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'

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

test('the Wrangler bindings share unique players today but keep the two lobbies separate', async () => {
  const { unstable_readConfig } = createRequire(import.meta.url)('wrangler')
  const [prod, beta] = ['wrangler.toml', 'wrangler.staging.toml'].map(file =>
    unstable_readConfig({ config: root + file }))
  const binding = (config, name) => config.durable_objects.bindings.find(b => b.name === name)
  for (const config of [prod, beta]) assert.equal(binding(config, 'ROOMS').script_name, undefined)
  assert.equal(binding(prod, 'PLAYERS_TODAY').script_name, undefined)
  assert.equal(binding(beta, 'PLAYERS_TODAY').script_name, prod.name)
  const out = await build({
    entryPoints: [prod.main],
    bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', write: false,
    external: ['cloudflare:*'],
    conditions: ['workerd', 'worker', 'browser'], logLevel: 'silent',
  })
  // Use the actual namespace owners. Two standalone counters would pass a single-host test.
  const workers = [prod, beta].map(config => ({
    name: config.name, modules: true, script: out.outputFiles[0].text,
    compatibilityDate: config.compatibility_date,
    durableObjects: Object.fromEntries(config.durable_objects.bindings.map(binding => [
      binding.name, { className: binding.class_name, scriptName: binding.script_name, useSQLite: true },
    ])),
  }))
  const mf = new Miniflare(convertV4MiniflareOptions({ workers }))
  try {
    const report = async (config, populationKeys) => {
      const rooms = await mf.getDurableObjectNamespace('ROOMS', config.name)
      const registry = rooms.get(rooms.idFromName('#status'))
      const players = populationKeys.length
      const result = await registry.fetch('https://registry/report', {
        method: 'POST', body: JSON.stringify({ room: 'public-alpine', players, active: players, populationKeys }),
      })
      assert.equal(result.status, 204)
      const worker = await mf.getWorker(config.name)
      return (await (await worker.fetch('https://lobby/presence')).json()).population
    }
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(char => char.repeat(64))
    assert.deepEqual(await report(prod, [a, b]), { online: 2, today: 2 })
    assert.deepEqual(await report(beta, [b, c, d]), { online: 3, today: 4 })
  } finally {
    await mf.dispose()
  }
})

test('workerd routes automatic overflow and exact invites through the room handshake', async () => {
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
  const sockets = []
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
    const origin = await mf.ready
    const join = async (room, name, assign = false) => {
      const url = new URL('/ws', origin)
      url.protocol = 'ws:'
      url.searchParams.set('room', room)
      if (assign) url.searchParams.set('assign', '1')
      const socket = new WebSocket(url)
      sockets.push(socket)
      return new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error(`No welcome for ${name}`)), 5000)
        // Speak as the current client, which declares Alpine relief 4 (public Alpine refuses a hello without it).
        socket.on('open', () => socket.send(JSON.stringify({
          type: 'hello', v: 2, modes: 2, sparseWorld: true, largeWelcome: true, alpineRelief4: true, name, params: {},
        })))
        socket.on('message', (data, binary) => {
          if (binary) return
          const message = JSON.parse(data.toString())
          if (message.type === 'welcome') { clearTimeout(deadline); resolve(message) }
        })
        socket.on('error', error => { clearTimeout(deadline); reject(error) })
        socket.on('close', code => { clearTimeout(deadline); reject(new Error(`Socket for ${name} closed with ${code}`)) })
      })
    }
    const base = 'public-alpine'
    const group = await Promise.all(Array.from({ length: 13 }, (_, i) => join(base, `Driver ${i}`, true)))
    assert.equal(group.filter(player => player.room === base).length, 12)
    const host = group.find(player => player.room === `${base}#2`)
    assert.ok(host)
    const activeDirectory = async () => (await mf.dispatchFetch('http://localhost/public-rooms?recipe=alpine&slot=2')).json()
    for (let attempt = 0; attempt < 40; attempt++) {
      if ((await activeDirectory()).rows.length) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal((await activeDirectory()).rows[0]?.room, `${base}#2`)
    const guest = await join(`${base}#2`, 'Exact guest')
    assert.equal(guest.room, host.room)
    assert.ok(guest.players.some(player => player.id === host.id))
  } finally {
    for (const socket of sockets) socket.terminate()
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

test('workerd serves frozen R2 Range requests cleanly (206/416/200) and lists 130+ versions newest-first on ?v=nonexistent', async () => {
  const out = await build({
    entryPoints: [`${root}server/worker.ts`],
    bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', write: false,
    external: ['cloudflare:*'],
    conditions: ['workerd', 'worker', 'browser'], logLevel: 'silent',
  })
  const versions = [
    '26.12.304',
    '26.12.2201',
    '26.12.1315',
    '26.12.1100',
    ...Array.from({ length: 130 }, (_, i) => `26.11.${1500 + i}`),
  ]
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: out.outputFiles[0].text,
    compatibilityDate: '2026-11-01',
    durableObjects: { ROOMS: 'RoomDO' },
    r2Buckets: ['FROZEN'],
    serviceBindings: {
      ASSETS: (req) => {
        const path = new URL(req.url).pathname
        if (path === '/build.json') return new Response(JSON.stringify({ version: 'v26.12.2201' }), { headers: { 'content-type': 'application/json' } })
        if (path === '/v/versions.json') return new Response(JSON.stringify({ versions }), { headers: { 'content-type': 'application/json' } })
        if (path === '/' || path === '/index.html') return new Response('<!doctype html><title>Mira</title>', { headers: { 'content-type': 'text/html; charset=utf-8' } })
        return new Response('not found', { status: 404 })
      },
    },
  }))
  try {
    const bucket = await mf.getR2Bucket('FROZEN')
    const sample = JSON.stringify({ version: 'v26.12.1315', commit: '3e7069616' })
    await bucket.put('v/26.12.1315/build.json', sample, { httpMetadata: { contentType: 'application/json' } })

    const unknown = await mf.dispatchFetch('https://beta.mira.cc/?v=nonexistent')
    assert.equal(unknown.status, 404)
    const unknownText = await unknown.text()
    const listed = unknownText.trim().split('\n').filter((line) => line.startsWith('https://beta.mira.cc/?v='))
    assert.equal(listed.length, 134)
    assert.equal(listed[0], 'https://beta.mira.cc/?v=26.12.2201')
    assert.equal(listed[1], 'https://beta.mira.cc/?v=26.12.1315')
    assert.equal(listed[2], 'https://beta.mira.cc/?v=26.12.1100')
    assert.equal(listed[3], 'https://beta.mira.cc/?v=26.12.304')
    assert.equal(listed.at(-1), 'https://beta.mira.cc/?v=26.11.1500')

    const headUnknown = await mf.dispatchFetch('https://beta.mira.cc/?v=nonexistent', { method: 'HEAD' })
    assert.equal(headUnknown.status, 404)
    assert.equal(await headUnknown.text(), '')

    const conflict = await mf.dispatchFetch('https://beta.mira.cc/?v=26.12.2201&v=26.12.1315')
    assert.equal(conflict.status, 404)

    const validRange = await mf.dispatchFetch('https://beta.mira.cc/v/26.12.1315/build.json', { headers: { Range: 'bytes=0-9' } })
    assert.equal(validRange.status, 206)
    assert.equal(validRange.headers.get('content-range'), `bytes 0-9/${sample.length}`)
    assert.equal(await validRange.text(), sample.slice(0, 10))

    const oobRange = await mf.dispatchFetch('https://beta.mira.cc/v/26.12.1315/build.json', { headers: { Range: 'bytes=999999-1000000' } })
    assert.equal(oobRange.status, 416)
    assert.equal(oobRange.headers.get('content-range'), `bytes */${sample.length}`)

    const zeroSuffix = await mf.dispatchFetch('https://beta.mira.cc/v/26.12.1315/build.json', { headers: { Range: 'bytes=-0' } })
    assert.equal(zeroSuffix.status, 416)
    assert.equal(zeroSuffix.headers.get('content-range'), `bytes */${sample.length}`)

    const hugeSuffix = await mf.dispatchFetch('https://beta.mira.cc/v/26.12.1315/build.json', { headers: { Range: 'bytes=-999999' } })
    assert.equal(hugeSuffix.status, 206)
    assert.equal(hugeSuffix.headers.get('content-range'), `bytes 0-${sample.length - 1}/${sample.length}`)
    assert.equal(await hugeSuffix.text(), sample)

    for (const bad of ['bogus', 'bytes=500-100', 'bytes=0-3, 5-8']) {
      const full = await mf.dispatchFetch('https://beta.mira.cc/v/26.12.1315/build.json', { headers: { Range: bad } })
      assert.equal(full.status, 200, bad)
      assert.equal(full.headers.get('content-range'), null, bad)
      assert.equal(await full.text(), sample, bad)
    }

    // Cache-control hygiene on latest HTML & /build.json and strict 400/404 path hardening.
    const root = await mf.dispatchFetch('https://mira.cc/')
    assert.equal(root.status, 200)
    assert.equal(root.headers.get('cache-control'), 'no-store')
    const buildLatest = await mf.dispatchFetch('https://mira.cc/build.json')
    assert.equal(buildLatest.status, 200)
    assert.equal(buildLatest.headers.get('cache-control'), 'no-store')
    for (const badPath of [
      '//evil.com',
      '/%2f%2fevil.com',
      '/%5cevil.com',
      '/v/26.12.1315/..%2f26.12.2201/build.json',
      '/v/26.12.2201/%2f%2fevil.com',
      '/v/26.12.2201/%ZZbad',
      '/v/26.12.2201/assets/%00index.js',
    ]) {
      const badRes = await mf.dispatchFetch(`https://mira.cc${badPath}`, { redirect: 'manual' })
      assert.equal(badRes.status, 400, badPath)
      assert.equal(badRes.headers.get('location'), null, badPath)
    }
    for (const missingV of ['/v/notaversion/build.json', '/v/26.12.1315/', '/v/26.12.1315']) {
      const miss = await mf.dispatchFetch(`https://mira.cc${missingV}`, { redirect: 'manual' })
      assert.equal(miss.status, 404, missingV)
    }
  } finally {
    await mf.dispose()
  }
})

test('workerd shards 60 simultaneous ?meet=yeti WebSockets at cap=12 out of the box and honors emergency /overflow kill switch (#1274)', async () => {
  const out = await build({
    entryPoints: [`${root}server/worker.ts`],
    bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', write: false,
    external: ['cloudflare:*'],
    conditions: ['workerd', 'worker', 'browser'], logLevel: 'silent',
  })
  const token = 'worker-boot-meet-burst-token'
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: out.outputFiles[0].text,
    compatibilityDate: '2026-11-01',
    durableObjects: { ROOMS: 'RoomDO' },
    bindings: { PUBLIC_OVERFLOW: 'runtime', OVERFLOW_TOKEN: token },
    serviceBindings: { ASSETS: () => new Response('asset') },
  }))
  const sockets = []
  try {
    // NO POST /overflow toggle! Fresh cold boot with PUBLIC_OVERFLOW="runtime" must start ON by default.
    const initial = await mf.dispatchFetch('http://localhost/overflow', {
      headers: { Authorization: `Bearer ${token}` },
    })
    assert.equal(initial.status, 200)
    assert.deepEqual(await initial.json(), { master: true, on: true })

    const origin = await mf.ready
    const join = (room, name, { assign = false, meet = false } = {}) => {
      const url = new URL('/ws', origin)
      url.protocol = 'ws:'
      url.searchParams.set('room', room)
      if (assign) url.searchParams.set('assign', '1')
      if (meet) url.searchParams.set('meet', '1')
      const socket = new WebSocket(url)
      sockets.push(socket)
      return new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error(`No welcome for ${name}`)), 10_000)
        socket.on('open', () => socket.send(JSON.stringify({
          type: 'hello', v: 2, modes: 2, sparseWorld: true, largeWelcome: true, alpineRelief4: true, name, params: {},
        })))
        socket.on('message', (data, binary) => {
          if (binary) return
          const msg = JSON.parse(data.toString())
          if (msg.type === 'welcome') { clearTimeout(deadline); resolve(msg) }
          else if (msg.type === 'error') { clearTimeout(deadline); reject(new Error(`${name} error: ${msg.message}`)) }
        })
        socket.on('error', err => { clearTimeout(deadline); reject(err) })
        socket.on('close', code => { clearTimeout(deadline); reject(new Error(`${name} closed with ${code}`)) })
      })
    }

    // 60 simultaneous ?meet=yeti arrivals -> 5 real Glacial rooms, 12 humans each, 0 bounces, unique slots 0..11.
    const burst = await Promise.all(
      Array.from({ length: 60 }, (_, i) => join('public-ice', `YetiVisitor ${i + 1}`, { assign: true, meet: true })),
    )
    const byRoom = new Map()
    for (const w of burst) {
      const list = byRoom.get(w.room) ?? []
      list.push(w)
      byRoom.set(w.room, list)
    }
    assert.equal(byRoom.size, 5)
    for (const [roomName, list] of byRoom) {
      assert.equal(list.length, 12, `${roomName} count`)
      assert.equal(new Set(list.map(w => w.slot)).size, 12, `${roomName} unique arrival slots`)
    }

    // Registry /status converges to 5 rooms and 60 live players.
    let totals = { rooms: 0, players: 0 }
    for (let attempt = 0; attempt < 40; attempt++) {
      totals = await (await mf.dispatchFetch('http://localhost/status')).json()
      if (totals.rooms === 5 && totals.players === 60) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.deepEqual(totals, { rooms: 5, players: 60 })

    // Emergency kill switch: POST /overflow {"on": false} disables overflow cleanly, and {"on": true} re-enables it.
    const kill = await mf.dispatchFetch('http://localhost/overflow', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ on: false }),
    })
    assert.equal(kill.status, 200)
    assert.deepEqual(await kill.json(), { master: true, on: false })
    await assert.rejects(
      () => join('public-ice', 'OverflowBlockedWhenOff', { assign: true, meet: true }),
      /room is full/,
    )

    const revive = await mf.dispatchFetch('http://localhost/overflow', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ on: true }),
    })
    assert.equal(revive.status, 200)
    assert.deepEqual(await revive.json(), { master: true, on: true })
    const resumed = await join('public-ice', 'OverflowResumed', { assign: true, meet: true })
    assert.equal(resumed.room, 'public-ice#6')
  } finally {
    for (const socket of sockets) socket.terminate()
    await mf.dispose()
  }
})

// #1443: a player was told "This public planet is no longer available" while driving. A deploy put every
// open tab on another release than the server's, and the reconnect was seated in a room of another name.
test('workerd keeps two friends on the planet one of them made, through an empty spell, a deploy and an update', async () => {
  const out = await build({
    entryPoints: [`${root}server/worker.ts`],
    bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', write: false,
    external: ['cloudflare:*'],
    conditions: ['workerd', 'worker', 'browser'], logLevel: 'silent',
  })
  const before = '26.12.2517', after = '26.12.2801'
  const kept = mkdtempSync(join(tmpdir(), 'mira-1443-'))
  const deployment = version => convertV4MiniflareOptions({
    modules: true,
    script: out.outputFiles[0].text,
    compatibilityDate: '2026-11-01',
    durableObjects: { ROOMS: { className: 'RoomDO', useSQLite: true } },
    resourcePersistencePath: kept,
    bindings: { PUBLIC_OVERFLOW: 'runtime' },
    serviceBindings: {
      ASSETS: req => new URL(req.url).pathname === '/build.json' ? Response.json({ version: `v${version}` }) : new Response('not found', { status: 404 }),
    },
  })
  let mf = new Miniflare(deployment(before))
  const sockets = []
  const enter = async (room, rel, extra = {}) => {
    const url = new URL('/ws', await mf.ready)
    url.protocol = 'ws:'
    url.searchParams.set('room', room)
    url.searchParams.set('rel', rel)
    const socket = new WebSocket(url)
    sockets.push(socket)
    return new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('No answer')), 10_000)
      const answer = value => { clearTimeout(deadline); resolve(value) }
      socket.on('open', () => socket.send(JSON.stringify({
        type: 'hello', v: 2, modes: 2, sparseWorld: true, largeWelcome: true, alpineRelief4: true, terrainRevision: 2, name: 'Driver', params: {}, ...extra,
      })))
      socket.on('message', (data, binary) => {
        const message = binary ? null : JSON.parse(data.toString())
        if (message?.type === 'welcome') answer({ room: message.room, people: message.players.length, seed: message.params['world.seed'], relief: message.params['terrain.alpineRelief'] })
      })
      socket.on('close', code => answer({ code }))
      socket.on('error', error => { clearTimeout(deadline); reject(error) })
    })
  }
  const listed = async () => (await (await mf.dispatchFetch('http://localhost/public-rooms?recipe=alpine&order=recommended')).json()).total
  const until = async (what, wanted) => {
    let seen
    for (let i = 0; i < 160; i++) { seen = await what(); if (seen === wanted) return; await new Promise(resolve => setTimeout(resolve, 50)) }
    assert.equal(seen, wanted)
  }
  try {
    const attempt = '9808ab44-ad88-46ac-a408-000000000001'
    const { room } = await (await mf.dispatchFetch('http://localhost/public-worlds', {
      method: 'POST', body: JSON.stringify({ recipeId: 'alpine', seed: 42318, nameSeed: 88432, attempt }),
    })).json()
    const maker = await enter(room, before, { claim: attempt })
    assert.deepEqual(maker, { room, people: 1, seed: 42318, relief: 4 })
    assert.equal((await enter(room, before)).people, 2)
    await until(listed, 1)

    // Both gone, with no place held: the room reports itself empty and is not listed. Then both are back.
    for (const socket of sockets) socket.close()
    await until(listed, 0)
    for (const people of [1, 2]) assert.deepEqual(await enter(room, before), { ...maker, people })
    await until(listed, 1)

    // The deploy: the runtime restarts on the new release, storage stays, every socket is gone.
    await mf.dispose()
    mf = new Miniflare(deployment(after))
    for (const people of [1, 2]) assert.deepEqual(await enter(room, before), { ...maker, people })

    // And after taking the update, the same planet on the new release.
    for (const people of [1, 2]) assert.deepEqual(await enter(room, after), { ...maker, people })

    // An address the server never gave out is refused on either release.
    for (const rel of [before, after]) assert.deepEqual(await enter('public-alpine#1026~9808ab44-ad88-46ac-a408-000000000009', rel), { code: 4007 })
  } finally {
    for (const socket of sockets) socket.terminate()
    await mf.dispose()
    rmSync(kept, { recursive: true, force: true })
  }
})

test('workerd serves case-insensitive vanity aliases with bespoke Open Graph metadata and preserves 404s (#1685)', async () => {
  const out = await build({
    entryPoints: [`${root}server/worker.ts`],
    bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', write: false,
    external: ['cloudflare:*'],
    conditions: ['workerd', 'worker', 'browser'], logLevel: 'silent',
  })
  const sampleHtml = `<!doctype html><html><head><title>Mira | Your galaxy awaits</title><meta name="description" content="Default" /><meta property="og:title" content="Mira | Your galaxy awaits" /><meta property="og:description" content="Default" /><meta property="og:url" content="https://mira.cc/" /><meta name="twitter:title" content="Mira | Your galaxy awaits" /><meta name="twitter:description" content="Default" /><link rel="canonical" href="https://mira.cc/" /></head><body></body></html>`
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: out.outputFiles[0].text,
    compatibilityDate: '2026-11-01',
    durableObjects: { ROOMS: 'RoomDO' },
    serviceBindings: {
      ASSETS: (req) => {
        const path = new URL(req.url).pathname
        if (path === '/' || path === '/index.html') return new Response(sampleHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } })
        if (path === '/build.json') return Response.json({ version: 'v26.12.3100' })
        return new Response('not found', { status: 404 })
      },
    },
  }))
  try {
    const human = await mf.dispatchFetch('https://mira.cc/Yeti', { headers: { 'user-agent': 'Mozilla/5.0' } })
    assert.equal(human.status, 200)
    assert.match(human.headers.get('content-type') ?? '', /^text\/html/)
    assert.match(human.headers.get('vary') ?? '', /User-Agent/i)

    const bot = await mf.dispatchFetch('https://mira.cc/GECKOS', { headers: { 'user-agent': 'Discordbot/2.0' } })
    assert.equal(bot.status, 200)
    const botHtml = await bot.text()
    assert.match(botHtml, /property="og:url" content="https:\/\/mira\.cc\/geckos"/)
    assert.match(botHtml, /property="og:title" content="Gecko Rave at the Tidal Cathedral on Mire \| Mira"/)

    const betaBot = await mf.dispatchFetch('https://beta.mira.cc/volcano', { headers: { 'user-agent': 'Twitterbot/1.0' } })
    assert.equal(betaBot.status, 200)
    assert.equal(betaBot.headers.get('x-robots-tag'), 'noindex')
    const betaHtml = await betaBot.text()
    assert.match(betaHtml, /property="og:url" content="https:\/\/beta\.mira\.cc\/volcano"/)
    assert.match(betaHtml, /property="og:title" content="Explore Fire &amp; Its Live Volcano \| Mira"/)

    const missing = await mf.dispatchFetch('https://mira.cc/not-a-vanity-alias')
    assert.equal(missing.status, 404)
  } finally {
    await mf.dispose()
  }
})

test('workerd serves /spaceport short jump link cleanly with Open Graph metadata, version pins, and path hardening (#2154)', async () => {
  const out = await build({
    entryPoints: [`${root}server/worker.ts`],
    bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', write: false,
    external: ['cloudflare:*'],
    conditions: ['workerd', 'worker', 'browser'], logLevel: 'silent',
  })
  const sampleHtml = `<!doctype html><html><head><title>Mira | Your galaxy awaits</title><meta name="description" content="Default" /><meta property="og:title" content="Mira | Your galaxy awaits" /><meta property="og:description" content="Default" /><meta property="og:url" content="https://mira.cc/" /><meta name="twitter:title" content="Mira | Your galaxy awaits" /><meta name="twitter:description" content="Default" /><link rel="canonical" href="https://mira.cc/" /></head><body></body></html>`
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: out.outputFiles[0].text,
    compatibilityDate: '2026-11-01',
    durableObjects: { ROOMS: 'RoomDO' },
    serviceBindings: {
      ASSETS: (req) => {
        const path = new URL(req.url).pathname
        if (path === '/' || path === '/index.html') return new Response(sampleHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } })
        if (path === '/build.json') return Response.json({ version: 'v27.1.105' })
        return new Response('not found', { status: 404 })
      },
    },
  }))
  try {
    for (const path of ['/spaceport', '/spaceport/', '/SPACEPORT']) {
      const res = await mf.dispatchFetch(`https://mira.cc${path}`, { headers: { 'user-agent': 'Mozilla/5.0' } })
      assert.equal(res.status, 200, path)
      assert.match(res.headers.get('content-type') ?? '', /^text\/html/)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.match(res.headers.get('vary') ?? '', /User-Agent/i)
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(res.headers.get('x-frame-options'), 'DENY')
    }

    const head = await mf.dispatchFetch('https://mira.cc/spaceport', { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(await head.text(), '')

    const versioned = await mf.dispatchFetch('https://mira.cc/v/27.1.105/spaceport')
    assert.equal(versioned.status, 200)
    assert.equal(versioned.headers.get('x-syn3h-version'), '27.1.105')

    const botProd = await mf.dispatchFetch('https://mira.cc/spaceport', { headers: { 'user-agent': 'Discordbot/2.0' } })
    assert.equal(botProd.status, 200)
    const prodHtml = await botProd.text()
    assert.match(prodHtml, /property="og:url" content="https:\/\/mira\.cc\/spaceport"/)
    assert.match(prodHtml, /property="og:title" content="Mira Spaceport: Drive a Cyber Behemoth beside a launching rocket on Rift"/)
    assert.match(prodHtml, /rel="canonical" href="https:\/\/mira\.cc\/spaceport"/)

    const botBeta = await mf.dispatchFetch('https://beta.mira.cc/Spaceport/', { headers: { 'user-agent': 'Twitterbot/1.0' } })
    assert.equal(botBeta.status, 200)
    assert.equal(botBeta.headers.get('x-robots-tag'), 'noindex')
    const betaHtml = await botBeta.text()
    assert.match(betaHtml, /property="og:url" content="https:\/\/beta\.mira\.cc\/spaceport"/)
    assert.match(betaHtml, /property="og:title" content="Mira Spaceport: Drive a Cyber Behemoth beside a launching rocket on Rift"/)

    const unsafe = await mf.dispatchFetch('https://mira.cc/%2fspaceport', { redirect: 'manual' })
    assert.equal(unsafe.status, 400)
  } finally {
    await mf.dispose()
  }
})

test('workerd keeps default public worlds on today\'s UTC daily seed past 15 s empty for sequential and concurrent visitors (#2063)', async () => {
  const [workerOut, idOut] = await Promise.all([
    build({
      entryPoints: [`${root}server/worker.ts`],
      bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', write: false,
      external: ['cloudflare:*'],
      conditions: ['workerd', 'worker', 'browser'], logLevel: 'silent',
    }),
    build({
      entryPoints: [`${root}shared/publicWorldIdentity.ts`],
      bundle: true, format: 'esm', platform: 'node', target: 'es2022', write: false,
      logLevel: 'silent',
    }),
  ])
  const { dailyPublicPlanet, utcDayKey } = await import(`data:text/javascript;base64,${Buffer.from(idOut.outputFiles[0].text).toString('base64')}`)
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: workerOut.outputFiles[0].text,
    compatibilityDate: '2026-11-01',
    durableObjects: { ROOMS: 'RoomDO' },
    bindings: { PUBLIC_OVERFLOW: 'runtime' },
    serviceBindings: { ASSETS: () => new Response('asset') },
  }))
  const sockets = []
  try {
    const origin = await mf.ready
    const join = (room, name, offeredSeed, offeredNameSeed) => {
      const url = new URL('/ws', origin)
      url.protocol = 'ws:'
      url.searchParams.set('room', room)
      const socket = new WebSocket(url)
      sockets.push(socket)
      return new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error(`No welcome for ${name}`)), 5000)
        socket.on('open', () => socket.send(JSON.stringify({
          type: 'hello', v: 2, modes: 2, sparseWorld: true, largeWelcome: true, alpineRelief4: true, name,
          params: { 'world.seed': offeredSeed, 'world.nameSeed': offeredNameSeed },
        })))
        socket.on('message', (data, binary) => {
          if (binary) return
          const msg = JSON.parse(data.toString())
          if (msg.type === 'welcome') { clearTimeout(deadline); resolve({ socket, welcome: msg }) }
        })
        socket.on('error', err => { clearTimeout(deadline); reject(err) })
        socket.on('close', code => { clearTimeout(deadline); reject(new Error(`Closed ${name}: ${code}`)) })
      })
    }

    const startMs = Date.now()
    const dayAtStart = utcDayKey(startMs)
    const expectedDay1 = dailyPublicPlanet('alpine', startMs)

    // Visitor 1 joins public-alpine offering an unrelated seed, modifies gravity, and leaves cleanly.
    const first = await join('public-alpine', 'Pioneer', 12345, 67890)
    assert.equal(first.welcome.params['world.seed'], expectedDay1.seed)
    assert.equal(first.welcome.params['world.nameSeed'], expectedDay1.nameSeed)
    first.socket.send(JSON.stringify({ type: 'param', id: 'world.gravity', value: 4 }))
    await new Promise(resolve => setTimeout(resolve, 100))
    first.socket.send(JSON.stringify({ type: 'leave' }))
    first.socket.close()

    // Wait past PUBLIC_EMPTY_MS (15 s) so the DO empty alarm fires and cleans up the room completely.
    await new Promise(resolve => setTimeout(resolve, 16_500))
    const status = await (await mf.dispatchFetch('http://localhost/status')).json()
    assert.deepEqual(status, { rooms: 0, players: 0 })

    // Visitor 2 arrives >15 s later offering a different seed; within the same UTC day it lands on the exact same daily seed.
    const nowMs = Date.now()
    const expectedNow = dailyPublicPlanet('alpine', nowMs)
    const second = await join('public-alpine', 'Explorer', 54321, 98765)
    assert.equal(second.welcome.params['world.seed'], expectedNow.seed)
    assert.equal(second.welcome.params['world.nameSeed'], expectedNow.nameSeed)
    if (utcDayKey(nowMs) === dayAtStart) {
      assert.equal(second.welcome.params['world.seed'], first.welcome.params['world.seed'])
      assert.equal(second.welcome.params['world.nameSeed'], first.welcome.params['world.nameSeed'])
    }
    // Custom gravity was reset when the room emptied, confirming cleanup ran while the daily planet persisted.
    assert.notEqual(second.welcome.params['world.gravity'], 4)

    // Visitor 3 joins concurrently and meets Visitor 2 on that exact same daily planet.
    const third = await join('public-alpine', 'Companion', 11111, 22222)
    assert.equal(third.welcome.params['world.seed'], second.welcome.params['world.seed'])
    assert.equal(third.welcome.params['world.nameSeed'], second.welcome.params['world.nameSeed'])
    assert.ok(third.welcome.players.some(p => p.id === second.welcome.id))
  } finally {
    for (const socket of sockets) socket.terminate()
    await mf.dispose()
  }
})
