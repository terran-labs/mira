#!/usr/bin/env node
/**
 * Cinema previs (issue 619 item 6): watch a scene's camera move and action live, at real time, cut
 * against the song, before anything is rendered. A local dev tool; nothing here is part of the
 * game or its build.
 *
 *   node tools/cinema-previs/server.mjs --dist /private/tmp/mira-535-film1100 \
 *     --scenes /private/tmp/mira-535-film1100/tools/scenes/cinema \
 *     --week /Users/vtn/dev/Mira-media/weeks/2026-W50
 *
 * then open the address it prints (http://beta.localhost:5461/__previs/ by default).
 *
 * Options:
 *   --dist    a checkout whose built dist/ is the game to play (with the capture hooks:
 *             camera.playPath, bots.choreo); served by tools/serve-stable.mjs. Default: this one
 *   --scenes  the scene folder to list, play and edit (default: tools/scenes/cinema here)
 *   --week    a week folder of the edit (weeks/<ISO week>): its shots*.yaml are offered as films
 *   --song    the song (mp3, wav); default the film's music file, else none
 *   --words   word timings for the sung lines (Eleven Music words JSON, or { lines })
 *   --port    this tool's port (default 5461); the game server takes the next one
 *   --host    beta.localhost (default: the beta channel's defaults) or 127.0.0.1 (production)
 *
 * How it works. One origin serves both this page (/__previs/) and the game (everything else,
 * proxied to serve-stable, its room WebSocket included), so the page drives the game in an iframe
 * through the game's own handles (window.mira.camera.playPath, window.mira.bots.choreo.play,
 * Input.external), the calls tools/cinema.mjs makes, but on the game's ordinary real-time loop
 * instead of the capture clock. No game code is added. A dragged key is written to the scene file
 * (checked by readScene first); a dragged in or out is written into the shots yaml in place; the
 * last write of each file can be undone.
 */
import { spawn } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readScene, sceneAddress } from '../lib/cinema-scene.mjs'
import { listScenes, readFilm } from './lib/film.mjs'
import { sungLines } from './lib/song.mjs'
import { parseYaml, setTimelineValue } from './lib/yaml-lite.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')

function parseArgs(argv) {
  const o = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) continue
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) o[a.slice(2)] = true
    else { o[a.slice(2)] = next; i++ }
  }
  return o
}

const options = parseArgs(process.argv.slice(2))
if (options.help) { console.log(readFileHelp()); process.exit(0) }
function readFileHelp() { return 'node tools/cinema-previs/server.mjs --dist <checkout> --scenes <dir> --week <dir> [--song f] [--words f] [--port 5461]' }

const port = Number(options.port ?? 5461)
const gamePort = port + 1
const host = String(options.host ?? 'beta.localhost')
const distDir = resolve(String(options.dist ?? root))
const scenesDir = resolve(String(options.scenes ?? join(root, 'tools/scenes/cinema')))
const weekDir = options.week ? resolve(String(options.week)) : null
const songOption = options.song ? resolve(String(options.song)) : null
const wordsOption = options.words ? resolve(String(options.words)) : null

const inside = (dir, file) => { const p = relative(dir, file); return p !== '' && !p.startsWith('..') && !isAbsolute(p) }
const log = (...a) => console.log('previs:', ...a)

// Scene files outside the scenes folder that a film resolved to: these may be read and written too.
const extraScenes = new Set()
// The text each file had before this tool last wrote it: one level of undo.
const undo = new Map()

function scenePath(params) {
  const file = params.get('file'), path = params.get('path')
  if (file) { const p = resolve(scenesDir, file); if (!inside(scenesDir, p)) throw new Error('outside the scenes folder'); return p }
  if (path && extraScenes.has(resolve(path))) return resolve(path)
  throw new Error('name a scene by file (in the scenes folder) or a path a film resolved')
}

/** The game's address for a scene, relative, without the capture-only switches previs does not want. */
function addressFor(read) {
  const url = new URL(sceneAddress(`http://${host}:${port}/`, read, `p${Date.now().toString(36)}`))
  url.searchParams.set('room', `previs-${Date.now().toString(36)}-${read.name}`.slice(0, 32))
  url.searchParams.set('name', 'Previs')
  url.searchParams.delete('gfx')
  return url.pathname + url.search
}

async function sceneResponse(path) {
  const text = await readFile(path, 'utf8')
  const raw = JSON.parse(text)
  let read = null, problem = null
  try { read = readScene(raw) } catch (err) { problem = err.message }
  return { raw, read, problem, address: read ? addressFor(read) : null, editable: true, path, undo: undo.has(path) }
}

function songFile(film) {
  if (songOption) return songOption
  return film?.song ?? null
}

async function weekFilms() {
  if (!weekDir) return []
  const names = (await readdir(weekDir)).filter((n) => /^shots.*\.(ya?ml|json)$/.test(n))
  const out = []
  for (const n of names) out.push({ file: n, mtime: (await stat(join(weekDir, n))).mtimeMs })
  return out.sort((a, b) => b.mtime - a.mtime)
}

const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }
const readBody = (req) => new Promise((ok, fail) => { const parts = []; req.on('data', (c) => parts.push(c)); req.on('end', () => ok(Buffer.concat(parts).toString('utf8'))); req.on('error', fail) })

const mime = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4' }
async function sendFile(res, path) {
  const s = await stat(path)
  res.writeHead(200, { 'content-type': mime[extname(path)] ?? 'application/octet-stream', 'content-length': s.size, 'cache-control': 'no-store' })
  createReadStream(path).pipe(res)
}

// Files the page loads: its own, and the two pure modules it shares with tools/cinema.mjs.
const statics = {
  '/__previs/': join(here, 'ui/index.html'),
  '/__previs/app.mjs': join(here, 'ui/app.mjs'),
  '/__previs/drive.mjs': join(here, 'ui/drive.mjs'),
  '/__previs/timeline.mjs': join(here, 'ui/timeline.mjs'),
  '/__previs/style.css': join(here, 'ui/style.css'),
  '/__previs/lib/adapter.mjs': join(here, 'lib/adapter.mjs'),
  '/__previs/lib/song.mjs': join(here, 'lib/song.mjs'),
  '/__previs/lib/cinema-scene.mjs': join(root, 'tools/lib/cinema-scene.mjs'),
}

let currentFilm = null

async function api(req, res, url) {
  const p = url.pathname.slice('/__previs/api/'.length), q = url.searchParams
  if (p === 'config') return json(res, 200, { scenesDir, weekDir, distDir, host, song: songOption, words: wordsOption })
  if (p === 'scenes') return json(res, 200, await listScenes(scenesDir))
  if (p === 'films') return json(res, 200, await weekFilms())
  if (p === 'film') {
    const file = q.get('file'), path = resolve(weekDir ?? '.', file ?? '')
    if (!weekDir || !inside(weekDir, path)) throw new Error('a film is a shots file in the week folder')
    const film = await readFilm(path, scenesDir, q.get('cut'))
    for (const e of film.entries) if (e.scene?.path) extraScenes.add(resolve(e.scene.path))
    currentFilm = film
    return json(res, 200, { ...film, song: songFile(film) ? true : false, songName: songFile(film) })
  }
  if (p === 'film-entry' && req.method === 'PUT') {
    // A shot's in (its `in`) or out (the next entry's `at`) written into the shots file in place.
    const file = q.get('file'), path = resolve(weekDir ?? '.', file ?? '')
    if (!weekDir || !inside(weekDir, path) || !/\.ya?ml$/.test(path)) throw new Error('a film is a shots yaml in the week folder')
    const film = await readFilm(path, scenesDir, q.get('cut'))
    if (!film.editable) throw new Error('this cut is planned by beats: change its shots, not its plan')
    const index = Number(q.get('index'))
    const r2 = (n) => Math.round(n * 100) / 100
    let text = await readFile(path, 'utf8')
    const before = text
    if (q.has('in')) text = setTimelineValue(text, film.cut, index, 'in', r2(Math.max(0, Number(q.get('in')))))
    if (q.has('out')) {
      const timeline = parseYaml(text).cuts[film.cut].timeline
      if (index + 1 >= timeline.length) throw new Error('the last entry ends at the cut\'s until: change that by hand')
      text = setTimelineValue(text, film.cut, index + 1, 'at', r2(Number(q.get('out'))))
    }
    undo.set(path, before)
    await writeFile(path, text)
    log(`wrote ${relative(process.cwd(), path)}`)
    const next = await readFilm(path, scenesDir, film.cut)
    for (const e of next.entries) if (e.scene?.path) extraScenes.add(resolve(e.scene.path))
    currentFilm = next
    return json(res, 200, { ...next, song: songFile(next) ? true : false, songName: songFile(next) })
  }
  if (p === 'undo-film' && req.method === 'POST') {
    const path = resolve(weekDir ?? '.', q.get('file') ?? '')
    if (!weekDir || !inside(weekDir, path) || !undo.has(path)) throw new Error('nothing to undo for this film')
    await writeFile(path, undo.get(path))
    undo.delete(path)
    log(`restored ${relative(process.cwd(), path)}`)
    const next = await readFilm(path, scenesDir, q.get('cut'))
    currentFilm = next
    return json(res, 200, { ...next, song: songFile(next) ? true : false, songName: songFile(next) })
  }
  if (p === 'scene' && req.method === 'GET') return json(res, 200, await sceneResponse(scenePath(q)))
  if (p === 'embedded' && req.method === 'POST') {
    // A scene known only from a capture record: played as it was filmed, never written.
    const raw = JSON.parse(await readBody(req))
    const read = { ...raw, input: raw.input ?? [], axes: raw.axes ?? [], query: raw.query ?? {}, params: raw.params ?? {} }
    return json(res, 200, { raw, read, problem: null, address: addressFor(read), editable: false, path: null, undo: false })
  }
  if (p === 'scene' && req.method === 'PUT') {
    const path = scenePath(q)
    const before = await readFile(path, 'utf8')
    const raw = JSON.parse(await readBody(req))
    readScene(raw) // throws with every problem before anything is written
    undo.set(path, before)
    await writeFile(path, JSON.stringify(raw, null, 2) + (before.endsWith('\n') ? '\n' : ''))
    log(`wrote ${relative(process.cwd(), path)}`)
    return json(res, 200, await sceneResponse(path))
  }
  if (p === 'undo' && req.method === 'POST') {
    const path = scenePath(q)
    if (!undo.has(path)) throw new Error('nothing to undo for this file')
    await writeFile(path, undo.get(path))
    undo.delete(path)
    log(`restored ${relative(process.cwd(), path)}`)
    return json(res, 200, await sceneResponse(path))
  }
  if (p === 'still' && req.method === 'POST') {
    // A frame with its guides, from the page: into the week's work/previs-stills, never the repository.
    if (!weekDir) throw new Error('stills go to the week folder: give --week')
    const parts = []
    for await (const c of req) parts.push(c)
    const png = Buffer.concat(parts)
    if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG')
    const dir = join(weekDir, 'work', 'previs-stills')
    await mkdir(dir, { recursive: true })
    const base = String(q.get('name') ?? 'still').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80)
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    const file = join(dir, `${base}-${stamp}.png`)
    await writeFile(file, png)
    log(`still ${file}`)
    return json(res, 200, { file })
  }
  if (p === 'song') {
    const f = songFile(currentFilm)
    if (!f) return json(res, 404, { error: 'no song: give --song, or open a film whose music file exists' })
    return sendFile(res, f)
  }
  if (p === 'lines') {
    const f = wordsOption
    if (!f) return json(res, 200, [])
    return json(res, 200, sungLines(JSON.parse(await readFile(f, 'utf8'))))
  }
  return json(res, 404, { error: `no ${p}` })
}

// The game: everything that is not this page, passed to serve-stable as it is (Host kept, so the
// game reads the beta channel from beta.localhost by its own hostname rule).
function proxy(req, res) {
  const upstream = httpRequest({ host: '127.0.0.1', port: gamePort, method: req.method, path: req.url, headers: req.headers }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers)
    r.pipe(res)
  })
  upstream.on('error', (err) => { if (!res.headersSent) res.writeHead(502); res.end(`game server: ${err.message}`) })
  req.pipe(upstream)
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  try {
    if (url.pathname === '/__previs') { res.writeHead(302, { location: '/__previs/' }); return res.end() }
    if (statics[url.pathname]) return await sendFile(res, statics[url.pathname])
    if (url.pathname.startsWith('/__previs/api/')) return await api(req, res, url)
    return proxy(req, res)
  } catch (err) {
    json(res, 400, { error: err.message })
  }
})

// The room's WebSocket: the upgrade request replayed to serve-stable, then bytes both ways.
server.on('upgrade', (req, socket, head) => {
  const up = connect(gamePort, '127.0.0.1', () => {
    up.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`)
    for (let i = 0; i < req.rawHeaders.length; i += 2) up.write(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`)
    up.write('\r\n')
    if (head?.length) up.write(head)
    up.pipe(socket); socket.pipe(up)
  })
  const end = () => { up.destroy(); socket.destroy() }
  up.on('error', end); socket.on('error', end); up.on('close', end); socket.on('close', end)
})

// serve-stable from this checkout, serving --dist's build: started here, stopped here by its PID.
const distIndex = join(distDir, 'dist/index.html')
try { await stat(distIndex) } catch { console.error(`previs: no build at ${distIndex}; run npm run build there (through tools/heavy.sh) or give --dist`); process.exit(1) }
const game = spawn(process.execPath, [join(root, 'tools/serve-stable.mjs'), '--dir', distDir, '--port', String(gamePort)], { stdio: ['ignore', 'ignore', 'inherit'] })
log(`game server pid ${game.pid} on ${gamePort}, serving ${distDir}/dist`)
const stop = () => { if (game.exitCode === null) game.kill(); server.close() }
process.on('SIGINT', () => { stop(); process.exit(0) })
process.on('SIGTERM', () => { stop(); process.exit(0) })
process.on('exit', () => { if (game.exitCode === null) game.kill() })
game.on('exit', (code) => { if (code !== null && code !== 0) { console.error(`previs: game server exited with ${code}`); server.close(); process.exit(1) } })

// Wait (60 s at most) for the game server to answer before saying where to look.
const deadline = Date.now() + 60000
for (;;) {
  const ok = await new Promise((done) => {
    const r = httpRequest({ host: '127.0.0.1', port: gamePort, path: '/', method: 'HEAD', timeout: 2000 }, (x) => { x.resume(); done(x.statusCode === 200) })
    r.on('error', () => done(false)); r.on('timeout', () => { r.destroy(); done(false) }); r.end()
  })
  if (ok) break
  if (Date.now() > deadline) { console.error('previs: the game server did not answer within 60 s'); stop(); process.exit(1) }
  await new Promise((ok2) => setTimeout(ok2, 300))
}
server.listen(port, '127.0.0.1', () => log(`open http://${host}:${port}/__previs/  (pid ${process.pid})`))
