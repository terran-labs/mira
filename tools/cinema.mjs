#!/usr/bin/env node
/**
 * Film Mira from inside the game, frame by frame, with nothing but the 3D picture in frame
 * (issue 535). A scene file (tools/lib/cinema-scene.mjs, or tools/scenes/cinema as written) says
 * where, when, what and for how long; this renders it to a ProRes 422 HQ master, BT.709 limited
 * range, tagged, or with --draft to a quick HEVC film for working on a scene.
 *
 *   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/cinema.mjs --scene path/to/scene.json
 *
 * Options:
 *   --scene     the scene file (required)
 *   --draft     1920 x 1080 (1080 x 1920 for a vertical scene), one draw a frame, HEVC on the
 *               Mac's media engine (.mp4): for iterating on a scene before a master
 *   --encoder   prores_ks (the master's default), prores_videotoolbox, hevc_videotoolbox (the
 *               draft's default) or h264_videotoolbox
 *   --url       an already running game to film (not stopped); otherwise this tool serves a
 *               built client with tools/serve-stable.mjs
 *   --dir       the checkout whose dist/ to serve (default: this one; run npm run build first)
 *   --port      port for that server (default 5349)
 *   --channel   production or beta: the release channel whose defaults the game runs with (overrides
 *               the scene's `channel`; default production). Beta serves the page at beta.localhost,
 *               which the game takes for the beta channel by its own hostname rule (shared/channel.ts)
 *   --out       where the film goes (default $MIRA_CINEMA_DIR, else ~/Movies/MiraWeekly); never
 *               inside the repository
 *   --open-gate film 4:3 (3840 x 2880, or 2880 x 3840 for a vertical scene) with the scene's own
 *               frame as the exact centre crop: the horizontal field of view the shot was composed
 *               with is held, with more picture above and below, so scene files need no edits.
 *               Or --open-gate 16x9 with the scene's resolution already the master's size. The
 *               clip's record gives the master size and the 16:9, 4:5 and 9:16 crops (`crops`)
 *   --film      the film look: Ultra with its ranges and steps raised to the registry's maxima
 *               (FILM_PARAMS in tools/lib/cinema-scene.mjs); the scene's own params still win
 *   --no-stills skip the review still and contact sheet written beside every film
 *   --realtime  a draft encoded in the page (tools/lib/cinema-realtime.mjs): stepped frame by frame
 *               exactly as any capture, but each frame goes to the browser's hardware video encoder
 *               instead of being read back and sent to ffmpeg; no sub-frames, lens, matte or hashes
 *   --browser   a Chrome to film in over CDP (tools/cinema-takes.mjs): its page is reused when it is
 *               already in this scene's world (planet, seed, channel, query and vehicle choice), so
 *               a warm take skips loading and entering the world; otherwise the page goes there
 *   --served    the server for --dir is already listening on --port (tools/cinema-takes.mjs)
 *   --allow-start-fault  keep the exit status 0 when the start-state check finds a fault (the
 *               record and console still say START-STATE FAULT; tools/lib/cinema-start.mjs)
 *   --no-blur   one draw a frame, whatever the scene says about motion blur
 *   --subframes N   sub-frames a frame for motion blur (overrides the scene)
 *   --frames N  record only the first N frames
 *   --compare   a previous run's .json: report whether this run's hashed frames match it
 *   --trace N   log the player's and every bot's drawn and physics position at each sub-frame of
 *               recorded frame N; N-M logs the first sub-frame of each frame from N to M
 *   --replay    a take file to replay (as a scene's "replay"): the same moment again, filmed with
 *               this scene's camera, lens and time ramp (tools/lib/cinema-take.mjs)
 *   --no-take   do not write the take; by default every run that is not a replay writes one,
 *               <film>.take.json.gz, beside its record
 *   --matte     also write a subject matte clip and per-frame boxes (a scene's "matte"; issue 619)
 *   --no-lens   ignore the scene's lens (depth of field; issue 619)
 *   --force     film the shot even when a clip of exactly this shot exists (issue 619 item 9:
 *               otherwise a shot whose scene, build, settings and tool are unchanged is skipped)
 *   --check     only say whether the shot needs filming: exit 0 if unchanged, 3 if not (the batch
 *               tool asks this before queueing a shot for a heavy slot)
 *   --segment N frames a resumable part holds (default 60): an interrupted take keeps its finished
 *               parts and the next run of the same shot records from where they end
 *
 * How a frame is made. Chrome runs headed on the real GPU (a software adapter is refused). The
 * game opens with ?capture=1, enters its world and settles on the browser's own clock: shaders
 * built, terrain streamed, the bots' fleet fixed with no arrival or departure under way. Then
 * game.beginCapture takes the loop: from there the game runs only when this tool steps it, on a
 * clock of its own (src/core/clock.ts), from the same start in every run, after a fixed number of
 * preroll frames. Each recorded frame is drawn once, or with motion blur as N sub-frames across
 * the open shutter averaged in linear light on the GPU (Game.captureFrame). Its pixels go from the
 * page over a local WebSocket (about seven times faster than an HTTP post of the same bytes,
 * measured 10 December 2026) straight into ffmpeg's standard input; no frame is written to disk.
 * Every run prints where a frame's time went.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir, loadavg } from 'node:os'
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { tsImport } from 'tsx/esm/api'
import { WebSocketServer } from 'ws'
import { parseArgs } from './lib/showcase-scenes.mjs'
import { servedBuild, stampFrame, stampText } from './lib/cinema-build.mjs'
// Takes (issue 619): record every capture's vehicles, replay one with another camera.
import { drawnDifference, readTake, replayScene, writeTake } from './lib/cinema-take.mjs'
import { judgeStart, sampleStart, startLines } from './lib/cinema-start.mjs'
import { worldKey } from './lib/cinema-takes.mjs'
import { driftText, lookDrift, pageHoldLook, pageLookState, placeAtStart, portTaken, servedMismatch } from './lib/cinema-look.mjs' // issue 619: the scene's settings are the world filmed
import { REALTIME_CODECS, REALTIME_KEY_SECONDS, REALTIME_QUEUE, pageRealtimeEncoder, realtimeBitrate, realtimeMuxArgs, realtimeRefusals } from './lib/cinema-realtime.mjs'
import { ACCUMULATION_PARAMS, ENCODERS, MAX_SUBFRAMES, applyAxes, axesAt, cameraKeyWarnings, clockRateAt, draftOf, encoderArgs, frameSteps, hashedFrames, readScene, sceneAddress, softwareAdapter } from './lib/cinema-scene.mjs'
import { LENS_MIN_SUBFRAMES, apertureSamples, blendFocus, lensAt, lensCleanliness, subjectBoxes } from './lib/cinema-lens.mjs'
import { DEFAULT_SEGMENT_FRAMES, findUnchanged, joinParts, openParts, partWriter, shotIdentity } from './lib/cinema-parts.mjs' // issue 619 item 9

const FFMPEG = process.env.FFMPEG ?? '/opt/homebrew/bin/ffmpeg'
// The same Chrome as tools/showcase.mjs: WebGPU on Metal, never throttled in the background.
const GPU_ARGS = ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']
const here = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(here, '..')

// --- cleanup on every way out, set before anything is started ------------------------------
let stampLabel = null
let server = null, ffmpeg = null, browser = null, sink = null, served = null
/** Issue 619: the dist this run serves, which the page's own server must name (serve-stable /__served). */
let servedRoot = null
/** The game's address: --url, or the server this tool started. */
const base = () => typeof options.url === 'string' ? options.url : served
const stopServer = () => { if (server && server.exitCode === null) server.kill('SIGTERM') }
const stopFfmpeg = () => { if (ffmpeg && ffmpeg.exitCode === null && ffmpeg.signalCode === null) ffmpeg.kill('SIGTERM') }
process.on('exit', () => { stopFfmpeg(); stopServer(); try { if (matteFfmpeg?.exitCode === null) matteFfmpeg.kill('SIGTERM') } catch { /* not started */ } })
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    console.error(`cinema: ${signal}, stopping`)
    stopFfmpeg(); stopServer()
    Promise.race([browser?.close(), new Promise((ok) => setTimeout(ok, 5000))]).finally(() => process.exit(signal === 'SIGINT' ? 130 : 143))
  })
}

/** `promise`, or an error naming `what` after `ms`. */
/**
 * The review still (the middle frame) and a contact sheet of twelve frames, beside the film, as
 * 8-bit PNG (rgb24, the frame exactly as ffmpeg decodes it). A still taken from a 10-bit film with a plain ffmpeg command comes out as 16-bit
 * PNG, which some image viewers draw with heavy banding (10 December 2026: footage was taken for
 * posterised until the same stills were read at 8 bits). Masters stay as they are. A failure here
 * is reported and leaves the film alone.
 */
async function reviewStills(film, base, seconds) {
  const still = join(outDir, `${base}-still.png`), sheet = join(outDir, `${base}-sheet.png`)
  const run = (args) => new Promise((ok, fail) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => { err += d })
    const timer = setTimeout(() => p.kill('SIGKILL'), 120000)
    p.on('close', (code) => { clearTimeout(timer); code === 0 ? ok() : fail(new Error(err.trim().slice(0, 300) || `ffmpeg ${code}`)) })
  })
  const eightBit = ['-pix_fmt', 'rgb24']
  try {
    await run(['-ss', String(Math.max(0, seconds / 2)), '-i', film, '-frames:v', '1', ...eightBit, still])
    await run(['-i', film, '-vf', `fps=${(12 / Math.max(seconds, 1e-3)).toFixed(6)},scale=640:-2,tile=4x3`, '-frames:v', '1', ...eightBit, sheet])
    log(`review still ${still}, contact sheet ${sheet} (8-bit PNG)`)
    return { still, sheet }
  } catch (error) {
    log(`warning: review stills not written: ${error.message}`)
    return null
  }
}

function within(promise, ms, what) {
  let timer
  return Promise.race([promise, new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(`${what} took longer than ${Math.round(ms / 1000)} s`)), ms) })])
    .finally(() => clearTimeout(timer))
}

const options = parseArgs(process.argv.slice(2), ['scene', 'draft', 'encoder', 'url', 'dir', 'port', 'out', 'no-blur', 'subframes', 'frames', 'compare', 'trace', 'channel', 'open-gate', 'film', 'no-stills', 'replay', 'no-take', 'matte', 'no-lens', 'force', 'segment', 'check', 'allow-start-fault', 'realtime', 'browser', 'served'])
if (typeof options.scene !== 'string') throw new Error('--scene path/to/scene.json is required')
if (options.url && options.dir) throw new Error('Give at most one of --url or --dir')
const scenePath = resolve(options.scene)
let rawScene = JSON.parse(await readFile(scenePath, 'utf8'))
// A replay (issue 619): the recording's scene, with this scene's camera, lens and timing over it.
const replayFile = typeof options.replay === 'string' ? resolve(options.replay) : typeof rawScene.replay === 'string' ? resolve(scenePath, '..', rawScene.replay) : null
const replayTake = replayFile ? await readTake(replayFile) : null
if (replayTake) {
  const { scene: merged, ignored } = replayScene(rawScene, replayTake.meta.scene)
  if (ignored.length) console.log(`cinema: a replay keeps the recording's ${ignored.join(', ')}; this scene's are not used`)
  rawScene = merged
}
if (options['open-gate'] !== undefined) rawScene.openGate = options['open-gate']
if (options.film) rawScene.film = true
let scene = readScene(rawScene)
// The hour the scene sets, by either field, is set again on the capture's clock (beginShot).
scene.timeOfDay ??= typeof scene.params['sun.timeOfDay'] === 'number' ? scene.params['sun.timeOfDay'] : null
// A real-time draft is a draft (1920 on its long side), encoded in the page.
const realtime = Boolean(options.realtime)
const draft = Boolean(options.draft) || realtime
if (draft) scene = draftOf(scene)
if (options['no-blur']) scene.blur = null
if (options.subframes !== undefined) {
  const n = Number(options.subframes)
  if (!Number.isInteger(n) || n < 1 || n > MAX_SUBFRAMES) throw new Error(`--subframes takes 1 to ${MAX_SUBFRAMES}`) // issue 619: cap
  scene.blur = n === 1 ? null : { subframes: n, shutter: scene.blur?.shutter ?? 180 }
}
if (options.frames !== undefined) {
  const n = Number(options.frames)
  if (!Number.isInteger(n) || n < 1) throw new Error('--frames takes a whole number')
  scene.frames = Math.min(scene.frames, n)
}
// --- issue 619: the lens needs sub-frames to average; a matte can come with any take ---
if (options['no-lens']) scene.lens = null
if (options.matte) scene.matte ??= { creatures: true }
const lensWarnings = []
if (scene.lens && !scene.blur) { lensWarnings.push('the scene\'s lens is ignored: depth of field needs sub-frames (motion blur, or --subframes 16 or more)'); scene.lens = null }
else if (scene.lens && scene.blur.subframes < LENS_MIN_SUBFRAMES) lensWarnings.push(`only ${scene.blur.subframes} sub-frames for the lens: out-of-focus areas will show separate copies; use ${LENS_MIN_SUBFRAMES} or more`)
// --- end issue 619 ---
const channel = typeof options.channel === 'string' ? options.channel : scene.channel ?? 'production'
if (channel !== 'production' && channel !== 'beta') throw new Error('--channel takes production or beta')
if (realtime) {
  const no = realtimeRefusals(scene, options)
  if (no.length) throw new Error(`--realtime cannot: ${no.join('; ')}`)
}
const encoder = realtime ? 'webcodecs' : typeof options.encoder === 'string' ? options.encoder : draft ? 'hevc_videotoolbox' : 'prores_ks'
if (!realtime && !ENCODERS[encoder]) throw new Error(`--encoder takes ${Object.keys(ENCODERS).join(', ')}`)
const ext = realtime ? 'mp4' : ENCODERS[encoder].ext
const outDir = resolve(typeof options.out === 'string' ? options.out : process.env.MIRA_CINEMA_DIR ?? join(homedir(), 'Movies', 'MiraWeekly'))
const inRepo = relative(root, outDir)
if (!inRepo.startsWith('..') && !isAbsolute(inRepo)) throw new Error(`--out ${outDir} is inside the repository; films never go there`)
const runTag = Date.now().toString(36)
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
const baseName = `${scene.name}-${stamp}${draft ? '-draft' : ''}${scene.blur ? `-blur${scene.blur.subframes}` : ''}`
const output = join(outDir, `${baseName}${realtime ? '-realtime' : ''}.${ext}`)
// Issue 619: the matte clip and its boxes, beside the film.
const matteOutput = scene.matte ? join(outDir, `${baseName}-matte.${ext}`) : null
const boxesOutput = scene.matte ? join(outDir, `${baseName}-boxes.json`) : null
const steps = frameSteps(scene.fps, scene.blur)
const hashAt = new Set(hashedFrames(scene.frames))
const t0 = Date.now()
const PHASES = ['total', 'draw', 'gpu', 'map', 'copy', 'readOther', 'send', 'sendWait']
/** --trace N or N-M as [first, last] recorded frame; [-1, -1] for none. */
function traceRange(text) {
  if (text === undefined) return [-1, -1]
  const m = /^(\d+)(?:-(\d+))?$/.exec(String(text))
  if (!m) throw new Error('--trace takes a frame N or a range N-M')
  return [Number(m[1]), Number(m[2] ?? m[1])]
}
/** Mean milliseconds a frame in each page phase, as one line. */
const breakdown = (p, n) => PHASES.map((k) => `${k} ${(p[k + 'Ms'] / n).toFixed(1)}`).join(', ')
const load = () => loadavg().map((l) => l.toFixed(1)).join(' ')
const log = (text) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(7)} s] ${text}`)
// Camera keys on the camera clock (cinema-scene.mjs cameraKeyWarnings): keys the shot never reaches.
for (const w of cameraKeyWarnings(scene)) log(`warning: ${w}`)

// --- the frame sink: pixels in from the page over a WebSocket, straight on to ffmpeg -------------
let ffmpegDone = null, ffmpegError = ''
const hashes = {}
let received = 0
const QUEUE_FRAMES = 3
/** Sink timings, summed: ffmpeg taking a frame (write to its callback), and when it began and ended. */
const sinkStats = { encodeMs: 0, firstWriteAt: 0, lastDoneAt: 0 }
let backlog = 0
const held = []
// Three bytes a pixel: the page packs RGB on the GPU (Game.captureFrame('rgb')), a quarter fewer
// bytes over the socket than RGBA, and the socket is the slowest part of a 4K frame.
const frameBytes = scene.width * scene.height * 3
/** Real-time drafts: the page's encoded stream, copied into the film once the page names its codec. */
const realtimeStats = { codec: null, chunks: 0, bytes: 0, frames: null }
function onRealtime(data, binary) {
  if (!binary) {
    const [word, value] = String(data).split(' ')
    if (word === 'codec') {
      realtimeStats.codec = value
      ffmpeg = spawn(FFMPEG, realtimeMuxArgs({ format: value, fps: scene.fps, output }), { stdio: ['pipe', 'ignore', 'pipe'] })
      ffmpeg.stderr.on('data', (d) => { ffmpegError += d })
      ffmpeg.stdin.on('error', (e) => { ffmpegError += `\nstdin: ${e.message}` })
      ffmpegDone = new Promise((ok, fail) => ffmpeg.on('close', (code, signal) => code === 0 ? ok() : fail(new Error(`ffmpeg exited ${code ?? signal}: ${ffmpegError.trim().slice(0, 800)}`))))
      ffmpegDone.catch(() => {})
    } else if (word === 'end') realtimeStats.frames = Number(value)
    return
  }
  realtimeStats.chunks++; realtimeStats.bytes += data.length
  sinkStats.firstWriteAt ||= performance.now()
  ffmpeg.stdin.write(data)
}
function startFfmpeg() {
  if (realtime) return // started when the page names its codec (onRealtime)
  if (parts) { ffmpeg = writerFor('film', 'rgb24'); ffmpeg.once = (e, cb) => ffmpeg.done.then(cb, cb); ffmpegDone = ffmpeg.done; return } // issue 619 item 9
  ffmpeg = spawn(FFMPEG, encoderArgs({ width: scene.width, height: scene.height, fps: scene.fps, output, encoder, input: 'rgb24' }), { stdio: ['pipe', 'ignore', 'pipe'] })
  ffmpeg.stderr.on('data', (d) => { ffmpegError += d })
  // A closed pipe (ffmpeg gone) is reported through ffmpegDone with ffmpeg's own words, not thrown here.
  ffmpeg.stdin.on('error', (e) => { ffmpegError += `\nstdin: ${e.message}` })
  ffmpegDone = new Promise((ok, fail) => ffmpeg.on('close', (code, signal) => code === 0 ? ok() : fail(new Error(`ffmpeg exited ${code ?? signal}: ${ffmpegError.trim().slice(0, 800)}`))))
  ffmpegDone.catch(() => {})
}
function onFrame(socket, frame) {
  const index = received
  if (frame.length !== frameBytes) { socket.send(`error frame ${index}: ${frame.length} bytes, expected ${frameBytes}`); return }
  if (ffmpeg.exitCode !== null) { socket.send(`error ffmpeg has exited: ${ffmpegError.trim().slice(0, 300)}`); return }
  if (hashAt.has(index)) {
    hashes[index] = createHash('sha256').update(frame).digest('hex')
  }
  received++
  // A draft wears its build in a corner (after hashing, so --compare is about the picture).
  if (stampLabel) stampFrame(frame, scene.width, scene.height, stampLabel)
  // Handed to ffmpeg at once; answered at once while at most QUEUE_FRAMES wait for the encoder,
  // otherwise when one has gone. The page draws the next frame while ffmpeg encodes this one, and
  // memory stays flat however long the shot.
  const reply = () => socket.send('ok')
  backlog++
  const wrote = performance.now()
  sinkStats.firstWriteAt ||= wrote
  ffmpeg.stdin.write(frame, () => {
    const now = performance.now()
    sinkStats.encodeMs += now - wrote; sinkStats.lastDoneAt = now
    backlog--
    while (held.length && backlog <= QUEUE_FRAMES) held.shift()()
  })
  if (backlog <= QUEUE_FRAMES) reply()
  else held.push(reply)
}

// --- issue 619: the matte sink, one byte a pixel, each frame's boxes sent as text just before it ---
let matteFfmpeg = null, matteDone = null, matteError = ''
const matteBoxes = []
let matteReceived = 0, matteBoxesPending = null
function startMatteFfmpeg() {
  if (parts) { // issue 619 item 9: each matte part saves its frames' boxes beside it
    matteFfmpeg = writerFor('matte', 'gray', (first, last) => writeFile(join(parts.dir, `boxes-${String(first).padStart(6, '0')}-${String(last).padStart(6, '0')}.json`), JSON.stringify(matteBoxes.filter((b) => b.frame >= first && b.frame <= last))))
    matteDone = matteFfmpeg.done; return
  }
  matteFfmpeg = spawn(FFMPEG, encoderArgs({ width: scene.width, height: scene.height, fps: scene.fps, output: matteOutput, encoder, input: 'gray' }), { stdio: ['pipe', 'ignore', 'pipe'] })
  matteFfmpeg.stderr.on('data', (d) => { matteError += d })
  matteFfmpeg.stdin.on('error', (e) => { matteError += `\nstdin: ${e.message}` })
  matteDone = new Promise((ok, fail) => matteFfmpeg.on('close', (code, signal) => code === 0 ? ok() : fail(new Error(`matte ffmpeg exited ${code ?? signal}: ${matteError.trim().slice(0, 800)}`))))
  matteDone.catch(() => {})
}
function onMatte(socket, data, binary) {
  if (!binary) { matteBoxesPending = JSON.parse(String(data)); return }
  if (data.length !== scene.width * scene.height) { socket.send(`error matte ${matteReceived}: ${data.length} bytes, expected ${scene.width * scene.height}`); return }
  matteBoxes.push(subjectBoxes(matteReceived, scene.fps, matteBoxesPending ?? [], scene.crops))
  matteBoxesPending = null
  matteReceived++
  // Answered once ffmpeg has the bytes: the matte is small, and the page waits on it alongside the frame.
  matteFfmpeg.stdin.write(data, () => socket.send('ok'))
}
// --- end issue 619 ---

/* eslint-disable no-undef */
// --- in-page steps -------------------------------------------------------------------------
/** The adapter Chrome gives WebGPU, before the game asks for its own. */
async function adapterInfo() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) return null
  const i = adapter.info ?? {}
  // What the adapter could bind and hold, beside what the game's device was given (the sum is
  // banded to the device's binding limit, src/core/captureFrame.ts).
  const l = adapter.limits, dl = window.mira?.game?.renderer?.backend?.device?.limits
  return { vendor: i.vendor, architecture: i.architecture, device: i.device, description: i.description, isFallbackAdapter: Boolean(i.isFallbackAdapter ?? adapter.isFallbackAdapter),
    limits: { adapterMaxStorageBufferBindingSize: l.maxStorageBufferBindingSize, adapterMaxBufferSize: l.maxBufferSize, maxTextureDimension2D: l.maxTextureDimension2D,
      deviceMaxStorageBufferBindingSize: dl?.maxStorageBufferBindingSize ?? null } }
}

function entered() {
  const s = window.mira, p = s?.player
  return Boolean(s?.shell?.playing && !s.shell.dropping && s.terrain.ready !== false && !s.game.holdDraws
    && (p.kind === 'jet' || p.kind === 'hovercraft' || p.wheelsGrounded > 0))
}

function setParams(values) {
  const s = window.mira, missing = []
  for (const [id, v] of Object.entries(values)) { if (s.params.get(id)) s.params.set(id, v); else missing.push(id) }
  return missing
}

/**
 * Wait on the browser's clock until nothing is still arriving: shaders built, the level loaded, the
 * terrain built and no terrain worker job out, no bot arriving or leaving, for `quiet` checks in a
 * row. Returns the milliseconds it took, or -1 after `max`.
 */
async function settle({ quiet, max }) {
  const s = window.mira, g = s.game, wall = window.__cinemaWall, start = wall()
  let calm = 0
  while (wall() - start < max) {
    await new Promise((ok) => setTimeout(ok, 100))
    const busy = (g.performance.pipelinesFresh ?? 0) > 0 || g.quality.isLoading || s.terrain.ready === false ||
      (s.terrain.preparing?.size ?? 0) > 0 || s.bots.arriving || (s.bots.leaving?.size ?? 0) > 0 ||
      s.bots.vehicles.some((b) => b.object?.userData?.materializing) || s.player?.object?.userData?.materializing === true
    calm = busy ? 0 : calm + 1
    if (calm >= quiet) return Math.round(wall() - start)
  }
  return -1
}

/**
 * Fix the bots' fleet (BotManager.setCapture: this many, all present, no arrival or departure cloud),
 * then take the loop, put the player where the scene says, and run the fixed preroll. The camera
 * path and the bot timeline start together at the first recorded frame.
 */
async function beginShot({ scene, steps, take, trace = false }) {
  const s = window.mira, c = s.capture
  let placed = null, last = null
  const hooks = []
  const count = typeof scene.bots?.bots === 'number' ? scene.bots.bots : Number(s.params.get('bots.count')?.value ?? 0)
  if (typeof s.bots.setCapture === 'function' && !s.bots.capturing) s.bots.setCapture({ count, kinds: scene.bots?.kinds })
  await c.begin({ epochMs: scene.epochMs, seed: scene.random, openGate: scene.openGate })
  // Anchor the day on the capture's clock (dayCycle.ts anchors at the moment the hour is set).
  if (scene.timeOfDay !== null) s.params.set('sun.timeOfDay', scene.timeOfDay)
  // The player is set down where the scene says, or else again where it stands, to the decimetre
  // and the hundredth of a radian: how entry left it settling differs from run to run.
  {
    const body = s.player.body
    const here = body.translation(), q = body.rotation()
    const heading = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y))
    const at = scene.start ?? { x: Math.round(here.x * 10) / 10, z: Math.round(here.z * 10) / 10, heading: Math.round(heading * 100) / 100 }
    // Issue 619: an arrival hold still running is let go first, or it pins the player back to the pad.
    if (window.__cinemaPlaceAtStart(s, at).held) hooks.push('materialize.cancel (the arrival was still holding the player)')
    placed = { x: at.x, z: at.z, vehicle: s.player }
  }
  // Issue 619: the 22j master drove its lead from the arrival pad, 700 m from its start, because
  // something put the player back after this teleport. Every later move of this vehicle is noted
  // with who made it, and the preroll refuses to go on if the player is not where it was set down.
  const movers = []
  {
    const v = placed.vehicle, body = v.body
    const note = (how) => movers.push({ how, tick: s.game.tick, materializing: v.object?.userData?.materializing === true, stack: String(new Error().stack ?? '').split('\n').slice(2, 9).map((l) => l.trim()).join(' < ') })
    const wrap = (obj, name) => { const f = obj?.[name]; if (typeof f !== 'function') return; obj[name] = function (...args) { note(name); return f.apply(this, args) } }
    wrap(v, 'teleport'); wrap(body, 'setTranslation')
  }
  const offStart = () => {
    const v = s.player, p = v.body.translation()
    const d = Math.hypot(p.x - placed.x, p.z - placed.z)
    return v !== placed.vehicle || d > 10 ? { swapped: v !== placed.vehicle, metres: Math.round(d), at: [p.x, p.z].map((n) => Math.round(n)), materializing: v.object?.userData?.materializing === true, transitioning: s.shell?.transitioning ?? null, movers: movers.slice(-3) } : null
  }
  const frameMs = steps.reduce((sum, st) => sum + st.dtMs, 0)
  // The camera path and the bot timeline are started now but timed from the first recorded frame,
  // both at the same simulation time: until then the camera holds its first pose (a path sampled
  // before its start is at its first key) and no cue has fired. So the preroll draws from where the
  // shot opens, and the terrain, ground cover and shaders there are built before frame 0.
  // A scene `lead` starts the timeline (camera, cues, keys and axes) that many seconds before the
  // first recorded frame, inside the preroll, so vehicles are already moving on frame 0; scene times
  // stay timeline times and the film shows the timeline from `lead` on.
  const leadFrames = scene.leadFrames ?? 0
  const at = s.game.time + (scene.prerollFrames - leadFrames) * frameMs / 1000
  // With scene clocks (issue 619), the path runs on its own camera clock, set by recordShot for each
  // sub-frame; until the first recorded frame (the preroll) it runs on world time as before.
  const clock = scene.clocks?.camera ? () => window.__cinema?.camClock ?? Number.NaN : undefined
  if (scene.camera && typeof s.camera?.playPath === 'function') { await s.camera.playPath(scene.camera, { at, clock }); hooks.push('camera.playPath') }
  // The timeline one physics step earlier: a cue fires in the first step at or after its time, so its
  // t 0 places are in the world when frame 0 is drawn (without this the camera of frame 0 aimed at
  // bots not yet placed). Every cue is 20 ms early, which no shot can show.
  if (scene.bots && typeof s.bots?.choreo?.play === 'function') { await s.bots.choreo.play(scene.bots, { at: at - 0.02 }); hooks.push('bots.choreo.play') }
  // Take (issue 619): record every vehicle from the first step, or replay a take, lined up on the timeline's start.
  let takeStart = null
  if (take && typeof c.take === 'function') { takeStart = await c.take({ replay: take.replay, timelineAt: at, meta: take.meta }); hooks.push(take.replay ? 'capture.take (replay)' : 'capture.take (record)') }
  // A fixed number of preroll steps, so every run steps alike; after each, the wall clock waits (no
  // stepping) for terrain the camera asked for and shaders being built, so neither arrives mid-shot.
  const wall = window.__cinemaWall
  const busy = () => (s.game.performance.pipelinesFresh ?? 0) > 0 || s.terrain.ready === false || (s.terrain.preparing?.size ?? 0) > 0
  let drawn = 0, fresh = 0, waitedMs = 0
  const cin = window.__cinema = { inputs: scene.input.slice(), axes: scene.axes, shotMs: 0 }
  // --trace (issue 619): where the player and the camera are through the preroll, every 10 frames.
  const lines = []
  const note = (what) => {
    if (!trace) return
    const r = (v) => [v.x, v.y, v.z].map((n) => n.toFixed(3)).join(' ')
    const cq = s.game.camera.quaternion, yaw = Math.atan2(2 * (cq.w * cq.y + cq.x * cq.z), 1 - 2 * (cq.y * cq.y + cq.x * cq.x)) * 180 / Math.PI
    lines.push(`preroll ${what}: time ${s.game.time.toFixed(4)} tick ${s.game.tick} frameMs ${frameMs} player body ${r(s.player.body.translation())} speed ${Math.hypot(...Object.values(s.player.body.linvel())).toFixed(3)} camera ${r(s.game.camera.position)} yaw ${yaw.toFixed(3)}`)
  }
  note('start')
  for (let i = 0; i < scene.prerollFrames; i++) {
    if (i % 10 === 0 || i === scene.prerollFrames - leadFrames) note(`frame ${i}${i === scene.prerollFrames - leadFrames ? ' (lead starts)' : ''}`)
    const running = i >= scene.prerollFrames - leadFrames
    if (running) {
      while (cin.inputs.length && cin.inputs[0].at * 1000 <= cin.shotMs) {
        const e = cin.inputs.shift()
        window.dispatchEvent(new KeyboardEvent(e.down ? 'keydown' : 'keyup', { code: e.code, bubbles: true }))
      }
      if (cin.axes.length) window.__cinemaApplyAxes(s.game.input.external, window.__cinemaAxesAt(cin.axes, cin.shotMs / 1000))
    }
    if (c.step(frameMs)) drawn++
    // Before the lead the player only settles where it was set down.
    if (!running) { const off = offStart(); if (off) return { moved: { frame: i, ...off }, hooks, trace: lines } }
    else {
      // In the lead it drives, but never 5 m in one frame (150 m/s): a jump is a move.
      const p = s.player.body.translation(), jump = last ? Math.hypot(p.x - last.x, p.z - last.z) : 0
      if (s.player !== placed.vehicle || jump > 5) return { moved: { frame: i, swapped: s.player !== placed.vehicle, metres: Math.round(jump), at: [p.x, p.z].map((n) => Math.round(n)), materializing: s.player.object?.userData?.materializing === true, transitioning: s.shell?.transitioning ?? null, movers: movers.slice(-3), inLead: true }, hooks, trace: lines }
    }
    { const p = s.player.body.translation(); last = { x: p.x, z: p.z } }
    if (running) cin.shotMs += frameMs
    fresh += s.game.performance.pipelinesFresh ?? 0
    const start = wall()
    while (busy() && wall() - start < 10000) await new Promise((ok) => setTimeout(ok, 20))
    waitedMs += wall() - start
  }
  note('end')
  return { drawn, fresh, waitedMs: Math.round(waitedMs), hooks, takeStart, canvas: [s.game.canvas.width, s.game.canvas.height], trace: lines }
}

/**
 * Record the shot, all of it in the page: for each frame the keys due, the sub-frame steps, the
 * readback, and the pixels sent to the sink over a WebSocket while the next frame draws (one send
 * in flight). Progress goes out as console lines the tool reads; the tool can stop it with
 * __cinema.abort.
 */
async function recordShot({ frames, steps, sink, every, trace, clocks, lead, fps, lens, lensSamples, matte, startFrame = 0, realtime = null }) {
  // Two clocks (issue 619). Each sub-frame's share of film time is scaled by the world clock's rate
  // at its middle, so the world advances by rate x film time: frozen at 0, slowed below 1. The
  // shutter, a share of the frame, covers that share of the world's time, so a frozen world has no
  // object blur. The camera path, given scene clocks, advances by the camera clock's rate x film
  // time instead, whatever the world does, and still moves across the sub-frames of a frozen
  // moment. The rates come from cinema-scene.mjs clockRateAt, installed by its source.
  const rateAt = window.__cinemaClockRateAt
  const s = window.mira, c = s.capture, cin = window.__cinema
  // Film seconds before this sub-frame; camera seconds into the path (the lead is where it stands on frame 0).
  let filmMs = 0
  cin.camS = lead
  // The page's own clock is the capture's; the wall clock was kept for timing before the game ran.
  const wall = window.__cinemaWall
  // Wall milliseconds a frame spends in each phase, summed (the tool divides): the CPU's draw calls,
  // the GPU finishing them, the readback's map wait and copy (and the rest of the read), the send to
  // the sink (its own time, overlapped with the next frame) and the wait for the previous send.
  const phases = { totalMs: 0, drawMs: 0, gpuMs: 0, mapMs: 0, copyMs: 0, readOtherMs: 0, sendMs: 0, sendWaitMs: 0 }
  const device = s.game.renderer.backend.device
  const socket = new WebSocket(sink)
  socket.binaryType = 'arraybuffer'
  await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = () => fail(new Error('The frame sink did not answer')) })
  let answer = null
  socket.onmessage = (m) => { const a = answer; answer = null; a?.(String(m.data)) }
  socket.onclose = () => { const a = answer; answer = null; a?.('error the frame sink closed') }
  const send = (pixels) => new Promise((ok, fail) => {
    const t = wall()
    answer = (reply) => { phases.sendMs += wall() - t; reply === 'ok' ? ok() : fail(new Error(reply.replace(/^error /, ''))) }
    socket.send(pixels)
  })
  let sending = null
  // Real-time drafts (cinema-realtime.mjs): the page's own encoder, its stream on a socket of its own.
  let rt = null, rtSocket = null, stampCopy = null
  if (realtime) {
    rtSocket = new WebSocket(sink + '/realtime')
    rtSocket.binaryType = 'arraybuffer'
    await new Promise((ok, fail) => { rtSocket.onopen = ok; rtSocket.onerror = () => fail(new Error('The real-time sink did not answer')) })
    const canvas = s.game.canvas
    rt = await window.__cinemaRealtimeEncoder({ ...realtime, width: canvas.width, height: canvas.height, fps, send: (bytes) => rtSocket.send(bytes) })
    rtSocket.send('codec ' + rt.format)
    // A draft wears its build in a corner: drawn onto a copy of the frame, since nothing reads it back.
    if (realtime.label) {
      stampCopy = new OffscreenCanvas(canvas.width, canvas.height)
      const g = stampCopy.getContext('2d'), px = Math.max(12, Math.round(canvas.height / 54))
      stampCopy.stamp = () => {
        g.drawImage(canvas, 0, 0)
        g.font = `${px}px monospace`
        const w = g.measureText(realtime.label).width
        g.fillStyle = 'rgba(0,0,0,0.75)'; g.fillRect(0, canvas.height - px * 1.8, w + px, px * 1.8)
        g.fillStyle = '#fff'; g.fillText(realtime.label, px / 2, canvas.height - px * 0.5)
        return stampCopy
      }
    }
  }
  // The start-state check (tools/lib/cinema-start.mjs): every vehicle on each of the first second's frames.
  const startSamples = []
  // Issue 619: the lens for each sub-frame, the subjects for the matte and the matte's own socket.
  const V = s.game.camera.position.constructor
  const subjectOf = (who) => who === 'player' ? s.player?.object : s.bots.vehicles[who]?.object
  const metres = (f, camera) => {
    if (typeof f === 'number') return f
    const at = Array.isArray(f) ? new V(f[0], f[1], f[2]) : subjectOf(f.subject)?.getWorldPosition(new V())
    return at ? at.sub(camera.getWorldPosition(new V())).dot(camera.getWorldDirection(new V())) : 1e6
  }
  const lensFor = (k) => {
    if (!lens) return undefined
    const L = window.__cinemaLensAt(lens.keys, (cin.shotMs + steps[k].dtMs) / 1000)
    return { sample: lensSamples[k], fStop: L.fStop, sensorMm: lens.sensorMm, focus: (camera) => window.__cinemaBlendFocus(metres(L.focus.a, camera), metres(L.focus.b, camera), L.focus.u) }
  }
  const subjects = () => [['player', s.player], ...s.bots.vehicles.map((b, i) => [`bot${i}`, b])]
    .filter(([, v]) => v?.object).map(([id, v]) => ({ object: v.object, id, kind: 'vehicle' }))
  const matteMid = Math.floor(steps.length / 2)
  let matteSocket = null, matteAnswer = null
  if (matte) {
    matteSocket = new WebSocket(sink + '/matte')
    matteSocket.binaryType = 'arraybuffer'
    await new Promise((ok, fail) => { matteSocket.onopen = ok; matteSocket.onerror = () => fail(new Error('The matte sink did not answer')) })
    matteSocket.onmessage = (m) => { const a = matteAnswer; matteAnswer = null; a?.(String(m.data)) }
  }
  const sendMatte = (frame) => new Promise((ok, fail) => {
    matteAnswer = (reply) => reply === 'ok' ? ok() : fail(new Error(reply.replace(/^error /, '')))
    matteSocket.send(JSON.stringify(frame.boxes))
    matteSocket.send(frame.pixels)
  })
  try {
    for (let index = 0; index < frames; index++) {
      if (cin.abort) throw new Error(cin.abort)
      const a = wall()
      // Issue 619 item 9: a resumed take steps through the frames its parts already hold exactly as
      // before, without grabbing, reading back or sending them.
      const skipping = index < startFrame
      for (let k = 0; k < steps.length; k++) {
        const st = steps[k], mid = (filmMs + st.dtMs / 2) / 1000, scale = rateAt(clocks.world, mid), dtMs = st.dtMs * scale
        filmMs += st.dtMs
        if (clocks.camera) { cin.camS += st.dtMs / 1000 * rateAt(clocks.camera, mid); cin.camClock = cin.camS }
        while (cin.inputs.length && cin.inputs[0].at * 1000 <= cin.shotMs) {
          const e = cin.inputs.shift()
          window.dispatchEvent(new KeyboardEvent(e.down ? 'keydown' : 'keyup', { code: e.code, bubbles: true }))
        }
        // Analogue controls (scene axes): into the player's Input.external, the path the touch sticks use.
        if (cin.axes.length) window.__cinemaApplyAxes(s.game.input.external, window.__cinemaAxesAt(cin.axes, cin.shotMs / 1000))
        if (!c.step(dtMs, { grab: !skipping && !rt, jitter: st.jitter, frameStart: k === 0, lens: lensFor(k), matte: matte && k === matteMid ? subjects : undefined })) throw new Error(`frame ${index}: the world was not drawn`)
        if (index === 0 && k === 0 && lens) console.log('cinema:lens ' + JSON.stringify(s.game.captureLensView))
        // --trace N: every sub-frame of frame N. --trace N-M: the first sub-frame of each frame N to M.
        if (index >= trace[0] && index <= trace[1] && (trace[0] === trace[1] || k === 0)) {
          const r = (v) => [v.x, v.y, v.z].map((n) => n.toFixed(3)).join(' ')
          const all = [['player', s.player], ...s.bots.vehicles.map((b, i) => [`bot${i}`, b])]
          const cq = s.game.camera.quaternion, yaw = Math.atan2(2 * (cq.w * cq.y + cq.x * cq.z), 1 - 2 * (cq.y * cq.y + cq.x * cq.x)) * 180 / Math.PI
          const cp = s.game.camera.position, cam = `camera at ${r(cp)} quat ${[cq.x, cq.y, cq.z, cq.w].map((n) => n.toFixed(5)).join(' ')} fov ${s.game.camera.fov.toFixed(3)} aspect ${s.game.camera.aspect.toFixed(4)} `
          console.log(`cinema:trace frame ${index} sub ${k} tick ${s.game.tick} scale ${scale.toFixed(3)} camera yaw ${yaw.toFixed(4)} ` + cam + all.map(([n, b]) => `${n} drawn ${r(b.object.position)} body ${r(b.body.translation())}`).join(' | '))
        }
        cin.shotMs += dtMs
      }
      // Take (issue 619): where every vehicle is drawn in this frame, for comparing runs.
      c.takeSample?.()
      if (index < fps) startSamples.push(window.__cinemaSampleStart(s))
      if (skipping) continue // issue 619 item 9
      if (rt) {
        // In the task that drew it (a WebGPU canvas keeps its picture only until the task ends).
        const b = wall()
        await rt.encode(stampCopy ? stampCopy.stamp() : s.game.canvas, index)
        phases.drawMs += b - a; phases.sendWaitMs += wall() - b; phases.totalMs += wall() - a
        if ((index + 1) % every === 0 || index + 1 === frames) console.log('cinema:progress ' + JSON.stringify({ done: index + 1, ...phases }))
        continue
      }
      const b = wall()
      if (device) await device.queue.onSubmittedWorkDone()
      const g = wall()
      const frame = await c.frame('rgb')
      const d = wall()
      if (frame.width !== s.game.canvas.width || frame.height !== s.game.canvas.height) throw new Error(`frame ${index} came back ${frame.width} x ${frame.height}`)
      if (matte) { const m = await s.game.captureMatte(); await sendMatte(m) }
      if (sending) await sending
      const e = wall()
      sending = send(frame.pixels)
      sending.catch(() => {})
      phases.drawMs += b - a; phases.gpuMs += g - b; phases.mapMs += frame.timing.mapMs; phases.copyMs += frame.timing.copyMs
      phases.readOtherMs += d - g - frame.timing.mapMs - frame.timing.copyMs; phases.sendWaitMs += e - d; phases.totalMs += wall() - a
      if ((index + 1) % every === 0 || index + 1 === frames) console.log('cinema:progress ' + JSON.stringify({ done: index + 1, ...phases }))
    }
    await sending
    if (rt) {
      await rt.flush()
      rtSocket.send('end ' + frames)
      while (rtSocket.bufferedAmount > 0) await new Promise((ok) => setTimeout(ok, 10))
    }
  } finally {
    // The shot is over: every axis goes back to the player.
    if (cin.axes.length) window.__cinemaApplyAxes(s.game.input.external, {})
    socket.close()
    matteSocket?.close()
    rtSocket?.close()
  }
  return { width: s.game.canvas.width, height: s.game.canvas.height, phases, startSamples, encoded: rt ? frames : undefined, codec: rt?.codec }
}
/* eslint-enable no-undef */

// --- issue 619 item 9: skip an unchanged shot; write resumable parts --------------------------
// Only for a served checkout (a running game's build is known only once its page is open), and
// not when tracing or comparing, which are runs for their own sake.
// A replay's pixels follow its take, which the scene names only by path: hash the take's contents
// too, so a take recorded again at the same path is filmed again rather than skipped.
const identityScene = replayTake ? { ...scene, replayTake: createHash('sha256').update(JSON.stringify(replayTake)).digest('hex') } : scene
const identity = typeof options.url === 'string' ? null : await shotIdentity({ dir: resolve(typeof options.dir === 'string' ? options.dir : root), root, scene: identityScene, encoder, channel })
if (identity && !options.force && options.trace === undefined && options.compare === undefined) {
  const prev = await findUnchanged(outDir, identity.hash, { matte: Boolean(scene.matte) })
  // A clip that failed the start-state check is not a finished shot: film it again rather than
  // report it unchanged (a batch would count that as done). --allow-start-fault keeps the skip.
  const faulted = prev && prev.record.startState && prev.record.startState.ok === false && !options['allow-start-fault']
  if (faulted) log(`the clip ${prev.record.output} has a START-STATE FAULT; filming the shot again`)
  else if (prev) { log(`unchanged since ${prev.record.output} (${prev.file}): scene, build, settings and tool all the same; skipped (--force to film it again)`); process.exit(0) }
}
if (options.check) { log(identity ? 'needs filming' : 'needs filming (a running game is never skipped)'); process.exit(3) }
const segment = options.segment === undefined ? DEFAULT_SEGMENT_FRAMES : Number(options.segment)
if (!Number.isInteger(segment) || segment < 1) throw new Error('--segment takes a whole number of frames')
const parts = identity && !realtime ? await openParts(outDir, scene.name, identity.hash, scene.matte ? ['film', 'matte'] : ['film']) : null
if (parts?.removed.length) log(`removed stale parts: ${parts.removed.join(', ')}`)
if (parts?.start) { received = matteReceived = parts.start; hashAt.add(parts.start); log(`resuming from frame ${parts.start}: ${Object.values(parts.keep).flat().length} finished parts kept in ${parts.dir}`) }
/** The parts' writer for one stream, shaped like the ffmpeg child the sink drives. */
const writerFor = (stream, input, onPart) => partWriter({ ffmpeg: FFMPEG, dir: parts.dir, stream, ext, start: parts.start, segment,
  args: (path) => encoderArgs({ width: scene.width, height: scene.height, fps: scene.fps, output: path, encoder, input }), onPart })
// --- end issue 619 item 9 ---

// --- the run -------------------------------------------------------------------------------
const record = { scene: { ...scene, file: scenePath }, draft, encoder, output,
  // The master's size and the crop of each delivery from it, [x, y, width, height] (crops()).
  master: { width: scene.width, height: scene.height, openGate: scene.openGate, crops: scene.crops }, steps: steps.length, started: new Date().toISOString(), loadAtStart: load() }
let page = null
try {
  await mkdir(outDir, { recursive: true })
  sink = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: frameBytes + 1024 })
  await new Promise((ok, fail) => { sink.once('listening', ok); sink.once('error', fail) })
  sink.on('connection', (socket, request) => {
    if (request.url === '/matte') socket.on('message', (data, binary) => onMatte(socket, data, binary)) // issue 619
    else if (request.url === '/realtime') socket.on('message', (data, binary) => onRealtime(data, binary))
    else socket.on('message', (data, binary) => { if (binary) onFrame(socket, data) })
  })
  const sinkUrl = `ws://127.0.0.1:${sink.address().port}`
  // What is filmed, stated before anything renders (the owner, 10 December 2026): a served dist/
  // must be built from a committed checkout whose shipped version the ledgers name; a running game
  // (--url) must say its version and commit in build.json.
  if (!base()) {
    const dir = resolve(typeof options.dir === 'string' ? options.dir : root)
    record.build = await servedBuild(dir)
    const port = Number(options.port ?? 5349)
    if (!(port > 1024 && port < 65536)) throw new Error('Bad --port')
    servedRoot = await realpath(join(dir, 'dist'))
    if (options.served) log(`serving ${dir} on port ${port} already (cinema-takes)`)
    else {
      // Issue 619: another server on this port (on either loopback) could serve the page instead.
      const taken = await portTaken(port)
      if (taken.length) throw new Error(`Refusing to film: port ${port} already answers on ${taken.join(' and ')} (another capture's or worktree's server); give this run its own --port`)
      server = spawn(process.execPath, [join(here, 'serve-stable.mjs'), '--dir', dir, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
      log(`server pid ${server.pid} on port ${port}: ${dir}`)
      await new Promise((ok, fail) => {
        const timer = setTimeout(() => fail(new Error('serve-stable did not start within 60 s')), 60000)
        server.stdout.on('data', (d) => { if (String(d).includes('listening')) { clearTimeout(timer); ok() } })
        server.once('exit', (code) => { clearTimeout(timer); fail(new Error(`serve-stable exited with ${code}`)) })
      })
    }
    served = `http://${channel === 'beta' ? 'beta.localhost' : '127.0.0.1'}:${port}/`
  }
  const address = sceneAddress(base(), scene, runTag)
  record.address = address
  log(`${scene.name}: ${scene.width} x ${scene.height}, ${scene.fps} fps, ${scene.frames} frames, ${scene.blur ? `${scene.blur.subframes} sub-frames over ${scene.blur.shutter} degrees` : 'one draw a frame'}${scene.timeScale.length > 1 || scene.timeScale[0].scale !== 1 ? `, time scale ${scene.timeScale.map((k) => `${k.scale}@${k.at}s`).join(' ')}` : ''}, ${encoder} -> ${output}; load average ${load()}`)

  // A warm take (--browser, tools/cinema-takes.mjs): the runner's own page, reused when it is already
  // in this scene's world. Its context (half the size at pixel ratio 2, the wall clock) is the runner's.
  let warm = false
  if (typeof options.browser === 'string') {
    browser = await chromium.connectOverCDP(options.browser)
    const context = browser.contexts()[0]
    if (!context) throw new Error(`--browser ${options.browser} has no context to film in`)
    page = context.pages().find((p) => !p.isClosed()) ?? await context.newPage()
    // The wall clock for timing a frame's phases, for any page this take loads (the capture replaces performance.now).
    await page.addInitScript(() => { if (!window.__cinemaWall) { const now = performance.now.bind(performance); window.__cinemaWall = () => now() } })
    await page.setViewportSize({ width: scene.width / 2, height: scene.height / 2 })
    const choice = scene.playerChoice ? JSON.stringify(scene.playerChoice) : null
    warm = await page.evaluate(({ key, choice }) => {
      const u = new URL(location.href); u.searchParams.delete('room')
      return Boolean(window.mira?.game?.started) && u.toString() === key && (window.__cinemaChoice ?? null) === choice
    }, { key: worldKey(address), choice }).catch(() => false)
    if (!warm) {
      await page.goto(address, { waitUntil: 'load', timeout: 120000 })
      // The player's saved vehicle choice, as the game stores it; the page reloads if it changed.
      const changed = await page.evaluate((c) => { const was = localStorage.getItem('mira.vehicle'); if (c) localStorage.setItem('mira.vehicle', c); else localStorage.removeItem('mira.vehicle'); return was !== (c ?? null) }, choice)
      if (changed) await page.reload({ waitUntil: 'load', timeout: 120000 })
      await page.evaluate((c) => { window.__cinemaChoice = c }, choice)
    }
    log(warm ? 'warm take: the page is already in this world; not loading it again' : 'warm session: loading this world in the session\'s page')
  } else {
    browser = await chromium.launch({ channel: 'chrome', headless: false, args: GPU_ARGS })
    const context = await browser.newContext({ viewport: { width: scene.width / 2, height: scene.height / 2 }, deviceScaleFactor: 2 })
    // A wall clock for timing the phases of a frame: the capture replaces performance.now.
    await context.addInitScript(() => { const now = performance.now.bind(performance); window.__cinemaWall = () => now() })
    // The player's saved vehicle choice, as the game itself stores it, before the game reads it.
    if (scene.playerChoice) await context.addInitScript((choice) => { try { localStorage.setItem('mira.vehicle', JSON.stringify(choice)) } catch { /* storage off */ } }, scene.playerChoice)
    page = await context.newPage()
  }
  record.warm = warm
  const errors = { page: [], gpu: [] }
  page.on('pageerror', (e) => errors.page.push(e.message))
  page.on('console', (m) => { const t = m.text(); if (/GPUValidationError|pipeline creation failed|device (was )?lost/i.test(t)) errors.gpu.push(t.slice(0, 300)) })
  if (typeof options.browser !== 'string') await page.goto(address, { waitUntil: 'load', timeout: 120000 })
  // Diagnosis only (issue 619): hide the real window (minimized) for a while after load, as another window covering it would.
  if (process.env.CINEMA_DIAG_MINIMIZE_MS) {
    const cdp = await page.context().newCDPSession(page), { windowId } = await cdp.send('Browser.getWindowForTarget')
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } })
    log(`diagnosis: window minimized for ${process.env.CINEMA_DIAG_MINIMIZE_MS} ms`)
    setTimeout(() => { cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } }).then(() => log('diagnosis: window restored')).catch((e) => log(`diagnosis: restore failed ${e.message}`)) }, Number(process.env.CINEMA_DIAG_MINIMIZE_MS))
  }
  // A warm take starts from a clean shot: no path, no bot capture, no capture left running.
  if (warm) await page.evaluate(() => { const s = window.mira; s.camera?.stopPath?.(0); if (s.bots?.capturing) s.bots.setCapture(null); if (s.capture?.ended === null && s.game?.capturing) s.capture.end() })
  const adapter = await within(page.evaluate(adapterInfo), 30000, 'Asking for the GPU adapter')
  const software = softwareAdapter(adapter)
  if (software) throw new Error(`Refusing to film on ${software}: Chrome must run on the real GPU`)
  record.adapter = adapter
  log(`adapter: ${[adapter.vendor, adapter.architecture, adapter.description].filter(Boolean).join(' ')}`)
  await page.waitForFunction(() => window.mira?.game?.tick > 30, null, { timeout: 180000 })
  if (typeof options.url === 'string') {
    const live = await within(page.evaluate(() => fetch('build.json').then((r) => r.ok ? r.json() : null).catch(() => null)), 30000, 'Reading build.json')
    if (!live?.version || !live?.commit) throw new Error(`Refusing to film: ${options.url} does not state its version and commit in build.json`)
    record.build = { version: live.version, versionCommit: live.commit, commit: live.commit, overlay: false, ledger: 'build.json' }
  }
  else {
    // Issue 619: the page must come from this run's server and dist, not another on the same port.
    const answer = await within(page.evaluate(() => fetch('/__served', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null).catch(() => null)), 30000, 'Asking the page who served it')
    const wrong = servedMismatch(answer, { root: servedRoot, pid: options.served ? null : server?.pid ?? null })
    if (wrong) throw new Error(`Refusing to film: ${wrong}`)
  }
  // The channel the page is in, by the game's own rule on the page's own hostname.
  const { channelOf } = await tsImport(new URL('../shared/channel.ts', import.meta.url).href, import.meta.url)
  record.build.channel = channelOf(await page.evaluate(() => location.hostname))
  if (record.build.channel !== channel) throw new Error(`Asked for the ${channel} channel, but the page is on ${record.build.channel}`)
  record.build.spaceBases = await page.evaluate(() => window.mira.params.get('world.spaceBases')?.value ?? null)
  log(`filming ${record.build.version}${record.build.overlay ? ` (${record.build.versionCommit.slice(0, 9)}) with capture changes at ${record.build.commit.slice(0, 9)}` : ` at ${record.build.commit.slice(0, 9)}`}, ${record.build.channel} channel; world.spaceBases ${record.build.spaceBases}`)
  stampLabel = draft ? stampText(record.build) : null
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
  for (const w of lensWarnings) log(`warning: ${w}`)
  // Issue 619: only after the room's welcome, which hands the page the room's whole world and would
  // put back to default any world setting set before it (tools/lib/cinema-look.mjs).
  const held = await within(page.evaluate(pageHoldLook, { look }), 150000, 'Waiting for the room and setting the look')
  if (held.waitedMs < 0) log('warning: the room never welcomed the page in 120 s; the look was set without it')
  else log(`room welcomed the page${held.waitedMs ? ` after ${(held.waitedMs / 1000).toFixed(1)} s` : ''}; look set`)
  if (held.missing.length) log(`not in this build, skipped: ${held.missing.join(', ')}`)
  record.params = look

  log('entering the world')
  await page.waitForFunction(entered, null, { timeout: 180000, polling: 250 })
  const settled = await within(page.evaluate(settle, { quiet: 30, max: 180000 }), 200000, 'Settling')
  if (settled < 0) log('warning: still building, streaming or arriving after 180 s')
  await within(page.evaluate(() => document.fonts.ready.then(() => true)), 30000, 'Loading fonts')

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
  log(`ready at ${record.quality}, canvas ${canvas.join(' x ')}, settled in ${settled} ms`)

  // The analogue controls' functions, by their source, so the page runs exactly what cinema-scene.mjs tests.
  // Installed before the shot begins: a scene lead applies them inside the preroll.
  await within(page.evaluate(`window.__cinemaAxesAt = ${axesAt}; window.__cinemaApplyAxes = ${applyAxes}; window.__cinemaLensAt = ${lensAt}; window.__cinemaBlendFocus = ${blendFocus}; window.__cinemaClockRateAt = ${clockRateAt}; window.__cinemaSampleStart = ${sampleStart}; window.__cinemaRealtimeEncoder = ${pageRealtimeEncoder}; window.__cinemaPlaceAtStart = ${placeAtStart}`), 30000, 'Installing the analogue controls, the lens and the clocks')
  // Issue 619: the look must still hold now, or the shot would film another world.
  let lookSeen = 0, blockedSeen = 0
  const blockedText = (list) => list.map((b) => `${b.id} ${JSON.stringify(b.was)} -> ${JSON.stringify(b.value)}`).join(', ')
  for (let attempt = 0; ; attempt++) {
    const st = await within(page.evaluate(pageLookState, { look }), 30000, 'Reading the look back')
    const drift = lookDrift(look, st.have)
    lookSeen = st.seen
    blockedSeen = st.blocked.length
    if (st.blocked.length) log(`the room tried to change this page's world before the shot, refused: ${blockedText(st.blocked)}`)
    if (st.net) log(`room before the shot: ${st.net.state}, drops ${st.net.drops}, rejoins ${st.net.rejoins}${st.net.events.length ? `; events: ${st.net.events.join(' | ')}` : ''}`)
    if (!drift.length) break
    const text = driftText(drift, st.changes.filter((c) => c.source !== 'local'))
    if (attempt > 0) throw new Error(`Refusing to film: the page will not keep the scene's settings: ${text}`)
    log(`warning: the page lost the scene's settings before the shot: ${text}; setting them again`)
    record.lookRestored = drift
    await page.evaluate(setParams, look)
    if (await within(page.evaluate(settle, { quiet: 30, max: 180000 }), 200000, 'Settling again') < 0) log('warning: still building after 180 s')
  }
  const prerollStart = Date.now()
  // Take (issue 619): what a recorded take keeps to be replayed later, or the take to replay.
  const take = replayTake ? { replay: replayTake, meta: null }
    : options['no-take'] ? null : { replay: null, meta: { scene: rawScene, build: record.build, recorded: new Date().toISOString() } }
  if (replayTake) {
    record.replay = { file: replayFile, recordedFrom: replayTake.meta.build ?? null, steps: replayTake.steps, keys: replayTake.keys }
    const was = replayTake.meta.build?.commit, now = record.build?.commit
    if (was && now && was !== now) log(`warning: the take was recorded at ${String(was).slice(0, 9)}, this build is ${String(now).slice(0, 9)}; vehicles follow the take, the rest is this build's`)
  }
  // Diagnosis only (issue 619): an arrival still holding the player when the shot begins, as a hidden
  // window leaves it; with CINEMA_DIAG_NO_LETGO the hold is not let go, to show the fault it causes.
  if (process.env.CINEMA_DIAG_HOLD_ARRIVAL) {
    await page.evaluate((noLetGo) => {
      const s = window.mira
      s.materialize.begin(s.player)
      if (noLetGo) { const place = window.__cinemaPlaceAtStart; window.__cinemaPlaceAtStart = (m, at) => place({ ...m, player: m.player, materialize: null, game: m.game, terrain: m.terrain }, at) }
    }, Boolean(process.env.CINEMA_DIAG_NO_LETGO))
    log(`diagnosis: an arrival hold started on the player before the shot${process.env.CINEMA_DIAG_NO_LETGO ? ', and not let go' : ''}`)
  }
  const shot = await within(page.evaluate(beginShot, { scene, steps, take, trace: options.trace !== undefined }), 600000, 'Beginning the shot')
  for (const line of shot.trace ?? []) log(`trace ${line}`)
  if (shot.moved) {
    const m = shot.moved
    record.playerMoved = m
    throw new Error(`Refusing to film: the game moved the player off the scene's start in preroll frame ${m.frame} (${m.swapped ? 'another vehicle is the player now' : m.inLead ? `a ${m.metres} m jump in one frame of the lead, to ${m.at.join(', ')}` : `${m.metres} m away, at ${m.at.join(', ')}`}; materializing ${m.materializing}, shell transitioning ${m.transitioning}; moves after the tool's: ${m.movers.length ? m.movers.map((x) => `${x.how} at tick ${x.tick}${x.materializing ? ' (materializing)' : ''} from ${x.stack}`).join(' | ') : 'none seen'})`)
  }
  record.hooks = shot.hooks
  record.prerollPipelines = shot.fresh
  if (shot.takeStart) log(replayTake ? `replaying ${replayFile}: ${shot.takeStart.steps} steps of ${shot.takeStart.keys.join(', ')}, offset ${shot.takeStart.offset} steps` : `recording a take of ${shot.takeStart.keys.join(', ')}`)
  else if (take) log('warning: this build has no takes (capture.take); none recorded or replayed')
  log(`capture began; ${scene.prerollFrames} preroll frames in ${((Date.now() - prerollStart) / 1000).toFixed(1)} s (${shot.fresh} pipelines built in them, ${shot.waitedMs} ms waited for terrain and shaders)${shot.hooks.length ? `; started ${shot.hooks.join(', ')}` : ''}`)

  startFfmpeg()
  if (scene.matte) startMatteFfmpeg()
  const recordStart = Date.now()
  const progress = (text) => {
    const p = JSON.parse(text), spent = (Date.now() - recordStart) / 1000, each = spent / p.done
    log(`frame ${p.done}/${scene.frames}: ${(each * 1000).toFixed(0)} ms a frame (${breakdown(p, p.done)}), about ${Math.round(each * (scene.frames - p.done))} s to go; load ${load()}`)
  }
  page.on('console', (m) => {
    const t = m.text()
    if (t.startsWith('cinema:progress ')) progress(t.slice(16))
    else if (t.startsWith('cinema:trace ')) log(t.slice(7))
    else if (t.startsWith('cinema:lens ')) { // issue 619: how big the blur is and what count makes it clean
      const v = JSON.parse(t.slice(12)), c = v && lensCleanliness(v.infinityBlurPx, steps.length)
      if (v) { record.lens = { ...v, ...c }; log(`lens: ${v.focalMm.toFixed(1)} mm, pupil ${(v.pupilM * 1000).toFixed(1)} mm, focus ${v.focusM.toFixed(2)} m; a point at infinity blurs ${c.blurPx.toFixed(1)} px across, copies about ${c.gapPx.toFixed(1)} px apart at ${steps.length} sub-frames; about ${c.cleanSubframes} would melt them`) }
    }
  })
  // A WebGPU error mid-shot means a frame may be stale: stop the recording rather than keep it.
  const watch = setInterval(() => { if (errors.gpu.length) page.evaluate((m) => { window.__cinema.abort = m }, `WebGPU error while recording: ${errors.gpu[0]}`).catch(() => {}) }, 1000)
  let shotResult
  // Generous: a minute for each sub-frame of each frame, and ten more, on the most loaded machine.
  try { shotResult = await within(page.evaluate(recordShot, { frames: scene.frames, steps, sink: sinkUrl, every: scene.fps, trace: traceRange(options.trace), clocks: scene.clocks, lead: scene.lead, fps: scene.fps,
    lens: scene.lens, lensSamples: scene.lens ? apertureSamples(steps.length, scene.lens.bokeh, scene.random) : null, matte: scene.matte, startFrame: parts?.start ?? 0,
    realtime: realtime ? { codecs: REALTIME_CODECS, bitrate: realtimeBitrate(scene.width, scene.height, scene.fps), keyEvery: Math.max(1, Math.round(scene.fps * REALTIME_KEY_SECONDS)), queue: REALTIME_QUEUE, label: stampLabel } : null }), 600000 + scene.frames * steps.length * 60000, 'Recording') }
  finally { clearInterval(watch) }
  if (errors.gpu.length) throw new Error(`${errors.gpu.length} WebGPU errors while recording, first: ${errors.gpu[0]}`)
  if (realtime) {
    if (realtimeStats.frames !== scene.frames || shotResult.encoded !== scene.frames) throw new Error(`the page encoded ${shotResult.encoded ?? 0} and reported ${realtimeStats.frames} of ${scene.frames} frames`)
    if (!ffmpeg) throw new Error('the page never named its codec')
    // Every chunk the page sent has arrived before its "end" (one socket, in order).
    if (realtimeStats.chunks !== scene.frames) log(`warning: the page's encoder gave ${realtimeStats.chunks} chunks for ${scene.frames} frames`)
    log(`real-time draft: ${scene.frames} frames in ${realtimeStats.chunks} chunks (${shotResult.codec}, ${(realtimeStats.bytes / 2 ** 20).toFixed(1)} MiB), encoded in the page`)
  } else if (received !== scene.frames) throw new Error(`the sink received ${received} of ${scene.frames} frames`)
  ffmpeg.stdin.end()
  await within(ffmpegDone, 600000, 'ffmpeg finishing the film')
  if (parts) { const j = await joinParts({ ffmpeg: FFMPEG, dir: parts.dir, stream: 'film', output, frames: scene.frames }); record.parts = { segment, joined: j.parts, resumedFrom: parts.start } } // issue 619 item 9
  if (scene.matte) { // issue 619
    if (matteReceived !== scene.frames) throw new Error(`the matte sink received ${matteReceived} of ${scene.frames} mattes`)
    matteFfmpeg.stdin.end()
    await within(matteDone, 600000, 'ffmpeg finishing the matte')
    if (parts) { // issue 619 item 9: the matte joined, and every part's boxes in order
      await joinParts({ ffmpeg: FFMPEG, dir: parts.dir, stream: 'matte', output: matteOutput, frames: scene.frames })
      const files = (await readdir(parts.dir)).filter((f) => /^boxes-\d{6}-\d{6}\.json$/.test(f)).sort()
      matteBoxes.splice(0, matteBoxes.length, ...(await Promise.all(files.map(async (f) => JSON.parse(await readFile(join(parts.dir, f), 'utf8'))))).flat().sort((a, b) => a.frame - b.frame))
      if (matteBoxes.length !== scene.frames) throw new Error(`the matte's parts hold boxes for ${matteBoxes.length} of ${scene.frames} frames`)
    }
    await writeFile(boxesOutput, JSON.stringify({ width: scene.width, height: scene.height, fps: scene.fps, crops: scene.crops, levels: { vehicle: 255, creature: 128 }, frames: matteBoxes }) + '\n')
    record.matte = { film: matteOutput, boxes: boxesOutput }
    log(`matte ${matteOutput}, boxes ${boxesOutput}`)
  }
  record.recordSeconds = Math.round((Date.now() - recordStart) / 100) / 10
  record.msPerFrame = Math.round(record.recordSeconds * 1000 / scene.frames)
  record.phaseMsPerFrame = Object.fromEntries(Object.entries(shotResult.phases).map(([k, v]) => [k, Math.round(v / scene.frames * 10) / 10]))
  record.encoder = realtime
    ? { name: 'webcodecs', codec: shotResult.codec, chunks: realtimeStats.chunks, bytes: realtimeStats.bytes, inPage: true }
    : { name: encoder, msPerFrame: Math.round(sinkStats.encodeMs / scene.frames * 10) / 10,
      fps: Math.round(scene.frames / Math.max(1e-3, (sinkStats.lastDoneAt - sinkStats.firstWriteAt) / 1000) * 10) / 10 }
  record.loadAtEnd = load()
  // Take (issue 619): the recorded take, written beside the record, or what the replay did.
  const takeOut = await page.evaluate(() => window.mira.capture.takeEnd?.() ?? null)
  if (takeOut) {
    record.drawn = { keys: takeOut.keys, positions: takeOut.drawn }
    if (takeOut.take) {
      const file = join(outDir, `${baseName}.take.json.gz`)
      const bytes = await writeTake(file, takeOut.take)
      record.take = { file, steps: takeOut.take.steps, keys: takeOut.take.keys, bytes }
      log(`take: ${takeOut.take.steps} steps of ${takeOut.take.keys.join(', ')}, ${(bytes / 1024).toFixed(0)} KiB, ${file}`)
    }
    if (takeOut.report) {
      record.replay.report = takeOut.report
      const r = takeOut.report
      log(`replay: ${r.played} of ${r.steps} steps played (${r.before} held before the take, ${r.after} after it), ${r.bodies} bodies and ${r.inputs} controls set, ${r.keyframes} keyframes (${r.leavesSet} values set, ${r.leavesSkipped} not), ${r.buildMismatches} build mismatches${r.mismatchExamples.length ? ` (${r.mismatchExamples.join('; ')})` : ''}, clock offset ${r.clockOffset} s, ${r.clockMismatches} clock mismatches`)
    }
  }
  // The start-state check (AGENTS.md, "Filming principle: vehicles are already living in the
  // scene"): the first second of every vehicle, judged, with the numbers printed pass or fail.
  const startState = judgeStart(shotResult.startSamples ?? [], scene.allowStart)
  record.startState = startState
  for (const line of startLines(startState)) log(line)
  if (!startState.ok) log(options['allow-start-fault'] ? 'START-STATE FAULT allowed by --allow-start-fault' : 'START-STATE FAULT: the film and its record are written; the run exits 2 (--allow-start-fault to keep 0)')
  // Issue 619: did anything (a room reset, a reconnect's welcome) change the scene's settings while recording?
  const lookAfter = await within(page.evaluate(pageLookState, { look, from: lookSeen }), 30000, 'Reading the look back')
  const shotDrift = lookDrift(look, lookAfter.have), shotChanges = lookAfter.changes.filter((c) => c.source !== 'local' && lookDrift(look, { ...look, [c.id]: c.value }).length > 0)
  const blockedInShot = lookAfter.blocked.slice(blockedSeen)
  record.look = { changesInShot: lookAfter.changes, drift: shotDrift, net: lookAfter.net, blocked: lookAfter.blocked, blockedInShot: blockedInShot.length }
  if (blockedInShot.length) log(`the room tried to change this page's world during the shot, refused (the film is unaffected): ${blockedText(blockedInShot)}`)
  if (lookAfter.net) log(`room after the shot: ${lookAfter.net.state}, drops ${lookAfter.net.drops}, rejoins ${lookAfter.net.rejoins}${lookAfter.net.events.length ? `; events: ${lookAfter.net.events.join(' | ')}` : ''}`)
  const lookFault = shotDrift.length > 0 || shotChanges.length > 0
  if (lookFault) log(`LOOK FAULT: the scene's settings changed while recording (${shotDrift.length ? driftText(shotDrift, shotChanges) : shotChanges.map((c) => `${c.id} ${JSON.stringify(c.value)} by ${c.source}`).join(', ')}); the film shows another world for part of the shot. The film and record are written; the run exits 3`)
  record.captureEnded = await page.evaluate(() => { window.mira.capture.end(); return window.mira.capture.ended ?? null })
  record.bytes = (await stat(output)).size
  if (!options['no-stills']) record.stills = await reviewStills(output, baseName, scene.frames / scene.fps)
  record.hashes = hashes
  if (identity) { record.contentHash = identity.hash; record.toolVersion = identity.tool } // issue 619 item 9
  record.pageErrors = errors.page
  record.totalSeconds = Math.round((Date.now() - t0) / 100) / 10
  await writeFile(join(outDir, `${baseName}.json`), JSON.stringify(record, null, 2) + '\n')
  if (parts) await rm(parts.dir, { recursive: true, force: true }) // issue 619 item 9: joined, no longer needed
  log(`where a frame's time went (ms): ${breakdown(shotResult.phases, scene.frames)}`)
  if (!realtime) log(`ffmpeg (${encoder}) took a frame in ${record.encoder.msPerFrame} ms on average, ${record.encoder.fps} frames a second over the shot`)
  log(`done: ${output}, ${(record.bytes / 2 ** 20).toFixed(1)} MiB; recording ${record.recordSeconds} s (${record.msPerFrame} ms a frame), total ${record.totalSeconds} s; load average ${record.loadAtStart} at start, ${record.loadAtEnd} at end`)
  for (const [i, h] of Object.entries(hashes)) log(`frame ${i} sha256 ${h.slice(0, 16)}`)
  if (typeof options.compare === 'string') {
    const before = JSON.parse(await readFile(resolve(options.compare), 'utf8')).hashes ?? {}
    const same = Object.keys(hashes).filter((i) => before[i] === hashes[i]), differ = Object.keys(hashes).filter((i) => i in before && before[i] !== hashes[i])
    log(`compared with ${options.compare}: ${same.length} hashed frames the same, ${differ.length} different${differ.length ? ` (${differ.join(', ')})` : ''}`)
    // Take (issue 619): where the two runs drew their vehicles.
    const moved = drawnDifference(JSON.parse(await readFile(resolve(options.compare), 'utf8')).drawn, record.drawn)
    if (moved) log(`drawn vehicles against ${options.compare}: largest difference ${moved.max.toFixed(6)} m (${moved.key}, frame ${moved.frame}) over ${moved.frames} frames of ${moved.keys.join(', ')}`)
  }
  if (!startState.ok && !options['allow-start-fault']) process.exitCode = 2
  if (lookFault) process.exitCode = 3
} catch (error) {
  // No half-written film is left behind: ffmpeg stopped and waited for, then its file removed.
  if (ffmpeg) {
    stopFfmpeg()
    await within(new Promise((ok) => { if (ffmpeg.exitCode !== null || ffmpeg.signalCode !== null) ok(); else ffmpeg.once('close', ok) }), 10000, 'ffmpeg stopping').catch(() => {})
    await rm(output, { force: true })
    if (matteFfmpeg) { if (matteFfmpeg.exitCode === null) matteFfmpeg.kill('SIGTERM'); await rm(matteOutput, { force: true }) } // issue 619
    if (ffmpegError.trim()) console.error(`ffmpeg said: ${ffmpegError.trim().slice(0, 800)}`)
    console.error(parts ? `finished parts kept for a resume in ${parts.dir}` : `removed the partial film ${output}`) // issue 619 item 9
  }
  throw error
} finally {
  await browser?.close().catch(() => {})
  sink?.close()
  stopServer()
}
