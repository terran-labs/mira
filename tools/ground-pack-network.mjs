/**
 * What a player's browser downloads for biome ground packs (#926), from the server's own log of a
 * production build. Run by hand for a change to the packs or their caching; not a release gate.
 *
 *   node tools/ground-pack-network.mjs <snapshot> [--out=report.json]
 *     [--worlds=archipelago,badlands] [--other=alpine] [--entries=volcanic,volcanic@8,volcanic@0.5]
 *     [--phone]   a phone's page, which takes the small files
 *
 * <snapshot> is a frozen build (dist, server, shared, src, node_modules), served with the Worker's
 * cache headers by tools/serve-stable.mjs. One browser profile, no request interception (that would
 * turn the browser's cache off):
 *
 *   a link that opens the lobby with the first world chosen;
 *   one session: lobby, each of --worlds in turn, the first world again;
 *   then fresh pages: straight into --other, and straight into the first world;
 *   then each of --entries in a new profile: the lobby, and the dive into that world, over a line of
 *   so many Mbit/s from the tap on (all there is, without a number).
 *
 * The session is a player's own: the public lobby, not a named room, which may refuse to change
 * worlds. A world the lobby still refuses is opened on a fresh page instead, and the log says so.
 *
 * Expected: the lobby asks for no pack and not for the decoder that unpacks them, a world asks for its own pack and no other (none when it
 * has none), no return visit asks the server for one, and late photographs reach full strength
 * without changing the ground shader in view. Even a slow line holds the cover at
 * most a second after its world is ready (ENTRY_WAIT_MS, pbrTerrainPacks.ts). Exits 1 when any of those is not so.
 */
import { writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { serveStable } from './serve-stable.mjs'

const [dir, ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
if (!dir) { console.error('Usage: node tools/ground-pack-network.mjs <snapshot> [--out=report.json] [--worlds=a,b] [--other=c]'); process.exit(2) }
const phone = flags.includes('--phone')
const worlds = flag('worlds', 'archipelago,badlands').split(','), other = flag('other', 'alpine')
const entries = flag('entries', '').split(',').filter(Boolean).map(e => { const [world, mbit] = e.split('@'); return { world, mbit: mbit ? Number(mbit) : null } })
/** A fresh page's world code. A bare Alpine code is the landform from before the granite one, which has no pack. */
const codeOf = world => `${world}.7${world === 'alpine' ? '~terrain.alpineRevision=2' : ''}`
/** The pack each world owns, or null for a world on generated ground. Matches pbrTerrainPackRegistry.ts. */
const PACK_OF = { archipelago: 'tropic', alpine: 'alpine', swamp: 'mire', ares: 'mars', volcanic: 'volcanic', desert: 'desert' }
setTimeout(() => { console.log('ground-pack-network: deadline reached, giving up'); process.exit(2) }, 16 * 60 * 1000).unref()

const app = await serveStable({ dir, port: 0 })
const base = `http://127.0.0.1:${app.server.address().port}/`
/** Every pack request that reached the server, with the step it arrived in. On a slow line one may still be on its way when its step ends. */
const served = []
/** The steps in which the decoder was asked for. */
const decoder = []
let step = 'lobby'
app.server.on('request', (req, res) => {
  const { pathname } = new URL(req.url, base)
  if (pathname.includes('basis_transcoder')) decoder.push(step)
  if (!pathname.endsWith('.ktx2')) return
  const row = { step, pathname, status: null, bytes: 0, cacheControl: null, sent: false }, head = res.writeHead
  served.push(row)
  // Headers given to writeHead cannot be read back from the response.
  res.writeHead = function (status, headers) {
    Object.assign(row, { status, bytes: Number(headers?.['Content-Length'] ?? 0), cacheControl: headers?.['Cache-Control'] ?? null })
    return head.apply(this, arguments)
  }
  res.on('finish', () => { row.sent = true })
})

const steps = []
const VIEW = phone
  ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' }
  : { viewport: { width: 1280, height: 720 } }
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  const context = await browser.newContext(VIEW)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => { errors.push(e.message) })
  /** The browser's own view: which pack responses came from its cache. */
  const watch = async (target) => {
    const cdp = await context.newCDPSession(target)
    const seen = [], byId = new Map()
    await cdp.send('Network.enable')
    cdp.on('Network.responseReceived', ({ requestId, response }) => {
      if (!new URL(response.url).pathname.endsWith('.ktx2')) return
      const row = { step, path: new URL(response.url).pathname, status: response.status, fromDiskCache: Boolean(response.fromDiskCache), wireBytes: null }
      byId.set(requestId, row); seen.push(row)
    })
    cdp.on('Network.requestServedFromCache', ({ requestId }) => { const row = byId.get(requestId); if (row) row.fromMemoryCache = true })
    cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength }) => { const row = byId.get(requestId); if (row) row.wireBytes = encodedDataLength })
    return seen
  }
  const inBrowser = await watch(page)
  /** Wait for something in the page; a timeout names the step and what the game was doing instead of a bare stack. */
  const until = async (what, fn, arg, timeout) => {
    await page.waitForFunction(fn, arg, { timeout }).catch(async (e) => {
      const state = await page.evaluate(() => {
        const s = window.mira?.shell
        return { playing: s?.playing, dropping: s?.dropping, galaxyLive: Boolean(s?.galaxy?.live), opening: Boolean(s?.galaxy?.opening), world: window.mira?.planets?.currentPlanet().id, boot: document.documentElement.dataset.boot, notice: document.querySelector('[role="status"]')?.textContent?.slice(0, 160) }
      }).catch(() => 'the page did not answer')
      console.log(`PACK NETWORK stopped at "${step}", waiting ${timeout / 1000} s for ${what}: ${JSON.stringify(state)}, page errors: ${errors.join(' | ') || 'none'}`)
      throw e
    })
  }
  const finish = async (target, name, world) => {
    const expected = PACK_OF[world] ?? null
    if (expected) {
      await target.waitForFunction(id => { const s = window.__miraPbrRocksStats; return s?.packId === id && (s.ready || s.failed) }, expected, { timeout: 60000 })
        .catch(() => console.log(`PACK NETWORK ${name}: ${expected} neither loaded nor failed in 60 s`))
    }
    // Long enough for a stray request for another world's pack to show itself.
    await target.waitForTimeout(5000)
    const stats = await target.evaluate(() => window.__miraPbrRocksStats ?? null)
    steps.push({ name, world, expected, pack: expected && stats ? { id: stats.packId, tier: stats.tier, ready: stats.ready && stats.packId === expected, bytes: stats.wireBytes, fetchMs: stats.fetchMs, transcodeMs: stats.transcodeMs } : null })
  }

  for (const [name, address] of [['a link to the lobby with a world chosen', `?planet=${worlds[0]}&daydream=0`], ['lobby', '?daydream=0']]) {
    step = name
    await page.goto(base + address, { waitUntil: 'load', timeout: 120000 })
    await until('the lobby', () => window.mira?.terrain && window.mira.shell?.galaxy?.live && document.documentElement.dataset.boot !== 'loading', null, 180000)
    await page.waitForTimeout(5000)
    steps.push({ name, world: null, expected: null, pack: null })
  }

  const visits = [...worlds.map(world => ({ world, name: `${world}, first visit` })), { world: worlds[0], name: `${worlds[0]}, second visit` }]
  const straightIn = async (name, world) => {
    await page.goto(`${base}?world=${codeOf(world)}&autoplay=1&daydream=0&room=packs926-${world}-${process.pid}`, { waitUntil: 'load', timeout: 120000 })
    await until(`${world} to be in play`, () => window.mira?.shell?.playing && !window.mira.shell.dropping, null, 180000)
    await finish(page, name, world)
  }
  let refused = false
  for (const { world, name } of visits) {
    step = name
    if (refused) { await straightIn(name, world); continue }
    // The call the Enter World button makes, with the flight down to the planet.
    await until('the galaxy to settle', () => { const g = window.mira.shell.galaxy; return g?.live && !g.opening && !window.mira.shell.dropping }, null, 60000)
    // Until the room has answered, the lobby refuses to leave its current world, so a refused tap is made again.
    let left = false
    for (let tap = 0; tap < 3 && !left; tap++) {
      await page.evaluate(id => { window.mira.shell.tapWorld(id) }, world)
      left = await page.waitForFunction(() => window.mira.shell.dropping || window.mira.shell.playing, null, { timeout: 5000 }).then(() => true, () => false)
    }
    if (!left) {
      const said = await page.evaluate(() => [...document.querySelectorAll('[role="status"], [role="alert"], [aria-live]')].map(e => e.textContent.trim()).filter(Boolean).join(' | ').slice(0, 300))
      console.log(`PACK NETWORK ${name}: the lobby refused three taps and said "${said}"; opening each world on a fresh page from here`)
      refused = true
      await straightIn(name, world)
      continue
    }
    await until(`${world} to be in play`, id => window.mira.shell.playing && !window.mira.shell.dropping && window.mira.planets.currentPlanet().id === id, world, 120000)
    await finish(page, name, world)
    await page.evaluate(() => { window.mira.shell.askExit(); window.mira.shell.answerExit(true) })
    await until('the return to the lobby', () => !window.mira.shell.dropping && !window.mira.shell.playing, null, 60000)
    await page.waitForTimeout(3000)
  }

  for (const [world, name] of [[other, `${other}, fresh page, first visit`], [worlds[0], `${worlds[0]}, fresh page, return visit`]]) {
    step = name
    await straightIn(name, world)
  }

  const problems = [], dives = []
  for (const { world, mbit } of entries) {
    step = `${world}, one entry ${mbit ? `at ${mbit} Mbit/s` : 'at full speed'}`
    const name = step, fresh = await browser.newContext(VIEW)
    try {
      const p = await fresh.newPage()
      p.on('pageerror', e => { errors.push(e.message) })
      await p.goto(`${base}?daydream=0`, { waitUntil: 'load', timeout: 120000 })
      await p.waitForFunction(() => window.mira?.terrain && window.mira.shell.galaxy?.live && !window.mira.shell.galaxy.opening && document.documentElement.dataset.boot !== 'loading', null, { timeout: 180000 })
      if (mbit) {
        const line = await fresh.newCDPSession(p)
        await line.send('Network.enable')
        await line.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: mbit * 125000, uploadThroughput: mbit * 125000 })
      }
      // Every frame from the tap on: when the pack was ready, when the cover began to lift, and whether the shader changes.
      await p.evaluate(() => {
        const log = window.__entryLog = { tap: performance.now(), ready: null, lift: null, changes: [] }
        let key = null
        const look = () => {
          const shell = window.mira.shell, state = window.__miraTerrainPbrState?.(), now = performance.now() - log.tap
          if (log.ready === null && state?.stats?.ready) log.ready = now
          if (log.lift === null && (shell.overlay.style.opacity === '0' || !shell.menuVisible)) log.lift = now
          const terrain = window.mira.terrain
          const next = (terrain.clip?.look ?? terrain.look).material.customProgramCacheKey()
          if (key !== null && key !== next) log.changes.push(now)
          key = next
          log.blend = state?.blend
          requestAnimationFrame(look)
        }
        look()
      })
      for (let tap = 0, left = false; tap < 6 && !left; tap++) {
        await p.evaluate(id => { window.mira.shell.tapWorld(id) }, world)
        left = await p.waitForFunction(() => window.mira.shell.dropping || window.mira.shell.playing, null, { timeout: 5000 }).then(() => true, () => false)
      }
      await p.waitForFunction(id => window.mira.shell.playing && !window.mira.shell.dropping && window.mira.planets.currentPlanet().id === id, world, { timeout: 240000 })
      // Long enough for a late pack to land: the file at this speed, and ten seconds.
      await p.waitForTimeout(10000 + (mbit ? 1.4 * 8000 / mbit : 0))
      const log = await p.evaluate(() => ({ ...window.__entryLog, stats: window.__miraPbrRocksStats ?? null, waited: window.miraStartup?.entrySteps?.find(s => s.name === 'ground files')?.ms ?? null }))
      const asked = served.filter(r => r.step === name), after = log.changes.filter(t => log.lift === null || t > log.lift)
      const s = ms => `${(ms / 1000).toFixed(1)} s`
      dives.push({ name, ...log, asked })
      console.log(`PACK ENTRY ${name}: ${asked.length} requests${asked.some(r => !r.sent) ? ' (still on its way)' : ''}, cover lifted ${log.lift === null ? 'never' : s(log.lift)} after the tap, ${log.ready === null ? 'pack not shown on this visit' : `pack ready at ${s(log.ready)}`}, waited ${log.waited === null ? 'an unknown time' : s(log.waited)} for it with all else ready, ground changed ${after.length} times in view${log.stats ? `; file ${s(log.stats.fetchMs)}, unpacking ${s(log.stats.transcodeMs)}` : ''}`)
      if (asked.length !== 1) problems.push(`${name}: ${asked.length} pack requests, expected 1`)
      if (log.lift === null) problems.push(`${name}: the cover never lifted`)
      if (after.length) problems.push(`${name}: the ground changed ${after.length} times after the cover began to lift`)
      // The limit is one second; the other is for a busy machine.
      if (log.waited === null || log.waited > 2000) problems.push(`${name}: the cover waited ${log.waited === null ? 'an unknown time' : s(log.waited)} for the pack with all else ready, expected 1 s at most`)
      if (log.ready === null || log.blend !== 1) problems.push(`${name}: the pack never reached full strength`)
    } catch (error) { problems.push(`${name}: ${String(error).split('\n')[0]}`) } finally { await fresh.close() }
  }

  for (const s of steps) {
    const first = s.name.endsWith('first visit')
    s.served = served.filter(r => r.step === s.name).map(({ step: _, ...r }) => r)
    s.browser = inBrowser.filter(r => r.step === s.name).map(({ step: _, ...r }) => r)
    const own = s.served.filter(r => s.expected && r.pathname.split('/').pop().startsWith(`${s.expected}-`))
    if (s.served.length !== own.length) problems.push(`${s.name}: asked for a pack that is not this world's`)
    if (first && s.expected && own.length !== 1) problems.push(`${s.name}: ${own.length} requests for its own pack, expected 1`)
    if (!first && s.served.length) problems.push(`${s.name}: ${s.served.length} pack requests reached the server, expected 0`)
    if (s.expected && !s.pack?.ready) problems.push(`${s.name}: the pack did not load`)
    if (!s.world && decoder.includes(s.name)) problems.push(`${s.name}: asked for the decoder`)
    const total = s.served.reduce((n, r) => n + r.bytes, 0)
    console.log(`PACK NETWORK ${s.name}: ${s.served.length} requests reached the server, ${total} bytes${s.served.map(r => `, ${r.pathname} (${r.cacheControl})`).join('')}${s.browser.length ? `; browser saw ${s.browser.map(r => `${r.path.split('/').pop()} ${r.fromDiskCache || r.fromMemoryCache ? 'from its cache' : 'from the network'}`).join(', ')}` : ''}`)
  }
  if (errors.length) console.log(`page errors: ${errors.slice(0, 5).join(' | ')}`)
  if (flag('out', null)) await writeFile(flag('out', ''), JSON.stringify({ worlds, steps, dives, problems, errors }, null, 1))
  for (const p of problems) console.log(`PACK NETWORK problem: ${p}`)
  console.log(`PACK NETWORK ${problems.length ? 'FAIL' : 'PASS'}: ${steps.length + dives.length} steps, ${served.length} pack downloads in all`)
  process.exitCode = problems.length ? 1 : 0
} finally {
  await browser.close()
  await app.close()
}
