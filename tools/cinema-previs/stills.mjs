#!/usr/bin/env node
/**
 * Previs stills without a person at the window: play a scene in the previs at real time and save
 * the frame with its guides at the timeline times asked for, as 8-bit PNGs in the week's
 * work/previs-stills/. For checking a framing in all three shapes before spending a capture.
 *
 *   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/cinema-previs/stills.mjs \
 *     --scene w50/10d-jets-sunny.json --at 0,3.5,6 \
 *     --dist /private/tmp/mira-535-film1100 --scenes /private/tmp/mira-535-film1100/tools/scenes/cinema \
 *     --week /Users/vtn/dev/Mira-media/weeks/2026-W50 [--film shots-review-wide-3.yaml] [--words f] [--song f]
 *
 * Options besides the server's (server.mjs, all passed through):
 *   --scene    the scene, relative to --scenes (required)
 *   --at       timeline seconds, comma separated (default: the shot's in, middle and out)
 *   --guides   which guides to draw (default 16x9,9x16,safe,captions,shade)
 *   --quality  0 to 5 (default 2)
 *   --film     a shots file in --week, for the shot's place in the song and its caption
 *
 * Starts the server and a headed Chrome on the real GPU (WebGPU), and stops both, by their own
 * handles, on every way out. Prints the path of each still.
 */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(join(here, '../../package.json'))
const { chromium } = require('playwright-core')

const argv = process.argv.slice(2)
const opt = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
const scene = opt('scene')
if (!scene || !opt('week')) { console.error('stills: --scene and --week are required (see the header of this file)'); process.exit(2) }
const port = Number(opt('port') ?? 5471)
const own = new Set(['scene', 'at', 'guides', 'quality', 'film', 'port'])
const passed = []
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--') && !own.has(argv[i].slice(2))) passed.push(argv[i], argv[++i])

const log = (...a) => console.log('stills:', ...a)
let server = null, browser = null
const watchdog = setTimeout(() => { log('gave up after 15 minutes'); finish(1) }, 15 * 60000)
async function finish(code) {
  clearTimeout(watchdog)
  try { await browser?.close() } catch { /* closed */ }
  if (server && server.exitCode === null) server.kill('SIGTERM')
  process.exit(code)
}
process.on('SIGINT', () => finish(130))
process.on('SIGTERM', () => finish(143))

server = spawn(process.execPath, [join(here, 'server.mjs'), ...passed, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise((ok, fail) => {
  const t = setTimeout(() => fail(new Error('the previs server did not start within 90 s')), 90000)
  server.stdout.on('data', (d) => { if (String(d).includes('open http')) { clearTimeout(t); ok() } })
  server.on('exit', (c) => { clearTimeout(t); fail(new Error(`the previs server exited with ${c}`)) })
}).catch((e) => { log(e.message); finish(1) })

try {
  browser = await chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--autoplay-policy=no-user-gesture-required'] })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  page.on('pageerror', (e) => log('page error:', e.message))
  // The game runs in an iframe: its errors arrive as console messages of every frame.
  page.on('console', (m) => { if (m.type() === 'error') log('console error:', m.text().slice(0, 300)) })
  const q = new URLSearchParams({ scene, quality: opt('quality') ?? '2', guides: opt('guides') ?? '16x9,9x16,safe,captions,shade' })
  if (opt('film')) q.set('film', opt('film'))
  await page.goto(`http://${opt('host') ?? 'beta.localhost'}:${port}/__previs/?${q}`, { timeout: 60000 })
  // Up to 10 minutes for the world (a loaded machine is slow to start one); on a timeout, say
  // where it stopped: the page's own status line and the game's progress.
  const readyFrom = Date.now()
  try {
    await page.waitForFunction(() => window.__previs?.views[0].ready, null, { timeout: 600000, polling: 500 })
    log(`ready after ${Math.round((Date.now() - readyFrom) / 1000)} s`)
  } catch (e) {
    const where = await page.evaluate(() => {
      const v = window.__previs?.views[0], s = v?.mira
      return { message: document.getElementById('message')?.textContent ?? null, iframe: v?.iframe.src ?? null,
        game: s?.game ? { tick: s.game.tick, playing: s.shell?.playing ?? null, dropping: s.shell?.dropping ?? null, terrainReady: s.terrain?.ready ?? null,
          holdDraws: s.game.holdDraws ?? null, player: s.player?.kind ?? null, grounded: s.player?.wheelsGrounded ?? null } : 'no window.mira in the game frame' }
    }).catch((err) => ({ unreadable: err.message }))
    throw new Error(`the scene never became ready: ${JSON.stringify(where)}`)
  }
  const times = opt('at') ? opt('at').split(',').map(Number) : null
  const files = await page.evaluate(async (times) => {
    const P = window.__previs, { shotInOut } = await import('/__previs/lib/song.mjs')
    const [tin, tout] = shotInOut(P.state.place)
    const want = (times ?? [tin, (tin + tout) / 2, tout - 0.05]).filter(Number.isFinite).sort((a, b) => a - b)
    await P.playScene(0)
    const out = []
    for (const t of want) {
      const end = performance.now() + (t + 30) * 1000
      while ((P.views[0].time ?? -1) < t && performance.now() < end) await new Promise((r) => setTimeout(r, 10))
      out.push(await P.still())
    }
    P.stopAll()
    return out
  }, times)
  for (const f of files) console.log(f.file)
  await finish(0)
} catch (e) {
  log(e.message)
  await finish(1)
}
