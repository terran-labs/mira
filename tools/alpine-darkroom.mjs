#!/usr/bin/env node
/**
 * Alpine darkroom (#762): photograph the ordinary Alpine world of any worktree from fixed
 * cameras and lay the frames beside the owner's reference.
 *
 * The one way to run it, from any checkout, through the trunk's heavy queue:
 *
 *   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/alpine-darkroom.mjs --worktree <path> --out <dir>
 *     [--seeds 373048,1] [--views lake,fir] [--phone] [--before <earlier out dir>]
 *     [--planet alpine|volcanic|badlands|ares|...] [--clip <view> --seconds N [--move dolly|pan]] [--discover] [--require-revision N] [--param id=value ...] [--timeout 170]
 *
 * --param sets a registry value after entry (repeatable), e.g. --param terrain.clipmapCrests=0; the
 * value it took is printed on the ENTER line and stamped in every caption.
 *
 * Views: lake flank fir grove bank valley alpine (the default set), plus wallfoot, meadow,
 * treeline, snowwall, arrival, treeband and treeclump on request. fir, grove, meadow, treeline and snowwall are found on every run
 * from the world's own trees, herd and heights, because those differ between branches. Every frame line and sheet caption carries the revision and relief the world was
 * built with, read back from the generated terrain; --require-revision N exits non-zero below N.
 *
 * It refuses to start unless the heavy queue (tools/heavy.py) is one of its ancestor processes,
 * and only one darkroom job runs at a time (a lock in /tmp/alpine-darkroom.lock holds its PID).
 * Servers and the browser start and stop inside the job; --timeout is a hard limit on all of it.
 *
 * One process starts the worktree's room server (a child, by recorded PID) and its Vite dev
 * server (in process), drives headless Chrome on WebGPU, and stops exactly what it started.
 * The game is entered as a player would (/?planet=<id>&seed=N&autoplay=1, Alpine by default), then the clock is
 * frozen at mid-morning, bots are sent home, the governor is held, and the camera is pinned to
 * each pose by overriding the chase camera's update. Frames come from game.snapshot(), the
 * world without the interface.
 *
 * Every view is found on each run from the world's own heights, water, trees and herd. The
 * search is deterministic, so the same world gives the same cameras and before/after pairs match;
 * a world whose land moved gets cameras that fit it. poses-<seed>.json records what was chosen.
 *
 * It is a camera, not a check: it exits non-zero only when it could not take the pictures.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer as reservePort } from 'node:net'
import { createHash } from 'node:crypto'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const REFERENCE = '/tmp/mira762-reference.jpg'
const DESKTOP = { width: 1440, height: 900, gfx: 3 } // High, the desktop first-visit level
const PHONE = { width: 390, height: 844, gfx: 2 } // Medium, the phone first-visit level
const PHONE_VIEWS = ['lake', 'fir', 'bank', 'shore', 'flank', 'relief', 'krummholz', 'krummholzlee', 'pad']
const LOCAL_HOUR = 10 // mid-morning where the camera stands

/** Every view, in sheet order, with what it is for. */
const VIEWS = {
  lake: 'Across the lake toward the split peak',
  flank: 'Nearest flank mass across the lake',
  fir: 'Close fir from 6 m',
  grove: 'Grove edge from 40 m',
  shore: 'Shoreline at water level along the bank',
  valley: 'High lookout down the valley',
  alpine: 'Above the treeline',
  wallfoot: 'Foot of the big wall, looking up',
  meadow: 'Deer meadow toward the shore',
  treeline: 'Treeline clumps, looking upslope',
  snowwall: 'Granite face above the snow line',
  arrival: 'Deer arriving at a stop, fixed camera',
  treeband: 'Tree limit band across the valley',
  treeclump: 'Among the krummholz clumps, eye level',
  relief: 'Tallest relief from 400 to 1000 m',
  talus: 'Scree slope at the foot of a wall, eye level',
  bank: 'Along a turfed bank at the waterline',
  pad: 'Behind the vehicle on the pad, spawn heading',
  krummholz: 'Krummholz cushions across the wind',
  krummholzlee: 'Krummholz cushions from downwind',
}

/**
 * Poses are retired: see POSES below.
 */
/** Where to search for a view on a seed, when a builder names a spot. */
// Named spots per seed. krummholz: pure cushion spots from the conifer builder's census of
// revision 1 worlds on 19 December 2026 (at least six krummholz within 30 m, no fir or hemlock).
const HINTS = {
  373048: { krummholz: [990.1, -278.5], krummholzlee: [990.1, -278.5] },
  1: { krummholz: [-774.7, -809.0], krummholzlee: [-774.7, -809.0] },
}

// Retired 19 December 2026: the land, the trees and the herd change from branch to branch and
// night to night, so every view is found on each run from the world itself. Discovery is
// deterministic, so the same world gives the same poses and before/after pairs still match.
const POSES = {}

const usage = 'Usage: tools/heavy.sh node tools/alpine-darkroom.mjs --worktree <path> --out <dir> [--seeds 373048,1] [--views a,b] [--phone] [--before <dir>] [--clip <view> --seconds N] [--discover] [--require-revision N] [--timeout s]'
function parseArgs(argv) {
  const o = { seeds: [373048, 1], views: ['lake', 'flank', 'fir', 'grove', 'bank', 'valley', 'alpine'], phone: false, discover: false, timeout: 170, seconds: 8 }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${a} needs a value\n${usage}`); return v }
    if (a === '--worktree') o.worktree = next()
    else if (a === '--out') o.out = next()
    else if (a === '--seeds') o.seeds = next().split(',').map(Number)
    else if (a === '--views') o.views = next().split(',')
    else if (a === '--phone') o.phone = true
    else if (a === '--before') o.before = next()
    else if (a === '--clip') o.clip = next()
    else if (a === '--seconds') o.seconds = Number(next())
    else if (a === '--discover') o.discover = true
    else if (a === '--timeout') o.timeout = Number(next())
    else if (a === '--require-revision') o.requireRevision = Number(next())
    else if (a === '--debug-deer') o.debugDeer = true
    else if (a === '--planet') o.planet = next()
    else if (a === '--at') { const [view, xz] = next().split('='); const [x, z] = xz.split(',').map(Number); (o.at ??= {})[view] = [x, z] }
    else if (a === '--probe') { o.probe = next().split(',').map(Number) }
    else if (a === '--move') o.move = next()
    else if (a === '--move-speed') o.moveSpeed = Number(next())
    else if (a === '--param') { const [id, ...rest] = next().split('='); (o.params ??= []).push([id, rest.join('=')]) }
    else throw new Error(`Unknown argument ${a}\n${usage}`)
  }
  if (!o.worktree || !o.out) throw new Error(usage)
  o.views = o.views.map(v => v === 'westwall' ? 'flank' : v)
  if (o.clip === 'westwall') o.clip = 'flank'
  for (const v of [...o.views, ...(o.clip ? [o.clip] : [])]) if (!VIEWS[v]) throw new Error(`Unknown view ${v}; views: ${Object.keys(VIEWS).join(', ')}`)
  if (o.seeds.some(s => !Number.isInteger(s))) throw new Error('Seeds are integers')
  o.planet ??= 'alpine'
  if (!/^[a-z]+$/.test(o.planet)) throw new Error('--planet takes a planet id such as alpine, volcanic, badlands, ares')
  // Away from Alpine, the default set is the relief view; Alpine's views assume its lake and herd.
  if (o.planet !== 'alpine' && !process.argv.includes('--views') && !o.clip) o.views = ['relief']
  if (o.move && !['dolly', 'pan'].includes(o.move)) throw new Error('--move is dolly or pan')
  if (o.move && !o.clip) throw new Error('--move needs --clip <view>')
  if (o.clip) { o.views = [o.clip]; if (!(o.seconds > 0 && o.seconds <= 60)) throw new Error('--seconds is 1 to 60') }
  return o
}

const opts = parseArgs(process.argv.slice(2))

// Queue guard: walk this process's ancestors and require the heavy queue among them.
{
  const { execFileSync } = await import('node:child_process')
  let pid = process.ppid, queued = false
  for (let i = 0; i < 12 && pid > 1 && !queued; i++) {
    const line = execFileSync('ps', ['-o', 'ppid=,command=', '-p', String(pid)], { encoding: 'utf8' }).trim()
    if (!line) break
    // The command itself, not text inside it: a shell whose script mentions the queue does not count.
    queued = /^\d+\s+\S*python[0-9.]*\s+(?:-\S+\s+)*\S*tools\/heavy\.py(?:\s|$)/i.test(line)
    pid = Number(line.split(/\s+/)[0])
  }
  if (!queued) {
    console.error('Refusing to run outside the heavy queue. Use:\n  /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/alpine-darkroom.mjs --worktree <path> --out <dir>')
    process.exit(3)
  }
}
// One darkroom job at a time.
const LOCK = '/tmp/alpine-darkroom.lock'
{
  const { openSync, writeSync, closeSync, readFileSync, unlinkSync } = await import('node:fs')
  const take = () => { const fd = openSync(LOCK, 'wx'); writeSync(fd, String(process.pid)); closeSync(fd) }
  try { take() } catch {
    const holder = Number(readFileSync(LOCK, 'utf8'))
    let alive = false
    try { process.kill(holder, 0); alive = true } catch {}
    if (alive) { console.error(`Another darkroom job (PID ${holder}) is running; one at a time.`); process.exit(4) }
    unlinkSync(LOCK); take()
  }
  process.on('exit', () => { try { if (readFileSync(LOCK, 'utf8') === String(process.pid)) unlinkSync(LOCK) } catch {} })
}
const started = Date.now()
const deadline = started + opts.timeout * 1000
const left = (cap = Infinity) => Math.max(1, Math.min(cap, deadline - Date.now()))
const elapsed = () => ((Date.now() - started) / 1000).toFixed(1) + 's'
const log = line => console.log(line)

const worktree = await realpath(resolve(opts.worktree))
const out = resolve(opts.out)
await mkdir(out, { recursive: true })
const require = createRequire(join(worktree, 'package.json'))
const { chromium, devices } = require('playwright-core')

// A persistent Vite cache per worktree: dependency optimisation is the slowest part of a cold
// start and does not change between art edits.
const cacheDir = join('/tmp/alpine-darkroom-cache', createHash('sha1').update(worktree).digest('hex').slice(0, 12))

async function freePort() {
  const listener = reservePort(); listener.listen(0, '127.0.0.1'); await once(listener, 'listening')
  const { port } = listener.address(); await new Promise(r => listener.close(r)); return port
}

let room = null, vite = null, browser = null
let exitCode = 0
const owned = [] // PIDs this process started, for the record
async function stopAll() {
  try { await browser?.close() } catch {}
  try { await vite?.close() } catch {}
  if (room && room.exitCode === null && room.signalCode === null) {
    room.kill('SIGTERM')
    const stopped = await Promise.race([once(room, 'exit').then(() => true), delay(2000, false)])
    if (!stopped && room.exitCode === null) room.kill('SIGKILL')
  }
}
const hardStop = setTimeout(async () => {
  console.error(`TIMEOUT after ${opts.timeout}s; stopping room PID ${room?.pid ?? '-'} and the browser`)
  await stopAll(); process.exit(2)
}, opts.timeout * 1000)
hardStop.unref()
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, async () => { await stopAll(); process.exit(130) })

async function startServers() {
  const roomPort = await freePort()
  room = spawn(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, join(worktree, 'server/dev.ts')], {
    cwd: worktree, stdio: 'ignore',
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR ?? '/tmp', PORT: String(roomPort), HOST: '127.0.0.1' },
  })
  owned.push(room.pid)
  const roomURL = `http://127.0.0.1:${roomPort}/status`
  process.env.MIRA_NO_ROOM_SERVER = '1'
  process.env.MIRA_ROOM_PORT = String(roomPort)
  process.env.MIRA_VITE_CACHE = cacheDir
  delete process.env.PASEO_PREVIEW_ORIGIN
  const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
  process.chdir(worktree)
  vite = await createServer({ root: worktree, configFile: join(worktree, 'vite.config.ts'), configLoader: 'runner', cacheDir, logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, strictPort: true, watch: null, hmr: false } })
  await vite.listen()
  for (const until = Date.now() + left(15000); ;) {
    if (room.exitCode !== null) throw new Error('Room server exited during start')
    try { if ((await fetch(roomURL, { signal: AbortSignal.timeout(500) })).ok) break } catch {}
    if (Date.now() > until) throw new Error('Room server did not answer')
    await delay(150)
  }
  return `http://127.0.0.1:${vite.httpServer.address().port}`
}

/** In page: find a pose for each named view on this terrain. Deterministic for a seed. */
function discoverPoses(names, hints = {}) {
  const { terrain } = window.mira
  const data = terrain.data
  const h = (x, z) => terrain.heightAt(x, z)
  const wet = (x, z) => { const b = terrain.liquidBodyAt(x, z); return b?.liquid === 'water' && !b.frozen }
  const level = (x, z) => terrain.liquidLevelAt(x, z)
  const dry = (x, z) => !terrain.liquidBodyAt(x, z) && Number.isFinite(h(x, z))
  const clear = (a, b) => { // the heightfield stays below the line from a to b
    const d = Math.hypot(b[0] - a[0], b[2] - a[2]), n = Math.max(2, Math.ceil(d / 2))
    for (let i = 1; i < n; i++) { const s = i / n; if (h(a[0] + (b[0] - a[0]) * s, a[2] + (b[2] - a[2]) * s) > a[1] + (b[1] - a[1]) * s - 0.2) return false }
    return true
  }
  const ascent = data.alpineAscent
  const pad = terrain.materializationPoint().position
  // The lake nearest the pad, found from the water itself: the ordinary world carries no
  // alpineAscent record. Centroid and equivalent radius of the wet cells joined to the nearest.
  let lake = ascent?.lake ? { x: ascent.lake.x, z: ascent.lake.z, radius: ascent.lake.radius } : null
  if (!lake) {
    const cell = 3, cells = new Map(); let seed = null
    for (let x = pad.x - 360; x <= pad.x + 360; x += cell) for (let z = pad.z - 360; z <= pad.z + 360; z += cell) {
      if (!wet(x, z)) continue
      cells.set(x + ',' + z, [x, z])
      const d = Math.hypot(x - pad.x, z - pad.z); if (!seed || d < seed.d) seed = { d, x, z }
    }
    if (seed) {
      const seen = new Set([seed.x + ',' + seed.z]), queue = [[seed.x, seed.z]]; let sx = 0, sz = 0
      while (queue.length) {
        const [x, z] = queue.pop(); sx += x; sz += z
        for (const [dx, dz] of [[cell, 0], [-cell, 0], [0, cell], [0, -cell]]) {
          const k = (x + dx) + ',' + (z + dz); if (cells.has(k) && !seen.has(k)) { seen.add(k); queue.push([x + dx, z + dz]) }
        }
      }
      lake = { x: sx / seen.size, z: sz / seen.size, radius: Math.sqrt(seen.size * cell * cell / Math.PI) }
    }
  }
  const basin = window.__darkroomBasin?.eye ? window.__darkroomBasin : null
  const lakeC = basin ? [basin.centre.x, basin.centre.z] : lake ? [lake.x, lake.z] : [pad.x, pad.z - 60]
  const surface = lake ? (level(lake.x, lake.z) ?? 0) : 0
  const R = basin?.radius ?? lake?.radius ?? 30
  // Trees: [x, y, z, scale, species] records.
  const trees = []
  const stride = window.__darkroomStride, firSpecies = window.__darkroomFir
  for (let i = 0; i < data.trees.length; i += stride) trees.push([data.trees[i], data.trees[i + 1], data.trees[i + 2], data.trees[i + 3], data.trees[i + 4]])
  // Crowns, not only trunks: the conifers are wide. A generous estimate per tree record: radius
  // 3 + 2.5 x scale, top 4 + 12 x scale above its base. A sightline is open when no crown (other
  // than the excluded subjects) holds any point of it short of the last `keep` metres, and the
  // eye itself stands outside every crown.
  // Re-measured against the conifers merged on 19 December 2026, whose crowns are wider.
  const crownR = t => 3.5 + 3.2 * t[3], crownTop = t => t[1] + 4 + 14 * t[3]
  const crownsClear = (a, b, exclude = () => false, keep = 0) => {
    const len = Math.hypot(b[0] - a[0], b[2] - a[2]), n = Math.max(2, Math.ceil(len / 1.5))
    for (const t of trees) {
      if (exclude(t)) continue
      const R = crownR(t)
      if (Math.abs(t[0] - a[0]) > len + R || Math.abs(t[2] - a[2]) > len + R) continue
      for (let i = 0; i <= n; i++) {
        const s = i / n; if (s * len > len - keep && i > 0) break
        const x = a[0] + (b[0] - a[0]) * s, z = a[2] + (b[2] - a[2]) * s, y = a[1] + (b[1] - a[1]) * s
        if (Math.hypot(t[0] - x, t[2] - z) < R && y < crownTop(t) && y > t[1] - 1) return false
      }
    }
    return true
  }
  // An eye in the open: no crown within `margin` metres of its edge.
  const openEye = (x, z, margin = 4) => !trees.some(t => Math.hypot(t[0] - x, t[2] - z) < crownR(t) + margin)
  // Does nearby ground stand in front of the lens? Sample along the view ray and 20 degrees
  // either side at 5, 15 and 40 m; refuse if the ground rises above the ray there.
  const nearOpen = (eye, target) => {
    const dx = target[0] - eye[0], dz = target[2] - eye[2], dist = Math.hypot(dx, dz) || 1, yaw = Math.atan2(dx, -dz)
    const pitch = (target[1] - eye[1]) / dist
    for (const off of [-0.35, 0, 0.35]) for (const r of [5, 15, 40]) {
      if (r >= dist) continue
      const x = eye[0] + Math.sin(yaw + off) * r, z = eye[2] - Math.cos(yaw + off) * r
      if (h(x, z) > eye[1] + pitch * r + 0.3) return false
    }
    return true
  }
  const treeTop = trees.map(t => t[1]).sort((a, b) => a - b)[Math.floor(trees.length * 0.95)] ?? 0 // 95th percentile base height
  // The highest ground along a bearing from (x, z), out to `reach` metres.
  const peakAlong = (x, z, yaw, reach = 1200) => {
    let best = null
    for (let d = 80; d <= reach; d += 20) {
      const px = x + Math.sin(yaw) * d, pz = z - Math.cos(yaw) * d, y = h(px, pz)
      if (Number.isFinite(y) && (!best || y > best[1])) best = [px, y, pz]
    }
    return best
  }
  const shoreAt = angle => { // first dry ground walking out from the lake centre
    for (let r = R * 0.4; r < R * 3; r += 1) {
      const x = lakeC[0] + Math.sin(angle) * r, z = lakeC[1] - Math.cos(angle) * r
      if (!wet(x, z)) return { x, z, r }
    }
    return null
  }
  const poses = {}, notes = {}
  const yawTo = (a, b) => Math.atan2(b[0] - a[0], -(b[2] - a[2]))

  if (names.includes('lake') || names.includes('flank')) {
    // Lake: stand on the bank on the side nearest the pad, look across the water at the highest
    // ground beyond. The split peak is the tallest thing in that cone.
    const fromPad = yawTo([lakeC[0], 0, lakeC[1]], [pad.x, 0, pad.z])
    let lakePose = null
    if (basin) {
      // The basin frame names the lake's eye and its view: use them, aiming at the highest ground
      // along that bearing as the discovered lake view does.
      const ex = basin.eye.x, ez = basin.eye.z, eye = [ex, Math.max(basin.eye.y, h(ex, ez) + 1.5), ez]
      const yaw = Math.atan2(basin.dir[0], -basin.dir[1])
      const p = peakAlong(ex, ez, yaw)
      const far = p ?? [ex + basin.dir[0] * 800, eye[1] + 150, ez + basin.dir[1] * 800]
      lakePose = { from: eye, target: [far[0], eye[1] + (far[1] - eye[1]) * 0.35, far[2]], fov: 62, source: 'basin frame' }
    }
    for (const off of lakePose ? [] : [0, 0.25, -0.25, 0.5, -0.5]) {
      const s = shoreAt(fromPad + off); if (!s) continue
      const back = 6, ex = s.x + Math.sin(fromPad + off) * back, ez = s.z - Math.cos(fromPad + off) * back
      if (!dry(ex, ez)) continue
      const eye = [ex, Math.max(h(ex, ez), surface) + 2.2, ez]
      const look = yawTo(eye, [lakeC[0], 0, lakeC[1]])
      let best = null
      for (let k = -4; k <= 4; k++) { const p = peakAlong(ex, ez, look + k * 0.06); if (p && (!best || p[1] > best[1])) best = p }
      if (!best) continue
      const tgt = [best[0], eye[1] + (best[1] - eye[1]) * 0.35, best[2]]
      lakePose = { from: eye, target: tgt, fov: 62 }; break
    }
    if (lakePose) poses.lake = lakePose; else notes.lake = 'No dry bank facing the lake'
    // Flank: the nearest mass beside the lake. Walk out from the lake centre on every bearing to
    // the first ground 80 m above the water; take the nearest such mass that is not the lake
    // view's own peak (more than 40 degrees off its bearing), stand on the opposite bank and look
    // across the water at it.
    const lakeYaw = poses.lake ? yawTo(poses.lake.from, poses.lake.target) : null
    let mass = null
    for (let b = 0; b < 36; b++) {
      const yaw = b * Math.PI / 18
      if (lakeYaw !== null && Math.abs(((yaw - lakeYaw + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) < 0.7) continue
      for (let d = 60; d <= 700; d += 15) {
        const x = lakeC[0] + Math.sin(yaw) * d, z = lakeC[1] - Math.cos(yaw) * d
        if (h(x, z) - surface > 80) { if (!mass || d < mass.d) mass = { d, yaw, x, z }; break }
      }
    }
    if (mass) {
      const bank = shoreAt(mass.yaw + Math.PI)
      if (bank) {
        const ex = bank.x + Math.sin(mass.yaw + Math.PI) * 5, ez = bank.z - Math.cos(mass.yaw + Math.PI) * 5
        const eye = [ex, Math.max(h(ex, ez), surface) + 2.2, ez]
        let top = null
        for (let k = -3; k <= 3; k++) { const p = peakAlong(ex, ez, mass.yaw + k * 0.05, mass.d + 600); if (p && (!top || p[1] > top[1])) top = p }
        if (top) poses.flank = { from: eye, target: [top[0], eye[1] + (top[1] - eye[1]) * 0.4, top[2]], fov: 62, massAt: [+mass.x.toFixed(1), +mass.z.toFixed(1)], massDistance: mass.d }
      }
    }
    if (!poses.flank) notes.flank = 'No mass 80 m above the lake within 700 m, or no bank opposite it'
  }
  if (names.includes('fir')) {
    const firs = trees.filter(t => t[4] === firSpecies && crownR(t) < 5.6) // crown edge inside 6 m
      .map(t => ({ t, d: Math.hypot(t[0] - lakeC[0], t[2] - lakeC[1]) })).sort((a, b) => a.d - b.d)
    for (const { t } of firs) {
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI / 4, ex = t[0] + Math.sin(a) * 6, ez = t[2] - Math.cos(a) * 6
        if (!dry(ex, ez)) continue
        const eye = [ex, h(ex, ez) + 1.7, ez], tgt = [t[0], t[1] + 5, t[2]] // trunk and lower crown
        const own = o => o[0] === t[0] && o[2] === t[2]
        if (trees.some(o => !own(o) && Math.hypot(o[0] - ex, o[2] - ez) < crownR(o) + 1.5)) continue
        if (clear(eye, tgt) && crownsClear(eye, tgt, own)) { poses.fir = { from: eye, target: tgt, fov: 70, subject: t.slice(0, 4) }; break }
      }
      if (poses.fir) break
    }
    if (!poses.fir) notes.fir = 'No fir with a clear dry eye at 6 m'
  }
  if (names.includes('grove')) {
    // The densest conifer patches within 400 m of the lake; stand 40 m off an edge in the open.
    const conifers = trees.filter(t => window.__darkroomConifers.includes(t[4]) && Math.hypot(t[0] - lakeC[0], t[2] - lakeC[1]) < 400)
    const dense = conifers.map(c => { let n = 0; for (const o of conifers) if (Math.hypot(o[0] - c[0], o[2] - c[2]) < 18) n++; return { c, n } })
      .sort((a, b) => b.n - a.n).slice(0, 12)
    for (const { c: [cx, cy, cz], n } of dense) {
      for (let k = 0; k < 16 && !poses.grove; k++) {
        const a = k * Math.PI / 8, ex = cx + Math.sin(a) * 48, ez = cz - Math.cos(a) * 48 // ~40 m to the edge
        if (!dry(ex, ez)) continue
        if (!openEye(ex, ez, 6)) continue
        const eye = [ex, h(ex, ez) + 1.8, ez], tgt = [cx, cy + 6, cz]
        if (clear(eye, tgt) && crownsClear(eye, tgt, o => Math.hypot(o[0] - cx, o[2] - cz) < 22)) poses.grove = { from: eye, target: tgt, fov: 60, subject: [cx, cy, cz, n] }
      }
      if (poses.grove) break
    }
    if (!poses.grove) notes.grove = 'No open ground 40 m from a grove'
  }
  if (names.includes('shore')) {
    // Lens a hand above the water just off the bank, looking along it.
    for (const a0 of [0.6, 2.2, 3.8, 5.4, 1.4, 3.0, 4.6, 6.0, 0.2, 1.8, 2.6, 3.4, 4.2, 5.0, 5.8, 1.0]) {
      const s1 = shoreAt(a0), s2 = shoreAt(a0 + 0.45)
      if (!s1 || !s2) continue
      const inward = 2.5, ex = s1.x - Math.sin(a0) * inward, ez = s1.z + Math.cos(a0) * inward
      if (!wet(ex, ez)) continue
      const lv = level(ex, ez); if (!Number.isFinite(lv)) continue
      const eye = [ex, lv + 0.45, ez]
      const dir = [s2.x - s1.x, s2.z - s1.z], len = Math.hypot(...dir)
      const tgt = [ex + dir[0] / len * 60, lv + 1.5, ez + dir[1] / len * 60]
      // Not under the bank: no ground above the lens within 6 m to either side or ahead.
      let under = false
      for (let k = 0; k < 12 && !under; k++) for (const r of [2, 4, 6]) { const a = k * Math.PI / 6; if (h(ex + Math.sin(a) * r, ez - Math.cos(a) * r) > eye[1] + 0.2 && Math.abs(((a - Math.atan2(dir[0], -dir[1]) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) < 1.6) under = true }
      if (under || !nearOpen(eye, tgt)) continue
      poses.shore = { from: eye, target: tgt, fov: 66 }; break
    }
    if (!poses.shore) notes.shore = 'No wet lens point beside a bank'
  }
  if (names.includes('valley')) {
    // The road's lookout when the world has one; otherwise the highest open bench 150 to 400 m
    // from the lake, 30 to 120 m above it, with a clear line down to the water.
    const lk = ascent?.lookout
    let best = lk ? { from: [lk.x, h(lk.x, lk.z) + 2.5, lk.z] } : null
    if (!best) for (let r = 150; r <= 400; r += 25) for (let k = 0; k < 32; k++) {
      const a = k * Math.PI / 16, x = lakeC[0] + Math.sin(a) * r, z = lakeC[1] - Math.cos(a) * r, y = h(x, z)
      const rise = y - surface
      if (!(rise > 30 && rise < 120) || !dry(x, z)) continue
      const eye = [x, y + 2.5, z]
      if (!clear(eye, [lakeC[0], surface + 1, lakeC[1]])) continue
      if (!best || y > best.from[1]) best = { from: eye }
    }
    if (best) poses.valley = { from: best.from, target: [lakeC[0] + (lakeC[0] - best.from[0]) * 0.6, surface + 15, lakeC[1] + (lakeC[1] - best.from[2]) * 0.6], fov: 62 }
    else notes.valley = 'No lookout or open bench above the lake'
  }
  if (names.includes('alpine')) {
    // Above the treeline: the nearest open ground to the lake 20 m above nearly every tree base
    // (95th percentile) with no tree within 50 m, looking back across the basin, gently down.
    let best = null
    for (let r = 150; r <= 900 && !best; r += 25) for (let k = 0; k < 32; k++) {
      const a = k * Math.PI / 16, x = lakeC[0] + Math.sin(a) * r, z = lakeC[1] - Math.cos(a) * r, y = h(x, z)
      if (!(y > treeTop + 20) || !dry(x, z)) continue
      if (trees.some(t => Math.hypot(t[0] - x, t[2] - z) < 50)) continue
      const eye = [x, y + 2, z], drop = eye[1] - surface
      const tgt = [lakeC[0], eye[1] - drop * 0.6, lakeC[1]]
      if (clear(eye, [eye[0] + (tgt[0] - eye[0]) * 0.3, eye[1] + (tgt[1] - eye[1]) * 0.3, eye[2] + (tgt[2] - eye[2]) * 0.3])) { best = { from: eye, target: tgt, fov: 62 }; break }
    }
    if (best) poses.alpine = best; else notes.alpine = 'No open ground above the treeline'
  }
  if (names.includes('wallfoot')) {
    // Stand on near-level drivable floor with a wall rising sharply 40 to 60 m ahead, and look
    // up it at about 38 degrees. A hint (x, z) searches around that spot; otherwise around the lake.
    const centre = hints.wallfoot ?? lakeC, reach = hints.wallfoot ? 250 : 500
    const slope = (x, z) => Math.hypot(h(x + 2, z) - h(x - 2, z), h(x, z + 2) - h(x, z - 2)) / 4
    let best = null
    for (let r = 0; r <= reach; r += 10) for (let k = 0; k < Math.max(1, Math.round(r / 8)); k++) {
      const a = k * 2 * Math.PI / Math.max(1, Math.round(r / 8)), x = centre[0] + Math.sin(a) * r, z = centre[1] - Math.cos(a) * r
      if (!dry(x, z) || slope(x, z) > 0.12) continue
      if (!openEye(x, z)) continue
      const y = h(x, z)
      for (let b = 0; b < 48; b++) {
        const yaw = b * Math.PI / 24, sx = Math.sin(yaw), sz = -Math.cos(yaw)
        let floor = true
        for (let d = 4; d <= 36 && floor; d += 4) { const px = x + sx * d, pz = z + sz * d; floor = dry(px, pz) && Math.abs(h(px, pz) - y) < 8 }
        if (!floor) continue
        // No trunk within 4 m of the first 40 m of the line of sight.
        if (!crownsClear([x, y + 2, z], [x + sx * 40, y + 6, z + sz * 40])) continue
        const foot = d => h(x + sx * d, z + sz * d) - y
        let wallAt = null
        for (let d = 40; d <= 60 && wallAt === null; d += 2) if (foot(d + 10) - foot(d) > 6) wallAt = d
        if (wallAt === null) continue
        // Across +-30 degrees, the ground short of the wall must stay low: no near slope filling the frame.
        let side = true
        for (const off of [-0.52, -0.26, 0.26, 0.52]) for (let r = 8; r < wallAt * 0.8 && side; r += 6) {
          const px = x + Math.sin(yaw + off) * r, pz = z - Math.cos(yaw + off) * r
          if (h(px, pz) - y > 3 + r * 0.15) side = false
        }
        if (!side) continue
        const rise = foot(wallAt + 80) - foot(wallAt)
        const score = rise - (hints.wallfoot ? Math.hypot(x - centre[0], z - centre[1]) * 0.3 : 0)
        if (rise > 50 && (!best || score > best.score)) {
          const eye = [x, y + 2, z], up = Math.tan(38 * Math.PI / 180) * wallAt
          best = { score, pose: { from: eye, target: [x + sx * wallAt, eye[1] + up, z + sz * wallAt], fov: 70, wallAt, rise: Math.round(rise) } }
        }
      }
    }
    if (best) poses.wallfoot = best.pose; else notes.wallfoot = 'No level floor with a wall rising 40 to 60 m ahead'
  }
  if (names.includes('meadow')) {
    // The deer family walks a planned round (fauna.creatures.groups[0]). Pick a short leg whose
    // whole walk, for every member, fits in frame, and stand side-on to it 10 to 13 m out at
    // standing eye height, with no crown or ground between the camera and any point of any
    // member's path. The clip runs from a few seconds before the doe steps off to a few seconds
    // after the last member arrives. Branches without a plan get no meadow pose.
    const herd = window.mira.terrain.fauna?.creatures?.groups?.[0]
    const members = herd?.members ?? []
    const legsN = members[0]?.legs?.length ?? 0
    const EYE = 1.2 // a seated driver's eye, so the animals read larger against the scene
    const pathPts = (leg, k) => { const p = leg.path, n = p.n ?? p.x.length; return [0, 0.25, 0.5, 0.75, 1].slice(0, k).map(f => { const i = Math.min(n - 1, Math.round(f * (n - 1))); return [p.x[i], p.z[i]] }) }
    const candidates = []
    for (let i = 0; i < legsN; i++) {
      const legs = members.map(m => m.legs[i]).filter(Boolean)
      if (legs.length !== members.length) continue
      const pts = legs.flatMap(l => pathPts(l, 5))
      const cx = pts.reduce((a, q) => a + q[0], 0) / pts.length, cz = pts.reduce((a, q) => a + q[1], 0) / pts.length
      const d0 = legs[0].path, n0 = d0.n ?? d0.x.length
      let dx = d0.x[n0 - 1] - d0.x[0], dz = d0.z[n0 - 1] - d0.z[0]; const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl
      const begin = Math.min(...legs.map(l => l.start)), finish = Math.max(...legs.map(l => l.start + l.move))
      if (finish - begin > 30 || legs[0].move < 2.5) continue
      candidates.push({ i, cx, cz, dx, dz, pts, begin, finish, legs, length: legs[0].path.length })
    }
    // Legs run 20 to 30 m, too long for one fixed camera to hold the family at a readable size,
    // so the camera tracks side-on: it rides parallel to the line of travel `dist` metres out
    // from the family's centre. Every camera point along the walk must be dry and open, with a
    // clear line to the family at that point.
    candidates.sort((a, b) => (a.finish - a.begin) - (b.finish - b.begin))
    const tried = []
    // A camera may stand in water up to 0.5 m deep (lens EYE above the surface) when the bank is blocked.
    const footing = (x, z) => { if (dry(x, z)) return h(x, z); const b = terrain.liquidBodyAt(x, z), lv = level(x, z); return b?.liquid === 'water' && !b.frozen && Number.isFinite(lv) && lv - h(x, z) <= 0.5 ? lv : null }
    search:
    for (const c of candidates) for (const dist of [12, 11, 13, 10, 14, 9, 16, 8]) for (const side of [1, -1]) {
      const px = -c.dz * side, pz = c.dx * side
      const doe = c.legs[0].path, nd = doe.n ?? doe.x.length
      for (const f of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
        const k = Math.min(nd - 1, Math.round(f * (nd - 1))), x = doe.x[k], z = doe.z[k]
        const ex = x + px * dist, ez = z + pz * dist
        const foot = footing(ex, ez)
        if (foot === null || Math.hypot(ex - pad.x, ez - pad.z) < 16 || !openEye(ex, ez, 1)) { tried.push('eye'); continue search }
        const eye = [ex, foot + EYE, ez]
        for (const up of [0.5, 1.2]) { const at = [x, h(x, z) + up, z]; if (!clear(eye, at)) { tried.push('ground'); continue search } if (!crownsClear(eye, at)) { tried.push('crown'); continue search } }
      }
      const mx = doe.x[Math.floor(nd / 2)], mz = doe.z[Math.floor(nd / 2)]
      poses.meadow = { from: [mx + px * dist, (footing(mx + px * dist, mz + pz * dist) ?? h(mx + px * dist, mz + pz * dist)) + EYE, mz + pz * dist], target: [mx, h(mx, mz) + 0.9, mz], fov: 45,
        track: { side: [+px.toFixed(4), +pz.toFixed(4)], dist, eye: EYE }, leg: c.i, walkFrom: +c.begin.toFixed(1), walkTo: +c.finish.toFixed(1),
        clipSeconds: Math.ceil(c.finish - c.begin + 7), legLength: +c.length.toFixed(1) }
      break
    }
    if (!poses.meadow) {
      const why = {}; for (const t of tried) why[t] = (why[t] ?? 0) + 1
      notes.meadow = herd ? `No leg of ${legsN} (${candidates.length} within 30 s) can be tracked side-on 8 to 16 m out; rejections: ${JSON.stringify(why)}` : 'No herd plan on this branch'
    }
  }
  if (names.includes('arrival')) {
    // A still vantage: a fixed camera side-on to the last 6 m of a leg and the stop it reaches,
    // 10 to 13 m out. The clip starts as the last member comes within 6 m of its end and holds
    // for 8 s of grazing after everyone has arrived.
    const herd = window.mira.terrain.fauna?.creatures?.groups?.[0]
    const members = herd?.members ?? []
    const legsN = members[0]?.legs?.length ?? 0
    const tail = (leg, metres) => { const p = leg.path, n = p.n ?? p.x.length, k = Math.max(0, n - 1 - Math.round(metres / (p.ds || 1))); return [[p.x[k], p.z[k]], [p.x[Math.round((k + n - 1) / 2)], p.z[Math.round((k + n - 1) / 2)]], [p.x[n - 1], p.z[n - 1]]] }
    const options = []
    for (let i = 0; i < legsN; i++) {
      const legs = members.map(mb => mb.legs[i]).filter(Boolean)
      if (legs.length !== members.length) continue
      const pts = legs.flatMap(l => tail(l, 6))
      const doe = tail(legs[0], 6)
      let dx = doe[2][0] - doe[0][0], dz = doe[2][1] - doe[0][1]; const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl
      const cx = pts.reduce((a, q) => a + q[0], 0) / pts.length, cz = pts.reduce((a, q) => a + q[1], 0) / pts.length
      const spread = Math.max(...pts.map(q => Math.hypot(q[0] - cx, q[1] - cz)))
      if (spread > 7) continue
      const enter = Math.max(...legs.map(l => l.start + l.move - Math.min(l.move, 6 / Math.max(0.3, l.speed))))
      const arrived = Math.max(...legs.map(l => l.start + l.move))
      options.push({ i, pts, cx, cz, dx, dz, enter, arrived, spread })
    }
    options.sort((a, b) => a.spread - b.spread)
    const arrivals = []
    arrive:
    for (const o of options) for (const dist of [10, 11, 12, 13]) for (const side of [1, -1]) {
      const ex = o.cx - o.dz * side * dist, ez = o.cz + o.dx * side * dist
      if (!dry(ex, ez) || Math.hypot(ex - pad.x, ez - pad.z) < 16 || !openEye(ex, ez, 1)) continue
      const eye = [ex, h(ex, ez) + 1.2, ez] // seated driver's eye
      for (const [x, z] of o.pts) for (const up of [0.5, 1.2]) { const at = [x, h(x, z) + up, z]; if (!clear(eye, at) || !crownsClear(eye, at)) continue arrive }
      // A longer lens than the tracked view (fixed for the whole clip): the family fills more of the frame.
      arrivals.push({ from: eye, target: [o.cx, h(o.cx, o.cz) + 0.7, o.cz], fov: 35, leg: o.i, walkFrom: +o.enter.toFixed(1), walkTo: +o.arrived.toFixed(1),
        clipStart: +(o.enter - 0.5).toFixed(1), stillAt: +(o.arrived + 3).toFixed(1), clipSeconds: Math.ceil(o.arrived - o.enter + 8.5), distance: dist })
      if (arrivals.length >= 6) break
      continue arrive
    }
    // Rocks, shrubs and anything else the estimates do not know are judged by the picture at
    // capture time: the tool tries these in order and keeps the first where every deer shows.
    if (arrivals.length) poses.arrival = { ...arrivals[0], alternatives: arrivals.slice(1) }
    if (!poses.arrival) notes.arrival = herd ? `No stop of ${legsN} can be watched side-on from 10 to 13 m with open crowns and ground` : 'No herd plan on this branch'
  }
  if (names.includes('pad')) {
    // Third person behind the player's vehicle where a player enters (materializationPoint, as
    // main.ts does, else spawnPoint(0)), looking along the heading the game gives it; reports how
    // far that heading, the frame's pad direction and spawnPoint(0)'s heading point from the lake.
    const sp = terrain.materializationPoint?.() ?? terrain.spawnPoint(0), sp0 = terrain.spawnPoint(0), fwd = [-Math.sin(sp.heading), -Math.cos(sp.heading)]
    const px = sp.position.x, pz = sp.position.z, gy = h(px, pz)
    const eye = [px - fwd[0] * 9, Math.max(h(px - fwd[0] * 9, pz - fwd[1] * 9), gy) + 3.2, pz - fwd[1] * 9]
    const tx = px + fwd[0] * 30, tz = pz + fwd[1] * 30
    const angle = (ax, az) => { const lx = lakeC[0] - px, lz = lakeC[1] - pz; return Math.round(Math.acos((ax * lx + az * lz) / (Math.hypot(ax, az) * Math.hypot(lx, lz))) * 180 / Math.PI) }
    const fp = basin?.pad
    poses.pad = { from: eye, target: [tx, h(tx, tz) + 1.2, tz], fov: 62, showPlayer: true, spawn: [+px.toFixed(1), +gy.toFixed(1), +pz.toFixed(1)], heading: +sp.heading.toFixed(3),
      lakeOffHeadingDeg: angle(fwd[0], fwd[1]), framePad: fp ? [+fp.x.toFixed(1), +fp.z.toFixed(1)] : null, lakeOffFramePadDirDeg: fp ? angle(fp.dirX, fp.dirZ) : null,
      spawnFromFramePadM: fp ? +Math.hypot(fp.x - px, fp.z - pz).toFixed(1) : null, spawnPoint0Heading: +sp0.heading.toFixed(3), lakeOffSpawnPoint0Deg: angle(-Math.sin(sp0.heading), -Math.cos(sp0.heading)) }
  }
  for (const kview of ['krummholz', 'krummholzlee']) {
    if (!names.includes(kview)) continue
    // Krummholz cushions: a named spot (the conifer census, or --at), else the densest 25 m
    // gathering of krummholz (species 9). The wind blows toward (-0.8, 0.6) (ZONE_WIND), so the
    // cushions stream that way. krummholz stands 10 to 15 m off across the wind (both sides tried),
    // showing the flagging; krummholzlee stands downwind looking upwind at the dense lee side.
    // Eye 1.6 m, open ground, clear line, no near ground in front.
    const krum = trees.filter(t => t[4] === 9)
    const named = hints[kview] ?? hints.krummholz
    let c = named ? { x: named[0], z: named[1], from: 'named' } : null
    if (!c) for (const t of krum) { const n = krum.filter(o => Math.hypot(o[0] - t[0], o[2] - t[2]) < 25).length; if (!c || n > c.n) c = { x: t[0], z: t[2], n, from: 'densest' } }
    if (c) c.n = krum.filter(t => Math.hypot(t[0] - c.x, t[2] - c.z) < 30).length
    // A named spot from another build may hold no cushions on this one: fall back to the densest.
    if (c?.from === 'named' && c.n < 3) {
      const missed = c; c = null
      for (const t of krum) { const n = krum.filter(o => Math.hypot(o[0] - t[0], o[2] - t[2]) < 30).length; if (!c || n > c.n) c = { x: t[0], z: t[2], n, from: `densest (named spot ${missed.x}, ${missed.z} has ${missed.n} here)` } }
    }
    if (c) {
      const wind = [-0.8, 0.6]
      const bearings = kview === 'krummholz'
        ? [[0.6, 0.8], [-0.6, -0.8]] // across the wind, either side
        : [[-0.8, 0.6]] // downwind of the spot, looking back upwind
      search:
      for (const [bx, bz] of bearings) for (const r of [12, 10, 14, 15]) for (const swing of [0, 0.2, -0.2, 0.4, -0.4]) {
        const ca = Math.cos(swing), sa = Math.sin(swing), dx = bx * ca - bz * sa, dz = bx * sa + bz * ca
        const ex = c.x + dx * r, ez = c.z + dz * r
        if (!dry(ex, ez) || !openEye(ex, ez, 0.5)) continue
        const eye = [ex, h(ex, ez) + 1.6, ez], tgt = [c.x, h(c.x, c.z) + 0.8, c.z]
        if (!clear(eye, tgt) || !nearOpen(eye, tgt)) continue
        poses[kview] = { from: eye, target: tgt, fov: 55, cluster: [+c.x.toFixed(1), +c.z.toFixed(1)], krummholzWithin30: c.n, chosen: c.from, distance: r,
          side: kview === 'krummholz' ? 'across the wind' : 'downwind, looking upwind', wind }
        break search
      }
    }
    if (!poses[kview]) notes[kview] = krum.length ? 'No open eye 10 to 15 m from the krummholz spot' : 'No krummholz (species 9) on this world'
  }
  if (names.includes('talus')) {
    // Scree: stand at eye level (1.7 m) on gentle open ground at or above 0.33 of zoneTop, facing
    // upslope at a cone 15 to 60 m out where most of the ground is 25 to 60 degrees steep
    // (normal.y 0.55 to 0.85), with no tree within 25 m of the view line; a wall rising behind
    // (1 - normal.y over 0.45 within 100 m beyond) scores higher.
    const top = window.__darkroomZoneTop ?? (() => { const a = Array.from(data.heights).filter(v => v > 0).sort((x, y) => x - y); return a[Math.floor(a.length * 0.995)] })()
    const ny = (x, z) => { const gx = (h(x + 2, z) - h(x - 2, z)) / 4, gz = (h(x, z + 2) - h(x, z - 2)) / 4; return 1 / Math.sqrt(1 + gx * gx + gz * gz) }
    let best = null
    for (let x = lakeC[0] - 900; x <= lakeC[0] + 900; x += 20) for (let z = lakeC[1] - 900; z <= lakeC[1] + 900; z += 20) {
      const y = h(x, z)
      if (!(y >= 0.33 * top && y < 0.42 * top) || !dry(x, z) || ny(x, z) < 0.88 || !openEye(x, z, 2)) continue
      const gx = (h(x + 3, z) - h(x - 3, z)) / 6, gz = (h(x, z + 3) - h(x, z - 3)) / 6
      for (const swing of [0, 0.4, -0.4]) {
        const yaw = Math.atan2(gx, -gz) + swing // upslope
        let inBand = 0, total = 0
        for (const off of [-0.35, -0.17, 0, 0.17, 0.35]) for (let r = 15; r <= 60; r += 9) {
          const px = x + Math.sin(yaw + off) * r, pz = z - Math.cos(yaw + off) * r, n = ny(px, pz)
          // Below the snow line (0.42 of zoneTop): above it the scree lies under snow.
          total++; if (n >= 0.55 && n <= 0.85 && h(px, pz) < 0.42 * top) inBand++
        }
        const share = inBand / total
        if (share < 0.6) continue
        let wall = 0
        for (let r = 60; r <= 160; r += 10) { const px = x + Math.sin(yaw) * r, pz = z - Math.cos(yaw) * r; if (1 - ny(px, pz) > 0.45) { wall = 1; break } }
        const score = share + wall * 0.5
        if (best && score <= best.score) continue
        const eye = [x, y + 1.7, z]
        const tx = x + Math.sin(yaw) * 45, tz = z - Math.cos(yaw) * 45, tgt = [tx, h(tx, tz) + 6, tz]
        if (!clear(eye, [x + Math.sin(yaw) * 30, h(x + Math.sin(yaw) * 30, z - Math.cos(yaw) * 30) + 1, z - Math.cos(yaw) * 30]) || !nearOpen(eye, tgt)) continue
        // No tree within 25 m of the view line, out to 60 m.
        if (trees.some(t => { const dx = t[0] - x, dz = t[2] - z, along = dx * Math.sin(yaw) - dz * Math.cos(yaw); return along > -5 && along < 60 && Math.abs(dx * Math.cos(yaw) + dz * Math.sin(yaw)) < 25 })) continue
        best = { score, pose: { from: eye, target: tgt, fov: 60, screeShare: +share.toFixed(2), wallBehind: Boolean(wall), groundShare: +(y / top).toFixed(3), zoneTop: top } }
      }
    }
    if (best) poses.talus = best.pose; else notes.talus = 'No open ground above 0.33 of zoneTop facing a 25 to 60 degree slope clear of trees'
  }
  if (names.includes('bank')) {
    // At the waterline on dry ground, 1.4 m up, looking along the bank with the water on one side.
    // Prefer a gentle turfed bank (the ground a few metres inland is gentle and not sand-bare;
    // sand cannot be told from heights, so gentleness and nearby plants stand in for turf).
    let best = null
    for (let k = 0; k < 48; k++) {
      const a = k * Math.PI / 24, s1 = shoreAt(a), s2 = shoreAt(a + 0.25)
      if (!s1 || !s2) continue
      const ex = s1.x + Math.sin(a) * 1.5, ez = s1.z - Math.cos(a) * 1.5 // 1.5 m inland of the water's edge
      if (!dry(ex, ez)) continue
      const eye = [ex, h(ex, ez) + 1.4, ez]
      const dx = s2.x - s1.x, dz = s2.z - s1.z, len = Math.hypot(dx, dz) || 1
      const tgt = [ex + dx / len * 50, Math.max(surface, h(ex + dx / len * 50, ez + dz / len * 50)) + 1, ez + dz / len * 50]
      if (!nearOpen(eye, tgt) || !openEye(ex, ez, 1)) continue
      // The bank continues: 20 and 40 m along, the ground just inland is still dry and gentle.
      let gentle = 0
      for (const r of [10, 20, 30, 40]) { const px = ex + dx / len * r, pz = ez + dz / len * r; const gx = (h(px + 2, pz) - h(px - 2, pz)) / 4, gz = (h(px, pz + 2) - h(px, pz - 2)) / 4; if (Math.hypot(gx, gz) < 0.35) gentle++ }
      const plants = trees.filter(t => Math.hypot(t[0] - ex, t[2] - ez) < 40).length
      const score = gentle + Math.min(plants, 6) * 0.3
      if (!best || score > best.score) best = { score, pose: { from: eye, target: tgt, fov: 62, gentle, plantsWithin40: plants } }
    }
    if (best) poses.bank = best.pose; else notes.bank = 'No dry waterline spot with an open view along the bank'
  }
  if (names.includes('relief')) {
    // Any world: the highest ground within 1.5 km of the pad (and the next two summits at least
    // 300 m from it), seen from 400 to 1000 m away on any bearing where its flank is in sight
    // down to half its height, so no near hill hides the mountain. Camera on the ground, 2.5 m up.
    const py = h(pad.x, pad.z)
    const peaks = []
    for (let x = pad.x - 1500; x <= pad.x + 1500; x += 30) for (let z = pad.z - 1500; z <= pad.z + 1500; z += 30) {
      const y = h(x, z); if (Number.isFinite(y)) peaks.push({ x, y, z })
    }
    peaks.sort((a, b) => b.y - a.y)
    const summits = []
    for (const q of peaks) { if (summits.every(o => Math.hypot(o.x - q.x, o.z - q.z) > 300)) summits.push(q); if (summits.length >= 3) break }
    search:
    for (const top of summits) for (const d of [450, 400, 550, 650, 800, 1000]) for (let b = 0; b < 24; b++) {
      const yaw = b * Math.PI / 12, ex = top.x + Math.sin(yaw) * d, ez = top.z - Math.cos(yaw) * d
      const ground = h(ex, ez), body = terrain.liquidBodyAt(ex, ez)
      if (!Number.isFinite(ground) || (body && !body.frozen) || ground > top.y - 120) continue
      const eye = [ex, ground + 2.5, ez]
      // Walk down the mountain toward the eye to where it is half as high as it rises above the eye.
      const half = eye[1] + (top.y - eye[1]) / 2
      let mx = top.x, mz = top.z
      for (let k = 1; k < 100; k++) { const f = k / 100; mx = top.x + (ex - top.x) * f; mz = top.z + (ez - top.z) * f; if (h(mx, mz) <= half) break }
      if (!clear(eye, [mx, h(mx, mz) + 2, mz])) continue
      // A longer lens aimed a quarter of the way up: the relief fills the frame, not the sky.
      poses.relief = { from: eye, target: [top.x, eye[1] + (top.y - eye[1]) * 0.25, top.z], fov: 42, summit: [+top.x.toFixed(1), +top.y.toFixed(1), +top.z.toFixed(1)], distance: d, rise: +(top.y - eye[1]).toFixed(1) }
      break search
    }
    if (!poses.relief) notes.relief = 'No ground 400 to 1000 m from a summit with its flank in sight down to half height'
  }
  if (names.includes('treeband') || names.includes('treeclump')) {
    // The tree limit band: trees whose base stands at 0.29 to 0.44 of zoneTop.
    const top = window.__darkroomZoneTop ?? (() => { const a = Array.from(data.heights).filter(v => v > 0).sort((x, y) => x - y); return a[Math.floor(a.length * 0.995)] })()
    const lo = 0.29 * top, hi = 0.44 * top
    const band = trees.filter(t => t[1] >= lo && t[1] <= hi)
    const grad = (x, z) => [(h(x + 3, z) - h(x - 3, z)) / 6, (h(x, z + 3) - h(x, z - 3)) / 6]
    if (names.includes('treeband')) {
      // The 60 m patch with the most band trees; stand below the band 300 to 500 m away, downhill
      // of it, and look across it at the band's middle height, so the snow line sits above.
      const cells = new Map()
      for (const t of band) { const k = Math.floor(t[0] / 60) + ',' + Math.floor(t[2] / 60); const c = cells.get(k) ?? { n: 0, x: 0, z: 0 }; c.n++; c.x += t[0]; c.z += t[2]; cells.set(k, c) }
      const patches = [...cells.values()].map(c => ({ n: c.n, x: c.x / c.n, z: c.z / c.n })).sort((a, b) => b.n - a.n).slice(0, 8)
      let best = null
      for (const pch of patches) {
        const [gx, gz] = grad(pch.x, pch.z), downhill = Math.atan2(-gx, gz) // bearing that descends
        for (const d of [400, 350, 450, 300, 500]) for (const swing of [0, 0.35, -0.35, 0.7, -0.7, 1.05, -1.05]) {
          const a = downhill + swing, ex = pch.x + Math.sin(a) * d, ez = pch.z - Math.cos(a) * d, y = h(ex, ez)
          if (!dry(ex, ez) || !(y < lo) || !openEye(ex, ez, 2)) continue
          const eye = [ex, y + 2, ez], tgt = [pch.x, (lo + hi) / 2, pch.z]
          if (!clear(eye, [pch.x, h(pch.x, pch.z) + 2, pch.z]) || !nearOpen(eye, tgt)) continue
          best = { from: eye, target: tgt, fov: 50, patch: [+pch.x.toFixed(1), +pch.z.toFixed(1), pch.n], band: [+lo.toFixed(1), +hi.toFixed(1)], zoneTop: top, distance: d }
          break
        }
        if (best) break
      }
      if (best) poses.treeband = best; else notes.treeband = `No eye below ${lo.toFixed(0)} m, 300 to 500 m from a band patch, with a clear line`
    }
    if (names.includes('treeclump')) {
      // Inside the band, in the open, 1.7 m up, facing upslope, looking at clump trees 10 to 60 m
      // ahead inside a 70 degree cone. First choice: trees standing at or above the tree limit
      // (0.37 of zoneTop, ZONE_BANDS.treeLimit), the krummholz mats the view is named for; only
      // where none exist, the densest stand of band trees.
      const limit = 0.37 * top
      let best = null
      for (const pass of ['limit', 'densest']) {
        const pool = pass === 'limit' ? band.filter(o => o[1] >= limit) : band
        for (const t of pool.filter((_, i) => pass === 'limit' || i % 3 === 0)) for (const r of [14, 22, 30]) for (let k = 0; k < 8; k++) {
          const a = k * Math.PI / 4, x = t[0] + Math.sin(a) * r, z = t[2] - Math.cos(a) * r, y = h(x, z)
          if (!dry(x, z) || !(y >= lo && y <= hi) || !openEye(x, z, 1)) continue
          const [gx, gz] = grad(x, z), up = Math.atan2(gx, -gz) // bearing that climbs
          const far = pass === 'limit' ? 35 : 60
          const ahead = pool.filter(o => { const dx = o[0] - x, dz = o[2] - z, d = Math.hypot(dx, dz); if (d < 10 || d > far) return false; const b = Math.atan2(dx, -dz); return Math.abs(((b - up + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) < 0.61 })
          if (ahead.length < 3 || (best && ahead.length <= best.count)) continue
          const eye = [x, y + 1.7, z]
          const cx = ahead.reduce((s2, o) => s2 + o[0], 0) / ahead.length, cz = ahead.reduce((s2, o) => s2 + o[2], 0) / ahead.length
          const tgtClump = [cx, Math.max(eye[1], h(cx, cz) + 4), cz]
          if (!clear(eye, [cx, h(cx, cz) + 1.5, cz]) || !nearOpen(eye, tgtClump)) continue
          const meanShare = ahead.reduce((s2, o) => s2 + o[1], 0) / ahead.length / top
          best = { count: ahead.length, pose: { from: eye, target: tgtClump, fov: 62, clumpsAhead: ahead.length, choice: pass === 'limit' ? 'at or above the tree limit' : 'densest stand (none at the limit)',
            treesMeanShare: +meanShare.toFixed(3), krummholzAhead: ahead.filter(o => o[4] === 9).length, groundShare: +(y / top).toFixed(3), zoneTop: top } }
        }
        if (best) break
      }
      if (best) poses.treeclump = best.pose; else notes.treeclump = 'No open spot inside the band with three band trees 10 to 60 m upslope'
    }
  }
  if (names.includes('treeline')) {
    // The highest trees: the top 3% by base height, and the densest 30 m clump among them. Stand on
    // open ground 60 to 120 m below it, at 0.30 to 0.40 of zoneTop where the branch has zones, and
    // look across the clump upslope toward the bare rock above.
    const top = window.__darkroomZoneTop
    const byHeight = trees.slice().sort((a, b) => b[1] - a[1])
    const high = byHeight.slice(0, Math.max(12, Math.floor(trees.length * 0.03)))
    let clump = null
    for (const t of high) {
      const near = high.filter(o => Math.hypot(o[0] - t[0], o[2] - t[2]) < 30)
      if (!clump || near.length > clump.length) clump = near
    }
    if (clump?.length) {
      const cx = clump.reduce((a, t) => a + t[0], 0) / clump.length, cz = clump.reduce((a, t) => a + t[2], 0) / clump.length
      const cy = h(cx, cz), krum = clump.filter(t => t[4] === 9).length
      const bands = top ? [[0.30, 0.40], [0.25, 0.45], [0.15, 0.6], [-Infinity, Infinity]] : [[-Infinity, Infinity]]
      for (const [lo, hi] of bands) {
        let best = null
        for (let r = 60; r <= 120; r += 10) for (let k = 0; k < 36; k++) {
          const a = k * Math.PI / 18, x = cx + Math.sin(a) * r, z = cz - Math.cos(a) * r, y = h(x, z)
          if (!dry(x, z) || !(y < cy - 3)) continue // below the clump, so the view runs upslope
          if (top && !(y >= lo * top && y <= hi * top)) continue
          if (!openEye(x, z)) continue
          const eye = [x, y + 1.8, z]
          if (!clear(eye, [cx, cy + 3, cz]) || !crownsClear(eye, [cx, cy + 3, cz], o => clump.includes(o), 15)) continue
          { const dxx = (cx - x) / r, dzz = (cz - z) / r; if (!nearOpen(eye, [cx + dxx * 40, cy + 12, cz + dzz * 40])) continue }
          const score = Math.abs(r - 90)
          if (!best || score < best.score) {
            const dx = (cx - x) / r, dz = (cz - z) / r
            best = { score, pose: { from: eye, target: [cx + dx * 40, cy + 12, cz + dz * 40], fov: 60, clump: [+cx.toFixed(1), +cy.toFixed(1), +cz.toFixed(1), clump.length], krummholz: krum, band: [lo, hi], zoneTop: top } }
          }
        }
        if (best) { poses.treeline = best.pose; break }
      }
      if (!poses.treeline) notes.treeline = 'No open ground 60 to 120 m below the highest tree clump with a clear line'
    } else notes.treeline = 'No trees'
  }
  if (names.includes('snowwall')) {
    // A steep granite face (1 - normal.y over 0.45) whose foot stands at 0.42 to 0.6 of zoneTop.
    // From each steep cell walk downhill to the foot and uphill to the top; keep the tallest face.
    // Stand 120 to 200 m out from the foot, level with the face's lower third, looking at its middle.
    const top = window.__darkroomZoneTop ?? (() => { const a = Array.from(data.heights).filter(v => v > 0).sort((x, y) => x - y); return a[Math.floor(a.length * 0.995)] })()
    const grad = (x, z) => [(h(x + 2, z) - h(x - 2, z)) / 4, (h(x, z + 2) - h(x, z - 2)) / 4]
    const steep = (x, z) => { const [gx, gz] = grad(x, z); return 1 - 1 / Math.sqrt(1 + gx * gx + gz * gz) }
    const walk = (x, z, dir) => { // follow the gradient (dir 1 up, -1 down) while the ground stays steep
      for (let i = 0; i < 60; i++) {
        const [gx, gz] = grad(x, z), g = Math.hypot(gx, gz) || 1
        const nx = x + dir * gx / g * 4, nz = z + dir * gz / g * 4
        if (steep(nx, nz) < 0.3) return [nx, nz]
        x = nx; z = nz
      }
      return [x, z]
    }
    let best = null
    const span = Math.min(900, (data.size ?? 2000) / 2)
    for (let x = lakeC[0] - span; x <= lakeC[0] + span; x += 16) for (let z = lakeC[1] - span; z <= lakeC[1] + span; z += 16) {
      if (steep(x, z) < 0.45) continue
      const [bx, bz] = walk(x, z, -1), [tx, tz] = walk(x, z, 1)
      const base = h(bx, bz), crest = h(tx, tz), height = crest - base
      if (!(base >= 0.42 * top && base <= 0.6 * top) || height < 40) continue
      if (best && height <= best.height) continue
      // Out from the foot, away from the face, 120 to 200 m.
      const ox = bx - tx, oz = bz - tz, ol = Math.hypot(ox, oz) || 1
      const mid = [(bx + tx) / 2, base + height / 2, (bz + tz) / 2]
      // Nothing in the near field of view may rise into the frame: across +-28 degrees and out to
      // 80% of the way, the ground stays below the eye's own sightline to the face's foot.
      const fieldOpen = (eye, d) => {
        const yaw = Math.atan2(mid[0] - eye[0], -(mid[2] - eye[2]))
        for (const off of [-0.49, -0.3, 0, 0.3, 0.49]) for (let r = 12; r < d * 0.8; r += 8) {
          const px = eye[0] + Math.sin(yaw + off) * r, pz = eye[2] - Math.cos(yaw + off) * r
          if (h(px, pz) > eye[1] + (base - eye[1]) * (r / d) + 2) return false
        }
        return true
      }
      for (const float of [false, true]) {
        for (const d of [160, 140, 180, 120, 200]) for (const swing of [0, 0.25, -0.25, 0.5, -0.5]) {
          const ang = Math.atan2(ox, -oz) + swing
          const ex = bx + Math.sin(ang) * d, ez = bz - Math.cos(ang) * d
          if (!dry(ex, ez)) continue
          const ground = h(ex, ez), lower = base + height / 3
          // On foot near the lower third; floating up to it only when no footing exists.
          if (!float && !(ground + 2 >= base + height * 0.1 && ground + 2 <= base + height * 0.5)) continue
          const eye = [ex, float ? Math.max(ground + 2, lower) : ground + 2, ez]
          if (!clear(eye, mid) || !fieldOpen(eye, d)) continue
          best = { height, pose: { from: eye, target: mid, fov: 55, faceBase: +base.toFixed(1), faceTop: +crest.toFixed(1), baseShare: +(base / top).toFixed(3), zoneTop: top, standoff: d, eyeAboveGround: +(eye[1] - ground).toFixed(1), floating: float } }
          break
        }
        if (best?.height === height) break
      }
    }
    if (best) poses.snowwall = best.pose; else notes.snowwall = 'No face over 0.45 steepness with its foot at 0.42 to 0.6 of zoneTop and a clear eye 120 to 200 m out'
  }
  const round = p => ({ ...p, from: p.from.map(v => +v.toFixed(2)), target: p.target.map(v => +v.toFixed(2)) })
  return { poses: Object.fromEntries(Object.entries(poses).map(([k, p]) => [k, round(p)])), notes, lake: lake ? { x: +lake.x.toFixed(1), z: +lake.z.toFixed(1), radius: +R.toFixed(1), surface } : null, pad: [pad.x, pad.z], treeTop }
}

// The first page to load makes Vite transform the whole module graph; the others wait for it so
// they are served from its cache instead of all asking for cold transforms at once.
let firstLoad = null
async function enterWorld(page, origin, seed, gfx) {
  if (firstLoad) await firstLoad.catch(() => {})
  const url = `${origin}/?planet=${opts.planet}&seed=${seed}&autoplay=1&gfx=${gfx}`
  const loading = page.goto(url, { waitUntil: 'domcontentloaded', timeout: left(90000) })
  firstLoad ??= loading
  const response = await loading
  if (!response?.ok()) throw new Error(`Game root answered ${response?.status()}`)
  await page.waitForFunction(() => {
    const m = window.mira
    const shown = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && Number(getComputedStyle(e).opacity) > 0
    const veiled = [...document.querySelectorAll('.quality-change-veil, .mira-loading, dialog[open]')].some(shown)
    return document.documentElement.dataset.boot === 'done' && !veiled && m?.shell?.playing && !m.shell.transitioning &&
      m.terrain?.ready && m.game?.performance.drawCalls > 0
  }, null, { timeout: left(90000), polling: 250 })
  await page.waitForFunction(() => {
    const m = window.mira, fx = m?.materialize
    return m?.player?.object.visible && fx?.isMaterializing(m.player) === false &&
      (fx.looks ?? []).every(l => !l.active && !l.object.visible) && fx.cloud?.mesh.visible !== true
  }, null, { timeout: left(60000), polling: 250 })
  // Hold the scene still: no bots, no governor, the clock stopped; the player's vehicle hidden.
  return page.evaluate(async ({ hour, hasZones, hasBasin, setParams }) => {
    const m = window.mira
    const forest = await import('/src/world/terrain/forest.ts')
    window.__darkroomStride = forest.TREE_STRIDE
    window.__darkroomFir = forest.SPECIES.alpineFir
    window.__darkroomConifers = [forest.SPECIES.alpineFir, forest.SPECIES.alpineHemlock, forest.SPECIES.alpineKrum].filter(v => v !== undefined)
    for (const [id, raw] of setParams) {
      const before = m.params.get(id)?.value
      const value = raw === 'true' ? true : raw === 'false' ? false : Number.isFinite(Number(raw)) && raw !== '' ? Number(raw) : raw
      const ok = m.params.set(id, value)
      ;(window.__darkroomParams ??= []).push(`${id}=${JSON.stringify(m.params.get(id)?.value)} (was ${JSON.stringify(before)}${ok ? '' : ', REFUSED'})`)
    }
    m.params.set('bots.count', 0)
    m.params.set('gfx.auto', false)
    m.params.set('sun.dayLength', 0)
    const { localSolarHour } = await import('/src/world/sky/localHour.ts')
    const frame = () => new Promise(r => requestAnimationFrame(() => r()))
    for (let i = 0; i < 3; i++) await frame()
    const planet = m.params.get('sun.timeOfDay').value
    const offset = Number.isFinite(localSolarHour.value) ? localSolarHour.value - planet : 0
    m.params.set('sun.timeOfDay', ((hour - offset) % 24 + 24) % 24)
    m.player.object.visible = false
    const g = m.game
    // Bots hop home when the count drops; wait for the last one to leave (or hide stragglers).
    const manager = g.systems?.find(s => s.daydream && 'vehicles' in s)
    window.__darkroomBots = manager
    const wildlife = g.scene.getObjectByName('Sierra wildlife')
    const v = new (g.camera.position.constructor)()
    window.__darkroomDeer = (wildlife?.children ?? []).filter(n => /deer|doe|fawn|buck/i.test(n.name ?? ''))
      .map(n => n.getWorldPosition(v).toArray())
    for (let i = 0; i < 240 && manager?.vehicles.length; i++) await frame()
    const stragglers = manager?.vehicles.length ?? 0
    // What the world was actually built with, read from the generated terrain's own settings.
    const settingsModule = await import('/src/world/terrain/settings.ts')
    const built = m.terrain.data.settings
    const world = {
      seed: m.terrain.data.seed,
      relief: built.alpineRelief ?? null,
      revision: settingsModule.alpineRevision ? settingsModule.alpineRevision(built) : (built.alpineRevision ?? null),
      // Only ask for the module when the worktree has it: a missing one is a 404 in the console.
      zoneTop: hasZones ? await import('/src/world/terrain/elevationZones.ts').then(z => z.zoneTop ? +z.zoneTop(m.terrain.data).toFixed(1) : null, () => null) : null,
      revisionParam: m.params.get('terrain.alpineRevision')?.value ?? null,
      room: new URL(location.href).searchParams.get('room'),
      address: location.pathname + location.search.replace(/([?&]room=)[^&]+/, '$1…'),
    }
    window.__darkroomZoneTop = world.zoneTop
    // The Sierra basin frame (#762), where the worktree has it: the lake's own eye and view.
    window.__darkroomBasin = null
    if (hasBasin) {
      try {
        const mod = await import('/src/world/terrain/sierraBasinFrame.ts')
        const d = m.terrain.data
        if (!mod.seededBasin || mod.seededBasin(d)) {
          const f = mod.sierraBasinFrame({ seed: d.seed, settings: d.settings, size: d.size })
          window.__darkroomBasin = { eye: f.nearShore, dir: [f.view.dirX, f.view.dirZ], centre: f.lake.centre, radius: f.lake.radius, pad: { x: f.pad.x, z: f.pad.z, dirX: f.pad.dirX, dirZ: f.pad.dirZ } }
        }
      } catch (e) { window.__darkroomBasin = { error: String(e.message ?? e) } }
    }
    world.basin = window.__darkroomBasin ? (window.__darkroomBasin.error ? 'error: ' + window.__darkroomBasin.error : 'frame') : (hasBasin ? 'unseeded' : 'absent')
    world.params = window.__darkroomParams ?? []
    return { stragglers, world, backend: g.backend, level: g.quality.getQualityState().name, pixelRatio: g.renderer.getPixelRatio(),
      canvas: [g.canvas.width, g.canvas.height], offset }
  }, { hour: LOCAL_HOUR, hasZones: existsSync(join(worktree, 'src/world/terrain/elevationZones.ts')), hasBasin: existsSync(join(worktree, 'src/world/terrain/sierraBasinFrame.ts')), setParams: opts.params ?? [] })
}

/** Pin the camera exactly to a pose: run the chase camera's own update, then overwrite it. */
/**
 * Put the deer where the meadow frame needs them by moving the day clock the herd walks on (the
 * sun is frozen separately, so the light does not change). A still lands mid-dwell at the framed
 * stop; a clip starts two seconds before the doe steps off toward it. Branches without a plan
 * are left as they are.
 */
async function stageHerd(page, pose, clip) {
  // Move the day clock the herd walks on (the sun is frozen separately). A clip starts 3 s
  // before the first member steps off on the framed leg; a still lands mid-walk.
  return page.evaluate(async ({ pose, clip }) => {
    const m = window.mira, herd = m.terrain.fauna?.creatures?.groups?.[0]
    if (!herd || pose.leg == null) return 'no herd plan; deer as found'
    const day = await import('/src/world/sky/dayCycle.ts')
    const mod = (x, d) => ((x % d) + d) % d
    const at = clip ? (pose.clipStart ?? pose.walkFrom - 3) : (pose.stillAt ?? (pose.walkFrom + pose.walkTo) / 2)
    const base = day.dayNow()
    const shift = mod(at - (base + herd.phase), herd.cycle)
    const real = () => performance.timeOrigin / 1000 + performance.now() / 1000
    const offset = base - real() + shift
    day.setDayClock(() => real() + offset)
    return `leg ${pose.leg}: walk ${pose.walkFrom}..${pose.walkTo} s of a ${herd.cycle.toFixed(0)} s round; clock moved ${shift.toFixed(0)} s (${clip ? 'family steps off 3 s into the clip' : 'mid-walk'})`
  }, { pose, clip })
}

/**
 * Is each deer really visible? From its world bounding box: projected height at least 8% of the
 * frame, centre inside the central 80%, and no ground or conifer crown between the camera and
 * three body points (centre, shoulder, low chest). Returns one line per deer and a pass flag.
 */
/** Debug: the frame as drawn, with every deer hidden, and with each deer's projected box drawn. */
async function debugDeer(page, prefix) {
  const r = await page.evaluate(async () => {
    const m = window.mira, g = m.game, cam = g.camera, V = cam.position.constructor
    const curve = await import('/src/world/curve.ts')
    const w = g.scene.getObjectByName('Sierra wildlife')
    const deer = (w?.children ?? []).filter(n => /deer|doe|fawn|buck/i.test(n.name ?? ''))
    const facts = deer.map(n => {
      n.updateWorldMatrix(true, true)
      const p = n.getWorldPosition(new V()), off = curve.curveOffset(p.x, p.y, p.z, { x: 0, y: 0, z: 0 })
      const raw = p.clone().project(cam), bent = new V(p.x + off.x, p.y + off.y, p.z + off.z).project(cam)
      return { name: n.name, visible: n.visible, world: p.toArray().map(v => +v.toFixed(2)), ground: +m.terrain.heightAt(p.x, p.z).toFixed(2),
        render: +(m.terrain.renderHeightAt?.(p.x, p.z) ?? NaN).toFixed(2), offset: [off.x, off.y, off.z].map(v => +v.toFixed(3)),
        rawScreen: [+((raw.x + 1) * 50).toFixed(1), +((1 - raw.y) * 50).toFixed(1)], bentScreen: [+((bent.x + 1) * 50).toFixed(1), +((1 - bent.y) * 50).toFixed(1)] }
    })
    const a = g.snapshot()
    const saved = []
    for (const n of deer) n.traverse(o => { saved.push([o, o.visible]); o.visible = false })
    const b = g.snapshot()
    for (const [o, v] of saved) o.visible = v
    let changed = 0
    if (a && b) { const A = a.getContext('2d').getImageData(0, 0, a.width, a.height).data, B = b.getContext('2d').getImageData(0, 0, b.width, b.height).data; for (let k = 0; k < A.length; k += 4) if (Math.abs(A[k] - B[k]) + Math.abs(A[k + 1] - B[k + 1]) + Math.abs(A[k + 2] - B[k + 2]) > 30) changed++ }
    const c = a ? (() => { const cc = document.createElement('canvas'); cc.width = a.width; cc.height = a.height; const x = cc.getContext('2d'); x.drawImage(a, 0, 0); x.lineWidth = 3
      for (const f of facts) { x.strokeStyle = '#ff0'; x.strokeRect(f.rawScreen[0] / 100 * a.width - 12, f.rawScreen[1] / 100 * a.height - 12, 24, 24); x.strokeStyle = '#f0f'; x.strokeRect(f.bentScreen[0] / 100 * a.width - 8, f.bentScreen[1] / 100 * a.height - 8, 16, 16) }
      return cc })() : null
    return { facts, changedPixels: changed, a: a?.toDataURL('image/png').split(',')[1], b: b?.toDataURL('image/png').split(',')[1], c: c?.toDataURL('image/png').split(',')[1] }
  })
  for (const k of ['a', 'b', 'c']) if (r[k]) await writeFile(`${prefix}-${k}.png`, Buffer.from(r[k], 'base64'))
  log(`DEBUG ${prefix}-{a,b,c}.png changed pixels when all deer hidden: ${r.changedPixels}`)
  for (const f of r.facts) log(`DEBUG ${JSON.stringify(f)}`)
}

async function deerVisibility(page) {
  return page.evaluate(async () => {
    const m = window.mira, g = m.game, cam = g.camera, t = m.terrain
    const wildlife = g.scene.getObjectByName('Sierra wildlife')
    const deer = (wildlife?.children ?? []).filter(n => /deer|doe|fawn|buck/i.test(n.name ?? ''))
    if (!deer.length) return { pass: false, lines: ['no deer in the scene'] }
    const V = cam.position.constructor
    const rec = t.data.trees, stride = window.__darkroomStride
    const blocked = (a, b) => {
      const len = a.distanceTo(b), n = Math.max(4, Math.ceil(len / 0.75))
      for (let i = 1; i < n; i++) { // ground
        const s = i / n, x = a.x + (b.x - a.x) * s, z = a.z + (b.z - a.z) * s, y = a.y + (b.y - a.y) * s
        if (t.heightAt(x, z) > y + 0.05) return 'ground'
      }
      for (let k = 0; k < rec.length; k += stride) { // crowns: radius 3 + 2.5 x scale, top 4 + 12 x scale
        const R = 3 + 2.5 * rec[k + 3], top = rec[k + 1] + 4 + 12 * rec[k + 3]
        if (Math.abs(rec[k] - a.x) > len + R || Math.abs(rec[k + 2] - a.z) > len + R) continue
        for (let i = 1; i < n; i++) {
          const s = i / n, x = a.x + (b.x - a.x) * s, z = a.z + (b.z - a.z) * s, y = a.y + (b.y - a.y) * s
          if (Math.hypot(rec[k] - x, rec[k + 2] - z) < R && y < top && y > rec[k + 1] - 1) return 'crown'
        }
      }
      return null
    }
    // World bounds of every deer first, so each can be tested against the others.
    const boxes = deer.map(node => {
      node.updateWorldMatrix(true, true)
      const lo = new V(Infinity, Infinity, Infinity), hi = new V(-Infinity, -Infinity, -Infinity)
      node.traverse(o => {
        if (!o.isMesh || !o.geometry || /shade/i.test(o.name ?? '')) return // the ground shade disc is not body
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox()
        const bb = o.geometry.boundingBox
        for (let c = 0; c < 8; c++) { const q = new V(c & 1 ? bb.max.x : bb.min.x, c & 2 ? bb.max.y : bb.min.y, c & 4 ? bb.max.z : bb.min.z).applyMatrix4(o.matrixWorld); lo.min(q); hi.max(q) }
      })
      return { lo, hi }
    })
    // Does the segment a to b pass through box (lo, hi) before reaching b? Slab test, boxes shrunk
    // by 15% on each side so the gaps between legs and around the head are not counted as body.
    const throughBox = (a, b, lo, hi) => {
      const sx = (hi.x - lo.x) * 0.15, sy = (hi.y - lo.y) * 0.15, sz = (hi.z - lo.z) * 0.15
      const mn = [lo.x + sx, lo.y + sy, lo.z + sz], mx = [hi.x - sx, hi.y - sy, hi.z - sz]
      const o = [a.x, a.y, a.z], d = [b.x - a.x, b.y - a.y, b.z - a.z]
      let t0 = 0, t1 = 0.97
      for (let k = 0; k < 3; k++) {
        if (Math.abs(d[k]) < 1e-9) { if (o[k] < mn[k] || o[k] > mx[k]) return false; continue }
        let ta = (mn[k] - o[k]) / d[k], tb = (mx[k] - o[k]) / d[k]
        if (ta > tb) [ta, tb] = [tb, ta]
        t0 = Math.max(t0, ta); t1 = Math.min(t1, tb)
        if (t0 > t1) return false
      }
      return true
    }
    let pass = true
    const screen = [], verdict = [], geoSize = []
    const lines = deer.map((node, self) => {
      // Bounds from every mesh under the node, in world space.
      let min = new V(Infinity, Infinity, Infinity), max = new V(-Infinity, -Infinity, -Infinity)
      node.traverse(o => {
        if (!o.isMesh || !o.geometry || /shade/i.test(o.name ?? '')) return // the ground shade disc is not body
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox()
        const bb = o.geometry.boundingBox
        for (let c = 0; c < 8; c++) {
          const v = new V(c & 1 ? bb.max.x : bb.min.x, c & 2 ? bb.max.y : bb.min.y, c & 4 ? bb.max.z : bb.min.z).applyMatrix4(o.matrixWorld)
          min.min(v); max.max(v)
        }
      })
      if (!Number.isFinite(min.x)) return (pass = false, `${node.name}: no mesh`)
      let sx0 = Infinity, sx1 = -Infinity, sy0 = Infinity, sy1 = -Infinity, behind = false
      for (let c = 0; c < 8; c++) {
        const v = new V(c & 1 ? max.x : min.x, c & 2 ? max.y : min.y, c & 4 ? max.z : min.z).project(cam)
        if (v.z > 1) behind = true
        sx0 = Math.min(sx0, v.x); sx1 = Math.max(sx1, v.x); sy0 = Math.min(sy0, v.y); sy1 = Math.max(sy1, v.y)
      }
      const height = (sy1 - sy0) / 2, cx = (sx0 + sx1) / 2, cy = (sy0 + sy1) / 2
      const centre = new V().addVectors(min, max).multiplyScalar(0.5)
      const points = [centre, new V(centre.x, max.y - 0.15 * (max.y - min.y), centre.z), new V(centre.x, min.y + 0.35 * (max.y - min.y), centre.z)]
      const hits = points.map(p => blocked(cam.position, p) ?? (boxes.some((b, j) => j !== self && throughBox(cam.position, p, b.lo, b.hi)) ? 'deer' : null)).filter(Boolean)
      screen[self] = behind ? null : [sx0, sx1, sy0, sy1]
      geoSize[self] = height >= 0.08 && Math.abs(cx) <= 0.8 && Math.abs(cy) <= 0.8
      const ok = !behind && height >= 0.08 && Math.abs(cx) <= 0.8 && Math.abs(cy) <= 0.8 && hits.length === 0
      if (!ok) pass = false
      const px = ((cx + 1) / 2 * 100).toFixed(0), py = ((1 - cy) / 2 * 100).toFixed(0)
      verdict[self] = ok
      return `${node.name}: ${ok ? 'VISIBLE' : 'NOT VISIBLE'} height ${(height * 100).toFixed(1)}% at (${px}%, ${py}%) ${cam.position.distanceTo(centre).toFixed(1)} m${hits.length ? ' blocked by ' + [...new Set(hits)].join('+') : ''}${behind ? ' behind camera' : ''}`
    })
    // Pixel truth: draw the frame with and without each animal and count how much of its screen
    // box changes. Ground cover, crowns, other animals and anything else in front all show up here.
    // An animal needs at least 30% of its box to change. Nothing steps between the draws.
    // A snapshot straight after a change can show the frame from before it, so every snapshot
    // here follows two drawn loop frames. The animals move a little in that time; grazing and
    // walking at 60 fps, that is a few centimetres.
    const frames = n => new Promise(r => { const step = k => k ? requestAnimationFrame(() => step(k - 1)) : r(); step(n) })
    const shot = async () => { await frames(2); return g.snapshot() }
    const base = await shot()
    if (base) {
      const W = base.width, H = base.height, ctxA = base.getContext('2d')
      for (const [i, node] of deer.entries()) {
        const b = screen[i]; if (!b) continue
        const x0 = Math.max(0, Math.floor((b[0] + 1) / 2 * W)), x1 = Math.min(W, Math.ceil((b[1] + 1) / 2 * W))
        const y0 = Math.max(0, Math.floor((1 - b[3]) / 2 * H)), y1 = Math.min(H, Math.ceil((1 - b[2]) / 2 * H))
        if (x1 - x0 < 2 || y1 - y0 < 2) continue
        // Hide only this animal for one draw. Visibility flags do not reach a capture (the
        // wildlife's capture preparation sets them again), and the animals share materials, so
        // each of this animal's meshes gets an invisible copy of its material and the original
        // back afterwards. An invisible material is skipped by the renderer, so nothing compiles.
        const swapped = []
        node.traverse(o => {
          if (!o.isMesh || !o.material || Array.isArray(o.material) || /shade/i.test(o.name ?? '')) return
          const ghost = (window.__darkroomGhosts ??= new Map()).get(o.material) ?? (() => { const gm = o.material.clone(); gm.visible = false; window.__darkroomGhosts.set(o.material, gm); return gm })()
          swapped.push([o, o.material]); o.material = ghost
        })
        let hidden
        try { hidden = await shot() } finally { for (const [o, mt] of swapped) o.material = mt }
        if (!hidden) continue
        const A = ctxA.getImageData(x0, y0, x1 - x0, y1 - y0).data, B = hidden.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0).data
        let changed = 0
        for (let k = 0; k < A.length; k += 4) if (Math.abs(A[k] - B[k]) + Math.abs(A[k + 1] - B[k + 1]) + Math.abs(A[k + 2] - B[k + 2]) > 30) changed++
        const share = changed / (A.length / 4)
        if (changed === 0) {
          // The frame did not change at all: the hide did not reach the draw. Say so and keep the
          // geometric verdict rather than report a false zero.
          lines[i] += ' · pixel test could not hide this animal; geometric verdict only'
          continue
        }
        // With pixels available, they decide: ground and crowns still fail on geometry, but another
        // animal in front only fails when it hides most of this one's box.
        const geometricOk = !/blocked by (ground|crown)/.test(lines[i]) && !/behind camera/.test(lines[i]) && geoSize[i]
        // Calibrated on 19 December 2026: a deer in plain view changes 24 to 29% of its box (the
        // box is larger than the silhouette); 17% is about two thirds of the animal showing.
        verdict[i] = geometricOk && share >= 0.17
        if (!verdict[i]) pass = false
        lines[i] = lines[i].replace(/^([^:]+): (NOT VISIBLE|VISIBLE)/, (_, name) => `${name}: ${verdict[i] ? 'VISIBLE' : 'NOT VISIBLE'}`) + ` · ${(share * 100).toFixed(0)}% of its box shows it`
      }
      await frames(2)
    }
    // Each verdict is final: pixels where they could be measured, geometry where not.
    return { pass: verdict.length === deer.length && verdict.every(Boolean), lines }
  })
}

/**
 * A side-on tracking camera for the herd: each frame, after the chase camera's own update, stand
 * `dist` metres out along the fixed side vector from the family's live centre, 1.6 m above the
 * ground there, and look at the family. The centre is eased over about half a second so the
 * camera glides instead of jittering with each stride.
 */
async function startTracking(page, pose) {
  return page.evaluate(async ({ side, dist, eye = 1.6, fov }) => {
    const m = window.mira, g = m.game, camera = g.camera, t = m.terrain
    const pin = window.__darkroomPin
    const wildlife = g.scene.getObjectByName('Sierra wildlife')
    const deer = (wildlife?.children ?? []).filter(n => /deer|doe|fawn|buck/i.test(n.name ?? ''))
    if (!deer.length) return 'no deer to track; camera stays pinned'
    const V = camera.position.constructor, v = new V(), centre = new V()
    let eased = null, last = performance.now()
    m.camera.update = function (...args) {
      pin.update.apply(this, args)
      centre.set(0, 0, 0)
      for (const d of deer) centre.add(d.getWorldPosition(v))
      centre.multiplyScalar(1 / deer.length)
      const now = performance.now(), k = 1 - Math.exp(-(now - last) / 450); last = now
      eased = eased ? eased.lerp(centre, k) : centre.clone()
      const ex = eased.x + side[0] * dist, ez = eased.z + side[1] * dist
      const body = t.liquidBodyAt(ex, ez), lv = body && !body.frozen ? t.liquidLevelAt(ex, ez) : -Infinity
      camera.position.set(ex, Math.max(t.heightAt(ex, ez), Number.isFinite(lv) ? lv : -Infinity) + eye, ez); camera.up.set(0, 1, 0)
      camera.lookAt(eased.x, t.heightAt(eased.x, eased.z) + 0.9, eased.z)
      camera.fov = fov; camera.updateProjectionMatrix(); camera.updateMatrixWorld()
      m.player.object.visible = false
      pin.frames++
    }
    for (let i = 0; i < 10; i++) await new Promise(r => requestAnimationFrame(r))
    return `tracking ${deer.length} deer side-on at ${dist} m, eye ${eye} m`
  }, { ...pose.track, fov: pose.fov })
}

async function pinCamera(page, pose) {
  await page.evaluate(({ from, target, fov, showPlayer }) => {
    const m = window.mira, camera = m.game.camera
    const pin = window.__darkroomPin ??= { update: m.camera.update, frames: 0 }
    pin.frames = 0
    m.player.object.visible = Boolean(showPlayer)
    m.camera.update = function (...args) {
      pin.update.apply(this, args)
      camera.position.set(...from); camera.up.set(0, 1, 0); camera.lookAt(...target)
      camera.fov = fov; camera.updateProjectionMatrix(); camera.updateMatrixWorld()
      m.player.object.visible = Boolean(showPlayer)
      for (const bot of window.__darkroomBots?.vehicles ?? []) if (bot.object) bot.object.visible = false
      pin.frames++
    }
  }, pose)
  // Settled: a dozen pinned frames; ground cover filled for this view (or 5 s); and, on branches
  // that stream rock bricks from a worker, every wanted brick drawn (terrain.rockBricks.stats.settled,
  // absent means settled), waited for up to 10 s.
  await page.waitForFunction(() => {
    const pin = window.__darkroomPin, terrain = window.mira.terrain, cover = terrain.cover
    const coverSettled = cover?.settled ?? cover?.stats?.().settled ?? true
    const bricks = terrain.rockBricks?.stats
    const bricksSettled = (typeof bricks === 'function' ? bricks.call(terrain.rockBricks) : bricks)?.settled ?? true
    pin.since ??= performance.now()
    const waited = performance.now() - pin.since
    return pin.frames >= 12 && (coverSettled || waited > 5000) && (bricksSettled || waited > 10000)
  }, null, { timeout: left(15000), polling: 'raf' }).finally(() => page.evaluate(() => { delete window.__darkroomPin.since }))
  // The local hour follows the camera's longitude, so set the planet's hour for this spot, then
  // give the sky's half-second ease and the shadows time to land.
  await page.evaluate(async hour => {
    const m = window.mira
    const { localSolarHour } = await import('/src/world/sky/localHour.ts')
    const planet = m.params.get('sun.timeOfDay').value
    if (Number.isFinite(localSolarHour.value) && Math.abs(localSolarHour.value - hour) > 0.02) {
      m.params.set('sun.timeOfDay', ((planet + hour - localSolarHour.value) % 24 + 24) % 24)
      const pin = window.__darkroomPin; pin.frames = 0
      const t0 = performance.now()
      while (pin.frames < 20 || performance.now() - t0 < 900) await new Promise(r => requestAnimationFrame(r))
    }
    return localSolarHour.value
  }, LOCAL_HOUR)
}

/** The rock bricks' stream, for the frame line, when the branch has them. */
async function bricksLine(page) {
  return page.evaluate(() => {
    const rb = window.mira.terrain.rockBricks
    if (!rb) return ''
    const s = typeof rb.stats === 'function' ? rb.stats() : rb.stats
    if (!s) return ' bricks stats=absent'
    const d = s.drawn ?? {}
    return ` bricks settled=${s.settled} pending=${s.pending} drawn=1:${d[1] ?? d['1'] ?? 0}/2:${d[2] ?? d['2'] ?? 0}/4:${d[4] ?? d['4'] ?? 0} tris=${s.triangles} fails=${s.workerFailures}`
  })
}

/**
 * --probe x,y: what ground sits at that point of the frame (fractions from the top left)? Traces
 * from the camera through the point to the ground, and reports the spot, its height above the
 * nearest water, its slope, and the wet shore band's value there (surfaceLook shoreWetness at
 * ground noise -1, 0 and 1) with the terrain.wetShores setting.
 */
async function probeLine(page, at) {
  return page.evaluate(async ([fx, fy]) => {
    const m = window.mira, cam = m.game.camera, t = m.terrain, V = cam.position.constructor
    const dir = new V(fx * 2 - 1, 1 - fy * 2, 0.5).unproject(cam).sub(cam.position).normalize()
    let hit = null
    for (let d = 0.5; d < 400; d += 0.25) {
      const x = cam.position.x + dir.x * d, y = cam.position.y + dir.y * d, z = cam.position.z + dir.z * d
      const ground = t.heightAt(x, z), body = t.liquidBodyAt(x, z), lv = body && !body.frozen ? t.liquidLevelAt(x, z) : -Infinity
      if (Number.isFinite(lv) && y <= lv) { hit = { x, y: lv, z, on: 'water' }; break }
      if (y <= ground) { hit = { x, y: ground, z, on: 'ground' }; break }
    }
    if (!hit) return `probe (${fx}, ${fy}): sky`
    let level = null
    for (let r = 0; r <= 40 && level === null; r += 2) for (let k = 0; k < 16; k++) {
      const a = k * Math.PI / 8, x = hit.x + Math.sin(a) * r, z = hit.z - Math.cos(a) * r, b = t.liquidBodyAt(x, z)
      if (b && !b.frozen) { level = t.liquidLevelAt(x, z); break }
    }
    const gx = (t.heightAt(hit.x + 1, hit.z) - t.heightAt(hit.x - 1, hit.z)) / 2, gz = (t.heightAt(hit.x, hit.z + 1) - t.heightAt(hit.x, hit.z - 1)) / 2
    const ny = 1 / Math.sqrt(1 + gx * gx + gz * gz)
    const above = level === null ? null : hit.y - level
    let wet = 'n/a'
    try {
      const look = await import('/src/world/terrain/surfaceLook.ts')
      if (above !== null && look.shoreWetness) wet = [-1, 0, 1].map(n => look.shoreWetness(above, n).toFixed(2)).join('/')
    } catch {}
    const setting = m.params.get('terrain.wetShores')?.value
    return `probe (${fx}, ${fy}): ${hit.on} at ${[hit.x, hit.y, hit.z].map(v => v.toFixed(1)).join(', ')}, ${cam.position.distanceTo(new V(hit.x, hit.y, hit.z)).toFixed(1)} m away, ${above === null ? 'no water within 40 m' : (above >= 0 ? '+' : '') + above.toFixed(2) + ' m above the water'}, slope ${(Math.acos(ny) * 180 / Math.PI).toFixed(0)} deg, wet band (noise -1/0/1) ${wet}, terrain.wetShores=${setting}`
  }, at)
}

async function snap(page, path, type = 'png') {
  const data = await page.evaluate(type => {
    const canvas = window.mira.game.snapshot()
    if (!canvas) return null
    return canvas.toDataURL(type === 'png' ? 'image/png' : 'image/jpeg', 0.9).split(',')[1]
  }, type)
  if (!data) throw new Error('The renderer returned no snapshot')
  await writeFile(path, Buffer.from(data, 'base64'))
}

async function capturePass(context, origin, seed, mode, views) {
  const size = mode === 'phone' ? PHONE : DESKTOP
  const page = await context.newPage()
  const faults = []
  page.on('pageerror', e => faults.length < 8 && faults.push(e.message))
  // The URL behind a "Failed to load resource" line: every 4xx/5xx response and failed request.
  const failedRequests = []
  page.on('response', r => { if (r.status() >= 400 && failedRequests.length < 50) failedRequests.push(`${r.status()} ${r.request().resourceType()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`) })
  page.on('requestfailed', r => { if (failedRequests.length < 50) failedRequests.push(`failed(${r.failure()?.errorText ?? '?'}) ${r.resourceType()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`) })
  // Keep every error and warning, and any line that names a bake, sampled textures or validation.
  const consoleLines = []
  const notable = /\[conifers\]|sampled texture|validation|bake/i
  page.on('console', m => {
    const type = m.type(), text = m.text()
    if (type === 'error' && faults.length < 8) faults.push(text)
    if ((type === 'error' || type === 'warning' || notable.test(text)) && consoleLines.length < 200) consoleLines.push(`${type}: ${text}`)
  })
  const t0 = Date.now()
  const scene = await enterWorld(page, origin, seed, size.gfx)
  const stamp = `${scene.world.params.length ? scene.world.params.map(p => p.split(' ')[0]).join(' ') + ' · ' : ''}rev ${scene.world.revision} · relief ${scene.world.relief}${scene.world.zoneTop != null ? ' · zoneTop ' + scene.world.zoneTop : ''}`
  if (opts.requireRevision != null && !(scene.world.revision >= opts.requireRevision)) {
    await page.close()
    throw new Error(`REVISION seed=${seed} ${mode}: world built at revision ${scene.world.revision}, below the required ${opts.requireRevision}`)
  }
  log(`ENTER seed=${seed} ${mode} ${size.width}x${size.height} ${scene.level} backend=${scene.backend} canvas=${scene.canvas.join('x')} pixelRatio=${scene.pixelRatio} bots-left=${scene.stragglers} world: seed=${scene.world.seed} relief=${scene.world.relief} revision=${scene.world.revision} zoneTop=${scene.world.zoneTop} basin=${scene.world.basin} ${scene.world.params.length ? 'params: ' + scene.world.params.join(', ') + ' ' : ''}in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
  let poses = POSES[seed]
  // A baked pose belongs to the landform it was chosen on. A branch that moves the land can put
  // its camera underground, high in the air or in the lake; find such views again on this world.
  const stale = poses ? await page.evaluate(({ poses, views }) => {
    const t = window.mira.terrain, out = []
    const rec = t.data.trees, stride = window.__darkroomStride
    const inCrown = (x, z) => { for (let i = 0; i < rec.length; i += stride) if (Math.hypot(rec[i] - x, rec[i + 2] - z) < 3 + 2.5 * rec[i + 3] - 0.5) return true; return false }
    for (const v of views) {
      const p = poses[v]; if (!p) continue
      const [x, y, z] = p.from, clearance = y - t.heightAt(x, z), body = t.liquidBodyAt(x, z)
      const wetOk = v === 'shore'
      const high = v === 'valley' || v === 'alpine' ? 25 : 6
      const crowned = inCrown(x, z)
      if (!(clearance > 0.2 && clearance < high) || (!wetOk && body && !body.frozen) || crowned) out.push(`${v} (clearance ${clearance.toFixed(1)} m${body && !wetOk ? ', over liquid' : ''}${crowned ? ', inside a crown' : ''})`)
    }
    return out
  }, { poses, views }) : []
  if (stale.length) log(`STALE seed=${seed} ${mode}: baked poses do not fit this landform, rediscovering: ${stale.join(', ')}`)
  const staleViews = new Set(stale.map(s => s.split(' ')[0]))
  if (staleViews.size) poses = Object.fromEntries(Object.entries(poses).filter(([v]) => !staleViews.has(v)))
  // The herd's home moves between branches, so meadow is always found on this world.
  // Trees and herds change from branch to branch, so views framed on them are found on every run.
  for (const dynamic of []) if (poses?.[dynamic] && views.includes(dynamic)) poses = Object.fromEntries(Object.entries(poses).filter(([v]) => v !== dynamic))
  const missing = views.filter(v => !poses?.[v])
  let discovered = null
  if (opts.discover || missing.length) {
    discovered = await page.evaluate(`(${discoverPoses})(${JSON.stringify(opts.discover ? views : missing)}, ${JSON.stringify({ ...(HINTS[seed] ?? {}), ...(opts.at ?? {}) })})`)
    poses = { ...(opts.discover ? {} : poses), ...discovered.poses }
    await writeFile(join(out, `poses-${seed}.json`), JSON.stringify(discovered, null, 2) + '\n')
    for (const [v, why] of Object.entries(discovered.notes)) log(`NOPOSE seed=${seed} ${v}: ${why}`)
  }
  const frames = []
  for (const view of views) {
    const chosen = poses?.[view]
    const file = `${seed}-${mode}-${view}.png`
    if (!chosen) { frames.push({ view, missing: true }); log(`MISS  ${file} no pose`); continue }
    const t = Date.now()
    try {
      let pose = poses[view]
      if (view === 'arrival' && pose.alternatives?.length) {
        // Try each candidate camera with the family at the stop; keep the first where all show.
        for (const [k, cand] of [pose, ...pose.alternatives].entries()) {
          await stageHerd(page, cand, false)
          await pinCamera(page, cand)
          const vis = await deerVisibility(page)
          log(`CHOOSE seed=${seed} ${mode} arrival candidate ${k + 1}: ${vis.pass ? 'all deer show' : vis.lines.filter(l => /NOT VISIBLE/.test(l)).map(l => l.split(':')[0]).join(', ') + ' hidden'}`)
          if (vis.pass) { pose = cand; break }
          if (k === pose.alternatives.length) log(`CHOOSE seed=${seed} ${mode} arrival: no candidate shows every deer; keeping the first`)
        }
      }
      if (view === 'pad') await page.evaluate(() => { const m = window.mira, sp = m.terrain.materializationPoint?.() ?? m.terrain.spawnPoint(0); const p = sp.position.clone(); p.y += 0.8; m.player.teleport?.(p, sp.heading) })
      if (view === 'meadow' || view === 'arrival') log(`HERD  seed=${seed} ${mode} ${await stageHerd(page, pose, Boolean(opts.clip))}`)
      await pinCamera(page, pose)
      if (pose.track) log(`TRACK seed=${seed} ${mode} ${await startTracking(page, pose)}`)
      if (opts.debugDeer && (view === 'meadow' || view === 'arrival')) await debugDeer(page, join(out, `${seed}-${mode}-${view}-debug`))
      if ((view === 'meadow' || view === 'arrival') && !opts.clip) {
        const vis = await deerVisibility(page)
        for (const line of vis.lines) log(`DEER  seed=${seed} ${mode} still: ${line}`)
        if (!vis.pass) { exitCode = 1; log(`FAIL  seed=${seed} ${mode} ${view}: a deer is not visible in the still`) }
      }
      if (opts.clip) await recordClip(page, seed, mode, view, pose)
      else await snap(page, join(out, file))
      frames.push({ view, file, pose })
      if (!opts.clip) log(`FRAME ${join(out, file)} ${stamp}${await bricksLine(page)} ${((Date.now() - t) / 1000).toFixed(1)}s`)
      if (opts.probe && !opts.clip) log(`PROBE ${file} ${await probeLine(page, opts.probe)}`)
    } catch (e) {
      frames.push({ view, missing: true, error: e.message }); log(`FAIL  ${file} ${e.message.split('\n')[0]}`)
    }
  }
  const seen = new Map()
  for (const line of consoleLines) seen.set(line, (seen.get(line) ?? 0) + 1)
  for (const [line, n] of seen) log(`CONSOLE seed=${seed} ${mode}${n > 1 ? ` x${n}` : ''} ${line.slice(0, 400)}`)
  for (const line of new Set(failedRequests)) log(`REQUEST seed=${seed} ${mode} ${line.slice(0, 300)}`)
  await page.close()
  return { seed, mode, scene, stamp, frames, faults, console: consoleLines, failedRequests }
}

/**
 * A slow, steady camera move for a clip, to show whatever changes as the camera travels (the
 * clipmap rings move with the camera). dolly: slide sideways, square to the view, at `speed` m/s
 * (default 3), centred on the pose, height kept above the ground. pan: sweep the view from -12 to
 * +12 degrees about the pose over the clip. No zoom.
 */
async function startMove(page, pose, kind, speed = 3, seconds) {
  return page.evaluate(({ from, target, fov, kind, speed, seconds }) => {
    const m = window.mira, camera = m.game.camera, t = m.terrain, pin = window.__darkroomPin
    const dx = target[0] - from[0], dz = target[2] - from[2], len = Math.hypot(dx, dz) || 1
    const side = [-dz / len, dx / len], yaw0 = Math.atan2(dx, -dz)
    const t0 = performance.now()
    m.camera.update = function (...args) {
      pin.update.apply(this, args)
      const s = Math.min(1, (performance.now() - t0) / (seconds * 1000)) // 0..1 over the clip
      if (kind === 'dolly') {
        const off = (s - 0.5) * speed * seconds
        const x = from[0] + side[0] * off, z = from[2] + side[1] * off
        const y = Math.max(from[1], t.heightAt(x, z) + 1.5)
        camera.position.set(x, y, z); camera.up.set(0, 1, 0)
        camera.lookAt(target[0] + side[0] * off, target[1], target[2] + side[1] * off)
      } else {
        const yaw = yaw0 + (s - 0.5) * 2 * (12 * Math.PI / 180)
        camera.position.set(...from); camera.up.set(0, 1, 0)
        camera.lookAt(from[0] + Math.sin(yaw) * len, target[1], from[2] - Math.cos(yaw) * len)
      }
      camera.fov = fov; camera.updateProjectionMatrix(); camera.updateMatrixWorld()
      m.player.object.visible = false
      pin.frames++
    }
    return kind === 'dolly' ? `dolly sideways ${(speed * seconds).toFixed(0)} m at ${speed} m/s over ${seconds} s` : `pan -12 to +12 degrees over ${seconds} s`
  }, { ...pose, kind, speed: speed ?? 3, seconds })
}

async function recordClip(page, seed, mode, view, pose) {
  const dir = join(out, `clip-${seed}-${mode}-${view}`)
  await mkdir(dir, { recursive: true })
  // A meadow clip lasts as long as the framed walk needs (3 s before, 4 s after), at least --seconds.
  const herdView = view === 'meadow' || view === 'arrival'
  const seconds = herdView && pose?.clipSeconds ? Math.min(40, Math.max(opts.seconds, pose.clipSeconds)) : opts.seconds
  if (opts.move) log(`MOVE  ${await startMove(page, pose, opts.move, opts.moveSpeed, seconds)}`)
  const until = Date.now() + seconds * 1000
  let n = 0, midChecked = false
  const t0 = Date.now()
  const checks = []
  const check = async label => {
    if (!herdView) return
    const vis = await deerVisibility(page)
    checks.push({ label, ...vis })
    for (const line of vis.lines) log(`DEER  seed=${seed} ${mode} ${label} frame ${n}: ${line}`)
  }
  await check('first')
  while (Date.now() < until && left() > 8000) {
    await snap(page, join(dir, `f${String(n++).padStart(4, '0')}.jpg`), 'jpeg')
    if (!midChecked && Date.now() - t0 >= seconds * 500) { midChecked = true; await check('middle') }
  }
  await check('last')
  const elapsedS = (Date.now() - t0) / 1000
  const fps = Math.max(1, n / elapsedS)
  const mp4 = join(out, `clip-${seed}-${mode}-${view}.mp4`)
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', fps.toFixed(2), '-i', join(dir, 'f%04d.jpg'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', mp4], { stdio: 'inherit' })
  const [code] = await once(ff, 'exit')
  // A 3x2 grid of six frames spread over the clip, for a human to look at.
  const picks = [0, 1, 2, 3, 4, 5].map(k => Math.round(k * (n - 1) / 5))
  const grid = join(out, `clip-${seed}-${mode}-${view}-grid.jpg`)
  const inputs = picks.flatMap(k => ['-i', join(dir, `f${String(k).padStart(4, '0')}.jpg`)])
  const filter = picks.map((_, k) => `[${k}]scale=640:-2[v${k}]`).join(';') +
    `;[v0][v1][v2]hstack=3[r0];[v3][v4][v5]hstack=3[r1];[r0][r1]vstack[g]`
  const gf = spawn('ffmpeg', ['-y', '-loglevel', 'error', ...inputs, '-filter_complex', filter, '-map', '[g]', '-frames:v', '1', grid], { stdio: 'inherit' })
  const [gcode] = await once(gf, 'exit')
  log(`CLIP  ${code === 0 ? mp4 : dir} ${n} frames at ${fps.toFixed(1)} fps over ${elapsedS.toFixed(1)} s of real time (game clock running)`)
  if (gcode === 0) log(`GRID  ${grid} (left to right, top to bottom: ${picks.map(k => `frame ${k} at ${(k / fps).toFixed(1)} s`).join(', ')})`)
  if (herdView && checks.some(c => !c.pass)) {
    exitCode = 1
    log(`FAIL  seed=${seed} ${mode} ${view} clip: a deer failed the visibility test at the ${checks.filter(c => !c.pass).map(c => c.label).join(', ')} check`)
  }
}

/** One HTML sheet and one stitched PNG per seed: the reference first, then every view. */
async function contactSheets(context, results) {
  const page = await context.newPage()
  const refData = existsSync(REFERENCE) ? (await readFile(REFERENCE)).toString('base64') : null
  const sheets = []
  for (const seed of opts.seeds) {
    const cells = []
    if (refData) cells.push({ label: 'Owner reference', src: REFERENCE, data: 'data:image/jpeg;base64,' + refData })
    for (const r of results.filter(r => r.seed === seed)) for (const f of r.frames) {
      const label = `${r.mode === 'phone' ? 'Phone · ' : ''}${VIEWS[f.view]}  [seed ${seed} · ${r.stamp}]`
      if (f.missing) { cells.push({ label: label + ' (no frame)' }); continue }
      const path = join(out, f.file)
      const cell = { label, src: path, data: 'data:image/png;base64,' + (await readFile(path)).toString('base64') }
      if (opts.before) {
        const prior = join(resolve(opts.before), f.file)
        if (existsSync(prior)) cell.before = { src: prior, data: 'data:image/png;base64,' + (await readFile(prior)).toString('base64') }
      }
      cells.push(cell)
    }
    const pairs = Boolean(opts.before)
    const html = `<!doctype html><meta charset="utf-8"><title>Alpine darkroom seed ${seed}</title>
<style>body{background:#111;color:#ddd;font:14px system-ui;margin:16px}.g{display:grid;grid-template-columns:repeat(${pairs ? 2 : 3},1fr);gap:12px}
figure{margin:0}img{width:100%;max-height:70vh;object-fit:contain;display:block}figcaption{padding:4px 0}.p{display:grid;grid-template-columns:1fr 1fr;gap:4px}</style>
<h1>Seed ${seed} · ${basename(worktree)} · ${new Date().toISOString()}</h1><div class="g">
${cells.map(c => `<figure>${c.before ? `<div class="p"><img src="${relative(out, c.before.src)}" title="before"><img src="${relative(out, c.src)}" title="after"></div>` : c.src ? `<img src="${c.src.startsWith(out) ? relative(out, c.src) : 'file://' + c.src}">` : '<div style="aspect-ratio:16/10;background:#300"></div>'}<figcaption>${c.label}${c.before ? ' · before | after' : ''}</figcaption></figure>`).join('\n')}
</div>`
    const htmlPath = join(out, `sheet-${seed}.html`)
    await writeFile(htmlPath, html)
    const png = await page.evaluate(async ({ cells, pairs }) => {
      const load = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src })
      const cw = 720, cols = pairs ? 2 : 3, pad = 10, cap = 26
      const imgs = await Promise.all(cells.map(async c => ({ c, img: c.data ? await load(c.data) : null, before: c.before ? await load(c.before.data) : null })))
      const boxH = Math.round(cw * 0.625), heights = imgs.map(() => boxH)
      const rows = Math.ceil(imgs.length / cols)
      const rowH = [...Array(rows)].map((_, r) => Math.max(...heights.slice(r * cols, r * cols + cols)) + cap)
      const canvas = document.createElement('canvas')
      canvas.width = cols * (cw + pad) + pad; canvas.height = rowH.reduce((a, b) => a + b + pad, pad)
      const fit = (img, x, y, w, hh) => { // contain: a portrait phone frame sits centred in the box
        const k = Math.min(w / img.width, hh / img.height), dw = img.width * k, dh = img.height * k
        g.drawImage(img, x + (w - dw) / 2, y + (hh - dh) / 2, dw, dh)
      }
      const g = canvas.getContext('2d'); g.fillStyle = '#111'; g.fillRect(0, 0, canvas.width, canvas.height)
      g.font = '16px system-ui'; g.fillStyle = '#ddd'
      let y = pad
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const k = r * cols + c, item = imgs[k]; if (!item) continue
          const x = pad + c * (cw + pad), hgt = heights[k]
          if (item.before) {
            const half = (cw - 4) / 2
            fit(item.before, x, y, half, hgt); fit(item.img, x + half + 4, y, half, hgt)
          } else if (item.img) fit(item.img, x, y, cw, hgt)
          else { g.fillStyle = '#300'; g.fillRect(x, y, cw, hgt); g.fillStyle = '#ddd' }
          g.fillText(item.c.label + (item.before ? '  (before | after)' : ''), x + 2, y + hgt + 18)
        }
        y += rowH[r] + pad
      }
      return canvas.toDataURL('image/png').split(',')[1]
    }, { cells: cells.map(c => ({ label: c.label, data: c.data, before: c.before && { data: c.before.data } })), pairs })
    const pngPath = join(out, `sheet-${seed}.png`)
    await writeFile(pngPath, Buffer.from(png, 'base64'))
    sheets.push(pngPath, htmlPath)
    log(`SHEET ${pngPath}`)
    log(`SHEET ${htmlPath}`)
  }
  await page.close()
  return sheets
}

try {
  const origin = await startServers()
  log(`SERVE ${worktree} vite=${origin} roomPID=${room.pid} (${elapsed()})`)
  browser = await chromium.launch({ channel: 'chrome', headless: true, timeout: left(15000),
    args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-software-rasterizer'] })
  const desk = await browser.newContext({ viewport: { width: DESKTOP.width, height: DESKTOP.height }, deviceScaleFactor: 1, serviceWorkers: 'block' })
  // Every seed and mode enters at once, each in its own page: entry is world generation and
  // shader preparation, which overlap well; the captures themselves take a second or two each.
  const phone = opts.phone && !opts.clip ? await browser.newContext({ viewport: { width: PHONE.width, height: PHONE.height }, deviceScaleFactor: 2,
    hasTouch: true, isMobile: true, userAgent: devices['Pixel 7'].userAgent, serviceWorkers: 'block' }) : null
  const jobs = opts.seeds.map(seed => capturePass(desk, origin, seed, 'desktop', opts.views))
  if (phone) for (const seed of opts.seeds) jobs.push(capturePass(phone, origin, seed, 'phone', opts.views.filter(v => PHONE_VIEWS.includes(v))))
  const settled = await Promise.allSettled(jobs)
  const results = settled.filter(s => s.status === 'fulfilled').map(s => s.value)
  for (const s of settled) if (s.status === 'rejected') { exitCode = 1; log(`FAIL  pass: ${String(s.reason?.message ?? s.reason).split('\n')[0]}`) }
  results.sort((a, b) => (a.mode === b.mode ? 0 : a.mode === 'desktop' ? -1 : 1))
  await phone?.close()
  if (!opts.clip) await contactSheets(desk, results)
  await writeFile(join(out, 'run.json'), JSON.stringify({ worktree, at: new Date().toISOString(), seconds: (Date.now() - started) / 1000, results }, null, 2) + '\n')
  const shot = results.flatMap(r => r.frames).filter(f => !f.missing).length
  const total = results.flatMap(r => r.frames).length
  if (!shot) exitCode = 1
  if (opts.requireRevision != null && results.some(r => !(r.scene.world.revision >= opts.requireRevision))) exitCode = 1
  log(`DONE  ${shot}/${total} frames in ${elapsed()} → ${out}`)
} catch (e) {
  console.error(`ERROR ${e.stack ?? e}`)
  exitCode = 1
} finally {
  await stopAll()
  clearTimeout(hardStop)
}
process.exit(exitCode)
