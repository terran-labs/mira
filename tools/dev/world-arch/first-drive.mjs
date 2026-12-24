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
 * The test is the crossing, not the drive across the world to reach it. So the script places its
 * vehicle: it seats the buggy at rest on the approach, on the opening's centre line about 70 m in
 * front, facing the opening, and drives from there. (The game itself never moves a player's
 * vehicle; this is the test doing it, and drive.json says so under `seated`.)
 *
 * Saves, eye behind the buggy: approach-60.png, approach-25.png and approach-08.png (metres in
 * front of the opening), hold-begin.png, hold-NN.png through the hold (drive.json names the middle
 * one), far-first.png, far-2s.png, and drive.json with `window.mira.archTransit.lastHold`, the
 * drive's trace and every console error. The interface is hidden in the frames. Every wait has a
 * limit; a vehicle that stops moving under throttle ends the run in five seconds with a STUCK
 * line; if the vehicle never crosses it saves what it has and exits non-zero.
 *
 * $ARCH_FROM names the world it starts on (a recipe id, default alpine) and $ARCH_TO the world to
 * cross to (default: whichever the arch shows first); the script steps the arch round to it, as
 * the floor plates do. $ARCH_SEED is the start world's seed (default 1). With $ARCH_WITNESS=1 a
 * second player joins the same room and watches: after the crossing the script prints PASS or
 * FAIL for the witness no longer holding the crosser's vehicle and for the room the crosser is
 * in. A witness page shares the machine, so do not read a hold time from a witnessed run.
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
import os from 'node:os'
import path from 'node:path'

const nexusUrl = process.env.NEXUS_URL
const out = path.resolve(process.env.NEXUS_OUT ?? process.argv[2] ?? 'first-drive')
const port = 5600 + Math.floor(Math.random() * 300)
await mkdir(out, { recursive: true })

// A production build on a busy machine compiles its pipelines in the lobby for minutes (the Mac
// arch pass of 24 December 2026 was still there at 120 s, load 33): ARCH_ENTER_LIMIT_S raises it.
const ENTER_LIMIT_MS = (Number(process.env.ARCH_ENTER_LIMIT_S) || 120) * 1000
const DRIVE_LIMIT_MS = 180000
const HOLD_LIMIT_MS = 30000
const PICTURE_WAIT_MS = 25000
const room = `archdrive${Date.now().toString(36)}`
const SITE_LIMIT_MS = 5000
const SEAT_FRONT_M = 70
const SETTLE_LIMIT_MS = 10000
const STUCK_MS = 5000
const STUCK_SPEED = 0.5
// A named room with ?planet=alpine and no saved session is created as today's Alpine.
const from = process.env.ARCH_FROM ?? 'alpine'
const to = process.env.ARCH_TO ?? null
const witnessed = process.env.ARCH_WITNESS === '1'
// The recipes' order (shared/recipes.ts RECIPE_IDS, which never reorders): a private room reached
// by the arch is named with one character for the home world and one for the world it holds.
const RECIPES = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'obsidian', 'badlands', 'moon', 'swamp', 'ares']
const query = `planet=${from}&seed=${process.env.ARCH_SEED ?? '1'}&room=${room}&vehicle=buggy&autoplay=1`

const server = nexusUrl ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] })
const serverPid = server?.pid
let serverLog = ''
server?.stdout.on('data', d => { serverLog += d })
server?.stderr.on('data', d => { serverLog += d })

const result = { room, query, from, to, witnessed, serverPid, crossed: false, lastHold: null, frames: [], trace: [], errors: [], failures: [], notes: [] }
const sleep = ms => new Promise(r => setTimeout(r, ms))
let browser, page, witness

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
    throttle: 0, prepared: window.__archPrepared ? { held: [...window.__archPrepared.map.keys()].map(k => k.slice(0, 24)), adopted: window.__archPrepared.adopted.slice() } : null,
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
  report.throttle = input.y
  report.err = err; report.lined = state.lined
  return report
}

async function frame(name, of = page) {
  const file = path.join(out, `${name}.png`)
  try {
    await of.screenshot({ path: file, timeout: 10000 })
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
  try {
    await page.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning && !!window.mira.archTransit && !!window.mira.player, null, { timeout: ENTER_LIMIT_MS })
  } catch {
    // Which of the four was false, so a slow entry is told from a missing handle.
    const at = await page.evaluate(() => ({ mira: !!window.mira, playing: window.mira?.shell?.playing ?? null, transitioning: window.mira?.shell?.transitioning ?? null, archTransit: !!window.mira?.archTransit, player: !!window.mira?.player, status: document.querySelector('[role=status]')?.textContent?.trim().slice(0, 80) ?? null })).catch(e => ({ page: String(e) }))
    throw new Error(`NOT IN PLAY ${ENTER_LIMIT_MS / 1000} s after the page opened: ${JSON.stringify(at)}`)
  }
  // The interface is not part of these frames: only the game's canvas is drawn. The rule goes
  // into every open shadow root too, and what is still showing is counted before any frame.
  const HIDE = '*:not(html):not(body):not(canvas) { visibility: hidden !important } canvas { visibility: visible !important }'
  await page.addStyleTag({ content: HIDE })
  const hideInterface = () => page.evaluate(css => {
    let showing = 0
    const visit = root => {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) {
          if (!el.shadowRoot.querySelector('style[data-arch-drive]')) {
            const style = document.createElement('style')
            style.dataset.archDrive = '1'
            style.textContent = css
            el.shadowRoot.appendChild(style)
          }
          visit(el.shadowRoot)
        }
        if (el.tagName === 'CANVAS' || el.tagName === 'STYLE' || el.tagName === 'SCRIPT') continue
        const box = el.getBoundingClientRect()
        if (box.width > 1 && box.height > 1 && getComputedStyle(el).visibility === 'visible') showing++
      }
    }
    visit(document.body)
    return showing
  }, HIDE)
  result.interfaceShowing = await hideInterface()
  if (result.interfaceShowing > 0) result.notes.push(`${result.interfaceShowing} interface elements still report visible after hiding: look at the frames before sending them on`)

  // Turn the arch on as the room's host, then say what the page resolved before waiting on anything.
  const resolved = await page.evaluate(() => {
    const mira = window.mira, net = window.miraChat?.net
    const before = mira.params?.get?.('world.arch')?.value ?? null
    let setError = null
    try { mira.params.set('world.arch', true) } catch (e) { setError = String(e) }
    return {
      room: net?.room ?? null, connected: net?.connected === true, host: net?.isHost ?? null,
      archBefore: before, arch: mira.params?.get?.('world.arch')?.value ?? null, setError,
      relief: mira.params?.get?.('terrain.alpineRelief')?.value ?? null, revision: mira.params?.get?.('terrain.alpineRevision')?.value ?? null,
      seed: mira.params?.get?.('world.seed')?.value ?? null, terrainReady: mira.terrain.ready !== false,
    }
  })
  result.resolved = resolved
  console.log(`ROOM joined ${resolved.room}, connected ${resolved.connected}, host ${resolved.host}`)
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

  // The world to cross to: step the arch round to it, as a vehicle on a floor plate does.
  if (to) {
    let shown = null
    for (let i = 0; i < 12; i++) {
      shown = await page.evaluate(() => window.mira.worldArch.destination()?.recipe ?? null)
      if (shown === to) break
      await page.evaluate(() => window.mira.worldArch.step(1))
      await sleep(200)
    }
    if (shown !== to) throw new Error(`the arch on ${from} never showed ${to}: last ${shown}`)
    // The picture of a world just stepped to is drawn over the next moments.
    await sleep(1500)
  }

  // Whether the rebuild takes the heights paid for on approach: the terrain removes a prepared
  // world from its store as it adopts it. This watches that store (a private field, read here by
  // a test) and notes each removal with the number of worlds held, so an eviction by a third
  // prepared world (two are kept) is told from an adoption by the time it happens.
  result.preparedWatch = await page.evaluate(() => {
    const map = window.mira.terrain.prepared
    if (!(map instanceof Map)) return false
    const watch = (window.__archPrepared = { map, adopted: [] })
    const remove = map.delete.bind(map)
    map.delete = key => {
      watch.adopted.push({ key: String(key).slice(0, 24), at: performance.now(), arriving: window.mira.archTransit?.arriving === true })
      return remove(key)
    }
    return true
  })
  if (!result.preparedWatch) result.notes.push('the terrain has no prepared store to watch: whether the rebuild used the prepared heights is not known')

  // The test places its vehicle: at rest on the approach, on the centre line, facing the opening.
  const seat = turn => page.evaluate(({ front, turn }) => {
    const mira = window.mira
    const site = mira.terrain.worldArchSite()
    const p = site.pose.p, n = site.pose.n
    const x = p[0] + n[0] * front, z = p[2] + n[2] * front
    const ground = mira.terrain.heightAt(x, z)
    // Heading 0 faces -z; the opening is back along the arch's normal.
    const heading = Math.atan2(n[0], n[2]) + turn
    const at = mira.player.body.translation()
    mira.player.teleport({ x, y: ground + 1.5, z, clone() { return { ...this } } }, heading)
    window.__archDrive = { lined: true, sign: -1, worst: 0, since: performance.now() }
    return { from: [at.x, at.y, at.z], to: [x, ground + 1.5, z], ground, heading, front }
  }, { front: SEAT_FRONT_M, turn })
  const settle = async () => {
    const by = Date.now() + SETTLE_LIMIT_MS
    let still = 0, at = null
    while (Date.now() < by) {
      at = await page.evaluate(tick, 'wait')
      still = at.speed < 0.3 ? still + 1 : 0
      if (still >= 5) return at
      await sleep(250)
    }
    throw new Error(`the seated vehicle did not come to rest in ${SETTLE_LIMIT_MS / 1000} s: ${JSON.stringify(at)}`)
  }
  const facing = () => page.evaluate(() => {
    const mira = window.mira, q = mira.player.body.rotation(), n = mira.terrain.worldArchSite().pose.n
    const fx = -2 * (q.w * q.y + q.x * q.z), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
    // 1 when the nose points into the opening, -1 when it points away.
    return -(fx * n[0] + fz * n[2])
  })
  // The game's arrival effect holds a landing vehicle on its pad and puts it back there every
  // frame (first drive four, 24 December 2026: seated 70 m out, found on the pad). Wait it out.
  try {
    await page.waitForFunction(() => window.mira.terrain.ready !== false && !window.mira.materialize.isMaterializing(window.mira.player) && window.mira.player.object.visible === true, null, { timeout: 60000 })
  } catch {
    throw new Error('ARRIVAL HELD the vehicle on its pad for 60 s after entry: the test cannot seat it')
  }
  result.seated = await seat(0)
  let rest = await settle()
  if (!(Math.abs(rest.front - SEAT_FRONT_M) < 8 && Math.abs(rest.side) < 3)) throw new Error(`SEAT UNDONE: asked for ${SEAT_FRONT_M} m in front on the line, came to rest ${rest.front?.toFixed(1)} m in front and ${rest.side?.toFixed(1)} m off it: something moved the vehicle after the test placed it`)
  let nose = await facing()
  if (nose < 0) {
    // The heading convention was the other way round: turn the vehicle about and settle again.
    result.seated = await seat(Math.PI)
    rest = await settle()
    nose = await facing()
  }
  result.seated.nose = nose
  result.seated.rest = { pos: rest.pos, front: rest.front, side: rest.side, speed: rest.speed }
  console.log(`SEATED by the test ${rest.front?.toFixed(1)} m in front, ${rest.side?.toFixed(2)} m off the line, facing ${nose.toFixed(2)}, speed ${rest.speed.toFixed(2)}`)
  if (!(nose > 0.9)) throw new Error(`the seated vehicle does not face the opening: ${nose}`)
  try { await page.evaluate(() => window.mira.camera?.snapBehind?.(window.mira.player.body.rotation())) } catch { /* the chase camera catches up by itself */ }

  // The far world in the opening before the drive starts, waited for at rest.
  const pictureBy = Date.now() + PICTURE_WAIT_MS
  let last = rest
  while (!last.picture && Date.now() < pictureBy) { await sleep(500); last = await page.evaluate(tick, 'wait') }
  if (!last.picture) result.notes.push('the far world was not ready in the opening before the drive')
  result.start = last
  if (!last.connected) result.notes.push('not connected to a room at the start: the arch stays shut without one')
  result.destination = last.destination
  console.log(`FROM ${last.recipe} TO ${last.destination?.recipe ?? 'nothing'} (seed ${last.destination?.seed ?? '-'}), far world in the opening ${last.picture}`)

  // A second player in the same room, who stays and watches.
  let crosserId = null
  if (witnessed) {
    crosserId = await page.evaluate(() => (window.miraNet ?? window.miraChat?.net)?.id ?? null)
    const other = await browser.newContext({ viewport: { width: 960, height: 600 } })
    witness = await other.newPage()
    witness.on('pageerror', e => result.errors.push(`witness pageerror: ${e.message}`))
    await witness.goto(`${base}/?room=${room}&vehicle=buggy&autoplay=1`, { timeout: 60000 })
    await witness.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning, null, { timeout: ENTER_LIMIT_MS })
    let saw = false
    try {
      await witness.waitForFunction(id => (window.miraNet ?? window.miraChat?.net)?.remotes?.has(id) === true, crosserId, { timeout: 30000 })
      saw = true
    } catch { /* reported below */ }
    console.log(`${saw ? 'PASS' : 'FAIL'} the witness holds the crosser's vehicle before the crossing (player ${crosserId})`)
    if (!saw) result.failures.push('the witness never saw the crosser before the crossing')
  }
  await sleep(1000)

  // Drive to the opening.
  const driveBy = Date.now() + DRIVE_LIMIT_MS
  const marks = [[60, 'approach-60'], [25, 'approach-25'], [8, 'approach-08']]
  let movedAt = Date.now(), speedIn = null
  result.framesAt = {}
  while (Date.now() < driveBy) {
    last = await page.evaluate(tick, 'drive')
    if (result.trace.length < 2000) result.trace.push({ t: Date.now(), ...last, lastHold: undefined, prepared: undefined })
    if (last.arriving || last.lastHold) break
    speedIn = last.speed
    if (last.speed >= STUCK_SPEED || !(last.throttle > 0)) movedAt = Date.now()
    else if (Date.now() - movedAt > STUCK_MS) {
      await frame('STUCK')
      throw new Error(`STUCK under throttle for ${STUCK_MS / 1000} s: front ${last.front?.toFixed(1)} side ${last.side?.toFixed(2)} pos ${last.pos.map(v => v.toFixed(2)).join(', ')} speed ${last.speed.toFixed(2)}`)
    }
    if (marks.length && last.front <= marks[0][0]) {
      const [, name] = marks.shift()
      result.framesAt[name] = { front: last.front, side: last.side, speed: last.speed }
      await frame(name)
    } else await sleep(last.front < 12 ? 30 : 100)
  }
  if (!last?.arriving && !last?.lastHold) throw new Error(`the vehicle never crossed in ${DRIVE_LIMIT_MS / 1000} s: ${JSON.stringify(last)}`)
  result.crossed = true
  result.speedIn = speedIn

  // Held: a frame as the hold begins, then frames until control returns.
  let holdFrames = 0
  if (last.arriving) await frame('hold-begin')
  else result.notes.push('the hold had ended before a frame could be taken in it')
  const holdBy = Date.now() + HOLD_LIMIT_MS
  while (Date.now() < holdBy) {
    last = await page.evaluate(tick, 'release')
    if (last.lastHold && !last.arriving) break
    await frame(`hold-${String(holdFrames++).padStart(2, '0')}`)
    await sleep(150)
  }
  result.lastHold = last.lastHold
  if (!last.lastHold) throw new Error(`control did not return in ${HOLD_LIMIT_MS / 1000} s`)
  result.speedOut = last.speed
  result.holdMidFrame = holdFrames ? `hold-${String(Math.floor(holdFrames / 2)).padStart(2, '0')}` : null
  await frame('far-first')
  await sleep(2000)
  await frame('far-2s')
  result.end = await page.evaluate(tick, 'release')
  if (witnessed) {
    // Those left behind: the crosser's vehicle is gone from the witness, with no copy left standing.
    let view = null
    const by = Date.now() + 10000
    while (Date.now() < by) {
      view = await witness.evaluate(id => ({
        vehicle: (window.miraNet ?? window.miraChat?.net)?.remotes?.has(id) === true, listed: (window.miraNet ?? window.miraChat?.net)?.players?.has(id) === true,
        remotes: [...((window.miraNet ?? window.miraChat?.net)?.remotes?.keys() ?? [])], connected: (window.miraNet ?? window.miraChat?.net)?.connected === true,
      }), crosserId)
      if (!view.vehicle && !view.listed) break
      await sleep(250)
    }
    result.witness = view
    const gone = view.connected && !view.vehicle && !view.listed
    console.log(`${gone ? 'PASS' : 'FAIL'} the witness no longer holds the crosser's vehicle or lists the player (vehicle ${view.vehicle}, listed ${view.listed}, remotes ${JSON.stringify(view.remotes)}, witness connected ${view.connected})`)
    if (!gone) result.failures.push('the witness still holds the crosser after the crossing')
    const arrived = result.end.recipe
    const home = RECIPES.indexOf(from), held = RECIPES.indexOf(arrived)
    const expected = home >= 0 && held >= 0 ? `${room}__${home.toString(36)}${held.toString(36)}` : null
    const joined = await page.evaluate(() => ({ room: (window.miraNet ?? window.miraChat?.net)?.room ?? null, connected: (window.miraNet ?? window.miraChat?.net)?.connected === true }))
    result.crosserRoom = { ...joined, expected }
    const right = expected !== null && joined.connected && joined.room === expected
    console.log(`${right ? 'PASS' : 'FAIL'} the crosser is in ${joined.room} (expected ${expected}, connected ${joined.connected})`)
    if (!right) result.failures.push(`the crosser is in ${joined.room}, expected ${expected}`)
    await frame('witness-after', witness)
  }
  const hold = last.lastHold
  const load = os.loadavg()[0]
  result.load = load
  const ms = v => (typeof v === 'number' ? `${Math.round(v)} ms` : 'not reached')
  // An adoption is a prepared world taken out of the store while the vehicle was held.
  const adopted = (result.end.prepared?.adopted ?? []).filter(a => a.arriving)
  result.preparedUsed = !result.preparedWatch ? null : adopted.length > 0
  console.log(`HOLD ${from} to ${result.end.recipe}, machine load ${load.toFixed(1)}${witnessed ? ', WITNESSED RUN: not a timing' : ''}`)
  console.log(`HOLD total ${ms(hold.released)} (${hold.how}): ground swapped at ${ms(hold.groundSwapped)}, room answered at ${ms(hold.roomReady)}, ground fully built at ${ms(hold.groundReady)}`)
  console.log(`SPEED in ${speedIn === null ? 'unknown' : speedIn.toFixed(1)} m/s, out ${last.speed.toFixed(1)} m/s`)
  console.log(`PREPARE asked before the crossing ${hold.prepared}; prepared heights used by the rebuild ${result.preparedUsed === null ? 'unknown' : result.preparedUsed}${adopted.length ? ` (${adopted.map(a => a.key).join(' | ')})` : ''}`)
  if (hold.pictureOffset) console.log(`PICTURE drawn ${hold.pictureOffset.flat.toFixed(1)} m and ${hold.pictureOffset.turn.toFixed(1)} degrees from the true far arch`)
  console.log(`DROVE THROUGH to ${result.end.recipe}, frames: approach-60, approach-25, approach-08, hold-begin, ${result.holdMidFrame ?? 'no mid hold frame'}, far-first, far-2s`)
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
