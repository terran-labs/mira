// A real drive of #1008: New World for Me with the room service away, then back.
//
//   node tools/new-world-room-away.mjs <folder for frames> [desktop|phone] [--built <dist>] [--all-away] [--biome <id>] [--vehicle <kind>] [--switch <kind>] [--hang] [--gfx <level>]
//
// --built serves a production build instead of the dev server: the only one to time an entry on.
// --all-away stops the page's own server too once the card is open, so nothing answers: every
// request the page still makes is listed, and the run ends in the world, alone. --switch changes to a
// truck there, whose body cannot be fetched. When everything is back, each missing piece must arrive.
// --hang (with --built): the away room service takes the call and never answers, instead of refusing.
// Name one size to run it alone: the two share nothing and can run side by side.
//
// It starts its own dev server with no room service behind it, opens a biome card, presses New
// World for Me and requires a playable world. Then it starts the room service and requires the
// same page, the same world and the same vehicle place to end up in a public room. Desktop and
// phone sizes. Frames of the card and of each line the player is shown go in the folder.
// A report, not a release gate: run it when the open or join path changes.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer as createPageServer, request } from 'node:http'
import { connect, createServer } from 'node:net'
import { loadavg, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const out = resolve(process.argv[2] ?? join(tmpdir(), 'mira-1008-frames'))
const flag = name => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1] }
const only = process.argv[3]?.startsWith('--') ? undefined : process.argv[3]
const built = flag('--built'), allAway = process.argv.includes('--all-away')
const gfx = flag('--gfx') ?? '1'
const biome = flag('--biome') ?? 'volcanic', vehicle = flag('--vehicle'), switchTo = flag('--switch'), hang = process.argv.includes('--hang')
assert.ok(!only || only === 'desktop' || only === 'phone', `unknown size: ${only}`)
mkdirSync(out, { recursive: true })
const freePort = () => new Promise((done, fail) => {
  const s = createServer(); s.on('error', fail)
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)) })
})
const sleep = ms => new Promise(done => setTimeout(done, ms))

// Every process this script starts is recorded here and stopped by its own id, nothing else.
const started = new Map()
function start(name, command, argv, env) {
  const log = []
  const child = spawn(command, argv, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', d => log.push(d)); child.stderr.on('data', d => log.push(d))
  started.set(name, { child, log })
  child.on('exit', () => { writeFileSync(join(out, `${only ? `${only}-` : ''}${name}.log`), Buffer.concat(log)) })
  return child
}
async function stop(name) {
  const entry = started.get(name)
  if (!entry) return
  started.delete(name)
  if (entry.child.exitCode !== null) return
  const gone = new Promise(done => entry.child.once('exit', done))
  entry.child.kill('SIGTERM')
  await Promise.race([gone, sleep(5000)])
  if (entry.child.exitCode === null) entry.child.kill('SIGKILL')
}
async function answers(url, ms) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(2000) })).ok) return true } catch { /* not yet */ }
    await sleep(500)
  }
  return false
}

// A production build as the public host serves it: hashed files may be kept, the page may not,
// and the room service's own paths go to it, or fail when it is away.
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', json: 'application/json', wasm: 'application/wasm', svg: 'image/svg+xml', webp: 'image/webp', png: 'image/png' }
let pages
async function serveBuilt(port, roomPort) {
  const dist = resolve(built), sockets = new Set()
  const server = createPageServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    if (/^\/(presence|public-worlds|public-rooms|e)$/.test(path)) {
      const up = request({ host: '127.0.0.1', port: roomPort, path: req.url, method: req.method, headers: req.headers }, back => { res.writeHead(back.statusCode, back.headers); back.pipe(res) })
      up.on('error', () => { if (hang) return; if (!res.headersSent) res.writeHead(502); res.end() })
      req.pipe(up)
      return
    }
    const file = resolve(dist, `.${path === '/' ? '/index.html' : path}`)
    let body
    try { assert.ok(file.startsWith(`${dist}/`)); body = readFileSync(file) } catch { res.writeHead(404).end(); return }
    res.writeHead(200, { 'content-type': TYPES[file.split('.').at(-1)] ?? 'application/octet-stream', 'cache-control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' }).end(body)
  })
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
  server.on('upgrade', (req, socket, head) => {
    const up = connect(roomPort, '127.0.0.1', () => {
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n${req.rawHeaders.reduce((text, part, i) => text + part + (i % 2 ? '\r\n' : ': '), '')}\r\n`)
      up.write(head); up.pipe(socket); socket.pipe(up)
    })
    up.on('error', () => { if (!hang) socket.destroy() }); socket.on('error', () => up.destroy())
  })
  await new Promise(done => server.listen(port, '127.0.0.1', done))
  return { stop: () => new Promise(done => { server.close(done); for (const socket of sockets) socket.destroy() }) }
}

const devPort = String(await freePort()), roomPort = String(await freePort())
const base = `http://127.0.0.1:${devPort}/`
const startRoom = async () => {
  start('room', process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/dev.ts'], { PORT: roomPort, MIRA_CHANNEL: 'beta' })
  assert.ok(await answers(`http://127.0.0.1:${roomPort}/presence`, 60_000), 'the room service started')
}

// src/core/device.ts knows a phone by its user agent, not its size: without this a phone-sized
// page runs the desktop profile.
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`) }
let browser
try {
  // No room service: MIRA_NO_ROOM_SERVER stops the dev server from starting one, and its proxy
  // for the list, the claim and the socket points at a port nothing listens on.
  const startPages = async () => {
    if (pages) return
    if (built) pages = await serveBuilt(Number(devPort), Number(roomPort))
    else {
      start('dev', process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', devPort, '--strictPort'], {
        MIRA_NO_ROOM_SERVER: '1', MIRA_ROOM_PORT: roomPort, MIRA_VITE_CACHE: mkdtempSync(join(tmpdir(), 'mira-1008-vite-')),
      })
      pages = { stop: () => stop('dev') }
    }
    assert.ok(await answers(base, 180_000), 'the page server started')
  }
  browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal', '--ignore-gpu-blocklist'] })

  const views = [
    { name: 'desktop', context: { viewport: { width: 1440, height: 900 } } },
    { name: 'phone', context: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT } },
  ]
  for (const view of views.filter(view => !only || view.name === only)) {
    await stop('room') // each size starts with the room service away
    await startPages()
    const context = await browser.newContext({ ...view.context, reducedMotion: 'reduce' })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(String(error)))
    // Once everything is away: what the page still asked for, and what the game said about it.
    let away = false
    const missed = new Map(), warnings = []
    // What the page downloads, by stage: an idle lobby must not fetch a world's pieces, a card must.
    let stage = 'start'
    const downloads = { start: [], idle: [], card: [], entry: [] }
    page.on('requestfinished', async req => {
      const at = stage, path = new URL(req.url()).pathname
      if (!/\.(js|ts|ktx2|glb|wasm)$/.test(path)) return
      const size = await req.sizes().then(sizes => sizes.responseBodySize, () => 0)
      downloads[at].push([path.split('/').at(-1), size])
    })
    page.on('requestfailed', req => { if (away) { const path = new URL(req.url()).pathname; missed.set(path, (missed.get(path) ?? 0) + 1) } })
    page.on('console', message => { if (away && /warning|error/.test(message.type())) warnings.push(message.text().slice(0, 220)) })
    const press = selector => view.context.hasTouch ? page.locator(selector).first().tap() : page.locator(selector).first().click()
    const frame = (name, options = {}) => page.screenshot({ path: join(out, `${view.name}-${name}.png`), ...options })
    const state = () => page.evaluate(() => {
      const net = window.miraChat?.net, p = window.mira.player?.body.translation()
      return {
        marker: window.__drive1008, origin: performance.timeOrigin, playing: window.mira.shell.playing,
        room: net?.room, connected: net?.connected, seed: window.mira.params.get('world.seed')?.value,
        nameSeed: window.mira.params.get('world.nameSeed')?.value,
        at: p ? [p.x, p.y, p.z] : null, search: location.search,
        notice: (window.__toasts1008 ?? []).join(' | '),
      }
    })

    await page.goto(`${base}?gfx=${gfx}${vehicle ? `&vehicle=${vehicle}` : ''}`, { waitUntil: 'commit' })
    await page.waitForFunction(id => window.mira?.shell && document.querySelector(`.galaxy-label[data-world="${id}"], .galaxy-world-key[data-world="${id}"]`), biome, { timeout: 120_000 })
    await page.evaluate(() => {
      window.__drive1008 = 'same page'
      // Every line the player is shown at the top of the screen, in order.
      const shell = window.mira.shell, toast = shell.toast.bind(shell)
      window.__toasts1008 = []
      shell.toast = (text, ...rest) => { window.__toasts1008.push(text); return toast(text, ...rest) }
    })
    stage = 'idle'
    await sleep(4000)
    stage = 'card'
    // Open the card. The label can be suppressed on a narrow screen; its key twin is always there.
    await page.evaluate(id => {
      const target = document.querySelector(`.galaxy-label[data-world="${id}"]:not(:disabled)`) ?? document.querySelector(`.galaxy-world-key[data-world="${id}"]`)
      target.disabled = false; target.click()
    }, biome)
    await page.waitForSelector('.biome-banner:not([hidden]) .biome-banner-new', { timeout: 30_000 })
    // Long enough for the list request to fail and be retried at least once.
    await page.locator('.biome-banner:not([hidden])').first().screenshot({ path: join(out, `${view.name}-0-card-first-moment.png`) })
    await sleep(4000)
    const card = await page.evaluate(() => {
      const banner = document.querySelector('.biome-banner:not([hidden])')
      const button = banner.querySelector('.biome-banner-new')
      return { text: banner.innerText, disabled: button.disabled, ariaDisabled: button.getAttribute('aria-disabled') }
    })
    await frame('1-card-room-away')
    await page.locator('.biome-banner:not([hidden])').first().screenshot({ path: join(out, `${view.name}-1-card-only.png`) })
    record(`${view.name}: card settles to no line about the list`, !/could not|try again|unavailable|failed|finding public/i.test(card.text), JSON.stringify(card.text.replace(/\s+/g, ' ').slice(0, 160)))
    record(`${view.name}: New World for Me is enabled`, !card.disabled && card.ariaDisabled !== 'true')

    stage = 'entry'
    console.log(`${view.name} downloads, idle lobby:`, JSON.stringify(downloads.idle), 'on opening the card:', JSON.stringify(downloads.card))
    const early = /FireFlora|grove|ktx2|pbrTerrainPack|basis/
    record(`${view.name}: an idle lobby fetches no world's pieces`, !downloads.idle.some(([name]) => early.test(name)))
    if (biome === 'volcanic') record(`${view.name}: opening the card fetches that world's plants`, downloads.card.some(([name]) => /FireFlora/.test(name)))
    record(`${view.name}: opening the card leaves the ground pack alone`, !downloads.card.some(([name]) => /ktx2|pbrTerrainPack|basis/.test(name)))
    if (allAway) {
      away = true
      await pages.stop(); pages = undefined
      assert.ok(!await answers(base, 1000), 'the page server is gone')
    }
    const load = loadavg()[0]
    const pressed = Date.now(), pressedAt = await page.evaluate(() => performance.now())
    await press('.biome-banner:not([hidden]) .biome-banner-new')
    await page.waitForFunction(() => {
      const { shell, game } = window.mira ?? {}
      return shell?.playing && !shell.transitioning && !game.input.suspended && window.mira.player
    }, null, { timeout: 120_000 })
    const alone = await state()
    const seconds = ((Date.now() - pressed) / 1000).toFixed(1)
    const mobile = await page.evaluate(() => window.mira.game.quality.governor.mobile)
    assert.equal(typeof mobile, 'boolean', 'the governor names its profile')
    const profile = mobile ? 'mobile' : 'desktop'
    if (view.context.hasTouch && profile !== 'mobile') throw new Error(`the game runs its ${profile} profile on a phone page`)
    const steps = await page.evaluate(() => window.miraStartup.entrySteps ?? [])
    console.log(`${view.name} entry, ms from the press:`, JSON.stringify(steps.map(step => [step.name, Math.round(step.endMs - pressedAt)])))
    record(`${view.name}: no wait for a room that is not there`, !steps.some(step => /^join/.test(step.name) && step.ms > 1000), steps.filter(step => /^join/.test(step.name)).map(step => `${step.name} ${Math.round(step.ms)} ms`).join())
    record(`${view.name}: graphics profile`, true, profile)
    record(`${view.name}: room service away, New World for Me ends in a playable world`, alone.playing === true, `${seconds} s after the press, ${built ? 'production build' : 'dev server'}, load ${load.toFixed(0)}`)
    record(`${view.name}: the world is a private one of the player's own`, /^p-[a-z0-9]{22}$/.test(alone.room ?? '') && alone.connected === false, String(alone.room))
    record(`${view.name}: the line shown while alone`, /yours alone/i.test(alone.notice), JSON.stringify(alone.notice))
    await frame('2-driving-alone')

    // Drive: the world must take input with no room at all.
    await page.keyboard.down('w'); await sleep(4000); await page.keyboard.up('w')
    const driven = await state()
    const moved = Math.hypot(driven.at[0] - alone.at[0], driven.at[2] - alone.at[2])
    record(`${view.name}: the vehicle moves under input with no room`, view.context.hasTouch || moved > 1, `${moved.toFixed(1)} m`)
    if (allAway && switchTo) {
      await page.evaluate(kind => { window.mira.swapVehicle(kind) }, switchTo)
      await sleep(4000)
      const truck = await page.evaluate(() => ({ kind: window.mira.player.kind, body: window.mira.player.bodyReady }))
      record(`${view.name}: with nothing there, a ${switchTo} is driven as its stand-in`, truck.kind === switchTo && truck.body === false, JSON.stringify(truck))
    }
    // The vehicle may still be rolling. A move by the game would be a jump: sample its place
    // ten times a second from here to the end and look at the longest single step.
    await page.evaluate(hours => {
      const track = window.__track1008 = { gap: 0, slow: [], longest: 0, excess: 0, last: null, speed: 0, hours: [] }
      // The longest wait between two frames: what a piece arriving in view costs.
      let drawn = performance.now()
      const tick = () => { const at = performance.now(), gap = at - drawn; track.gap = Math.max(track.gap, gap); if (gap > 100) track.slow.push([Math.round(at), Math.round(gap)]); drawn = at; requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
      let sky
      let place
      // Only the dev server has the modules by name: the hour is read there.
      if (hours) {
        void import('/src/world/sky/dayCycle.ts').then(module => { sky = module })
        void import('/src/world/sky/localHour.ts').then(module => { place = module.localSolarHour })
      }
      setInterval(() => {
        const now = performance.now()
        const p = window.mira.player.body.translation(), v = window.mira.player.body.linvel()
        const speed = Math.hypot(v.x, v.y, v.z)
        if (track.last) {
          const step = Math.hypot(p.x - track.last.x, p.y - track.last.y, p.z - track.last.z)
          track.longest = Math.max(track.longest, step)
          // Beyond what the faster of the two speeds covers in the time that really passed.
          track.excess = Math.max(track.excess, step - Math.max(speed, track.last.speed) * (now - track.last.now) / 1000)
        }
        track.last = { x: p.x, y: p.y, z: p.z, speed, now }
        track.speed = Math.max(track.speed, speed)
        // The hour overhead is the planet's hour plus the camera's longitude (Environment.ts). Driving moves
        // the longitude, so it is taken off: what is left moves only if the sky itself does.
        const turned = window.mira.game.camera.position.x * 24 / window.mira.terrain.size
        if (sky && place) track.hours.push([now, sky.currentHour(), place.value - turned, place.value])
      }, 100)
    }, !built && !allAway)
    await sleep(2000)
    if (allAway) {
      await sleep(8000) // whatever the world loads late has been asked for by now
      const shown = await page.evaluate(() => ({
        kind: window.mira.player.kind, meshes: (() => { let n = 0; window.mira.player.object.traverseVisible(o => { if (o.isMesh) n++ }); return n })(),
        text: document.body.innerText,
      }))
      await frame('3-everything-away')
      record(`${view.name}: the vehicle can be seen`, shown.meshes > 0, `${shown.kind}, ${shown.meshes} meshes`)
      if (biome === 'volcanic') record(`${view.name}: the world has its plants with nothing there`, await page.evaluate(() => Boolean(window.mira.terrain.fireFlora)))
      record(`${view.name}: no error left on screen`, !/could not|try again|failed|unavailable|cannot be reached/i.test(shown.text))
      console.log(`${view.name} asked for with nothing there:`, JSON.stringify([...missed], null, 1))
      console.log(`${view.name} warnings:`, JSON.stringify([...new Set(warnings)], null, 1))
      console.log(`${view.name} longest frame before anything came back: ${await page.evaluate(() => { const gap = window.__track1008.gap; window.__track1008.gap = 0; return Math.round(gap) })} ms`)
      // What the renderer builds from here on, and whose it is: a body that arrives in view must have
      // been built for before it is mounted, so nothing under the player's own vehicle is built.
      if (switchTo) await page.evaluate(() => {
        const mira = window.mira, backend = mira.game.renderer.backend
        const { createNodeBuilder, createRenderPipeline } = backend, log = window.__built1008 = { seen: [], mounted: null, from: performance.now() }
        const whose = object => {
          // A micrometre tall is a body being built for ahead of its mount (core/playPreparation.ts).
          for (let o = object; o; o = o.parent) {
            if (o.scale.x === 1e-6) return 'ahead'
            if (o === mira.player.object) return 'truck'
          }
          return 'world'
        }
        const note = (what, object, material, waits) => log.seen.push({ at: performance.now(), what, whose: whose(object), name: `${object?.name || object?.type}/${material?.name || material?.type}`, waits })
        backend.createNodeBuilder = function (...args) { const node = createNodeBuilder.apply(this, args), build = node.build; node.build = function (...rest) { note('shader', this.object, this.material); return build.apply(this, rest) }; return node }
        backend.createRenderPipeline = function (object, promises) { note('pipeline', object.object, object.material, promises === null || promises === undefined); return createRenderPipeline.call(this, object, promises) }
        const watch = () => { if (mira.player.bodyReady === true) log.mounted ??= performance.now(); else requestAnimationFrame(watch) }
        watch()
      })
      // The page's server and the rooms come back; the player is still in the world.
      away = false
      await startPages()
      const back = Date.now()
      const arrives = async (name, test) => {
        const ok = await page.waitForFunction(test, null, { timeout: 40_000 }).then(() => true, () => false)
        record(`${view.name}: ${name} arrives by itself`, ok, `${((Date.now() - back) / 1000).toFixed(1)} s after the server returned`)
      }
      if (switchTo) await arrives(`the ${switchTo}'s real body`, () => window.mira.player.bodyReady === true)
      if (biome === 'alpine') await arrives('the detailed ground', () => window.__miraPbrRocksStats?.ready === true && window.__miraTerrainPbrState().active)
      await sleep(1500)
      if (switchTo) {
        const built = await page.evaluate(() => { const { seen, mounted } = window.__built1008; return seen.map(one => ({ ...one, at: mounted === null ? null : Math.round(one.at - mounted) })) })
        const of = whose => built.filter(one => one.whose === whose), list = ones => JSON.stringify(ones.slice(0, 12).map(one => `${one.at} ms ${one.what} ${one.name}`))
        const ahead = of('ahead'), truck = of('truck')
        console.log(`${view.name} built ahead for the ${switchTo}: ${ahead.filter(one => one.what === 'shader').length} shaders, ${ahead.filter(one => one.what === 'pipeline').length} pipelines, ${ahead.filter(one => one.waits).length} of them waited for; for the rest of the world: ${of('world').length}`)
        record(`${view.name}: mounting the ${switchTo}'s body builds nothing`, truck.length === 0, truck.length ? list(truck) : 'no shader and no pipeline')
      }
      console.log(`${view.name} longest frame while the pieces arrived: ${await page.evaluate(() => Math.round(window.__track1008.gap))} ms`)
      // Where the long frames fall: [end, length] in ms from just before the server came back.
      if (switchTo) console.log(`${view.name} frames over 100 ms:`, JSON.stringify(await page.evaluate(() => {
        const { seen, mounted, from } = window.__built1008, since = at => at === null ? null : Math.round(at - from)
        return { slow: window.__track1008.slow.filter(([at]) => at > from).map(([at, gap]) => [since(at), gap]), mounted: since(mounted), built: seen.map(one => `${since(one.at)} ${one.whose} ${one.what} ${one.name}`) }
      })))
    }

    // The room service comes back behind the player.
    await startRoom()
    const returned = Date.now()
    await page.waitForFunction(id => {
      const net = window.miraChat?.net
      return net?.connected && net.room?.startsWith(`public-${id}#`)
    }, biome, { timeout: 120_000 }).catch(() => {})
    await sleep(600)
    const shared = await state()
    // At its fastest the vehicle covers speed x 0.1 s between samples; a slow frame can double that.
    const track = await page.evaluate(() => window.__track1008)
    // The most an hour changed between two samples, round the clock.
    const most = column => track.hours.slice(1).reduce((far, sample, i) => {
      const d = Math.abs(sample[column] - track.hours[i][column]) % 24
      return Math.max(far, Math.min(d, 24 - d))
    }, 0)
    const [first, last] = [track.hours[0], track.hours.at(-1)]
    record(`${view.name}: the room returning makes the world public`, shared.connected === true && Boolean(shared.room?.startsWith(`public-${biome}#`)), `${shared.room} after ${((Date.now() - returned) / 1000).toFixed(1)} s`)
    record(`${view.name}: no reload`, shared.marker === 'same page' && shared.origin === alone.origin)
    record(`${view.name}: same world`, shared.seed === alone.seed && shared.nameSeed === alone.nameSeed, `seed ${alone.seed} then ${shared.seed}`)
    record(`${view.name}: the vehicle was not moved`, track.excess < 1.5, `at most ${track.excess.toFixed(2)} m beyond its speed, up to ${track.speed.toFixed(1)} m/s`)
    // A day runs 24 hours in minutes, so a tenth of a second is thousandths of an hour; a jump is hours.
    if (!built && !allAway) for (const [column, label] of [[1, "the planet's hour"], [2, 'the sky overhead']]) {
      const step = most(column)
      record(`${view.name}: ${label} did not jump`, track.hours.length > 10 && step < 0.5, `${first?.[column === 2 ? 3 : 1].toFixed(2)} to ${last?.[column === 2 ? 3 : 1].toFixed(2)} in ${((last?.[0] - first?.[0]) / 1000).toFixed(1)} s, at most ${step.toFixed(3)} hours between two samples${column === 2 ? ' beyond what driving round the planet turns' : ''}`)
    }
    record(`${view.name}: the address names the public room`, decodeURIComponent(shared.search).includes(`room=public-${biome}`), shared.search)
    record(`${view.name}: the line shown when shared`, /public/i.test(shared.notice), JSON.stringify(shared.notice))
    const listed = await fetch(`http://127.0.0.1:${roomPort}/public-rooms?recipe=${biome}&order=recommended`).then(r => r.json()).catch(() => null)
    record(`${view.name}: the world is in the public list`, Boolean(listed?.rows?.some(row => row.room === shared.room)), `total ${listed?.total}`)
    await frame('3-now-public')
    record(`${view.name}: no page errors`, errors.length === 0, errors.slice(0, 2).join(' | '))
    await context.close()
  }
} catch (error) {
  record('the drive ran to its end', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' '))
} finally {
  await browser?.close().catch(() => {})
  await stop('room')
  await pages?.stop()
}
const failed = results.filter(r => !r.ok)
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Frames in ${out}`)
process.exit(failed.length ? 1 : 0)
