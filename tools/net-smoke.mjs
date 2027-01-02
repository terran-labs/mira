/**
 * End-to-end multiplayer check. Needs the dev server, which also starts the room server on
 * 8787 (or run them apart: `MIRA_NO_ROOM_SERVER=1 npx vite ...` plus `npm run server`):
 *
 *   npx vite --port 5183 --strictPort
 *   node tools/net-smoke.mjs [http://localhost:5183/]
 *
 * Also works against a production build (`npx wrangler dev`), including real bot-manager checks.
 *
 * Opens two headless Chrome pages in one fresh room and checks, in order:
 *  1. both connect and see each other
 *  2. driving A moves A's remote vehicle on B, and B's copy tracks A's real position
 *  3. a shared slider moved on A arrives on B, clamped by the server
 *  4. ramming: A drives into B, a ram is detected, and "it" passes from A to B
 *  5. laser tag: B (now it) shoots A; A's client detects the hit and B scores
 *  6. sounds: spawns, shots, hits and rams reach the audio hooks
 *  7. identity: A's vehicle kind and colours reach B; B shows a name tag for A
 *  8. hidden tab: B hides, keeps a heartbeat, and A shows B as paused, not lost
 *  9. bots: A (host) owns a bot, B sees it, both list it for audio, and B's laser hit on it is
 *     judged by A
 * 10. world seed: A changes it, B regenerates and stays on the ground; a late joiner with a
 *     different ?seed= gets the room's seed
 * 11. King of the Hill: A switches the mode, the host's zone reaches everyone, A alone on the
 *     rim scores, B joins it and the hill is contested, B sinks into the lava lake and is
 *     stuck (still visible to A), then is lifted back to its pad
 * 12. host away: Alice hosts with a bot and her tab is hidden; within 5 s Bob is host and the
 *     bot moves on Bob's page; Alice comes back as a guest
 * Exits non zero on any failure or page error.
 */
import './lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { writeFileSync, mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { MAX_STEP_RETRIES, isBrowserCrash, isTransportConsoleError, retryDecision, uncleanSince } from './lib/smoke-retry.mjs'
// First: it turns on Playwright's browser log channel before playwright-core loads.
import { chromeTail, nameNextLaunch, prepareChromeLogs } from './lib/chrome-log.mjs'
import { chromium } from 'playwright-core'
import { browserEnv } from './lib/safe-env.mjs'
import { createShotEvidence, createShotDecision } from './shot-evidence.mjs'
import { legacyPageNames } from './lib/legacy-page-names.mjs'
import { wrapDistance } from '../shared/wrap.ts'

// Opt-in only. Reserve a caller-owned fresh directory before opening a browser.
const evidenceDir = process.env.MIRA_SHOT_EVIDENCE_DIR
const evidenceEnabled = evidenceDir !== undefined
if (evidenceEnabled) {
  if (!evidenceDir || !isAbsolute(evidenceDir)) throw new Error('MIRA_SHOT_EVIDENCE_DIR must be an absolute fresh directory')
  mkdirSync(evidenceDir) // Non-recursive and exclusive: existing output is never reused.
}
const base = process.argv[2] ?? 'http://localhost:5183/'
// Full timestamp plus random suffix avoids revisiting a persisted fixture room.
const room = `smoke${Date.now()}-${randomBytes(6).toString('hex')}`
if (room.length > 32 || !/^[a-z0-9_-]+$/.test(room)) throw new Error('Invalid smoke room identity')
console.log('NET SMOKE RUN', JSON.stringify({ base, room }))
const scratch = process.env.MIRA_SMOKE_OUT || tmpdir()
const diagnosticPath = `${scratch}/syn3h-net-smoke-${room}.json`
const clients = []
/** Pages whose browser process crashed: the machine failed, not the game (see isBrowserCrash). */
const crashedPages = []
/** Console errors that are failed WebSocket connections to the room: counted beside the drops. */
const transportErrors = []
const shot = `${scratch}/syn3h-net-smoke.png`

// One browser process per page: a crashed page takes down only itself, not every client in the
// check (reliability plan, section 3). Each is launched in open() and closed at the end.
const browsers = []
/**
 * Why a page crashed, kept for the next crash anywhere in the release path: each page's Chrome
 * logs to stderr, kept per page in a capped file, with crash dumps beside it, outside the repo
 * (MIRA_SMOKE_CHROME_LOGS, default $TMPDIR/syn3h-smoke-chrome; the ten newest runs are kept). On a
 * crash the smoke prints that page's last stderr and console lines and its last memory sample.
 */
const chromeLogRoot = process.env.MIRA_SMOKE_CHROME_LOGS || `${scratch}/syn3h-smoke-chrome`
const chromeLogDir = prepareChromeLogs(chromeLogRoot, room)
const pageTrace = new Map()
const traceFor = (name) => { if (!pageTrace.has(name)) pageTrace.set(name, { console: [], memory: null }); return pageTrace.get(name) }
const launch = (name) => (nameNextLaunch(name), chromium.launch({
  channel: 'chrome',
  headless: true,
  // No credentials in a browser's environment: a crash dump would record them (lib/safe-env.mjs).
  env: browserEnv(),
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist',
    // Keep every page running at full rate even though only one can be focused.
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--enable-logging=stderr', '--v=0', `--crash-dumps-dir=${join(chromeLogDir, 'dumps')}`],
}))
/**
 * The check proves networking and rules, not rendering: pages run at the Low level, pinned
 * before load so no automatic step moves it. Low is the lowest level whose budget still allows
 * the four default bots that "default bots join and replicate" asks for (Minimal allows 2).
 * The viewport stays 960x540: at 640x360 the HUD readouts cover the middle of the screen, and
 * the labels keep clear of them by design, so "B shows a name tag for A" would see no tag.
 */
const SMOKE_QUALITY = { level: 1, auto: false, pinned: true, overrides: {} }
const SMOKE_VIEWPORT = { width: 960, height: 540 }
const errors = []
const handlerErrors = []

function clientAddress(name, extra = '') {
  // Teleports and shots don't reset the idle timer. On a slow join Daydream drove Bob off his mark (#1425).
  const url = new URL(`${base}?room=${room}&name=${name}&autoplay=1${extra}`)
  if (!url.searchParams.has('daydream')) url.searchParams.set('daydream', '0')
  return url.href
}

async function open(name, extra) {
  const browser = await launch(name)
  browsers.push(browser)
  const ctx = await browser.newContext({ viewport: SMOKE_VIEWPORT })
  // A build from before the rename (the rollback check drives one) reads the old key and hook names.
  await ctx.addInitScript(legacyPageNames)
  await ctx.addInitScript((q) => { for (const key of ['mira.quality.v2', 'syn3h.quality.v2']) localStorage.setItem(key, JSON.stringify(q)) }, SMOKE_QUALITY) // rename-keep
  // No audio rendering on smoke pages (the Foreman, 20 November 2026). Headless Chrome 157 under a
  // loaded release run kills a renderer now and then with a CHECK on whichever thread renders the
  // page's Web Audio ("Realtime AudioWorklet thread" with worklets loaded, "AudioOutputDevice"
  // without): 39 crash dumps from test browsers since 15 November, most at this smoke's ram step,
  // cause unknown. Refusing only the worklets moved it to AudioOutputDevice. So every
  // AudioContext is kept suspended, which stops Chrome's rendering callbacks (a probe: 46 a second
  // running, none suspended), and the game, which builds its audio only once its context runs,
  // never builds it. The smoke checks networking and rules, not sound: its audio checks record the
  // game's calls through spyAudio below, which needs no running context. ops/KNOWN-ISSUES.md.
  await ctx.addInitScript(() => {
    for (const name of ['AudioContext', 'webkitAudioContext']) {
      const Native = window[name]
      if (!Native) continue
      window[name] = class extends Native {
        constructor(...args) { super(...args); super.suspend().catch(() => {}) }
        resume() { return Promise.resolve() }
      }
    }
  })
  // A memory sample every 5 s, for the crash report below (Chrome's performance.memory).
  await ctx.addInitScript(() => setInterval(() => { const m = performance.memory; if (m) console.debug(`SMOKE-MEM ${Math.round(m.usedJSHeapSize / 1048576)} MB of ${Math.round(m.jsHeapSizeLimit / 1048576)} MB`) }, 5000))
  const page = await ctx.newPage()
  clients.push({ name, page })
  page.on('console', (m) => {
    const t = traceFor(name), text = String(m.text?.() ?? '')
    if (text.startsWith('SMOKE-MEM ')) { t.memory = text.slice(10); return }
    t.console.push(`${m.type?.()}: ${text.slice(0, 300)}`); if (t.console.length > 15) t.console.shift()
  })
  page.on('crash', () => {
    crashedPages.push(name)
    const t = traceFor(name)
    console.log(`NET SMOKE PAGE CRASH ${name} at ${new Date().toISOString()}: memory ${t.memory ?? 'unknown'}; Chrome log ${join(chromeLogDir, name + '.log')}, dumps ${join(chromeLogDir, 'dumps')}`)
    console.log(`NET SMOKE PAGE CRASH ${name} last Chrome stderr: ${JSON.stringify(chromeTail(name).slice(-20))}`)
    console.log(`NET SMOKE PAGE CRASH ${name} last console: ${JSON.stringify(t.console)}`)
  })
  page.on('pageerror', (e) => errors.push(`${name} pageerror: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const line = `${name} console: ${m.text()} at ${m.location().url}`
    // The browser's own report of a failed handshake to the room is the network, not the page.
    if (isTransportConsoleError(m.text(), base)) transportErrors.push(line)
    else errors.push(line)
  })
  page.on('response', (r) => { if (r.status() >= 400) console.log(`HTTP ${r.status()} ${r.url()}`) })
  page.on('requestfailed', (r) => console.log(`REQUEST FAILED ${r.url()} ${r.failure()?.errorText}`))
  // A transport error, or a 5xx or 429 for the page itself, is retried twice (after 1 s, then
  // 3 s) and logged with its URL; any other answer is tested as it is.
  const address = clientAddress(name, extra)
  for (const [attempt, delay] of [1000, 3000, null].entries()) {
    let problem = null
    try {
      const response = await page.goto(address, { waitUntil: 'load' })
      const status = response?.status() ?? 0
      if (status >= 500 || status === 429) problem = `HTTP ${status}`
    } catch (error) { problem = `transport error: ${String(error.message).split('\n')[0]}` }
    if (!problem) break
    if (delay === null) throw new Error(`${address} failed after three attempts: ${problem}`)
    console.log(`RETRY ${attempt + 1} of 2 for ${address} after ${problem}`)
    await new Promise((done) => setTimeout(done, delay))
  }
  // ?autoplay=1 joins the room but leaves the start screen's input suspension on, so press
  // Play as a person would (it is idempotent with autoplay's join).
  await page.waitForFunction(() => window.mira?.shell, null, { timeout: 30000 })
  await page.evaluate(() => { window.mira.shell.play(); document.activeElement?.blur?.() })
  return page
}

/** Failure-only, bounded snapshots. Never override bots or extend an assertion's wait. */
async function captureFailure() {
  const snapshots = await Promise.all(clients.map(async ({ name, page }) => {
    let timer
    try {
      const snapshot = await Promise.race([
        page.evaluate(() => {
          const s = window.mira, n = window.miraNet
          const param = id => s?.params?.get(id)?.value ?? null
          const roster = n?.players ? [...n.players.values()].map(p => ({ id: p.id, name: p.name, kind: p.kind, bot: Boolean(p.bot) })) : []
          return {
            at: Date.now(), url: location.href, readyState: document.readyState, hidden: document.hidden,
            requestedBots: param('bots.count'), effectiveBots: s?.bots?.vehicles?.length ?? null,
            botRosterCount: roster.filter(p => p.bot).length,
            // Why the host's bots changed: the pacer's decisions and the quality governor's bot steps.
            botPacing: s?.bots?.pacer ? { log: s.bots.pacer.log.slice(-12).map(l => `${(l.at / 1000).toFixed(1)}s ${l.action} at ${l.have} target ${l.targetMs.toFixed(0)}`), comfort: [...s.bots.pacer.comfort], allowed: s.bots.pacer.allowed, governorBotChanges: s.game?.quality?.governor?.botChanges ?? null, level: s.game?.quality?.governor?.level ?? null } : null,
            id: n?.id ?? null, isHost: n?.isHost ?? null, host: n?.game?.host ?? null, roster,
            playing: s?.shell?.playing ?? null, suspended: s?.game?.input?.suspended ?? null,
            tick: s?.game?.tick ?? null, gameTime: s?.game?.time ?? null, fps: s?.game?.fps ?? null,
            gfx: param('gfx.level'), backend: s?.game?.backend ?? null, performance: s?.game?.performance ?? null,
            worldSeed: param('world.seed'), mode: n?.game?.mode ?? null,
            network: { connected: n?.connected ?? null, welcomed: n?.welcomed ?? null,
              state: n?.conn?.state ?? null, socketState: n?.conn?.ws?.readyState ?? null,
              bufferedBytes: n?.conn?.ws?.bufferedAmount ?? null, retryAt: n?.conn?.retryAt ?? null,
              reconnects: n?.conn?.reconnects ?? null, closes: n?.conn?.closes ?? null, handlerErrors: n?.conn?.handlerErrors ?? null,
              clockSynced: n?.clock?.synced ?? null, rtt: n?.clock?.rtt ?? null, stats: n?.stats ?? null,
              remotes: n?.remotes ? [...n.remotes.entries()].map(([id, r]) => ({ id, responding: r.responding, paused: r.paused, mode: r.sample?.mode, newest: r.buffer?.newest?.t })) : [] },
            startup: window.miraStartup ?? null,
          }
        }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Diagnostic snapshot timed out after 5s')), 5000) }),
      ])
      return { name, ...snapshot }
    } catch (e) { return { name, error: String(e?.message ?? e) } }
    finally { clearTimeout(timer) }
  }))
  const report = { base, room, results, errors, clients: snapshots }
  console.log('NET SMOKE FAILURE DIAGNOSTICS', JSON.stringify(report))
  try { writeFileSync(diagnosticPath, JSON.stringify(report, null, 2)); console.log('Diagnostic file', diagnosticPath) }
  catch (e) { console.error('Could not save diagnostic file', String(e)) }
}

/** Record calls to the networking audio hooks (main.ts may not pass real audio yet). */
const spyAudio = (page) => page.evaluate((factorySource) => {
  const calls = []
  window.__audioCalls = calls
  window.miraNet.ctx.audio = {
    play: (sound) => calls.push(sound),
    impact: (strength) => calls.push(`impact:${strength.toFixed(1)}`),
    vehicleContact: (_other, speed) => calls.push(`impact:contact${speed === undefined ? '' : `:${speed.toFixed(1)}`}`),
    vehicleRub: () => {},
  }
  // A newcomer whose vehicle waits unseen for its body is shown, and heard, by Materialize's own cue (#1408):
  // the network code plays the sound itself only for one it shows at once. People only: a bot is not B.
  const heard = window.mira.audio, own = heard.materialize
  heard.materialize = function (cue, position, vehicle, seconds) {
    const n = window.miraNet, who = cue === 'materializeStart' && [...n.remotes].find(([, r]) => r.vehicle === vehicle)?.[0]
    if (who && who < 65280 && !n.players.get(who)?.bot) calls.push('materialize')
    return own.call(this, cue, position, vehicle, seconds)
  }
  // Test-owned factory is identical to the one imported by the fake-clock tests.
  if (!factorySource) return
  const evidence = window.__shotEvidence = (0,eval)(`(${factorySource})`)()
  const n=window.miraNet
  n.conn.onText=evidence.wrapText(n.conn.onText)
  n.conn.send=evidence.wrapSend(n.conn.send,()=>n.id)
  n.ctx.audio.play=evidence.wrapAudio(n.ctx.audio.play)
}, evidenceEnabled ? createShotEvidence.toString() : null)
const audioCalls = (page) => evidenceEnabled
  ? page.evaluate(() => ({ calls: [...window.__audioCalls], evidence: window.__shotEvidence.snapshot('human') }))
  : page.evaluate(() => window.__audioCalls)

function aimAtLava({ x, z, ground, lavaAt }) {
  const mira = window.mira
  const target = mira.player.object.position.clone().set(x, Math.max(ground + 0.6, lavaAt - 0.5), z)
  const eye = target.clone()
  eye.z += 12
  eye.y = Math.max(lavaAt, mira.terrain.heightAt(eye.x, eye.z)) + 10
  mira.camera.setCinematicPose(eye, target, 55)
}

function lavaObserverSample(id) {
  const peer = window.miraNet.remotes.get(id)
  if (!peer?.vehicle) return { visible: false, reason: peer ? 'missing vehicle' : 'missing peer' }
  const { object, hiddenBy } = peer.vehicle
  const mira = window.mira, camera = mira.game.camera
  const p = object.position, ndc = p.clone().project(camera)
  const depth = -p.clone().applyMatrix4(camera.matrixWorldInverse).z
  const inView = depth >= camera.near && depth <= camera.far && Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1
  const liquid = mira.terrain.liquidKindAt(p.x, p.z)
  return { visible: object.visible === true, inView, liquid, hiddenBy, position: p.toArray(),
    projected: [ndc.x, ndc.y], depth, peerAgeMs: Math.round(performance.now() - peer.lastPushedAt) }
}

const results = []
const shotEvidencePath = evidenceEnabled ? join(evidenceDir, 'shot-evidence.json') : null
const evidenceWriteFailures = []
const evidenceCaptureFailures = []
let evidenceCaptureState = 'pending'
let finalCollectors = []
function evidenceComplete() {
  return evidenceCaptureState === 'complete' && evidenceWriteFailures.length === 0 && evidenceCaptureFailures.length === 0
}
function saveShotEvidence(stage,collectors=finalCollectors) {
  try {
    writeFileSync(shotEvidencePath,JSON.stringify({room,base,stage,evidenceWriteFailures,evidenceCaptureFailures,evidenceCaptureState,evidenceComplete:evidenceComplete(),collectors,
      frozenSamples:results.filter(r=>r.name.startsWith('matched ')).slice(0,2),
      failedVerdicts:results.filter(r=>!r.ok).map(r=>({name:r.name,ok:r.ok})).slice(0,64)},null,2))
  } catch(e) {
    const failure={stage,error:String(e)}; evidenceWriteFailures.push(failure)
    console.error('SHOT EVIDENCE WRITE FAILURE',JSON.stringify(failure))
  }
}
async function captureShotCollectors() {
  return Promise.all(clients.filter(c=>c.name==='Alice' || c.name==='Bob').slice(0,2).map(async ({name,page})=>{
    let timer
    try {
      return {name,...await Promise.race([
        page.evaluate(()=>({phases:['human','bot'].map(label=>{
          const s=window.__shotEvidence?.snapshot(label)
          if(!s)return null
          return {...s,emitted:s.emitted.slice(0,6),events:s.events.slice(0,128),truncated:s.events.length>128}
        })})),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Collector capture exceeded 1500ms')),1500)})
      ])}
    } catch(e) {return {name,error:String(e),partial:true}}
    finally {clearTimeout(timer)}
  }))
}
/** The running step's results, committed once the step settles (see step()). */
let current = null
function check(name, ok, detail) {
  const r = { name, ok: Boolean(ok), detail }
  if (current) current.push(r)
  else commit(r)
}
function commit(r) {
  results.push(r)
  if(evidenceEnabled && !r.ok) saveShotEvidence('failed-verdict')
  console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} ${JSON.stringify(r.detail)}`)
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
/**
 * Read state until `done(value)` holds or `ms` pass, and say how long it took. A check waits for
 * the state it asserts (a returning tab resumes) instead of sleeping a fixed time and reading
 * once: on a slow public route or a loaded machine the fixed time was the only thing that failed.
 */
async function settle(read, done, ms = 10000) {
  const start = Date.now()
  let value = await read()
  while (!done(value) && Date.now() - start < ms) { await wait(200); value = await read() }
  return { value, waitedMs: Date.now() - start }
}

// ---- Steps, and telling the network from the game -------------------------------------------
// The public address can drop a socket (1006) on a bad route. A step that fails may run once more
// only if a page's socket closed uncleanly while it ran; the rejoin rules are then checked as
// coverage of their own. No drop in the window, or a second failure, fails as before.
/** Page name to player id, as first welcomed: a dropped page must come back as the same player. */
const ids = new Map()
const closesOf = (page) => page.evaluate(() => ({ now: performance.now(), closes: window.miraNet?.conn?.closes ?? null })).catch(() => ({ now: 0, closes: null }))
const tally = { steps: 0, passed: 0, retries: 0, drops: [], legacy: false }
async function step(name, fn, { retryable = true } = {}) {
  tally.steps++
  for (let retried = false; ; retried = true) {
    const marks = await Promise.all(clients.map((c) => closesOf(c.page)))
    const supported = marks.every((m) => Array.isArray(m.closes))
    if (!supported) tally.legacy = true
    const hostBefore = await clients[0].page.evaluate(() => window.miraNet?.game?.host ?? null).catch(() => null)
    current = []
    let error = null
    try { await fn({ retried }) } catch (e) { error = e }
    const attempt = current
    current = null
    const after = await Promise.all(clients.map((c) => closesOf(c.page)))
    const drops = after.flatMap((m, i) => uncleanSince(m.closes, marks[i]?.now ?? 0).map((d) => ({ page: clients[i].name, ...d })))
    const failed = Boolean(error) || attempt.some((r) => !r.ok)
    if (drops.length) {
      tally.drops.push(...drops.map((d) => `${d.page} ${d.code}`))
      await rejoined(hostBefore)
    }
    const decision = retryDecision({ failed, drops, retried, retriesUsed: tally.retries, supported, retryable })
    if (decision === 'retry') {
      tally.retries++
      console.log(`RETRY ${name}: ${drops.map((d) => `${d.page} closed ${d.code}`).join(', ')} while it ran; failed: ${attempt.filter((r) => !r.ok).map((r) => r.name).join(', ') || String(error?.message ?? error)}`)
      continue
    }
    for (const r of attempt) commit(r)
    if (decision === 'unstable') commit({ name: 'network too unstable to verify', ok: false, detail: { step: name, retries: tally.retries, max: MAX_STEP_RETRIES, drops } })
    if (!failed) tally.passed++
    if (error) throw error
    return
  }
}
/** After a drop: every page back as the same player, the host unchanged, nobody listed twice. */
async function rejoined(hostBefore) {
  await Promise.all(clients.map((c) => c.page.waitForFunction(() => window.miraNet?.connected && window.miraNet.welcomed, null, { timeout: 30000 }).catch(() => {})))
  const views = await Promise.all(clients.map((c) => c.page.evaluate(() => ({ id: window.miraNet.id, host: window.miraNet.game.host, humans: [...window.miraNet.players.values()].filter((p) => !p.bot).map((p) => p.id) })).catch((e) => ({ error: String(e) }))))
  const ok = views.every((v, i) => !v.error && v.id === ids.get(clients[i].name) && v.host === hostBefore && v.humans.length === clients.length && new Set(v.humans).size === v.humans.length)
  commit({ name: 'after a dropped connection: same player ids, same host, nobody listed twice', ok, detail: { hostBefore, ids: Object.fromEntries(ids), views } })
}

try {
  const a = await open('Alice')
  await a.waitForFunction(() => window.miraNet?.connected, null, { timeout: 120000 })
  check('new room defaults to Explore', await a.evaluate(() => window.miraNet.game.mode === 2 && window.miraNet.game.it === 0))
  // The host keeps the bots it asked for whatever its frame rate (bots.keepCount, v26.11.1713):
  // on a loaded test machine the pacer otherwise judges the first bot costly and allows none
  // (v26.11.1803's dry run, 18 Nov: added at 8.5 s, removed at 12.6 s, allowed 0). The smoke
  // tests replication, not pacing, which has its own tests. Guarded for builds without it.
  await a.evaluate(() => { const p = window.mira.params; if (p.get('bots.keepCount')) p.set('bots.keepCount', true) })
  await spyAudio(a)
  const hadBots = await a.waitForFunction(() => [...window.miraNet.players.values()].some(p => p.bot), null, { timeout: 30000 })
    .then(() => true, error => { if (error.name === 'TimeoutError') return false; throw error })
  if (!hadBots) console.log('No host bot arrived before the late join. Checking human admission only.')
  const b = await open('Bob')
  const both = (fn, arg) => Promise.all([a.evaluate(fn, arg), b.evaluate(fn, arg)])
  // On 27 December 2026, at a load of 74, this took longer than the 30 s it had here (#1490). How long it takes is printed instead.
  const bobOpened = Date.now()
  await Promise.all([['Alice', a], ['Bob', b]].map(([name, page]) => page.waitForFunction(() => window.miraNet?.connected && [...window.miraNet.players.values()].filter(p => !p.bot).length === 2, null, { timeout: 120000 })
    .catch((error) => { throw new Error(`${name}'s page did not have two players 120 s after Bob's had opened: ${String(error?.message ?? error).split('\n')[0]}`) })))
  console.log(`Both have joined ${((Date.now() - bobOpened) / 1000).toFixed(1)} s after Bob's page had opened.`)
  const [idA, idB] = await both(() => window.miraNet.id)
  ids.set('Alice', idA); ids.set('Bob', idB)
  const humanViews = await both(() => [...window.miraNet.players.values()].filter(p => !p.bot))
  check('both connected and see each other', idA && idB && idA !== idB && humanViews.every(ps => ps.length === 2 && ps.some(p => p.id === idA && p.name === 'Alice') && ps.some(p => p.id === idB && p.name === 'Bob')), { idA, idB, humanViews })
  if (hadBots) {
    const readRosters = () => both(() => [...window.miraNet.players.values()].map(p => p.id).sort((a, b) => a - b))
    let rosters = await readRosters()
    for (let i = 0; i < 50 && JSON.stringify(rosters[0]) !== JSON.stringify(rosters[1]); i++) {
      await wait(200)
      rosters = await readRosters()
    }
    check('late join receives the host roster including its bots', JSON.stringify(rosters[0]) === JSON.stringify(rosters[1]), rosters)
  }
  // The ten seconds the bots have to leave begin when both pages are playing (#1490). On a busy machine Bob is
  // connected long before: his page was still preparing vehicles under its cover, at under one frame a second, and
  // the bots had left the host while his list still named them. The limit for the bots stays as it is.
  const joined = Date.now()
  await Promise.all([['Alice', a], ['Bob', b]].map(([name, page]) => page.waitForFunction(() => window.mira?.shell?.playing && !window.mira.shell.transitioning, null, { timeout: 120000 })
    .catch((error) => { throw new Error(`${name}'s page was not playing 120 s after both had joined: ${String(error?.message ?? error).split('\n')[0]}`) })))
  console.log(`Both pages play ${((Date.now() - joined) / 1000).toFixed(1)} s after both had joined.`)
  // Preserve normal-default coverage above, then isolate the two-human scoring fixture.
  // Section 9 separately exercises the real manager and bot hit authority.
  await a.evaluate(() => window.mira.params.set('bots.count', 0))
  await Promise.all([a, b].map(p => p.waitForFunction(() => ![...window.miraNet.players.values()].some(p => p.bot), null, { timeout: 10000 })))


  // B needs a few snapshots of A before A's remote vehicle exists there.
  await b.waitForFunction((id) => window.miraNet.remotes.has(id), idA, { timeout: 10000 })
  await spyAudio(b)
  const remoteOfA = () => b.evaluate((id) => {
    const t = window.miraNet.remotes.get(id).vehicle.body.translation()
    return [t.x, t.y, t.z]
  }, idA)
  const realA = () => a.evaluate(() => { const t = window.mira.player.body.translation(); return [t.x, t.y, t.z] })
  // The world is a repeating tile: B draws A at the image nearest to B, so once A has crossed an edge
  // its two positions differ by a whole tile (release 3534). Measure the short way round, on this world.
  const worldSize = await a.evaluate(() => window.mira.terrain.size)
  if (!(worldSize > 0)) throw new Error(`no world size on the page: ${worldSize}`)
  const d2 = (p, q) => wrapDistance(p[0], p[2], q[0], q[2], worldSize)

  // 2. Drive A forward and watch it on B.
  await step('drive', async () => {
  // Both pages share one headless Chrome, and a page that is still loading starves the other
  // of frames: wait until B's game is running before asking A to drive, and drive until A
  // has covered ground (up to 10 s), not for a fixed time that a busy machine can eat.
  await b.waitForFunction(() => window.mira.game.time > 1.5, null, { timeout: 30000 }).catch(() => {})
  const before = await remoteOfA()
  const realBefore = await realA()
  const startA = realBefore
  // What the vehicle is doing as the drive starts and each second of it, so a failure says
  // whether it was held in its arrival, airborne, in liquid, braking or not getting throttle.
  const driveState = () => a.evaluate(() => {
    const s = window.mira, v = s.player, p = v.body.translation(), l = v.body.linvel(), q = v.body.rotation(), n = window.miraNet
    // Whoever stands within 12 m, as she faces: metres ahead of her, to her right and above (#1197).
    const fx = -2 * (q.x * q.z + q.w * q.y), fz = 2 * (q.x * q.x + q.y * q.y) - 1
    const others = [...[...n.remotes].map(([id, r]) => [`player ${id}`, r.vehicle]), ...(n.bots?.vehicles ?? []).map((b) => [b.id, b]),
      ...[...(n.bots?.leaving?.keys() ?? [])].map((b) => [`${b.id}, leaving`, b])]
    const near = others.filter(([, o]) => o?.body?.isValid()).map(([who, o]) => { const t = o.body.translation(), x = t.x - p.x, z = t.z - p.z; return [who, x * fx + z * fz, z * fx - x * fz, t.y - p.y] })
      .filter(([, ahead, right]) => Math.hypot(ahead, right) < 12).map(([who, ...at]) => `${who} at ${at.map((m) => m.toFixed(1)).join(', ')}`)
    return {
      at: +s.game.time.toFixed(2), near,
      held: s.materialize?.isHeld?.(v) ?? null, arriving: s.materialize?.isMaterializing?.(v) ?? null,
      wheels: v.wheelsGrounded, speed: +Math.hypot(l.x, l.z).toFixed(1), vy: +l.y.toFixed(1),
      throttle: v.input.y, brakes: v.input.brakes, special: v.input.special,
      surface: s.terrain.surfaceAt?.(p.x, p.z) ?? null,
      inLiquid: (s.terrain.liquidHeightAt?.(p.x, p.z) ?? -Infinity) > p.y - 0.3,
      aboveGround: +(p.y - s.terrain.heightAt(p.x, p.z)).toFixed(2),
    }
  })
  // A vehicle can move under input from the moment the game says it is drivable: its arrival
  // finished and its wheels down. Wait for that state (up to 20 s, timed), then time the drive.
  const drivableT0 = Date.now()
  const drivable = await a.waitForFunction(() => { const v = window.mira.player; return !window.mira.materialize?.isMaterializing?.(v) && v.wheelsGrounded > 0 }, null, { timeout: 20000 }).then(() => true, () => false)
  const driveStart = { drivable, waitedForDrivableMs: Date.now() - drivableT0, ...(await driveState()), world: await a.evaluate(() => ({ planet: mira.planets.currentPlanet().id, seed: mira.params.get('world.seed').value, spawn: mira.player.spawnSlot })) }
  // Where Alice is before the first key press, and how often it was rammed: it should still be on its pad.
  console.log(`ALICE BEFORE FIRST KEY ${JSON.stringify({ position: await realA(), speed: driveStart.speed, inLiquid: driveStart.inLiquid, rams: await a.evaluate(() => window.miraNet.stats.rams), near: driveStart.near, pageAgeS: await a.evaluate(() => Math.round(performance.now() / 1000)), worldSize })}`)
  const drivePerSecond = []
  await a.bringToFront()
  await a.keyboard.down('KeyW')
  const driveT0 = Date.now()
  while (Date.now() - driveT0 < 10000) {
    await wait(1000)
    const now = await driveState(), t = await realA()
    drivePerSecond.push({ s: Math.round((Date.now() - driveT0) / 1000), moved: +d2(startA, t).toFixed(1), ...now })
    if (d2(startA, t) > 12) break
  }
  await a.keyboard.up('KeyW')
  // The buggy coasts; compare once it has stopped and B's playback has caught up.
  await a.keyboard.down('ShiftLeft')
  await a.waitForFunction(() => { const v = window.mira.player.body.linvel(); return Math.hypot(v.x, v.z) < 0.3 }, null, { timeout: 8000 }).catch(() => {})
  await a.keyboard.up('ShiftLeft')
  // Two separate questions, so a slow buggy and a starved copy are told apart: did A itself
  // drive (read on A), and did B's copy of A follow (read on B). B's page is in the background
  // while A is driven, and under load its playback lags, so wait for the copy to move instead
  // of sleeping a fixed time: up to 10 s for the 3 m that 3 s of throttle exceeds tenfold.
  const truth = await realA()
  check('A itself drives', d2(realBefore, truth) > 10, { before: realBefore, after: truth, moved: +d2(realBefore, truth).toFixed(2), start: driveStart, perSecond: drivePerSecond })
  // Free, she covers 3.4 to 4.9 m in the first second. With another vehicle against her it was 0.8 m on two wheels, and every
  // other step passed (#1197). Timed by the game's own clock, which a loaded machine slows along with her.
  const first = drivePerSecond[0], firstSecond = Math.min(1, first.at - driveStart.at)
  check('A pulls away at once, with nobody against her', first.moved > 2 * firstSecond * firstSecond, { moved: first.moved, inSeconds: +firstSecond.toFixed(2), wheels: first.wheels, nearAtStart: driveStart.near, nearAfter: first.near })
  let after = await remoteOfA()
  for (let i = 0; i < 50 && !(d2(before, after) > 3 && d2(after, truth) < 2); i++) { await wait(200); after = await remoteOfA() }
  check('A moves on B', d2(before, after) > 3, { before, after, moved: +d2(before, after).toFixed(2) })
  check('B tracks A within 2 m once settled', d2(after, truth) < 2, { remote: after, real: truth, error: +d2(after, truth).toFixed(2) })
  })

  // Releases cut before the shared room clock existed have neither `seaTime` nor `onRoomClock`
  // on the network client: skip these two checks there instead of failing the release.
  await step('room clock', async () => {
  const hasRoomClock = await a.evaluate(() => typeof window.miraNet?.onRoomClock === 'function' && window.miraNet.seaTime !== undefined)
  if (!hasRoomClock) console.log('SKIP shared room clock checks: this build predates them')
  else {
    // The sea runs on the room's clock, so both screens show the same wave at the same moment;
    // the wind is handed the same clock through the same hook. Read through the network client
    // (importing the modules by path can give a second copy of them on a dev server). The sea
    // takes the room clock a moment after it syncs, calming the swell across the change.
    await Promise.all([a, b].map((p) => p.waitForFunction(() => Math.abs(window.miraNet.seaTime - window.miraNet.clock.now()) < 0.05, null, { timeout: 8000 }).catch(() => {})))
    const clocks = (page) => page.evaluate(() => {
      const n = window.miraNet
      let handed = null
      n.onRoomClock((now) => { handed = now() })
      return { sea: n.seaTime, room: n.clock.now(), game: window.mira.game.time, handed, at: Date.now() }
    })
    const [seaA, seaB] = await Promise.all([clocks(a), clocks(b)])
    // Each was read at its own instant; compare after allowing for that.
    const apart = Math.abs((seaA.sea - seaA.at / 1000) - (seaB.sea - seaB.at / 1000))
    check('the sea runs on the shared room clock on both screens', Math.abs(seaA.sea - seaA.room) < 0.05 && Math.abs(seaB.sea - seaB.room) < 0.05 && apart < 0.15 && Math.abs(seaA.sea - seaA.game) > 1,
      { apartSeconds: +apart.toFixed(3), aSeaMinusRoom: +(seaA.sea - seaA.room).toFixed(3), bSeaMinusRoom: +(seaB.sea - seaB.room).toFixed(3) })
    check('onRoomClock hands a later asker the room clock at once', seaA.handed !== null && Math.abs(seaA.handed - seaA.room) < 0.05 && seaB.handed !== null && Math.abs(seaB.handed - seaB.room) < 0.05,
      { aHandedMinusRoom: seaA.handed === null ? null : +(seaA.handed - seaA.room).toFixed(3), bHandedMinusRoom: seaB.handed === null ? null : +(seaB.handed - seaB.room).toFixed(3) })
  }

  })

  // 3. Shared slider, clamped by the server.
  await step('shared sliders', async () => {
  await a.evaluate(() => window.mira.params.set('laser.speed', 250))
  await a.evaluate(() => window.mira.params.set('world.gravity', 500))
  // Wait for the values to arrive, up to 5 s: a fixed half second was sometimes too short on
  // a public address just after a deploy. The checks below still fail if they never do.
  const maxGravity = await a.evaluate(() => window.mira.params.get('world.gravity').def.max)
  await b.waitForFunction(max => window.mira.params.get('laser.speed').value === 250 && window.mira.params.get('world.gravity').value === max, maxGravity, { timeout: 5000 }).catch(() => {})
  await a.waitForFunction(max => window.mira.params.get('world.gravity').value === max, maxGravity, { timeout: 5000 }).catch(() => {})
  const [speedB, gravB, gravA] = await b.evaluate(() => [window.mira.params.get('laser.speed').value, window.mira.params.get('world.gravity').value]).then(async (r) => [...r, await a.evaluate(() => window.mira.params.get('world.gravity').value)])
  check('shared slider reaches B', speedB === 250, { speedB })
  check('server clamps a shared slider for everyone', gravB === maxGravity && gravA === maxGravity, { gravA, gravB })
  await a.evaluate(() => window.mira.params.set('world.gravity', 9.81))
  })

  // 4 to 6 run as one step: the laser tag needs the "it" the ram passed, and the sounds both.
  // Every counter is read against the step's own start, so a second run proves the same thing.
  await step('tag', async ({ retried }) => {
  // The first run is the fixture: A is "it" and rams B, then B (now it) tags A. A second run
  // (after a dropped connection) starts from whoever the first run left as "it": that player
  // rams and the other tags back, the same rules with the roles taken from the room.
  // Reset scores after removing default bots, then verify Alice still holds it before the ram fixture.
  await a.evaluate(() => window.mira.params.set('game.mode', 1))
  await b.waitForFunction(() => window.miraNet.game.mode === 1)
  await a.evaluate(() => window.mira.params.set('game.mode', 0))
  if (!retried) await Promise.all([a, b].map(p => p.waitForFunction(id => window.miraNet.game.mode === 0 && window.miraNet.game.it === id, idA)))
  else await Promise.all([a, b].map(p => p.waitForFunction(ids => window.miraNet.game.mode === 0 && ids.includes(window.miraNet.game.it), [idA, idB])))
  const itStart = await a.evaluate(() => window.miraNet.game.it)
  const [H, V, idH, idV] = itStart === idB ? [b, a, idB, idA] : [a, b, idA, idB]
  const ramsBase = await both(() => window.miraNet.stats.rams)
  const hitsBase = await H.evaluate(() => window.miraNet.stats.hitsTaken)
  const callsBase = await Promise.all([H, V].map((p) => p.evaluate(() => window.__audioCalls.length)))
  // 4. Ram. The hunter (A on the first run) starts as "it". Park the other just ahead, then drive into it.
  // Wait for both vehicles to finish planet-arrival materialization before teleporting them,
  // so Materialize.pin() does not pull a still-materializing victim back onto the spawn pad.
  await Promise.all([H, V].map((p) => p.waitForFunction(() => !window.mira.materialize?.isMaterializing?.(window.mira.player), null, { timeout: 20000 })))
  const itBefore = itStart
  const hunterStart = await H.evaluate(() => {
    const s = window.mira.terrain.spawnPoint(0)
    window.mira.player.teleport(s.position, 0)
    return { x: s.position.x, z: s.position.z }
  })
  // The hunter goes first, and the victim only once its page has seen the hunter arrive. Placed together, the
  // hunter's jump back to the pad crosses the victim on the victim's page: that counts as the ram, "it" passes
  // before a key is pressed, and the hunter never hears one (3 of 6 recorded openings, 25 December 2026).
  await V.waitForFunction(({ peer, target }) => {
    const p = window.miraNet.remotes.get(peer)?.vehicle.body.translation()
    return !!p && Math.hypot(p.x - target.x, p.z - target.z) < 1
  }, { peer: idH, target: hunterStart }, { timeout: 20000 })
  const victimStart = await V.evaluate(() => {
    const s = window.mira.terrain.spawnPoint(0)
    s.position.z -= 7
    s.position.y = window.mira.terrain.heightAt(s.position.x, s.position.z) + 1.5
    window.mira.player.teleport(s.position, 0)
    return { x: s.position.x, z: s.position.z }
  })
  // Both players have joined and seen the mode reset. Allow a full room cooldown
  // from here, then verify both views of the fixture immediately before driving.
  await wait(await H.evaluate(() => window.mira.params.get('tag.cooldown').value * 1000))
  await H.bringToFront()
  await Promise.all([[H, idV, victimStart], [V, idH, hunterStart]].map(([page, peer, target]) =>
    page.waitForFunction(({ peer, target }) => {
      const remote = window.miraNet.remotes.get(peer)
      if (!remote?.responding || remote.paused) return false
      const p = remote.vehicle.body.translation()
      return Math.hypot(p.x - target.x, p.z - target.z) < 1
    }, { peer, target }, { timeout: 20000 })))
  await H.keyboard.down('KeyW')
  try {
    await H.waitForFunction(id => window.miraNet.game.it === id, idV, { timeout: 8000 }).catch(() => {})
  } finally {
    await H.keyboard.up('KeyW')
  }
  const rammed = await settle(async () => [...await both(() => window.miraNet.stats.rams), ...await both(() => window.miraNet.game.it)],
    ([rA, rB, iA, iB]) => rA - ramsBase[0] + rB - ramsBase[1] > 0 && iA === idV && iB === idV)
  const [ramsA, ramsB, itA, itB] = rammed.value
  check('ram detected', ramsA - ramsBase[0] + ramsB - ramsBase[1] > 0, { ramsA, ramsB, ramsBase, waitedMs: rammed.waitedMs })
  check('ramming passes "it" from A to B', (retried || itBefore === idA) && itA === idV && itB === idV, { itBefore, itA, itB, hunter: idH, waitedMs: rammed.waitedMs })

  // 5. Laser tag. Separate the two so no further contact passes "it" back, wait out the tag
  // cooldown, then the new "it" shoots at where it sees the hunter.
  await V.evaluate(() => {
    const a = window.mira.terrain.spawnPoint(0)
    const p = a.position.clone()
    p.z += 20
    p.y = window.mira.terrain.heightAt(p.x, p.z) + 1.5
    window.mira.player.teleport(p, 0)
  })
  await wait(3300)
  // A dropped connection may leave the other player holding "it". Start both samples
  // with this attempt's roles, even when the previous attempt used the same shot number.
  const [scoreBefore] = await Promise.all([
    H.evaluate(id => {
      window.__shotEvidence?.startAttempt('human', id, window.miraNet.id)
      return window.miraNet.game.scores[id] ?? 0
    }, idV),
    V.evaluate(id => window.__shotEvidence?.startAttempt('human', window.miraNet.id, id), idH),
  ])
  for (let i = 0; i < 6; i++) {
    await V.evaluate((id) => {
      const n = window.miraNet
      const target = n.remotes.get(id).vehicle.body.translation()
      n.fire(undefined, target)
    }, idH)
    const hit = await H.waitForFunction((base) => window.miraNet.stats.hitsTaken > base, hitsBase, { timeout: 1500 }).then(() => true, () => false)
    if (hit) break
    await wait(400)
  }
  const scored = await settle(() => H.evaluate((id) => [window.miraNet.stats.hitsTaken, window.miraNet.game.scores[id] ?? 0], idV), ([h, sc]) => h > hitsBase && sc === scoreBefore + 1)
  const hitsA = scored.value[0]
  const scoreSample = evidenceEnabled ? await H.evaluate((id) => ({value:window.miraNet.game.scores[id] ?? 0, at:performance.now(), evidence:window.__shotEvidence.snapshot('human')}), idV) : null
  const scoreAfter = evidenceEnabled ? scoreSample.value : await H.evaluate((id) => window.miraNet.game.scores[id] ?? 0, idV)
  check('victim detects the laser hit', hitsA > hitsBase, { hitsA, hitsBase, waitedMs: scored.waitedMs })
  const itNow = await H.evaluate(() => window.miraNet.game.it)
  check('"it" scores for a laser tag', scoreAfter === scoreBefore + 1, { scoreBefore, scoreAfter, it: itNow })

  // 6. Sounds. A heard B arrive at the start; the ram and the shot are heard in this run.
  const calls = (x) => evidenceEnabled ? x.calls : x
  // B's 'hit' frame can arrive a moment after A's page shows the score: wait up to 2 s for it
  // rather than sampling once. The bug this still catches is the shooter never hearing its hit.
  const heardHit = await settle(() => audioCalls(V), (x) => calls(x).slice(callsBase[1]).includes('laserHit'), 2000)
  const [soundSampleH, soundSampleV, soundSampleA] = [await audioCalls(H), heardHit.value, await audioCalls(a)]
  const [soundsA, soundsB] = [calls(soundSampleH), calls(soundSampleV)]
  check('sounds: A heard B materialize and the ram', calls(soundSampleA).includes('materialize') && soundsA.slice(callsBase[0]).some((c) => c.startsWith('impact:')), { soundsA })
  check('sounds: B heard its shot and the hit', soundsB.slice(callsBase[1]).includes('laserShot') && soundsB.slice(callsBase[1]).includes('laserHit'), { soundsB })
  if (evidenceEnabled) {
    const soundSampleB = soundSampleV
    const humanOriginals = (current ?? results).filter(r => ['victim detects the laser hit','"it" scores for a laser tag','sounds: B heard its shot and the hit'].includes(r.name)).map(r=>r.ok)
    check('matched human shot evidence at original samples', createShotDecision().seal({originals:humanOriginals,local:scoreSample.evidence,remote:soundSampleB.evidence,score:scoreAfter,scoreBefore,requireScore:true}).ok, {scoreSample,soundSampleB})
  }
  })

  // 7. Identity and name tags.
  await step('identity', async () => {
  await a.evaluate(() => window.miraNet.setProfile({ kind: 'buggy-syn3h', colors: { body: '#FF2200', accent: '#00ffcc' } }))
  // Wait for the colour: the kind is already the default, so waiting on it alone returned at
  // once and read the old colours whenever the link had real latency.
  await b.waitForFunction((id) => window.miraNet.players.get(id)?.colors[0] === '#ff2200', idA, { timeout: 5000 }).catch(() => {})
  const infoA = await b.evaluate((id) => window.miraNet.players.get(id), idA)
  check('vehicle kind and colours reach B', infoA?.kind === 'buggy-syn3h' && infoA.colors[0] === '#ff2200' && infoA.colors[1] === '#00ffcc', infoA)
  // Put B in front of A, looking back at it, so A's tag is on B's screen. 24 m off: at 14 the tag stood
  // up by the heading line and the gear's explanation, which labels keep clear of by design
  // (the left column's hard areas), and hid or showed depending on where the camera settled.
  // In front is the way the landing faces, which is chosen for its open ground, and B shoots from here
  // again in the bot step. A fixed 24 m along +z put B against a ramp of the base on Kalraith, and every
  // shot at the bot struck the ramp (25 December 2026).
  await a.evaluate(() => { const s = window.mira.terrain.spawnPoint(0); window.mira.player.teleport(s.position, 0) })
  const parkedB = await b.evaluate(() => {
    const s = window.mira.terrain.spawnPoint(0)
    s.position.x -= 24 * Math.sin(s.heading)
    s.position.z -= 24 * Math.cos(s.heading)
    s.position.y = window.mira.terrain.heightAt(s.position.x, s.position.z) + 1.5
    window.mira.player.teleport(s.position, s.heading + Math.PI)
    window.mira.camera?.clearCinematicPose?.(0)
    return { x: s.position.x, y: s.position.y, z: s.position.z }
  })
  const tagged = await settle(() => b.evaluate(() => [...document.querySelectorAll('.mira-nametags div')].map((d) => ({ text: d.textContent, display: d.style.display, opacity: d.style.opacity }))),
    (tags) => tags.some((t) => t.text.startsWith('Alice') && t.display === 'block' && Number(t.opacity) > 0.5))
  const tag = tagged.value
  check('B shows a name tag for A', tag.some((t) => t.text.startsWith('Alice') && t.display === 'block' && Number(t.opacity) > 0.5), { tag, waitedMs: tagged.waitedMs })
  await b.screenshot({ path: shot })
  // Dropped from 1.5 m, B must come to rest level and where it was put. Something it was dropped against
  // pushes it aside and then stands in its line of fire: say so here, not as a shot that missed.
  const rest = (await settle(() => b.evaluate((put) => {
    const { body } = window.mira.player, p = body.translation(), q = body.rotation(), v = body.linvel()
    return { put, at: p, moved: +Math.hypot(p.x - put.x, p.z - put.z).toFixed(2), fell: +(put.y - p.y).toFixed(2), up: +(1 - 2 * (q.x * q.x + q.z * q.z)).toFixed(3), speed: +Math.hypot(v.x, v.y, v.z).toFixed(2) }
  }, parkedB), (r) => r.fell > 0.3 && r.speed < 0.1)).value
  const [idleA, idleB] = await both(() => window.mira.params.get('daydream.seconds')?.value)
  check('B stands level where it was put, on open ground', rest.fell > 0.3 && rest.speed < 0.1 && rest.moved < 0.4 && rest.up > 0.95,
    { ...rest, daydreamSeconds: { Alice: idleA, Bob: idleB } })
  })

  // 8. Hidden tab heartbeat.
  await step('hidden tab', async () => {
  const beatsBase = await b.evaluate(() => window.miraNet.stats.heartbeats)
  await b.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const hid = await settle(async () => ({
    ...await a.evaluate((id) => { const r = window.miraNet.remotes.get(id); return { paused: r.paused, responding: r.responding } }, idB),
    beats: await b.evaluate(() => window.miraNet.stats.heartbeats),
    hud: await a.evaluate(() => document.getElementById('hud').textContent),
  }), (v) => v.paused && v.responding && v.beats - beatsBase >= 2 && v.hud.includes('(paused)'))
  const { hud: hudPaused, ...hiddenView } = hid.value
  check('hidden tab shows as paused, not lost', hiddenView.paused && hiddenView.responding && hiddenView.beats - beatsBase >= 2 && hudPaused.includes('(paused)'), { ...hiddenView, beatsBase, waitedMs: hid.waitedMs })
  await b.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const resumed = await settle(() => a.evaluate((id) => window.miraNet.remotes.get(id).paused, idB), (paused) => paused === false)
  check('returning tab resumes', resumed.value === false, { paused: resumed.value, waitedMs: resumed.waitedMs })

  })

  // 9. Exercise the actual manager in both Vite and production, without module imports.
  await step('bots', async () => {
  // A second run starts with no bot, as the first does.
  await a.evaluate(() => window.mira.params.set('bots.count', 0))
  await a.waitForFunction(() => window.mira.bots.vehicles.length === 0, null, { timeout: 8000 }).catch(() => {})
  await a.evaluate(() => {
    const s = window.mira
    const p = s.terrain.spawnPoint(0)
    // To the side of the landing: B stands in front of it (step 7) and shoots at the bot on it, so A,
    // a quarter turn away whichever way the landing faces, is never in the line.
    p.position.x += 20 * Math.cos(p.heading)
    p.position.z -= 20 * Math.sin(p.heading)
    p.position.y = s.terrain.heightAt(p.position.x, p.position.z) + 1.5
    s.player.teleport(p.position, 0)
    s.params.set('bots.canDrive', false); s.params.set('bots.tagBeams', false); s.params.set('bots.gameGear', false)
    // This step tests networking, not the frame rate: keep the one bot whatever a loaded
    // headless page measures (bots.keepCount), or the pacer may judge it away mid-step.
    if (s.params.get('bots.keepCount')) s.params.set('bots.keepCount', true)
    s.params.set('bots.count', 1)
    window.__bots = s.bots
  })
  const botMade = await a.waitForFunction(() => window.mira.bots.vehicles.length === 1, null, { timeout: 8000 }).then(() => true, () => false)
  check('host manager spawns a bot', botMade, {})
  const ownership = await both(() => window.mira.bots.remote)
  check('only the host bot manager drives', ownership[0] === false && ownership[1] === true, { ownership })
  if (botMade === true) {
    const BOT = 0xff00
    await b.waitForFunction((id) => window.miraNet.remotes.has(id), BOT, { timeout: 8000 }).catch(() => {})
    const seen = await settle(async () => [
      await b.evaluate((id) => { const r = window.miraNet.remotes.get(id); if (!r) return null; const t = r.vehicle.body.translation(); return [t.x, t.y, t.z] }, BOT),
      await a.evaluate(() => { const t = window.__bots.vehicles[0].body.translation(); return [t.x, t.y, t.z] }),
    ], ([view, real]) => view && d2(view, real) < 2)
    const [botView, botReal] = seen.value
    check('B sees the host\'s bot where it is', botView && d2(botView, botReal) < 2, { botView, botReal, waitedMs: seen.waitedMs })
    // Audio hears the other player and the bot on both sides (replica on B, own bot on A). B has
    // the bot's state from its first message, but shows it (and so hears it) only when its turn
    // in the arrival queue comes (src/net/arrivals.ts), so wait for that on both pages.
    const heard = await settle(() => both(() => [window.miraNet.audibleVehicles().length, window.miraNet.arrivals?.pending ?? 0]), (v) => v[0][0] === 2 && v[1][0] === 2)
    const audible = heard.value.map(([n]) => n), waitingToShow = heard.value.map(([, w]) => w)
    check('audio gets the other player and the bot', audible[0] === 2 && audible[1] === 2, { audible, waitingToShow, waitedMs: heard.waitedMs })
    const hitSoundsBefore = await b.evaluate(() => window.__audioCalls.filter((c) => c === 'laserHit').length)
    const judgedBefore = await a.evaluate(({shooter,victim}) => { window.__shotEvidence?.begin('bot',shooter,victim); return window.miraNet.stats.hitsJudged }, {shooter:idB,victim:BOT})
    for (let i = 0; i < 6; i++) {
      // Since v26.11.1708 the host's pacer or the quality governor can send a bot away when frames
      // look costly (a loaded test machine does). Wait for B to have it before each shot, and say
      // so plainly if it is gone, rather than reading a remote that is not there.
      const present = await b.waitForFunction((id) => !!window.miraNet.remotes.get(id)?.vehicle, BOT, { timeout: 5000 }).then(() => true, () => false)
      if (!present) throw new Error('the bot left (pacer or relief) before B could tag it; rerun')
      await b.evaluate((id) => {
        const n = window.miraNet
        window.__shotEvidence?.begin('bot',n.id,id)
        const target = n.remotes.get(id).vehicle.body.translation()
        n.fire(undefined, target)
      }, BOT)
      const ok = await a.waitForFunction((j) => window.miraNet.stats.hitsJudged > j, judgedBefore, { timeout: 2000 }).then(() => true, () => false)
      if (ok) break
      await wait(400)
    }
    await settle(async () => [await a.evaluate(() => window.miraNet.stats.hitsJudged), await b.evaluate(() => window.__audioCalls.filter((c) => c === 'laserHit').length)],
      ([judgedNow, hitsHeard]) => judgedNow > judgedBefore && hitsHeard > hitSoundsBefore)
    const judgedSample = evidenceEnabled ? await a.evaluate(() => ({value:window.miraNet.stats.hitsJudged,at:performance.now(),evidence:window.__shotEvidence.snapshot('bot')})) : null
    const judged = evidenceEnabled ? judgedSample.value : await a.evaluate(() => window.miraNet.stats.hitsJudged)
    const botSoundSample = evidenceEnabled ? await b.evaluate(() => ({value:window.__audioCalls.filter((c) => c === 'laserHit').length,at:performance.now(),evidence:window.__shotEvidence.snapshot('bot')})) : null
    const hitSeen = evidenceEnabled ? botSoundSample.value : await b.evaluate(() => window.__audioCalls.filter((c) => c === 'laserHit').length)
    const diag = { a: await a.evaluate(() => ({ lasers: window.miraNet.lasers.count, host: window.miraNet.isHost })), bFired: await b.evaluate(() => window.miraNet.stats.shotsFired) }
    check('host judges a laser hit on its bot', judged > judgedBefore && hitSeen > hitSoundsBefore, { judgedBefore, judged, hitSoundsBefore, hitSoundsOnB: hitSeen, ...diag })
    if (evidenceEnabled) check('matched bot shot evidence at original samples',createShotDecision().seal({originals:[(current ?? results).at(-1).ok],local:judgedSample.evidence,remote:botSoundSample.evidence}).ok,{judgedSample,botSoundSample})
  }
  await a.evaluate(() => { window.mira.params.set('bots.count', 0); window.mira.params.set('bots.gameGear', true) })
  })

  // 10. World seed, and a late joiner who arrives with a different one. Opening a page cannot
  // be repeated, so this step never runs twice.
  await step('seed and a late joiner', async () => {
  await a.evaluate(() => window.mira.params.set('world.seed', 4242))
  const onGround = (page) => page.evaluate(() => {
    const p = window.mira.player.body.translation()
    return { seed: window.mira.params.get('world.seed').value, y: +p.y.toFixed(2), ground: +window.mira.terrain.heightAt(p.x, p.z).toFixed(2) }
  })
  const landed = (v) => v.seed === 4242 && v.y > v.ground - 1 && v.y < v.ground + 6
  // The new ground can lie 13 m below the old one, and a busy machine falls slowly in real time: after
  // the usual 10 s Bob was still coming down on 1 January 2027 (#2055).
  const landing = async (page) => {
    const { value, waitedMs } = await settle(() => onGround(page), landed, 30000)
    return { ...value, waitedMs }
  }
  const seedB = await landing(b)
  check('seed reaches B and B stays on the new ground', landed(seedB), seedB)
  const c = await open('Carol', '&seed=777')
  // The third page gets the same time as the first two (#1490). On 28 December 2026 it connected just after the 30 s
  // it had here, and it was not playing yet; the ground is asked for only once it is.
  const opened = Date.now()
  await c.waitForFunction(() => window.miraNet?.connected && window.mira?.shell?.playing && !window.mira.shell.transitioning, null, { timeout: 120000 })
    .catch((error) => { throw new Error(`Carol's page was not connected and playing 120 s after it had opened: ${String(error?.message ?? error).split('\n')[0]}`) })
  console.log(`Carol's page plays ${((Date.now() - opened) / 1000).toFixed(1)} s after it had opened.`)
  ids.set('Carol', await c.evaluate(() => window.miraNet.id))
  const seedC = await landing(c)
  check('late joiner gets the room seed and lands on that ground', landed(seedC), seedC)

  }, { retryable: false })

  // 11. King of the Hill. Spy on the shell's match display and inject a seeded bot namer, as
  // main.ts would pass them.
  await step('king of the hill', async () => {
  // A second run starts a fresh round: King of the Hill is entered from another mode.
  if (await a.evaluate(() => window.miraNet.game.mode === 1)) {
    await a.evaluate(() => window.mira.params.set('game.mode', 0))
    await b.waitForFunction(() => window.miraNet.game.mode === 0, null, { timeout: 8000 }).catch(() => {})
  }
  await b.evaluate(() => {
    window.__match = []
    window.miraNet.ctx.setMatchState = (m) => window.__match.push(m)
    window.miraNet.ctx.names = (seed, kind) => `${kind}-${seed}`
  })
  await a.evaluate(() => window.mira.params.set('game.mode', 1))
  // Network state can arrive between frames; the marker updates on the next game step.
  await b.waitForFunction(() => window.miraNet.game.mode === 1 && window.miraNet.game.koth.zone && window.miraNet.hill.visible, null, { timeout: 8000 }).catch(() => {})
  const zone = await b.evaluate(() => window.miraNet.game.koth.zone)
  const markerShown = await b.evaluate(() => window.miraNet.hill.visible)
  check('mode switch reaches B with the host\'s zone', zone && markerShown, { zone, markerShown })
  if (zone) {
    /** Park a page's vehicle at a chosen world (x, z) inside the zone, at resting wheel height. */
    const park = (page, spot) => page.evaluate(({ x, z }) => {
      const THREE_V = window.mira.player.object.position.clone()
      THREE_V.set(x, window.mira.terrain.heightAt(x, z) + 0.72, z)
      window.mira.player.teleport(THREE_V, 0)
      const p = window.mira.player.body.translation()
      return { p: [p.x, p.y, p.z], lava: window.mira.terrain.liquidHeightAt?.(x, z) }
    }, spot)
    const score = (id) => a.evaluate((id) => window.miraNet.game.scores[id] ?? 0, id)
    // Pick two dry, flat spots >= 7 m apart inside the zone. On compact disc zones (inner <= 1,
    // such as a massif summit road landing with outer = 14 m), pair points across the centre of
    // the flat landing (r <= 3.8 m) rather than half-way to the outer cliff edge; on wide crater
    // rings (inner > 1), scan the mid-ring and always fall back to the lowest-slope dry pair.
    const [spotA, spotB] = await a.evaluate((zone) => {
      const { terrain } = window.mira
      const isDryXY = (x, z) => {
        const y = terrain.heightAt(x, z)
        const liq = terrain.liquidHeightAt?.(x, z) ?? -Infinity
        return Number.isFinite(y) && !(liq > y - 1) && y >= zone.yMin + 1 && y <= zone.yMax - 2
      }
      const localSlope = (x, z) => Math.max(
        Math.abs(terrain.heightAt(x + 2, z) - terrain.heightAt(x - 2, z)),
        Math.abs(terrain.heightAt(x, z + 2) - terrain.heightAt(x, z - 2)),
      )
      if (zone.inner <= 1) {
        const r = Math.min(3.8, Math.max(2.5, zone.outer * 0.3))
        let best = null, bestSlope = Infinity
        for (let k = 0; k < 32; k++) {
          const ang = (k * Math.PI) / 32
          const dx = Math.cos(ang) * r, dz = Math.sin(ang) * r
          const ax = zone.x + dx, az = zone.z + dz
          const bx = zone.x - dx, bz = zone.z - dz
          if (!isDryXY(ax, az) || !isDryXY(bx, bz)) continue
          const slope = Math.max(localSlope(ax, az), localSlope(bx, bz))
          if (slope < bestSlope) {
            bestSlope = slope
            best = [{ x: ax, z: az }, { x: bx, z: bz }]
          }
        }
        return best ?? [{ x: zone.x + r, z: zone.z }, { x: zone.x - r, z: zone.z }]
      }
      const r = (zone.inner + zone.outer) / 2
      const sep = Math.max(0.15, Math.min(Math.PI, 7 / Math.max(1, r)))
      const isDry = (ang, rad) => isDryXY(zone.x + Math.cos(ang) * rad, zone.z + Math.sin(ang) * rad)
      const isFlat = (ang) => {
        const hIn = terrain.heightAt(zone.x + Math.cos(ang) * (r - 5), zone.z + Math.sin(ang) * (r - 5))
        const hOut = terrain.heightAt(zone.x + Math.cos(ang) * (r + 5), zone.z + Math.sin(ang) * (r + 5))
        const dAng = 5 / Math.max(10, r)
        const hPrev = terrain.heightAt(zone.x + Math.cos(ang - dAng) * r, zone.z + Math.sin(ang - dAng) * r)
        const hNext = terrain.heightAt(zone.x + Math.cos(ang + dAng) * r, zone.z + Math.sin(ang + dAng) * r)
        return Math.abs(hOut - hIn) < 2.5 && Math.abs(hNext - hPrev) < 2.5
      }
      const offsets = r >= 20 ? [-sep, 0, sep, 2 * sep] : [0, sep]
      let bestAng = null, bestSlope = Infinity
      for (let k = 0; k < 64; k++) {
        const ang = (k * Math.PI * 2) / 64
        if (offsets.every((d) => isDry(ang + d, r) && isDry(ang + d, Math.max(0, r - 6)) && isDry(ang + d, r + 6) && isFlat(ang + d))) {
          const slope = Math.max(...offsets.map((d) => {
            const hIn = terrain.heightAt(zone.x + Math.cos(ang + d) * (r - 5), zone.z + Math.sin(ang + d) * (r - 5))
            const hOut = terrain.heightAt(zone.x + Math.cos(ang + d) * (r + 5), zone.z + Math.sin(ang + d) * (r + 5))
            return Math.abs(hOut - hIn)
          }))
          if (slope < bestSlope) { bestSlope = slope; bestAng = ang }
        }
      }
      if (bestAng === null) {
        for (let k = 0; k < 64; k++) {
          const ang = (k * Math.PI * 2) / 64
          if (!isDry(ang, r) || !isDry(ang + sep, r)) continue
          const slope = Math.max(
            localSlope(zone.x + Math.cos(ang) * r, zone.z + Math.sin(ang) * r),
            localSlope(zone.x + Math.cos(ang + sep) * r, zone.z + Math.sin(ang + sep) * r),
          )
          if (slope < bestSlope) { bestSlope = slope; bestAng = ang }
        }
      }
      const ang = bestAng ?? 0.3
      return [
        { x: zone.x + Math.cos(ang) * r, z: zone.z + Math.sin(ang) * r },
        { x: zone.x + Math.cos(ang + sep) * r, z: zone.z + Math.sin(ang + sep) * r },
      ]
    }, zone)
    const parkedA = await park(a, spotA)
    await b.evaluate(() => { const s = window.mira.terrain.spawnPoint(1); window.mira.player.teleport(s.position, 0) })
    // Wait for the server's result, rather than starting a four-second timer while a
    // loaded browser may still be delivering the teleport. Keep the scoring threshold.
    const scoringStart = Date.now()
    await a.waitForFunction((id) => window.miraNet.game.koth.holder === id && (window.miraNet.game.scores[id] ?? 0) >= 2, idA, { timeout: 15000 }).catch(() => {})
    const [holder, scoreA] = [await a.evaluate(() => window.miraNet.game.koth.holder), await score(idA)]
    check('A alone on the hill holds it and scores', holder === idA && scoreA >= 2, { holder, scoreA, parkedA, elapsedMs: Date.now() - scoringStart })
    await b.waitForFunction(() => window.__match.at(-1)?.scores.some((x) => x.name === 'Alice' && x.score >= 2), null, { timeout: 5000 }).catch(() => {})
    const held = await b.evaluate(() => window.__match.at(-1))
    check('match display: A holds, scores in seconds, target 60', held?.mode === 'koth' && held.holderName === 'Alice' && !held.holderIsYou && held.target === 60 && held.scores.find((x) => x.name === 'Alice')?.score >= 2 && held.scores.some((x) => x.you), held)
    await b.screenshot({ path: `${scratch}/syn3h-koth-far.png` })

    // A teleport stops a buggy for one tick. Hold both positions on the slope while the room
    // receives their ordinary poses and scores the stationary contest.
    const heldAxes = []
    try {
      for (const [page, spot] of [[a, spotA], [b, spotB]]) {
        const axes = await page.evaluate(() => {
          const body = window.mira.player.body
          const { x, y, z } = body.effectiveInvMass()
          body.lockTranslations(true, true)
          return [x > 0, y > 0, z > 0]
        })
        heldAxes.push({ page, axes })
        await park(page, spot)
      }
      const readContest = () => Promise.all([a, b].map(page => page.evaluate(([alice, bob]) => {
        const net = window.miraNet, game = net.game
        const pos = window.mira.player.body.translation()
        const peer = net.remotes.get(net.id === alice ? bob : alice)
        return {
          contested: game.koth.contested, hud: document.getElementById('hud').textContent.includes('CONTESTED'),
          alice: game.scores[alice] ?? 0, bob: game.scores[bob] ?? 0,
          position: [pos.x, pos.y, pos.z], peerAgeMs: peer ? Math.round(performance.now() - peer.lastPushedAt) : null,
        }
      }, [idA, idB])))
      // The room delivers any last solo point before its contest update. Both pages must have
      // received that update before the scoring window starts.
      const bothContested = rows => rows.every(r => r.contested && r.hud && r.alice === rows[0].alice && r.bob === rows[0].bob)
      const { value: before } = await settle(readContest, bothContested)
      await wait(2500)
      const after = await readContest()
      const steady = bothContested(before) && bothContested(after) && after[0].alice === before[0].alice && after[0].bob === before[0].bob
      check('B joins and the hill is contested, nobody scores', steady, { before, after })
      const cont = await b.evaluate(() => ({ last: window.__match.at(-1), updates: window.__match.length, botName: window.miraNet.displayName(0xff00) }))
      check('match display: contested, few updates, seeded bot name', cont.last?.contested === true && cont.last.holderName === null && cont.updates < 40 && cont.botName.startsWith('bot-4242:65280'), cont)
      await b.screenshot({ path: `${scratch}/syn3h-koth.png` })
    } finally {
      await Promise.all(heldAxes.map(({ page, axes }) => page.evaluate(([x, y, z]) => {
        window.mira.player.body.setEnabledTranslations(x, y, z, true)
      }, axes)))
    }

    // Into the lava lake, if this terrain has one at the summit caldera (or under the zone's centre).
    const lavaSpot = await b.evaluate((zone) => {
      const t = window.mira.terrain
      const s = t.summit?.()
      const candidates = s?.lake ? [{ x: s.x, z: s.z }, { x: zone.x, z: zone.z }] : [{ x: zone.x, z: zone.z }]
      for (const c of candidates) {
        if (t.liquidKindAt && t.liquidKindAt(c.x, c.z) !== 'lava') continue
        const y = t.liquidHeightAt?.(c.x, c.z) ?? -Infinity
        const ground = t.heightAt(c.x, c.z)
        if (Number.isFinite(y) && y > ground + 0.5) return { x: c.x, z: c.z, lavaAt: y, ground }
      }
      return null
    }, zone)
    if (lavaSpot) {
      const prevGeyser = await a.evaluate(() => window.mira.params.get('world.geyserInterval')?.value ?? null)
      try {
        if (prevGeyser !== null && prevGeyser !== 0) {
          await a.evaluate(() => window.mira.params.set('world.geyserInterval', 0))
          await b.waitForFunction(() => window.mira.params.get('world.geyserInterval')?.value === 0, null, { timeout: 5000 }).catch(() => {})
        }
        // Keep Alice's normal remote rendering active, with the lake in the camera's view.
        await a.evaluate(aimAtLava, lavaSpot)
        const stuckBase = await b.evaluate(() => window.miraNet.stats.stuck)
        await b.evaluate(({ x, z, lavaAt, ground }) => {
          const v = window.mira.player.object.position.clone()
          v.set(x, Math.max(ground + 0.6, lavaAt - 0.5), z)
          window.mira.player.teleport(v, 0)
        }, lavaSpot)
        const sunk = await settle(async () => ({
          outB: await a.evaluate((id) => window.miraNet.game.koth.out[id] ?? 0, idB),
          // B's own line, from its own physics (the room's echo is for everyone else).
          stuck: await b.evaluate(() => ({ count: window.miraNet.stats.stuck, visible: window.mira.player.object.visible, hud: document.getElementById('hud').textContent.match(/in the lava: off the hill[^\n]*/i)?.[0] ?? null })),
          observer: await a.evaluate(lavaObserverSample, idB),
        }), (v) => v.stuck.count === stuckBase + 1 && v.stuck.visible && v.stuck.hud && v.outB > 0 && v.observer.visible && v.observer.inView && v.observer.liquid === 'lava')
        const { outB, stuck, observer } = sunk.value
        const visibleOnA = observer.visible && observer.inView && observer.liquid === 'lava'
        check('lava sticks B: it sits out of the hill count but stays in the world', stuck.count === stuckBase + 1 && stuck.visible && stuck.hud && outB > 0 && visibleOnA, { stuck, outB, visibleOnA, observer, waitedMs: sunk.waitedMs })
        // Nothing but physics moves a player (AGENTS.md): after the old return delay and more, B is
        // still where it sank, still off the hill, and its line still says so: a steady line, not a
        // flicker. The pad is far from the lake, so a return would show as metres moved.
        const sank = await b.evaluate(() => { const p = window.mira.player.body.translation(); return { x: p.x, z: p.z } })
        await wait(4000)
        const after = await b.evaluate((sank) => {
          const p = window.mira.player.body.translation()
          return { moved: +Math.hypot(p.x - sank.x, p.z - sank.z).toFixed(1), visible: window.mira.player.object.visible, hud: document.getElementById('hud').textContent.match(/in the lava: off the hill[^\n]*/i)?.[0] ?? null }
        }, sank)
        const stillOut = await a.evaluate((id) => window.miraNet.game.koth.out[id] ?? 0, idB)
        check('B stays in the lava, never moved to its pad, off the hill with a steady line', after.visible && after.moved < 8 && after.hud && stillOut > 0, { ...after, stillOut })
      } finally {
        await a.evaluate(() => window.mira.camera.clearCinematicPose(0))
        if (prevGeyser !== null && prevGeyser !== 0) {
          await a.evaluate((v) => window.mira.params.set('world.geyserInterval', v), prevGeyser)
        }
      }
    } else {
      console.log('SKIP lava: no lava under the zone centre on this terrain')
    }
  }
  })

  // 12. A host whose tab is hidden hands host on (server/room.ts, HOST_AWAY_MS): the host
  // simulates the bots, so otherwise every guest watches them freeze. Alice hosts with a bot
  // that drives; her tab is hidden; within 5 s Bob is host and the bot moves on Bob's page;
  // Alice comes back as a guest. Last, because host does not come back to Alice.
  await step('host away', async () => {
  const hostAtStart = await a.evaluate(() => window.miraNet.game.host)
  if (hostAtStart !== idA) throw new Error(`Alice is not host at the start (host ${hostAtStart}); rerun`)
  // Step 11 leaves Bob in the caldera's lava, where no ground near him can take a bot: his bots
  // arrive at a spawn point instead (BotManager.spot) and drive over, so this step covers a
  // host in lava too.
  await a.evaluate(() => {
    const s = window.mira
    s.params.set('bots.canDrive', true); s.params.set('bots.canFire', false)
    if (s.params.get('bots.keepCount')) s.params.set('bots.keepCount', true)
    s.params.set('bots.count', 1)
  })
  const hasBot = await a.waitForFunction(() => window.mira.bots.vehicles.length >= 1 && !window.mira.bots.remote, null, { timeout: 10000 }).then(() => true, () => false)
  check('Alice hosts with a bot', hasBot, {})
  const hiddenAt = Date.now()
  await a.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const took = await settle(() => b.evaluate(() => window.miraNet.isHost), (host) => host === true, 10000)
  const tookMs = Date.now() - hiddenAt
  check('Bob is host within 5 s of Alice\'s tab hiding', took.value === true && tookMs <= 5000, { tookMs, waitedMs: took.waitedMs })
  // The bot is Bob's now: his manager simulates it, and it drives.
  const botOnB = await b.waitForFunction(() => !window.mira.bots.remote && window.mira.bots.vehicles.length >= 1, null, { timeout: 8000 }).then(() => true, () => false)
  const where = () => b.evaluate(() => { const v = window.mira.bots.vehicles[0]; if (!v) return null; const t = v.body.translation(); return [t.x, t.y, t.z] })
  // A bot that has just arrived settles out of its arrival before it drives (one arriving at a
  // spawn point far from a host in lava first finds its way): wait for it to move, up to 10 s.
  const p0 = botOnB ? await where() : null
  const drove = botOnB ? await settle(where, (p) => p && p0 && d2(p0, p) > 1, 10000) : { value: null, waitedMs: 0 }
  const p1 = drove.value
  check('the bot moves on Bob\'s page, simulated there', botOnB && p0 && p1 && d2(p0, p1) > 1, { botOnB, p0, p1, moved: p0 && p1 ? +d2(p0, p1).toFixed(2) : null, waitedMs: drove.waitedMs })
  await a.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const back = await settle(() => a.evaluate(() => ({ host: window.miraNet.game.host, isHost: window.miraNet.isHost, remote: window.mira.bots.remote, paused: window.miraNet.heartbeat?.paused ?? null })), (v) => v.isHost === false && v.remote === true && v.host !== 0)
  check('Alice comes back as a guest, Bob still host', back.value.isHost === false && back.value.remote === true && back.value.host === idB, { ...back.value, idB, waitedMs: back.waitedMs })
  await b.evaluate(() => window.mira.params.set('bots.count', 0))
  }, { retryable: false })

  const hud = await b.evaluate(() => document.getElementById('hud').textContent)
  console.log('B HUD:\n' + hud)
} catch (e) {
  check('no exception', false, { message: String(e?.message ?? e), stack: e?.stack })
} finally {
  try {
    if (evidenceEnabled) {
      saveShotEvidence('finally-start')
      try {
        finalCollectors = await captureShotCollectors()
        for(const name of ['Alice','Bob']) {
          const matches=finalCollectors.filter(c=>c.name===name)
          const c=matches[0]
          if(matches.length!==1 || c.error || c.partial || !Array.isArray(c.phases)) {
            evidenceCaptureFailures.push({name,error:c?.error??'Missing or invalid collector snapshot'}); continue
          }
          for(const label of ['human','bot']) {
            const phases=c.phases.filter(s=>s?.label===label)
            if(phases.length!==1 || phases[0].truncated || phases[0].overflow)
              evidenceCaptureFailures.push({name,label,error:'Missing, truncated or overflowed phase snapshot'})
          }
        }
        evidenceCaptureState = evidenceCaptureFailures.length ? 'failed' : 'complete'
      } catch(e) {
        evidenceCaptureState='failed'; evidenceCaptureFailures.push({error:String(e)})
      }
      saveShotEvidence('finally-collectors')
    }
    // The connection guards every message handler and counts what it catches
    // (Connection.handlerErrors): a caught throw would otherwise look like a missing effect, so any
    // count fails the run. Read while the pages are open; a page that cannot be read says so.
    for (const { name, page } of clients) {
      const counts = await page.evaluate(() => window.miraNet?.conn?.handlerErrors ?? {}).catch((e) => ({ unreadable: String(e).slice(0, 120) }))
      if (counts && (counts.unreadable || Object.values(counts).some((n) => n > 0))) handlerErrors.push({ name, counts })
    }
    if (errors.length || results.some(r => !r.ok)) await captureFailure().catch(e => console.error('Diagnostic capture failed', String(e)))
  } finally { await Promise.all(browsers.map((b) => b.close())) }
}

check('no message handler errors on any page', handlerErrors.length === 0, handlerErrors)
check('no page errors', errors.length === 0, errors)
const failed = results.filter((r) => !r.ok)
const evidenceFailed = evidenceEnabled && !evidenceComplete()
// release.sh checks the marker, not Node's exit code. Never print OK for incomplete evidence.
console.log(`NET SMOKE SUMMARY steps passed ${tally.passed}/${tally.steps}; drops ridden through ${tally.drops.length}${tally.drops.length ? ` (${tally.drops.join(', ')})` : ''}; connection errors ${transportErrors.length}${transportErrors.length ? ` (${transportErrors.map((t) => t.slice(0, 160)).join(' | ')})` : ''}; step retries ${tally.retries}/${MAX_STEP_RETRIES}${tally.legacy ? '; this build records no socket closes, so a dropped connection cannot be told from a game failure and no step was retried' : ''}`)
const crashed = crashedPages.length > 0 || failed.some((r) => isBrowserCrash(JSON.stringify(r.detail)))
// A crash is reported as what it is, never as a gameplay failure; tools/smoke-run.sh may restart once.
if (crashed) {
  console.log(`NET SMOKE BROWSER CRASHED (${crashedPages.join(', ') || 'a page'}): the browser running the check crashed; this is not a game or network failure`)
  process.exit(3)
}
console.log(failed.length ? `NET SMOKE FAILED (${failed.length})` : evidenceFailed ? 'NET SMOKE FAILED (incomplete shot evidence)' : `NET SMOKE OK, screenshot ${shot}`)
if (evidenceEnabled) console.log('SHOT EVIDENCE ACCEPTANCE',JSON.stringify({evidenceComplete:evidenceComplete(),evidenceCaptureState,evidenceCaptureFailures,evidenceWriteFailures}))
process.exit(failed.length || evidenceFailed ? 1 : 0)
