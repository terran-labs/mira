#!/usr/bin/env node
/**
 * Film Mira from inside the game, frame by frame, with nothing but the 3D picture in frame
 * (issue 535). A scene file (tools/lib/cinema-scene.mjs) says where, when, what and for how
 * long; this renders it to a ProRes 422 HQ master, BT.709 limited range, tagged.
 *
 *   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/cinema.mjs --scene path/to/scene.json
 *
 * Options:
 *   --scene     the scene file (required)
 *   --url       an already running game to film (not stopped); otherwise this tool serves a
 *               built client with tools/serve-stable.mjs
 *   --dir       the checkout whose dist/ to serve (default: this one; run npm run build first)
 *   --port      port for that server (default 5349)
 *   --out       where the film goes (default $MIRA_CINEMA_DIR, else ~/Movies/MiraWeekly); never
 *               inside the repository
 *   --no-blur   one draw a frame, whatever the scene says about motion blur
 *   --subframes N   sub-frames a frame for motion blur (overrides the scene)
 *   --frames N  record only the first N frames (a draft)
 *   --compare   a previous run's .json: report whether this run's hashed frames match it
 *
 * How a frame is made. Chrome runs headed on the real GPU (a software adapter is refused). The
 * game opens with ?capture=1 (nothing on the page but the canvas), enters its world and settles on
 * the browser's own clock. Then game.beginCapture takes the loop: from there the game runs only
 * when this tool steps it, on a clock of its own (src/core/clock.ts), so a frame that takes two
 * seconds to draw still shows the world exactly one frame after the one before, and two runs of
 * the same scene draw the same frames. Each recorded frame is drawn once, or with motion blur as
 * N sub-frames across the open shutter averaged in linear light on the GPU (Game.captureFrame).
 * Its pixels go from the page to this process over a local socket and straight into ffmpeg's
 * standard input; no frame is written to disk.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { parseArgs } from './lib/showcase-scenes.mjs'
import { ACCUMULATION_PARAMS, frameSteps, hashedFrames, proresArgs, readScene, sceneAddress, softwareAdapter } from './lib/cinema-scene.mjs'

const FFMPEG = process.env.FFMPEG ?? '/opt/homebrew/bin/ffmpeg'
// The same Chrome as tools/showcase.mjs: WebGPU on Metal, never throttled in the background.
const GPU_ARGS = ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']
const here = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(here, '..')

const options = parseArgs(process.argv.slice(2), ['scene', 'url', 'dir', 'port', 'out', 'no-blur', 'subframes', 'frames', 'compare'])
if (typeof options.scene !== 'string') throw new Error('--scene path/to/scene.json is required')
if (options.url && options.dir) throw new Error('Give at most one of --url or --dir')
const scenePath = resolve(options.scene)
const scene = readScene(JSON.parse(await readFile(scenePath, 'utf8')))
if (options['no-blur']) scene.blur = null
if (options.subframes !== undefined) {
  const n = Number(options.subframes)
  if (!Number.isInteger(n) || n < 1 || n > 64) throw new Error('--subframes takes 1 to 64')
  scene.blur = n === 1 ? null : { subframes: n, shutter: scene.blur?.shutter ?? 180 }
}
if (options.frames !== undefined) {
  const n = Number(options.frames)
  if (!Number.isInteger(n) || n < 1) throw new Error('--frames takes a whole number')
  scene.frames = Math.min(scene.frames, n)
}
const outDir = resolve(typeof options.out === 'string' ? options.out : process.env.MIRA_CINEMA_DIR ?? join(homedir(), 'Movies', 'MiraWeekly'))
const inRepo = relative(root, outDir)
if (!inRepo.startsWith('..') && !isAbsolute(inRepo)) throw new Error(`--out ${outDir} is inside the repository; films never go there`)
const runTag = Date.now().toString(36)
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
const baseName = `${scene.name}-${stamp}${scene.blur ? `-blur${scene.blur.subframes}` : ''}`
const output = join(outDir, `${baseName}.mov`)
const steps = frameSteps(scene.fps, scene.blur)
const hashAt = new Set(hashedFrames(scene.frames))
const t0 = Date.now()
const log = (text) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(7)} s] ${text}`)

// --- the game server --------------------------------------------------------------------
let server = null
let base = typeof options.url === 'string' ? options.url : null
const stopServer = () => { if (server && server.exitCode === null) server.kill('SIGTERM') }
process.on('exit', stopServer)

// --- the frame sink: pixels in from the page, straight on to ffmpeg -----------------------
let ffmpeg = null, ffmpegDone = null, ffmpegError = ''
const hashes = {}
let received = 0
const QUEUE_FRAMES = 3
let backlog = 0
const held = []
const frameBytes = scene.width * scene.height * 4
function startFfmpeg() {
  ffmpeg = spawn(FFMPEG, proresArgs({ width: scene.width, height: scene.height, fps: scene.fps, output }), { stdio: ['pipe', 'ignore', 'pipe'] })
  ffmpeg.stderr.on('data', (d) => { ffmpegError += d })
  ffmpegDone = new Promise((ok, fail) => ffmpeg.on('close', (code) => code === 0 ? ok() : fail(new Error(`ffmpeg exited ${code}: ${ffmpegError.trim().slice(0, 500)}`))))
  ffmpegDone.catch(() => {})
}
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-private-network': 'true' }
const sink = createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return }
  const url = new URL(req.url, 'http://sink')
  if (req.method !== 'POST' || url.pathname !== '/frame') { res.writeHead(404, CORS); res.end(); return }
  const index = Number(url.searchParams.get('i'))
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const frame = Buffer.concat(chunks)
    const fail = (status, text) => { res.writeHead(status, { ...CORS, 'content-type': 'text/plain' }); res.end(text) }
    if (frame.length !== frameBytes) return fail(400, `frame ${index}: ${frame.length} bytes, expected ${frameBytes}`)
    if (index !== received) return fail(400, `frame ${index} arrived, expected ${received}`)
    if (hashAt.has(index)) hashes[index] = createHash('sha256').update(frame).digest('hex')
    received++
    // Handed to ffmpeg at once; answered at once while at most QUEUE_FRAMES wait for the encoder,
    // otherwise when one has gone. The page draws the next frame while ffmpeg encodes this one, and
    // memory stays flat however long the shot.
    const reply = () => { res.writeHead(204, CORS); res.end() }
    backlog++
    ffmpeg.stdin.write(frame, () => { backlog--; while (held.length && backlog <= QUEUE_FRAMES) held.shift()() })
    if (backlog <= QUEUE_FRAMES) reply()
    else held.push(reply)
  })
})

/* eslint-disable no-undef */
// --- in-page steps -------------------------------------------------------------------------
/** The adapter Chrome gives WebGPU, before the game asks for its own. */
async function adapterInfo() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) return null
  const i = adapter.info ?? {}
  return { vendor: i.vendor, architecture: i.architecture, device: i.device, description: i.description, isFallbackAdapter: Boolean(i.isFallbackAdapter ?? adapter.isFallbackAdapter) }
}

function entered() {
  const s = window.mira, p = s?.player
  return Boolean(s?.shell?.playing && !s.shell.dropping && s.terrain.ready !== false && !s.game.holdDraws
    && (p.kind === 'jet' || p.kind === 'hovercraft' || p.wheelsGrounded > 0))
}

function botsArrived() {
  const s = window.mira, want = Math.min(Number(s.params.get('bots.count')?.value ?? 0), 64)
  return want === 0 || (s.bots.vehicles.length >= want && !s.bots.arriving &&
    s.bots.vehicles.every((b) => !b.object?.userData?.materializing && !b.body?.isKinematic?.()))
}

function setParams(values) {
  const s = window.mira, missing = []
  for (const [id, v] of Object.entries(values)) { if (s.params.get(id)) s.params.set(id, v); else missing.push(id) }
  return missing
}

/** Take the loop, put the player where the scene says, and run the preroll. */
async function beginShot({ scene, steps }) {
  const s = window.mira, c = s.capture
  c.begin({ epochMs: scene.epochMs, seed: scene.random })
  // Anchor the day on the capture's clock (dayCycle.ts anchors at the moment the hour is set).
  if (scene.timeOfDay !== null) s.params.set('sun.timeOfDay', scene.timeOfDay)
  // The player is set down where the scene says, or else again where it stands, to the decimetre
  // and the hundredth of a radian: how entry left it settling differs from run to run.
  {
    const V = s.game.camera.position.constructor, t = s.terrain, body = s.player.body
    const here = body.translation(), q = body.rotation()
    const heading = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y))
    const at = scene.start ?? { x: Math.round(here.x * 10) / 10, z: Math.round(here.z * 10) / 10, heading: Math.round(heading * 100) / 100 }
    const ground = Math.max(t.heightAt(at.x, at.z), t.liquidHeightAt?.(at.x, at.z) ?? -Infinity)
    s.player.teleport(new V(at.x, ground + (at.clearance ?? 1.2), at.z), at.heading ?? 0)
  }
  const frameMs = steps.reduce((sum, st) => sum + st.dtMs, 0)
  let drawn = 0
  for (let i = 0; i < scene.prerollFrames; i++) if (c.step(frameMs)) drawn++
  // The shot's own timeline starts at its first recorded frame.
  const hooks = []
  if (scene.camera && typeof s.camera?.playPath === 'function') { s.camera.playPath(scene.camera); hooks.push('camera.playPath') }
  if (scene.bots && typeof s.bots?.choreo?.play === 'function') { s.bots.choreo.play(scene.bots); hooks.push('bots.choreo.play') }
  window.__cinema = { inputs: scene.input.slice(), shotMs: 0 }
  return { drawn, hooks, canvas: [s.game.canvas.width, s.game.canvas.height] }
}

/**
 * Record the shot, all of it in the page: for each frame the keys due, the sub-frame steps, the
 * readback, and the pixels posted to the sink while the next frame draws (one post in flight).
 * Progress goes out as console lines the tool reads; the tool can stop it with __cinema.abort.
 */
async function recordShot({ frames, steps, sink, every }) {
  const s = window.mira, c = s.capture, cin = window.__cinema
  // The page's own clock is the capture's; the wall clock was kept for timing before the game ran.
  const wall = window.__cinemaWall
  const phases = { drawMs: 0, readMs: 0, sendWaitMs: 0 }
  let sending = null
  const send = async (index, pixels) => {
    const reply = await fetch(`${sink}/frame?i=${index}`, { method: 'POST', body: pixels })
    if (!reply.ok) throw new Error(await reply.text())
  }
  for (let index = 0; index < frames; index++) {
    if (cin.abort) throw new Error(cin.abort)
    const a = wall()
    for (const st of steps) {
      while (cin.inputs.length && cin.inputs[0].at * 1000 <= cin.shotMs) {
        const e = cin.inputs.shift()
        window.dispatchEvent(new KeyboardEvent(e.down ? 'keydown' : 'keyup', { code: e.code, bubbles: true }))
      }
      if (!c.step(st.dtMs, { grab: true, jitter: st.jitter })) throw new Error(`frame ${index}: the world was not drawn`)
      cin.shotMs += st.dtMs
    }
    const b = wall()
    const frame = await c.frame()
    const d = wall()
    if (frame.width !== s.game.canvas.width || frame.height !== s.game.canvas.height) throw new Error(`frame ${index} came back ${frame.width} x ${frame.height}`)
    if (sending) await sending
    const e = wall()
    sending = send(index, frame.pixels)
    phases.drawMs += b - a; phases.readMs += d - b; phases.sendWaitMs += e - d
    if ((index + 1) % every === 0 || index + 1 === frames) console.log('cinema:progress ' + JSON.stringify({ done: index + 1, ...phases }))
  }
  await sending
  return { width: s.game.canvas.width, height: s.game.canvas.height, phases }
}
/* eslint-enable no-undef */

// --- the run -------------------------------------------------------------------------------
let browser = null
const record = { scene: { ...scene, file: scenePath }, output, steps: steps.length, started: new Date().toISOString() }
try {
  await mkdir(outDir, { recursive: true })
  await new Promise((ok) => sink.listen(0, '127.0.0.1', ok))
  const sinkUrl = `http://127.0.0.1:${sink.address().port}`
  if (!base) {
    const dir = resolve(typeof options.dir === 'string' ? options.dir : root)
    const port = Number(options.port ?? 5349)
    if (!(port > 1024 && port < 65536)) throw new Error('Bad --port')
    server = spawn(process.execPath, [join(here, 'serve-stable.mjs'), '--dir', dir, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
    log(`server pid ${server.pid} on port ${port}: ${dir}`)
    await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(new Error('serve-stable did not start within 60 s')), 60000)
      server.stdout.on('data', (d) => { if (String(d).includes('listening')) { clearTimeout(timer); ok() } })
      server.once('exit', (code) => { clearTimeout(timer); fail(new Error(`serve-stable exited with ${code}`)) })
    })
    base = `http://127.0.0.1:${port}/`
  }
  const address = sceneAddress(base, scene, runTag)
  record.address = address
  log(`${scene.name}: ${scene.width} x ${scene.height}, ${scene.fps} fps, ${scene.frames} frames, ${scene.blur ? `${scene.blur.subframes} sub-frames over ${scene.blur.shutter} degrees` : 'one draw a frame'} -> ${output}`)

  browser = await chromium.launch({ channel: 'chrome', headless: false, args: GPU_ARGS })
  const context = await browser.newContext({ viewport: { width: scene.width / 2, height: scene.height / 2 }, deviceScaleFactor: 2 })
  // A wall clock for timing the phases of a frame: the capture replaces performance.now.
  await context.addInitScript(() => { const now = performance.now.bind(performance); window.__cinemaWall = () => now() })
  const page = await context.newPage()
  const errors = { page: [], gpu: [] }
  page.on('pageerror', (e) => errors.page.push(e.message))
  page.on('console', (m) => { const t = m.text(); if (/GPUValidationError|pipeline creation failed|device (was )?lost/i.test(t)) errors.gpu.push(t.slice(0, 300)) })
  await page.goto(address, { waitUntil: 'load' })
  const adapter = await page.evaluate(adapterInfo)
  const software = softwareAdapter(adapter)
  if (software) throw new Error(`Refusing to film on ${software}: Chrome must run on the real GPU`)
  record.adapter = adapter
  log(`adapter: ${[adapter.vendor, adapter.architecture, adapter.description].filter(Boolean).join(' ')}`)
  await page.waitForFunction(() => window.mira?.game?.tick > 30, null, { timeout: 180000 })
  record.build = await page.evaluate(() => fetch('build.json').then((r) => r.ok ? r.json() : null).catch(() => null))
  const backend = await page.evaluate(() => window.mira.game.backend)
  if (backend !== 'webgpu') throw new Error(`The game started on ${backend}, not WebGPU`)

  // The look, fixed: the scene's level by hand, no idle autopilot, the sun held or turning at the
  // scene's pace, no interface, and for motion blur the game's own blur and temporal smoothing off.
  const look = {
    'gfx.auto': false, 'gfx.quality': scene.quality, 'daydream.seconds': 0, 'sun.dayLength': scene.dayLength, 'hud.mode': 2,
    ...(scene.timeOfDay !== null ? { 'sun.timeOfDay': scene.timeOfDay } : {}),
    ...(scene.blur ? ACCUMULATION_PARAMS : {}),
    ...scene.params,
  }
  const missing = await page.evaluate(setParams, look)
  if (missing.length) log(`not in this build, skipped: ${missing.join(', ')}`)
  record.params = look

  log('entering the world')
  await page.waitForFunction(entered, null, { timeout: 180000, polling: 250 })
  await page.waitForFunction(botsArrived, null, { timeout: 120000, polling: 250 }).catch(() => log('warning: not every bot arrived within 120 s'))
  // Settle on the browser's clock: shaders built, the level loaded, a run of quiet checks.
  const settled = await page.evaluate(async () => {
    const g = window.mira.game, start = performance.now()
    let calm = 0
    while (performance.now() - start < 120000) {
      await new Promise((ok) => setTimeout(ok, 100))
      const busy = (g.performance.pipelinesFresh ?? 0) > 0 || g.quality.isLoading
      calm = busy ? 0 : calm + 1
      if (calm >= 30) return Math.round(performance.now() - start)
    }
    return -1
  })
  if (settled < 0) log('warning: the renderer was still building after 120 s')
  await page.evaluate(() => document.fonts.ready)

  // The drawing buffer must be the film's size: Ultra draws at pixel ratio 2, the window is half.
  let canvas = await page.evaluate(() => [window.mira.game.canvas.width, window.mira.game.canvas.height])
  if (canvas[0] !== scene.width || canvas[1] !== scene.height) {
    await page.evaluate((w) => { const g = window.mira.game; g.renderer.setPixelRatio(w / innerWidth) }, scene.width)
    await page.waitForTimeout(500)
    canvas = await page.evaluate(() => [window.mira.game.canvas.width, window.mira.game.canvas.height])
  }
  if (canvas[0] !== scene.width || canvas[1] !== scene.height) throw new Error(`The canvas is ${canvas.join(' x ')}, not ${scene.width} x ${scene.height}`)
  record.quality = await page.evaluate(() => window.mira.game.quality.getQualityState?.()?.name ?? null)
  record.loadSeconds = Math.round((Date.now() - t0) / 100) / 10
  log(`ready at ${record.quality}, canvas ${canvas.join(' x ')}`)

  const prerollStart = Date.now()
  const shot = await page.evaluate(beginShot, { scene, steps })
  record.hooks = shot.hooks
  log(`capture began; ${scene.prerollFrames} preroll frames in ${((Date.now() - prerollStart) / 1000).toFixed(1)} s${shot.hooks.length ? `; started ${shot.hooks.join(', ')}` : ''}`)

  startFfmpeg()
  const recordStart = Date.now()
  const progress = (text) => {
    const p = JSON.parse(text), spent = (Date.now() - recordStart) / 1000, each = spent / p.done
    const per = (k) => (p[k] / p.done).toFixed(0)
    log(`frame ${p.done}/${scene.frames}: ${(each * 1000).toFixed(0)} ms a frame (draw ${per('drawMs')}, read back ${per('readMs')}, wait to send ${per('sendWaitMs')}), about ${Math.round(each * (scene.frames - p.done))} s to go`)
  }
  page.on('console', (m) => { const t = m.text(); if (t.startsWith('cinema:progress ')) progress(t.slice(16)) })
  // A WebGPU error mid-shot means a frame may be stale: stop the recording rather than keep it.
  const watch = setInterval(() => { if (errors.gpu.length) page.evaluate((m) => { window.__cinema.abort = m }, `WebGPU error while recording: ${errors.gpu[0]}`).catch(() => {}) }, 1000)
  let shotResult
  try { shotResult = await page.evaluate(recordShot, { frames: scene.frames, steps, sink: sinkUrl, every: scene.fps }) }
  finally { clearInterval(watch) }
  if (errors.gpu.length) throw new Error(`${errors.gpu.length} WebGPU errors while recording, first: ${errors.gpu[0]}`)
  if (received !== scene.frames) throw new Error(`the sink received ${received} of ${scene.frames} frames`)
  ffmpeg.stdin.end()
  await ffmpegDone
  record.recordSeconds = Math.round((Date.now() - recordStart) / 100) / 10
  record.msPerFrame = Math.round(record.recordSeconds * 1000 / scene.frames)
  record.phaseMsPerFrame = Object.fromEntries(Object.entries(shotResult.phases).map(([k, v]) => [k, Math.round(v / scene.frames)]))
  await page.evaluate(() => window.mira.capture.end())
  record.bytes = (await stat(output)).size
  record.hashes = hashes
  record.pageErrors = errors.page
  record.totalSeconds = Math.round((Date.now() - t0) / 100) / 10
  await writeFile(join(outDir, `${baseName}.json`), JSON.stringify(record, null, 2) + '\n')
  log(`done: ${output}, ${(record.bytes / 2 ** 20).toFixed(1)} MiB; recording ${record.recordSeconds} s (${record.msPerFrame} ms a frame), total ${record.totalSeconds} s`)
  for (const [i, h] of Object.entries(hashes)) log(`frame ${i} sha256 ${h.slice(0, 16)}`)
  if (typeof options.compare === 'string') {
    const before = JSON.parse(await readFile(resolve(options.compare), 'utf8')).hashes ?? {}
    const same = Object.keys(hashes).filter((i) => before[i] === hashes[i]), differ = Object.keys(hashes).filter((i) => i in before && before[i] !== hashes[i])
    log(`compared with ${options.compare}: ${same.length} hashed frames the same, ${differ.length} different${differ.length ? ` (${differ.join(', ')})` : ''}`)
  }
} catch (error) {
  if (ffmpeg && ffmpeg.exitCode === null) ffmpeg.kill('SIGTERM')
  throw error
} finally {
  await browser?.close().catch(() => {})
  sink.close()
  stopServer()
}
