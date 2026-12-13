#!/usr/bin/env node
/**
 * Film a list of scenes in one warm session (issue 619): one server, one headed Chrome on the real
 * GPU, one page; each scene filmed by tools/cinema.mjs attached to that page (--browser). A scene in
 * the same world as the one before (planet, seed, channel, query and vehicle choice) reuses the
 * loaded game, so it skips loading, entering the world and streaming its terrain; a scene in another
 * world sends the page there. Run it as one heavy job: it starts and stops its own server and Chrome.
 *
 *   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/cinema-takes.mjs --takes a.json,b.json --realtime
 *
 * Options:
 *   --takes     scene files, comma-separated; or --list a file of scene paths, one a line
 *   --dir       the checkout whose dist/ to serve (default: this one; run npm run build first)
 *   --port      port for that server (default 5349); Chrome's debugging port is this + 1000
 *   --out       where the films go (as cinema.mjs)
 *   --take-timeout  seconds one take may run (default 1800)
 *   and these, handed to every take: --realtime --draft --no-take --no-stills --allow-start-fault
 *   --film --no-blur --no-lens --force --channel --frames --subframes --open-gate --segment
 *
 * A warm take is not byte-identical to the same scene filmed cold: the capture clock, random seed
 * and timeline start afresh each take, but what the page holds (terrain built, caches) carries over.
 * Each take's record says `warm`.
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { parseArgs } from './lib/showcase-scenes.mjs'
import { PASS_FLAGS, PASS_VALUES, parseTakes, takeArgs } from './lib/cinema-takes.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(here, '..')
// The same Chrome as tools/cinema.mjs: WebGPU on Metal, never throttled in the background.
const GPU_ARGS = ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']
const options = parseArgs(process.argv.slice(2), ['takes', 'list', 'dir', 'port', 'out', 'take-timeout', ...PASS_FLAGS, ...PASS_VALUES])
const scenes = parseTakes(options.takes, typeof options.list === 'string' ? await readFile(resolve(options.list), 'utf8') : undefined).map((p) => resolve(p))
const dir = resolve(typeof options.dir === 'string' ? options.dir : root)
const port = Number(options.port ?? 5349)
if (!(port > 1024 && port < 64000)) throw new Error('Bad --port')
const cdpPort = port + 1000
const takeTimeout = Number(options['take-timeout'] ?? 1800) * 1000
const t0 = Date.now()
const log = (text) => console.log(`[takes ${((Date.now() - t0) / 1000).toFixed(1).padStart(7)} s] ${text}`)

let server = null, context = null, profile = null, take = null
/**
 * Stop one child this runner started, by its handle (its own pid): SIGTERM, then SIGKILL if it has
 * not exited within `graceMs`. Resolves once it has exited, or after the SIGKILL's own bounded wait.
 */
const stopChild = (child, graceMs = 15000) => new Promise((done) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) { done(); return }
  const kill = setTimeout(() => { child.kill('SIGKILL'); setTimeout(done, 5000) }, graceMs)
  child.once('exit', () => { clearTimeout(kill); done() })
  child.kill('SIGTERM')
})
const stop = async () => {
  await stopChild(take)
  await context?.close().catch(() => {})
  await stopChild(server)
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {})
}
/** True when nothing listens on 127.0.0.1:`p`: a take must attach to this runner's Chrome, never another's. */
const portFree = (p) => new Promise((ok) => {
  const probe = createServer().once('error', () => ok(false)).once('listening', () => probe.close(() => ok(true)))
  probe.listen(p, '127.0.0.1')
})
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stop().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143)) })

const results = []
try {
  server = spawn(process.execPath, [join(here, 'serve-stable.mjs'), '--dir', dir, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
  log(`server pid ${server.pid} on port ${port}: ${dir}`)
  await new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error('serve-stable did not start within 60 s')), 60000)
    server.stdout.on('data', (d) => { if (String(d).includes('listening')) { clearTimeout(timer); ok() } })
    server.once('exit', (code) => { clearTimeout(timer); fail(new Error(`serve-stable exited with ${code}`)) })
  })
  // A persistent context is the browser's default one: the one a take attached over CDP sees.
  if (!(await portFree(cdpPort))) throw new Error(`port ${cdpPort} (Chrome's debugging port, --port + 1000) is in use: give another --port`)
  profile = await mkdtemp(join(tmpdir(), 'mira-cinema-takes-'))
  context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: false, args: [...GPU_ARGS, `--remote-debugging-port=${cdpPort}`],
    viewport: { width: 960, height: 540 }, deviceScaleFactor: 2 })
  await context.addInitScript(() => { const now = performance.now.bind(performance); window.__cinemaWall = () => now() })
  log(`Chrome on the real GPU, debugging port ${cdpPort}; ${scenes.length} takes`)
  for (const [i, scene] of scenes.entries()) {
    const started = Date.now()
    log(`take ${i + 1} of ${scenes.length}: ${scene}`)
    const child = take = spawn(process.execPath, [join(here, 'cinema.mjs'), ...takeArgs({ scene, cdp: `http://127.0.0.1:${cdpPort}`, dir, port, out: options.out, options })], { stdio: 'inherit' })
    const code = await new Promise((ok) => {
      const timer = setTimeout(() => { log(`take ${i + 1} ran past ${takeTimeout / 1000} s; stopping it (pid ${child.pid})`); stopChild(child) }, takeTimeout)
      child.once('exit', (c, sig) => { clearTimeout(timer); ok(c ?? (sig ? 143 : 1)) })
    })
    take = null
    results.push({ scene, code, seconds: Math.round((Date.now() - started) / 100) / 10 })
    log(`take ${i + 1} ${code === 0 ? 'done' : code === 2 ? 'done with a START-STATE FAULT' : `failed (exit ${code})`} in ${results.at(-1).seconds} s`)
  }
} finally {
  await stop()
}
for (const r of results) log(`${r.code === 0 ? 'ok   ' : `exit ${r.code}`} ${r.seconds} s  ${r.scene}`)
log(`${results.filter((r) => r.code === 0).length} of ${scenes.length} takes ok in ${((Date.now() - t0) / 1000).toFixed(0)} s`)
process.exitCode = results.length === scenes.length && results.every((r) => r.code === 0) ? 0 : 1
