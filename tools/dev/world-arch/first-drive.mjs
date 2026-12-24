/**
 * World arch (#993): the first drive. A buggy leaves the landing on Alpine, drives to the arch
 * and through it, and comes out on the world it shows.
 *
 *   node tools/dev/world-arch/first-drive.mjs <out-dir>
 *
 * With $NEXUS_URL set it uses that server and starts none (the dev server starts the room server);
 * with $NEXUS_OUT set it writes there. Otherwise it starts the dev server, records its process id
 * and stops that process at the end.
 *
 * Saves: approach.png (the far world in the opening), cross-NN.png every 0.25 s from just before
 * the frame until control returns, released.png a second after, and drive.json with
 * `window.mira.archTransit.lastHold`, the drive's trace and every console error. The interface is
 * hidden in the frames. Every wait has a limit; if the vehicle never crosses it saves what it has
 * and exits non-zero.
 *
 * The address does not set registry values, so `world.arch` is turned on in the page once the
 * world is entered, by the room's host (the only player in a room this script names). The script
 * prints the room joined and the setting as resolved, and stops within five seconds if the world
 * then has no arch site.
 *
 * The vehicle is steered through the game's own input (the stick path, `input.external`): a
 * throttle and a steer value held each tick toward a point in front of the arch, then through it.
 */
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const nexusUrl = process.env.NEXUS_URL
const out = path.resolve(process.env.NEXUS_OUT ?? process.argv[2] ?? 'first-drive')
const port = 5600 + Math.floor(Math.random() * 300)
await mkdir(out, { recursive: true })

const ENTER_LIMIT_MS = 120000
const DRIVE_LIMIT_MS = 180000
const HOLD_LIMIT_MS = 30000
const PICTURE_WAIT_MS = 25000
const room = `archdrive${Date.now().toString(36)}`
const SITE_LIMIT_MS = 5000
// A named room with ?planet=alpine and no saved session is created as today's Alpine.
const query = `planet=alpine&seed=${process.env.ARCH_SEED ?? '1'}&room=${room}&vehicle=buggy&autoplay=1`

const server = nexusUrl ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] })
const serverPid = server?.pid
let serverLog = ''
server?.stdout.on('data', d => { serverLog += d })
server?.stderr.on('data', d => { serverLog += d })

const result = { room, query, serverPid, crossed: false, lastHold: null, frames: [], trace: [], errors: [], failures: [], notes: [] }
const sleep = ms => new Promise(r => setTimeout(r, ms))
let browser, page

/** One tick of the drive, run in the page: hold the input toward the target and say where things stand. */
function tick(command) {
  const mira = window.mira
  const vehicle = mira.player
  const site = mira.terrain.worldArchSite?.()
  const input = mira.game.input.external
  const state = (window.__archDrive ??= { lined: false, sign: -1, worst: 0, since: performance.now() })
  const t = vehicle.body.translation(), q = vehicle.body.rotation(), v = vehicle.body.linvel()
  const speed = Math.hypot(v.x, v.y, v.z)
  const report = {
    pos: [t.x, t.y, t.z], speed, arriving: mira.archTransit?.arriving === true, lastHold: mira.archTransit?.lastHold ?? null,
    picture: mira.worldArch?.pictureSite?.() !== null, destination: mira.worldArch?.destination?.() ?? null,
    connected: window.miraChat?.net?.connected === true, recipe: mira.planets?.currentPlanet?.()?.id ?? null, site: !!site,
  }
  if (!site || command === 'release') { input.x = 0; input.y = 0; return report }
  const p = site.pose.p, n = site.pose.n
  const front = (t.x - p[0]) * n[0] + (t.z - p[2]) * n[2]
  const side = (t.x - p[0]) * n[2] - (t.z - p[2]) * n[0]
  report.front = front; report.side = side; report.distance = Math.hypot(t.x - p[0], t.z - p[2])
  if (command === 'wait') { input.x = 0; input.y = 0; return report }
  // First a point well out in front of the opening, then straight through it.
  const lineX = p[0] + n[0] * 45, lineZ = p[2] + n[2] * 45
  if (!state.lined && Math.hypot(t.x - lineX, t.z - lineZ) < 10) state.lined = true
  const targetX = state.lined ? p[0] - n[0] * 25 : lineX, targetZ = state.lined ? p[2] - n[2] * 25 : lineZ
  // The vehicle's heading (0 faces -z) against the heading to the target.
  const fx = -2 * (q.w * q.y + q.x * q.z), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
  const heading = Math.atan2(-fx, -fz), wanted = Math.atan2(-(targetX - t.x), -(targetZ - t.z))
  let err = wanted - heading
  while (err > Math.PI) err -= 2 * Math.PI
  while (err < -Math.PI) err += 2 * Math.PI
  // If steering one way for four seconds has not brought the nose round, the sign was wrong: turn the other way.
  const now = performance.now()
  if (Math.abs(err) < 0.5) { state.since = now }
  else if (now - state.since > 4000) { state.sign = -state.sign; state.since = now }
  input.x = Math.max(-1, Math.min(1, state.sign * err * 1.6))
  const limit = state.lined ? 16 : Math.abs(err) > 0.6 ? 6 : 18
  input.y = speed < limit ? 1 : 0
  report.err = err; report.lined = state.lined
  return report
}

async function frame(name) {
  const file = path.join(out, `${name}.png`)
  try {
    await page.screenshot({ path: file, timeout: 10000 })
    result.frames.push(file)
  } catch (e) { result.notes.push(`frame ${name} not saved: ${e}`) }
}

try {
  const base = nexusUrl ? nexusUrl.replace(/\/$/, '') : `http://127.0.0.1:${port}`
  const up = Date.now() + 60000
  for (;;) {
    try { if ((await fetch(base)).ok) break } catch { /* not up yet */ }
    if (Date.now() > up) throw new Error('dev server did not answer in 60 s:\n' + serverLog.slice(-2000))
    await sleep(400)
  }
  const chromePath = process.env.NEXUS_CHROME ?? process.env.CHROME_PATH
  browser = process.env.NEXUS_CDP ? await chromium.connectOverCDP(process.env.NEXUS_CDP) : await chromium.launch({ ...(chromePath ? { executablePath: chromePath } : { channel: 'chrome' }), headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  page = await ctx.newPage()
  page.on('pageerror', e => result.errors.push(`pageerror: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') result.errors.push(`console: ${m.text()}`) })

  await page.goto(`${base}/?${query}`, { timeout: 60000 })
  await page.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning && !!window.mira.archTransit && !!window.mira.player, null, { timeout: ENTER_LIMIT_MS })
  // The interface is not part of these frames: only the game's canvas is drawn.
  await page.addStyleTag({ content: '*:not(html):not(body):not(canvas) { visibility: hidden !important } canvas { visibility: visible !important }' })
  // Turn the arch on as the room's host, then say what the page resolved before waiting on anything.
  const resolved = await page.evaluate(() => {
    const mira = window.mira, net = window.miraChat?.net
    const before = mira.params?.get?.('world.arch')?.value ?? null
    let setError = null
    try { mira.params.set('world.arch', true) } catch (e) { setError = String(e) }
    return {
      room: net?.room ?? null, actualRoom: net?.actualRoomName ?? null, connected: net?.connected === true, host: net?.isHost ?? null,
      archBefore: before, arch: mira.params?.get?.('world.arch')?.value ?? null, setError,
      relief: mira.params?.get?.('terrain.alpineRelief')?.value ?? null, revision: mira.params?.get?.('terrain.alpineRevision')?.value ?? null,
      seed: mira.params?.get?.('world.seed')?.value ?? null, terrainReady: mira.terrain.ready !== false,
    }
  })
  result.resolved = resolved
  console.log(`ROOM joined ${resolved.room} (${resolved.actualRoom}), connected ${resolved.connected}, host ${resolved.host}`)
  console.log(`WORLD world.arch ${resolved.archBefore} -> ${resolved.arch}, seed ${resolved.seed}, alpine relief ${resolved.relief} revision ${resolved.revision}`)
  if (resolved.arch !== true) throw new Error(`world.arch did not turn on: ${JSON.stringify(resolved)}`)
  // A rebuild in progress is waited for; a ready world with no site is a failure now, not in 30 s.
  await page.waitForFunction(() => window.mira.terrain.ready !== false, null, { timeout: ENTER_LIMIT_MS })
  try {
    await page.waitForFunction(() => !!window.mira.terrain.worldArchSite?.(), null, { timeout: SITE_LIMIT_MS })
  } catch {
    const now = await page.evaluate(() => ({ arch: window.mira.params?.get?.('world.arch')?.value ?? null, ready: window.mira.terrain.ready !== false, hasSiteFn: typeof window.mira.terrain.worldArchSite === 'function' }))
    throw new Error(`NO ARCH SITE ${SITE_LIMIT_MS / 1000} s after the world was ready: world.arch ${now.arch}, terrain ready ${now.ready}, worldArchSite present ${now.hasSiteFn}, room ${resolved.room}`)
  }
  const start = await page.evaluate(tick, 'wait')
  result.start = start
  if (!start.connected) result.notes.push('not connected to a room at the start: the arch stays shut without one')

  // Drive to the opening.
  const driveBy = Date.now() + DRIVE_LIMIT_MS
  let approached = false, crossFrames = 0, last = null, waitedForPicture = 0
  while (Date.now() < driveBy) {
    last = await page.evaluate(tick, 'drive')
    if (result.trace.length < 2000) result.trace.push({ t: Date.now(), ...last, lastHold: undefined })
    if (last.arriving || last.lastHold) break
    // On approach, with the far world in the opening: one frame. Wait for the picture, stopped, if it is not there yet.
    if (!approached && last.lined && last.front < 38 && last.front > 0) {
      if (!last.picture && waitedForPicture < PICTURE_WAIT_MS) {
        await page.evaluate(tick, 'wait')
        await sleep(500)
        waitedForPicture += 500
        continue
      }
      if (!last.picture) result.notes.push('the far world was not ready in the opening on approach')
      await frame('approach')
      approached = true
    }
    // From just before the frame: a frame every quarter second.
    if (approached && last.front < 14) { await frame(`cross-${String(crossFrames++).padStart(2, '0')}`); await sleep(150) }
    else await sleep(100)
  }
  if (!last?.arriving && !last?.lastHold) throw new Error(`the vehicle never crossed in ${DRIVE_LIMIT_MS / 1000} s: ${JSON.stringify(last)}`)
  result.crossed = true

  // Held: frames every quarter second until control returns.
  const holdBy = Date.now() + HOLD_LIMIT_MS
  while (Date.now() < holdBy) {
    last = await page.evaluate(tick, 'release')
    if (last.lastHold && !last.arriving) break
    await frame(`cross-${String(crossFrames++).padStart(2, '0')}`)
    await sleep(150)
  }
  result.lastHold = last.lastHold
  if (!last.lastHold) throw new Error(`control did not return in ${HOLD_LIMIT_MS / 1000} s`)
  // Through the dissolve, then the far world as it is.
  for (let i = 0; i < 4; i++) { await frame(`cross-${String(crossFrames++).padStart(2, '0')}`); await sleep(150) }
  await sleep(600)
  await frame('released')
  result.end = await page.evaluate(tick, 'release')
  console.log(`DROVE THROUGH held ${Math.round(last.lastHold.released)} ms (${last.lastHold.how}), now on ${result.end.recipe}`)
} catch (e) {
  result.failures.push(String(e))
  console.log('FAILED first drive: ' + e)
  if (page) {
    await frame('FAILED')
    try { result.end = await page.evaluate(tick, 'release') } catch { /* page gone */ }
    try { result.lastHold ??= await page.evaluate(() => window.mira?.archTransit?.lastHold ?? null) } catch { /* page gone */ }
  }
} finally {
  await browser?.close().catch(() => {})
  // Stop the one process this script started, by its recorded id.
  if (serverPid) try { process.kill(serverPid) } catch { /* already gone */ }
  result.errors = result.errors.slice(0, 200)
  await writeFile(path.join(out, 'drive.json'), JSON.stringify(result, null, 2))
  console.log(`frames ${result.frames.length}, console errors ${result.errors.length}, results ${path.join(out, 'drive.json')}`)
}
process.exit(result.failures.length ? 1 : 0)
